<?php
declare(strict_types=1);

require_once __DIR__ . '/db.php';

$action = $_GET['action'] ?? $_POST['action'] ?? 'overview';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

try {
    $admin = requireAdmin();
    $pdo = db();

    if ($action === 'overview' && $method === 'GET') {
        $onlineCut = date('Y-m-d H:i:s', time() - 180);
        $recentCut = date('Y-m-d H:i:s', time() - 300);

        $totalMembers = (int)$pdo->query("SELECT COUNT(*) FROM users WHERE role = 'member'")->fetchColumn();
        $activeMembers = (int)$pdo->query("SELECT COUNT(*) FROM users WHERE role = 'member' AND status = 'active'")->fetchColumn();
        $suspendedMembers = (int)$pdo->query("SELECT COUNT(*) FROM users WHERE role = 'member' AND status = 'suspended'")->fetchColumn();

        $onStmt = $pdo->prepare("SELECT COUNT(*) FROM users WHERE role = 'member' AND status = 'active' AND last_seen_at >= :oc");
        $onStmt->execute([':oc' => $onlineCut]);
        $onlineMembers = (int)$onStmt->fetchColumn();

        $unreadMessages = (int)$pdo->query("SELECT COUNT(*) FROM messages WHERE sender_role = 'member' AND is_read_by_admin = 0")->fetchColumn();
        $liveMeetings = (int)$pdo->query("SELECT COUNT(*) FROM meetings WHERE status = 'live'")->fetchColumn();
        $totalAnnouncements = (int)$pdo->query("SELECT COUNT(*) FROM announcements")->fetchColumn();

        $olStmt = $pdo->prepare(
            "SELECT * FROM users WHERE role = 'member' AND status = 'active' AND last_seen_at >= :rc ORDER BY last_seen_at DESC LIMIT 12"
        );
        $olStmt->execute([':rc' => $recentCut]);
        $onlineList = $olStmt->fetchAll();

        $recentMembers = $pdo->query(
            "SELECT * FROM users WHERE role = 'member' ORDER BY created_at DESC LIMIT 8"
        )->fetchAll();

        jsonResponse([
            'ok' => true,
            'admin' => formatUserSelf($admin),
            'stats' => [
                'total_members' => $totalMembers,
                'active_members' => $activeMembers,
                'suspended_members' => $suspendedMembers,
                'online_members' => $onlineMembers,
                'unread_messages' => $unreadMessages,
                'live_meetings' => $liveMeetings,
                'total_announcements' => $totalAnnouncements,
            ],
            'online_list' => array_map('formatUserSelf', $onlineList),
            'recent_members' => array_map('formatUserSelf', $recentMembers),
        ]);
    }

    if ($action === 'members' && $method === 'GET') {
        $q = trim((string)($_GET['q'] ?? ''));
        $status = trim((string)($_GET['status'] ?? ''));

        $sql = "SELECT * FROM users WHERE role = 'member'";
        $params = [];
        if ($q !== '') {
            $sql .= " AND (LOWER(full_name) LIKE LOWER(:q1) OR LOWER(member_id) LIKE LOWER(:q2) OR LOWER(email) LIKE LOWER(:q3) OR LOWER(phone) LIKE LOWER(:q4) OR LOWER(COALESCE(state_of_origin,'')) LIKE LOWER(:q5) OR LOWER(COALESCE(occupation,'')) LIKE LOWER(:q6))";
            $like = '%' . $q . '%';
            for ($i = 1; $i <= 6; $i++) {
                $params[":q{$i}"] = $like;
            }
        }
        if (in_array($status, ['active', 'pending', 'suspended'], true)) {
            $sql .= " AND status = :status";
            $params[':status'] = $status;
        }
        $sql .= " ORDER BY created_at DESC";

        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);
        $rows = $stmt->fetchAll();

        $members = array_map(static function (array $r): array {
            $out = formatUserSelf($r);
            $out['is_online'] = !empty($r['last_seen_at']) && (time() - strtotime($r['last_seen_at'])) <= 180;
            return $out;
        }, $rows);

        jsonResponse(['ok' => true, 'total' => count($members), 'members' => $members]);
    }

    if ($action === 'member_status' && $method === 'POST') {
        $data = !empty($_POST) ? $_POST : readJsonInput();
        $userId = (int)($data['user_id'] ?? 0);
        $status = (string)($data['status'] ?? '');

        if ($userId <= 0 || !in_array($status, ['active', 'pending', 'suspended'], true)) {
            jsonError('Invalid user ID or status.');
        }

        $stmt = $pdo->prepare("UPDATE users SET status = :status WHERE id = :id AND role = 'member'");
        $stmt->execute([':status' => $status, ':id' => $userId]);

        $title = $status === 'suspended'
            ? 'Account Suspended'
            : ($status === 'active' ? 'Account Active / Approved' : 'Account Status Updated');
        $body = $status === 'suspended'
            ? 'Your Inuwa Membership Group account has been suspended by an administrator.'
            : 'Your Inuwa Membership Group membership account is active and verified.';

        createNotification($pdo, $userId, 'system', $title, $body, $userId);
        jsonResponse(['ok' => true, 'status' => $status, 'message' => "Member status updated to {$status}."]);
    }

    if ($action === 'notifications' && $method === 'GET') {
        $rows = $pdo->query(
            "SELECT n.*, u.full_name, u.member_id
             FROM notifications n
             JOIN users u ON u.id = n.user_id
             ORDER BY n.id DESC
             LIMIT 60"
        )->fetchAll();
        jsonResponse(['ok' => true, 'notifications' => $rows]);
    }

    if ($action === 'broadcast_notification' && $method === 'POST') {
        $data = !empty($_POST) ? $_POST : readJsonInput();
        $title = trim((string)($data['title'] ?? ''));
        $body = trim((string)($data['body'] ?? ''));
        $targetUserId = (int)($data['user_id'] ?? 0);

        if ($title === '' || $body === '') {
            jsonError('Notification title and message are required.');
        }

        if ($targetUserId > 0) {
            createNotification($pdo, $targetUserId, 'system', $title, $body);
            jsonResponse(['ok' => true, 'sent_count' => 1, 'message' => 'Notification sent to member.']);
        }

        $members = $pdo->query("SELECT id FROM users WHERE role = 'member' AND status != 'suspended'")->fetchAll();
        foreach ($members as $m) {
            createNotification($pdo, (int)$m['id'], 'system', $title, $body);
        }
        jsonResponse(['ok' => true, 'sent_count' => count($members), 'message' => 'Community notification sent to all active members.']);
    }

    jsonError('Unknown admin action.', 404);
} catch (Throwable $e) {
    jsonError('Server error: ' . $e->getMessage(), 500);
}
