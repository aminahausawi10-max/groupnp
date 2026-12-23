<?php
declare(strict_types=1);

require_once __DIR__ . '/db.php';

$action = $_GET['action'] ?? $_POST['action'] ?? 'list';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

try {
    $user = requireAuth();
    $pdo = db();
    $uid = (int)$user['id'];

    if ($action === 'list' && $method === 'GET') {
        $stmt = $pdo->prepare(
            "SELECT * FROM notifications WHERE user_id = :uid ORDER BY id DESC LIMIT 40"
        );
        $stmt->execute([':uid' => $uid]);
        $items = $stmt->fetchAll();

        $unreadCount = 0;
        foreach ($items as $it) {
            if (!(int)$it['is_read']) {
                $unreadCount++;
            }
        }

        if ($user['role'] === 'admin') {
            $unreadMessages = (int)$pdo->query("SELECT COUNT(*) FROM messages WHERE sender_role = 'member' AND is_read_by_admin = 0")->fetchColumn();
        } else {
            $mStmt = $pdo->prepare("SELECT COUNT(*) FROM messages WHERE member_user_id = :uid AND sender_role = 'admin' AND is_read_by_member = 0");
            $mStmt->execute([':uid' => $uid]);
            $unreadMessages = (int)$mStmt->fetchColumn();
        }

        // Check for an active LIVE meeting invitation so members receive an incoming call alert in real time
        $incomingCall = null;
        if ($user['role'] === 'member') {
            $hbCut = date('Y-m-d H:i:s', time() - 30);
            $callStmt = $pdo->prepare(
                "SELECT m.id, m.room_code, m.title, m.description, m.started_at,
                        u.full_name AS host_name, u.photo_path AS host_photo,
                        COALESCE(mi.status, 'pending') AS invite_status,
                        (SELECT COUNT(*) FROM meeting_participants mp
                         WHERE mp.meeting_id = m.id AND mp.left_at IS NULL AND mp.is_kicked = 0
                           AND mp.last_heartbeat >= :hb) AS active_participants
                 FROM meetings m
                 JOIN users u ON u.id = m.host_user_id
                 LEFT JOIN meeting_invitations mi ON mi.meeting_id = m.id AND mi.user_id = :uid1
                 LEFT JOIN meeting_participants mp_me ON mp_me.meeting_id = m.id AND mp_me.user_id = :uid2
                 WHERE m.status = 'live'
                   AND (mi.status IS NULL OR mi.status = 'pending')
                   AND (mp_me.id IS NULL OR (mp_me.is_kicked = 0 AND mp_me.left_at IS NOT NULL))
                 ORDER BY m.started_at DESC
                 LIMIT 1"
            );
            $callStmt->execute([':hb' => $hbCut, ':uid1' => $uid, ':uid2' => $uid]);
            $incomingCall = $callStmt->fetch() ?: null;
        }

        jsonResponse([
            'ok' => true,
            'notifications' => $items,
            'unread_count' => $unreadCount,
            'unread_messages' => $unreadMessages,
            'incoming_call' => $incomingCall,
        ]);
    }

    if ($action === 'mark_read' && $method === 'POST') {
        $data = !empty($_POST) ? $_POST : readJsonInput();
        if (!empty($data['all'])) {
            $stmt = $pdo->prepare("UPDATE notifications SET is_read = 1 WHERE user_id = :uid AND is_read = 0");
            $stmt->execute([':uid' => $uid]);
        } else {
            $id = (int)($data['id'] ?? 0);
            if ($id > 0) {
                $stmt = $pdo->prepare("UPDATE notifications SET is_read = 1 WHERE id = :id AND user_id = :uid");
                $stmt->execute([':id' => $id, ':uid' => $uid]);
            }
        }
        jsonResponse(['ok' => true]);
    }

    jsonError('Unknown notifications action.', 404);
} catch (Throwable $e) {
    jsonError('Server error: ' . $e->getMessage(), 500);
}
