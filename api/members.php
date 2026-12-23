<?php
declare(strict_types=1);

require_once __DIR__ . '/db.php';

$action = $_GET['action'] ?? 'directory';

try {
    $user = requireAuth();
    $pdo = db();
    $uid = (int)$user['id'];

    $onlineCut = date('Y-m-d H:i:s', time() - 180);
    $hbCut = date('Y-m-d H:i:s', time() - 30);

    if ($action === 'dashboard') {
        $totalMembers = (int)$pdo->query("SELECT COUNT(*) FROM users WHERE role = 'member' AND status != 'suspended'")->fetchColumn();
        $onStmt = $pdo->prepare("SELECT COUNT(*) FROM users WHERE role = 'member' AND status != 'suspended' AND last_seen_at >= :oc");
        $onStmt->execute([':oc' => $onlineCut]);
        $onlineMembers = (int)$onStmt->fetchColumn();

        $unreadMsgStmt = $pdo->prepare("SELECT COUNT(*) FROM messages WHERE member_user_id = :uid AND sender_role = 'admin' AND is_read_by_member = 0");
        $unreadMsgStmt->execute([':uid' => $uid]);
        $unreadMessages = (int)$unreadMsgStmt->fetchColumn();

        $unreadNotifStmt = $pdo->prepare("SELECT COUNT(*) FROM notifications WHERE user_id = :uid AND is_read = 0");
        $unreadNotifStmt->execute([':uid' => $uid]);
        $unreadNotifications = (int)$unreadNotifStmt->fetchColumn();

        $recentRows = $pdo->query(
            "SELECT * FROM users WHERE role = 'member' AND status != 'suspended' ORDER BY created_at DESC LIMIT 8"
        )->fetchAll();
        $recentMembers = array_map('formatUserPublic', $recentRows);

        $announcements = $pdo->query(
            "SELECT a.*, u.full_name AS author_name, u.member_id AS author_member_id
             FROM announcements a
             JOIN users u ON u.id = a.created_by
             ORDER BY a.created_at DESC
             LIMIT 10"
        )->fetchAll();

        $meetingsStmt = $pdo->prepare(
            "SELECT m.*, u.full_name AS host_name,
                    (SELECT COUNT(*) FROM meeting_participants mp
                     WHERE mp.meeting_id = m.id AND mp.left_at IS NULL AND mp.is_kicked = 0
                       AND mp.last_heartbeat >= :hb) AS active_participants,
                    (SELECT mi.status FROM meeting_invitations mi
                     WHERE mi.meeting_id = m.id AND mi.user_id = :uid LIMIT 1) AS invite_status
             FROM meetings m
             JOIN users u ON u.id = m.host_user_id
             WHERE m.status IN ('live', 'scheduled')
             ORDER BY CASE m.status WHEN 'live' THEN 1 ELSE 2 END, COALESCE(m.started_at, m.scheduled_at, m.created_at) DESC
             LIMIT 10"
        );
        $meetingsStmt->execute([':hb' => $hbCut, ':uid' => $uid]);
        $meetings = $meetingsStmt->fetchAll();

        $liveCount = 0;
        $pendingInvitation = null;
        foreach ($meetings as $m) {
            if ($m['status'] === 'live') {
                $liveCount++;
                if ($pendingInvitation === null && ($m['invite_status'] === 'pending' || $m['invite_status'] === null)) {
                    $pendingInvitation = $m;
                }
            }
        }

        jsonResponse([
            'ok' => true,
            'user' => formatUserSelf($user),
            'stats' => [
                'total_members' => $totalMembers,
                'online_members' => $onlineMembers,
                'unread_messages' => $unreadMessages,
                'unread_notifications' => $unreadNotifications,
                'upcoming_meetings' => count($meetings),
                'live_meetings' => $liveCount,
            ],
            'recent_members' => $recentMembers,
            'announcements' => $announcements,
            'meetings' => $meetings,
            'pending_invitation' => $pendingInvitation,
        ]);
    }

    if ($action === 'directory') {
        $q = trim((string)($_GET['q'] ?? ''));
        $state = trim((string)($_GET['state'] ?? ''));

        $sql = "SELECT * FROM users WHERE role = 'member' AND status != 'suspended'";
        $params = [];

        if ($q !== '') {
            $sql .= " AND (LOWER(full_name) LIKE LOWER(:q1) OR LOWER(member_id) LIKE LOWER(:q2) OR LOWER(COALESCE(occupation,'')) LIKE LOWER(:q3) OR LOWER(COALESCE(title_position,'')) LIKE LOWER(:q4) OR LOWER(COALESCE(state_of_origin,'')) LIKE LOWER(:q5))";
            $like = '%' . $q . '%';
            $params[':q1'] = $like;
            $params[':q2'] = $like;
            $params[':q3'] = $like;
            $params[':q4'] = $like;
            $params[':q5'] = $like;
        }
        if ($state !== '') {
            $sql .= " AND state_of_origin = :state";
            $params[':state'] = $state;
        }

        $sql .= " ORDER BY CASE WHEN last_seen_at >= :oc THEN 0 ELSE 1 END, created_at DESC";
        $params[':oc'] = $onlineCut;
        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);
        $rows = $stmt->fetchAll();

        jsonResponse([
            'ok' => true,
            'total' => count($rows),
            'members' => array_map('formatUserPublic', $rows),
        ]);
    }

    if ($action === 'profile') {
        $id = (int)($_GET['id'] ?? 0);
        if ($id <= 0) {
            jsonError('Invalid member ID.');
        }
        $stmt = $pdo->prepare("SELECT * FROM users WHERE id = :id AND status != 'suspended' LIMIT 1");
        $stmt->execute([':id' => $id]);
        $row = $stmt->fetch();
        if (!$row) {
            jsonError('Member not found.', 404);
        }

        // Only admin or the member themselves may see private details; other members see sanitized public profile
        $payload = ($user['role'] === 'admin' || (int)$row['id'] === $uid)
            ? formatUserSelf($row)
            : formatUserPublic($row);

        jsonResponse([
            'ok' => true,
            'member' => $payload,
            'is_public_view' => !($user['role'] === 'admin' || (int)$row['id'] === $uid),
        ]);
    }

    jsonError('Unknown members action.', 404);
} catch (Throwable $e) {
    jsonError('Server error: ' . $e->getMessage(), 500);
}
