<?php
declare(strict_types=1);

require_once __DIR__ . '/db.php';

$action = $_GET['action'] ?? $_POST['action'] ?? 'list';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

try {
    $user = requireAuth();
    $pdo = db();

    if ($action === 'list' && $method === 'GET') {
        $rows = $pdo->query(
            "SELECT a.*, u.full_name AS author_name, u.member_id AS author_member_id
             FROM announcements a
             JOIN users u ON u.id = a.created_by
             ORDER BY a.created_at DESC
             LIMIT 30"
        )->fetchAll();
        jsonResponse(['ok' => true, 'announcements' => $rows]);
    }

    if ($action === 'create' && $method === 'POST') {
        $admin = requireAdmin();
        $data = !empty($_POST) ? $_POST : readJsonInput();
        $title = trim((string)($data['title'] ?? ''));
        $content = trim((string)($data['content'] ?? ''));
        $priority = (string)($data['priority'] ?? 'normal');
        if (!in_array($priority, ['normal', 'important', 'urgent'], true)) {
            $priority = 'normal';
        }

        if ($title === '' || $content === '') {
            jsonError('Announcement title and message are required.');
        }

        $stmt = $pdo->prepare(
            "INSERT INTO announcements (created_by, title, content, priority) VALUES (:uid, :title, :content, :priority)"
        );
        $stmt->execute([
            ':uid' => (int)$admin['id'],
            ':title' => $title,
            ':content' => $content,
            ':priority' => $priority,
        ]);
        $annId = (int)$pdo->lastInsertId();

        // Broadcast notification to all active members
        $members = $pdo->query("SELECT id FROM users WHERE role = 'member' AND status != 'suspended'")->fetchAll();
        $prefix = $priority === 'urgent' ? '[URGENT] ' : ($priority === 'important' ? '[IMPORTANT] ' : '');
        $notifStmt = $pdo->prepare(
            "INSERT INTO notifications (user_id, type, title, body, reference_id) VALUES (:uid, 'announcement', :title, :body, :ref)"
        );
        foreach ($members as $m) {
            $notifStmt->execute([
                ':uid' => (int)$m['id'],
                ':title' => $prefix . $title,
                ':body' => mb_substr($content, 0, 160),
                ':ref' => $annId,
            ]);
        }

        jsonResponse([
            'ok' => true,
            'id' => $annId,
            'notified_members' => count($members),
            'message' => 'Announcement published to all Inuwa Membership Group members.',
        ], 201);
    }

    if ($action === 'delete' && $method === 'POST') {
        requireAdmin();
        $data = !empty($_POST) ? $_POST : readJsonInput();
        $id = (int)($data['id'] ?? 0);
        if ($id <= 0) {
            jsonError('Invalid announcement ID.');
        }
        $stmt = $pdo->prepare("DELETE FROM announcements WHERE id = :id");
        $stmt->execute([':id' => $id]);
        jsonResponse(['ok' => true]);
    }

    jsonError('Unknown announcements action.', 404);
} catch (Throwable $e) {
    jsonError('Server error: ' . $e->getMessage(), 500);
}
