<?php
declare(strict_types=1);

require_once __DIR__ . '/db.php';

$action = $_GET['action'] ?? $_POST['action'] ?? 'thread';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

try {
    $user = requireAuth();
    $pdo = db();
    $uid = (int)$user['id'];
    $isAdmin = ($user['role'] === 'admin');

    if ($action === 'inbox' && $method === 'GET') {
        if (!$isAdmin) {
            jsonError('Administrator access required.', 403);
        }

        // All members with their latest message & unread counts
        $rows = $pdo->query(
            "SELECT u.id, u.member_id, u.full_name, u.photo_path, u.status, u.last_seen_at,
                    u.occupation, u.state_of_origin,
                    (SELECT COUNT(*) FROM messages m
                     WHERE m.member_user_id = u.id AND m.sender_role = 'member' AND m.is_read_by_admin = 0) AS unread_count,
                    (SELECT COUNT(*) FROM messages m WHERE m.member_user_id = u.id) AS total_messages,
                    (SELECT m.body FROM messages m WHERE m.member_user_id = u.id ORDER BY m.id DESC LIMIT 1) AS last_body,
                    (SELECT m.attachment_type FROM messages m WHERE m.member_user_id = u.id ORDER BY m.id DESC LIMIT 1) AS last_attachment_type,
                    (SELECT m.sender_role FROM messages m WHERE m.member_user_id = u.id ORDER BY m.id DESC LIMIT 1) AS last_sender_role,
                    (SELECT m.created_at FROM messages m WHERE m.member_user_id = u.id ORDER BY m.id DESC LIMIT 1) AS last_message_at
             FROM users u
             WHERE u.role = 'member'
             ORDER BY u.created_at DESC"
        )->fetchAll();

        $conversations = array_map(static function (array $r): array {
            $online = !empty($r['last_seen_at']) && (time() - strtotime((string)$r['last_seen_at'])) <= 180;
            return [
                'user_id' => (int)$r['id'],
                'member_id' => $r['member_id'],
                'full_name' => $r['full_name'],
                'photo_url' => $r['photo_path'] ?: null,
                'status' => $r['status'],
                'occupation' => $r['occupation'],
                'state_of_origin' => $r['state_of_origin'],
                'is_online' => $online,
                'unread_count' => (int)$r['unread_count'],
                'total_messages' => (int)$r['total_messages'],
                'last_body' => $r['last_body'],
                'last_attachment_type' => $r['last_attachment_type'] ?: 'none',
                'last_sender_role' => $r['last_sender_role'],
                'last_message_at' => $r['last_message_at'],
            ];
        }, $rows);

        usort($conversations, static function (array $a, array $b): int {
            $ta = $a['last_message_at'] ? strtotime((string)$a['last_message_at']) : 0;
            $tb = $b['last_message_at'] ? strtotime((string)$b['last_message_at']) : 0;
            return $tb <=> $ta;
        });

        jsonResponse(['ok' => true, 'conversations' => $conversations]);
    }

    if ($action === 'thread' && $method === 'GET') {
        $memberUserId = $isAdmin ? (int)($_GET['member_user_id'] ?? 0) : $uid;
        if ($memberUserId <= 0) {
            jsonError('Please specify a member conversation.');
        }
        $afterId = (int)($_GET['after_id'] ?? 0);

        $stmt = $pdo->prepare(
            "SELECT m.*, u.full_name AS sender_name, u.member_id AS sender_member_id, u.photo_path AS sender_photo
             FROM messages m
             JOIN users u ON u.id = m.sender_user_id
             WHERE m.member_user_id = :mid AND m.id > :after_id
             ORDER BY m.id ASC
             LIMIT 200"
        );
        $stmt->execute([':mid' => $memberUserId, ':after_id' => $afterId]);
        $messages = $stmt->fetchAll();

        // Mark read on fetch
        if ($isAdmin) {
            $upd = $pdo->prepare("UPDATE messages SET is_read_by_admin = 1 WHERE member_user_id = :mid AND sender_role = 'member' AND is_read_by_admin = 0");
            $upd->execute([':mid' => $memberUserId]);
        } else {
            $upd = $pdo->prepare("UPDATE messages SET is_read_by_member = 1 WHERE member_user_id = :mid AND sender_role = 'admin' AND is_read_by_member = 0");
            $upd->execute([':mid' => $memberUserId]);
        }

        // Also include member metadata for admin header
        $memberMeta = null;
        if ($isAdmin) {
            $mStmt = $pdo->prepare("SELECT * FROM users WHERE id = :id LIMIT 1");
            $mStmt->execute([':id' => $memberUserId]);
            $mRow = $mStmt->fetch();
            if ($mRow) {
                $memberMeta = formatUserSelf($mRow);
            }
        }

        jsonResponse([
            'ok' => true,
            'member_user_id' => $memberUserId,
            'member' => $memberMeta,
            'messages' => $messages,
        ]);
    }

    if ($action === 'send' && $method === 'POST') {
        $data = !empty($_POST) ? $_POST : readJsonInput();
        $body = trim((string)($data['body'] ?? ''));
        $memberUserId = $isAdmin ? (int)($data['member_user_id'] ?? 0) : $uid;

        if ($memberUserId <= 0) {
            jsonError('Target member is required.');
        }

        // Verify member exists
        $chk = $pdo->prepare("SELECT id, full_name, member_id FROM users WHERE id = :id LIMIT 1");
        $chk->execute([':id' => $memberUserId]);
        $memberRow = $chk->fetch();
        if (!$memberRow) {
            jsonError('Member not found.', 404);
        }

        $attachmentPath = null;
        $attachmentType = 'none';
        $attachmentName = null;
        $attachmentSize = 0;

        if (!empty($_FILES['attachment']) && ($_FILES['attachment']['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_NO_FILE) {
            $uploaded = saveUploadedFile($_FILES['attachment'], 'media');
            $attachmentPath = $uploaded['path'];
            $attachmentType = $uploaded['type'];
            $attachmentName = $uploaded['name'];
            $attachmentSize = $uploaded['size'];
        }

        if ($body === '' && $attachmentType === 'none') {
            jsonError('Please enter a message or attach a photo, video, or document.');
        }

        $senderRole = $isAdmin ? 'admin' : 'member';
        $stmt = $pdo->prepare(
            "INSERT INTO messages (
                member_user_id, sender_user_id, sender_role, body,
                attachment_path, attachment_type, attachment_name, attachment_size,
                is_read_by_member, is_read_by_admin
             ) VALUES (
                :member_user_id, :sender_user_id, :sender_role, :body,
                :attachment_path, :attachment_type, :attachment_name, :attachment_size,
                :read_member, :read_admin
             )"
        );
        $stmt->execute([
            ':member_user_id' => $memberUserId,
            ':sender_user_id' => $uid,
            ':sender_role' => $senderRole,
            ':body' => $body !== '' ? $body : null,
            ':attachment_path' => $attachmentPath,
            ':attachment_type' => $attachmentType,
            ':attachment_name' => $attachmentName,
            ':attachment_size' => $attachmentSize,
            ':read_member' => $isAdmin ? 0 : 1,
            ':read_admin' => $isAdmin ? 1 : 0,
        ]);

        $msgId = (int)$pdo->lastInsertId();
        $preview = $body !== '' ? mb_substr($body, 0, 90) : ('Sent a ' . $attachmentType . ($attachmentName ? ": {$attachmentName}" : ''));

        if ($isAdmin) {
            createNotification(
                $pdo,
                $memberUserId,
                'message',
                'Reply from Inuwa Membership Group Admin',
                $preview,
                $msgId
            );
        } else {
            $admins = $pdo->query("SELECT id FROM users WHERE role = 'admin' AND status = 'active'")->fetchAll();
            foreach ($admins as $adm) {
                createNotification(
                    $pdo,
                    (int)$adm['id'],
                    'message',
                    "Message from {$user['full_name']} ({$user['member_id']})",
                    $preview,
                    $memberUserId
                );
            }
        }

        $fetch = $pdo->prepare(
            "SELECT m.*, u.full_name AS sender_name, u.member_id AS sender_member_id, u.photo_path AS sender_photo
             FROM messages m
             JOIN users u ON u.id = m.sender_user_id
             WHERE m.id = :id"
        );
        $fetch->execute([':id' => $msgId]);

        jsonResponse([
            'ok' => true,
            'message' => $fetch->fetch(),
        ], 201);
    }

    jsonError('Unknown messages action.', 404);
} catch (Throwable $e) {
    jsonError('Server error: ' . $e->getMessage(), 500);
}
