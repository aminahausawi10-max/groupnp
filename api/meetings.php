<?php
declare(strict_types=1);

require_once __DIR__ . '/db.php';

$action = $_GET['action'] ?? $_POST['action'] ?? 'list';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

function upsertInvitation(PDO $pdo, int $meetingId, int $userId, string $status, bool $keepAccepted = false): void
{
    $now = date('Y-m-d H:i:s');
    $chk = $pdo->prepare("SELECT id, status FROM meeting_invitations WHERE meeting_id = :mid AND user_id = :uid LIMIT 1");
    $chk->execute([':mid' => $meetingId, ':uid' => $userId]);
    $row = $chk->fetch();
    if ($row) {
        $newStatus = ($keepAccepted && $row['status'] === 'accepted') ? 'accepted' : $status;
        $upd = $pdo->prepare("UPDATE meeting_invitations SET status = :st, notified_at = :n, responded_at = :r WHERE id = :id");
        $upd->execute([
            ':st' => $newStatus,
            ':n' => $now,
            ':r' => $status === 'pending' ? null : $now,
            ':id' => (int)$row['id'],
        ]);
    } else {
        $ins = $pdo->prepare(
            "INSERT INTO meeting_invitations (meeting_id, user_id, status, notified_at, responded_at) VALUES (:mid, :uid, :st, :n, :r)"
        );
        $ins->execute([
            ':mid' => $meetingId,
            ':uid' => $userId,
            ':st' => $status,
            ':n' => $now,
            ':r' => $status === 'pending' ? null : $now,
        ]);
    }
}

function expireStaleParticipants(PDO $pdo): void
{
    $now = date('Y-m-d H:i:s');
    $hbCut = date('Y-m-d H:i:s', time() - 30);
    $pdo->prepare("UPDATE meeting_participants SET left_at = :now, is_screen_sharing = 0 WHERE left_at IS NULL AND last_heartbeat < :cut")
        ->execute([':now' => $now, ':cut' => $hbCut]);
}

function inviteAllActiveMembers(PDO $pdo, int $meetingId, string $title, string $hostName): int
{
    $members = $pdo->query("SELECT id FROM users WHERE role = 'member' AND status != 'suspended'")->fetchAll();
    $notifStmt = $pdo->prepare(
        "INSERT INTO notifications (user_id, type, title, body, reference_id)
         VALUES (:uid, 'meeting', :title, :body, :ref)"
    );

    foreach ($members as $m) {
        $uid = (int)$m['id'];
        upsertInvitation($pdo, $meetingId, $uid, 'pending', true);
        $notifStmt->execute([
            ':uid' => $uid,
            ':title' => "Live Group Meeting: {$title}",
            ':body' => "{$hostName} has started a Inuwa Membership Group video meeting. Tap to join now!",
            ':ref' => $meetingId,
        ]);
    }
    return count($members);
}

try {
    $user = requireAuth();
    $pdo = db();
    $uid = (int)$user['id'];
    $isAdmin = ($user['role'] === 'admin');

    if ($action === 'list' && $method === 'GET') {
        expireStaleParticipants($pdo);

        $stmt = $pdo->prepare(
            "SELECT m.*, u.full_name AS host_name, u.member_id AS host_member_id,
                    (SELECT COUNT(*) FROM meeting_participants mp
                     WHERE mp.meeting_id = m.id AND mp.left_at IS NULL AND mp.is_kicked = 0) AS active_participants,
                    (SELECT COUNT(*) FROM meeting_invitations mi WHERE mi.meeting_id = m.id AND mi.status = 'accepted') AS accepted_count,
                    (SELECT COUNT(*) FROM meeting_invitations mi WHERE mi.meeting_id = m.id AND mi.status = 'declined') AS declined_count,
                    (SELECT COUNT(*) FROM meeting_invitations mi WHERE mi.meeting_id = m.id AND mi.status = 'pending') AS pending_count,
                    (SELECT mi.status FROM meeting_invitations mi WHERE mi.meeting_id = m.id AND mi.user_id = :uid LIMIT 1) AS my_invite_status
             FROM meetings m
             JOIN users u ON u.id = m.host_user_id
             ORDER BY CASE m.status WHEN 'live' THEN 1 WHEN 'scheduled' THEN 2 ELSE 3 END, COALESCE(m.started_at, m.scheduled_at, m.created_at) DESC
             LIMIT 30"
        );
        $stmt->execute([':uid' => $uid]);
        jsonResponse(['ok' => true, 'meetings' => $stmt->fetchAll()]);
    }

    if ($action === 'create' && $method === 'POST') {
        $admin = requireAdmin();
        $data = !empty($_POST) ? $_POST : readJsonInput();

        $title = trim((string)($data['title'] ?? ''));
        if ($title === '') {
            $title = 'Inuwa Membership Group Live Community Meeting';
        }
        $description = trim((string)($data['description'] ?? ''));
        $startNow = !empty($data['start_now']);
        $allowScreenShare = isset($data['allow_screen_share']) ? (int)(bool)$data['allow_screen_share'] : 1;
        $muteOnEntry = !empty($data['mute_on_entry']) ? 1 : 0;
        $scheduledAt = !empty($data['scheduled_at']) ? date('Y-m-d H:i:s', strtotime((string)$data['scheduled_at'])) : null;

        $roomCode = 'UGM-' . strtoupper(bin2hex(random_bytes(3))) . '-' . random_int(100, 999);
        $status = $startNow ? 'live' : 'scheduled';

        $stmt = $pdo->prepare(
            "INSERT INTO meetings (room_code, title, description, host_user_id, status, allow_screen_share, mute_on_entry, scheduled_at, started_at)
             VALUES (:code, :title, :desc, :host, :status, :screen, :mute, :sched, :started)"
        );
        $stmt->execute([
            ':code' => $roomCode,
            ':title' => $title,
            ':desc' => $description !== '' ? $description : null,
            ':host' => (int)$admin['id'],
            ':status' => $status,
            ':screen' => $allowScreenShare,
            ':mute' => $muteOnEntry,
            ':sched' => $scheduledAt,
            ':started' => $startNow ? date('Y-m-d H:i:s') : null,
        ]);
        $idStmt = $pdo->prepare("SELECT id FROM meetings WHERE room_code = :code LIMIT 1");
        $idStmt->execute([':code' => $roomCode]);
        $meetingId = (int)$idStmt->fetchColumn();

        $invitedCount = 0;
        if ($startNow || !empty($data['notify_all'])) {
            $invitedCount = inviteAllActiveMembers($pdo, $meetingId, $title, $admin['full_name']);
        }

        $mRow = $pdo->prepare("SELECT * FROM meetings WHERE id = :id");
        $mRow->execute([':id' => $meetingId]);

        jsonResponse([
            'ok' => true,
            'meeting' => $mRow->fetch(),
            'invited_count' => $invitedCount,
            'message' => $startNow
                ? "Live meeting started! Invitations sent to {$invitedCount} members."
                : 'Meeting scheduled successfully.',
        ], 201);
    }

    if ($action === 'start' && $method === 'POST') {
        $admin = requireAdmin();
        $data = !empty($_POST) ? $_POST : readJsonInput();
        $meetingId = (int)($data['meeting_id'] ?? 0);
        if ($meetingId <= 0) {
            jsonError('Invalid meeting ID.');
        }

        $stmt = $pdo->prepare("SELECT * FROM meetings WHERE id = :id LIMIT 1");
        $stmt->execute([':id' => $meetingId]);
        $meeting = $stmt->fetch();
        if (!$meeting) {
            jsonError('Meeting not found.', 404);
        }

        $upd = $pdo->prepare("UPDATE meetings SET status = 'live', started_at = COALESCE(started_at, NOW()), ended_at = NULL WHERE id = :id");
        $upd->execute([':id' => $meetingId]);

        $invited = inviteAllActiveMembers($pdo, $meetingId, $meeting['title'], $admin['full_name']);
        jsonResponse(['ok' => true, 'invited_count' => $invited, 'message' => "Meeting is now LIVE. Notified {$invited} members."]);
    }

    if ($action === 'invite_all' && $method === 'POST') {
        $admin = requireAdmin();
        $data = !empty($_POST) ? $_POST : readJsonInput();
        $meetingId = (int)($data['meeting_id'] ?? 0);
        $stmt = $pdo->prepare("SELECT * FROM meetings WHERE id = :id LIMIT 1");
        $stmt->execute([':id' => $meetingId]);
        $meeting = $stmt->fetch();
        if (!$meeting) {
            jsonError('Meeting not found.', 404);
        }
        $invited = inviteAllActiveMembers($pdo, $meetingId, $meeting['title'], $admin['full_name']);
        jsonResponse(['ok' => true, 'invited_count' => $invited, 'message' => "Community-wide call sent to {$invited} members."]);
    }

    if ($action === 'respond' && $method === 'POST') {
        $data = !empty($_POST) ? $_POST : readJsonInput();
        $meetingId = (int)($data['meeting_id'] ?? 0);
        $response = (string)($data['response'] ?? '');
        if ($meetingId <= 0 || !in_array($response, ['accepted', 'declined'], true)) {
            jsonError('Invalid invitation response.');
        }

        upsertInvitation($pdo, $meetingId, $uid, $response, false);
        jsonResponse(['ok' => true, 'status' => $response]);
    }

    if ($action === 'join' && $method === 'POST') {
        $data = !empty($_POST) ? $_POST : readJsonInput();
        $meetingId = (int)($data['meeting_id'] ?? 0);
        if ($meetingId <= 0) {
            jsonError('Meeting ID is required.');
        }

        $stmt = $pdo->prepare(
            "SELECT m.*, u.full_name AS host_name FROM meetings m JOIN users u ON u.id = m.host_user_id WHERE m.id = :id LIMIT 1"
        );
        $stmt->execute([':id' => $meetingId]);
        $meeting = $stmt->fetch();
        if (!$meeting) {
            jsonError('Meeting not found.', 404);
        }
        if ($meeting['status'] === 'ended') {
            jsonError('This meeting has already ended.', 410);
        }
        if ($meeting['status'] === 'scheduled' && !$isAdmin) {
            jsonError('This meeting has not started yet. Please wait for the Administrator to start it.', 403);
        }
        if ($meeting['status'] === 'scheduled' && $isAdmin) {
            $pdo->prepare("UPDATE meetings SET status = 'live', started_at = NOW() WHERE id = :id")->execute([':id' => $meetingId]);
            $meeting['status'] = 'live';
        }

        // Check if participant was previously kicked
        $pChk = $pdo->prepare("SELECT is_kicked FROM meeting_participants WHERE meeting_id = :mid AND user_id = :uid LIMIT 1");
        $pChk->execute([':mid' => $meetingId, ':uid' => $uid]);
        $existing = $pChk->fetch();
        if ($existing && (int)$existing['is_kicked'] === 1 && !$isAdmin) {
            jsonError('You were removed from this meeting by the host.', 403);
        }

        $isHost = ($isAdmin || (int)$meeting['host_user_id'] === $uid) ? 1 : 0;
        $initialMuted = (!$isHost && (int)$meeting['mute_on_entry'] === 1) ? 1 : 0;
        $peerId = "peer-{$meetingId}-{$uid}-" . bin2hex(random_bytes(3));

        $now = date('Y-m-d H:i:s');
        if ($existing) {
            $pdo->prepare(
                "UPDATE meeting_participants
                 SET peer_id = :peer, is_host = :host, is_muted = :muted, force_muted = 0,
                     is_video_off = 0, is_screen_sharing = 0, is_kicked = 0, last_heartbeat = :hb, left_at = NULL
                 WHERE meeting_id = :mid AND user_id = :uid"
            )->execute([
                ':peer' => $peerId, ':host' => $isHost, ':muted' => $initialMuted,
                ':hb' => $now, ':mid' => $meetingId, ':uid' => $uid,
            ]);
        } else {
            $pdo->prepare(
                "INSERT INTO meeting_participants (meeting_id, user_id, peer_id, is_host, is_muted, force_muted, is_video_off, is_screen_sharing, is_kicked, joined_at, last_heartbeat, left_at)
                 VALUES (:mid, :uid, :peer, :host, :muted, 0, 0, 0, 0, :j, :hb, NULL)"
            )->execute([
                ':mid' => $meetingId, ':uid' => $uid, ':peer' => $peerId,
                ':host' => $isHost, ':muted' => $initialMuted, ':j' => $now, ':hb' => $now,
            ]);
        }

        // Clear any stale signals addressed to or from this user for a clean WebRTC reconnect
        $pdo->prepare("UPDATE meeting_signals SET consumed = 1 WHERE meeting_id = :mid AND (to_user_id = :uid1 OR from_user_id = :uid2) AND consumed = 0")
            ->execute([':mid' => $meetingId, ':uid1' => $uid, ':uid2' => $uid]);

        // Mark invitation accepted
        upsertInvitation($pdo, $meetingId, $uid, 'accepted', false);

        // Fetch active participants
        expireStaleParticipants($pdo);
        $partStmt = $pdo->prepare(
            "SELECT mp.*, u.full_name, u.member_id, u.photo_path, u.role, u.title_position
             FROM meeting_participants mp
             JOIN users u ON u.id = mp.user_id
             WHERE mp.meeting_id = :mid AND mp.left_at IS NULL AND mp.is_kicked = 0
             ORDER BY mp.is_host DESC, mp.joined_at ASC"
        );
        $partStmt->execute([':mid' => $meetingId]);
        $participants = $partStmt->fetchAll();

        $chatStmt = $pdo->prepare(
            "SELECT mc.*, u.full_name, u.member_id, u.role
             FROM meeting_chat mc
             JOIN users u ON u.id = mc.user_id
             WHERE mc.meeting_id = :mid
             ORDER BY mc.id ASC
             LIMIT 100"
        );
        $chatStmt->execute([':mid' => $meetingId]);

        jsonResponse([
            'ok' => true,
            'meeting' => $meeting,
            'is_host' => (bool)$isHost,
            'peer_id' => $peerId,
            'initial_muted' => (bool)$initialMuted,
            'participants' => $participants,
            'chat' => $chatStmt->fetchAll(),
            'ice_servers' => WEBRTC_ICE_SERVERS,
        ]);
    }

    if ($action === 'leave' && $method === 'POST') {
        $data = !empty($_POST) ? $_POST : readJsonInput();
        $meetingId = (int)($data['meeting_id'] ?? 0);
        if ($meetingId > 0) {
            $pdo->prepare("UPDATE meeting_participants SET left_at = NOW(), is_screen_sharing = 0 WHERE meeting_id = :mid AND user_id = :uid")
                ->execute([':mid' => $meetingId, ':uid' => $uid]);
        }
        jsonResponse(['ok' => true]);
    }

    if ($action === 'signal' && $method === 'POST') {
        $data = !empty($_POST) ? $_POST : readJsonInput();
        $meetingId = (int)($data['meeting_id'] ?? 0);
        $toUserId = (int)($data['to_user_id'] ?? 0);
        $signalType = (string)($data['signal_type'] ?? '');
        $payload = $data['payload'] ?? null;

        if ($meetingId <= 0 || $toUserId <= 0 || !in_array($signalType, ['offer', 'answer', 'ice', 'control'], true) || $payload === null) {
            jsonError('Invalid WebRTC signal payload.');
        }

        $encoded = is_string($payload) ? $payload : json_encode($payload);
        $stmt = $pdo->prepare(
            "INSERT INTO meeting_signals (meeting_id, from_user_id, to_user_id, signal_type, payload)
             VALUES (:mid, :from_u, :to_u, :stype, :payload)"
        );
        $stmt->execute([
            ':mid' => $meetingId,
            ':from_u' => $uid,
            ':to_u' => $toUserId,
            ':stype' => $signalType,
            ':payload' => $encoded,
        ]);

        jsonResponse(['ok' => true, 'signal_id' => (int)$pdo->lastInsertId()]);
    }

    if ($action === 'state' && $method === 'POST') {
        $data = !empty($_POST) ? $_POST : readJsonInput();
        $meetingId = (int)($data['meeting_id'] ?? 0);
        if ($meetingId <= 0) {
            jsonError('Meeting ID required.');
        }

        // Check meeting rules & force mute
        $mStmt = $pdo->prepare("SELECT allow_screen_share FROM meetings WHERE id = :id");
        $mStmt->execute([':id' => $meetingId]);
        $m = $mStmt->fetch();

        $pStmt = $pdo->prepare("SELECT is_host, force_muted FROM meeting_participants WHERE meeting_id = :mid AND user_id = :uid");
        $pStmt->execute([':mid' => $meetingId, ':uid' => $uid]);
        $p = $pStmt->fetch();
        if (!$p) {
            jsonError('Not in meeting.', 403);
        }

        $isMuted = isset($data['is_muted']) ? (int)(bool)$data['is_muted'] : 0;
        $isVideoOff = isset($data['is_video_off']) ? (int)(bool)$data['is_video_off'] : 0;
        $isScreenSharing = isset($data['is_screen_sharing']) ? (int)(bool)$data['is_screen_sharing'] : 0;

        if (!(int)$p['is_host'] && (int)$p['force_muted'] === 1) {
            $isMuted = 1;
        }
        if (!(int)$p['is_host'] && $m && !(int)$m['allow_screen_share']) {
            $isScreenSharing = 0;
        }

        $pdo->prepare(
            "UPDATE meeting_participants
             SET is_muted = :m, is_video_off = :v, is_screen_sharing = :s, last_heartbeat = NOW()
             WHERE meeting_id = :mid AND user_id = :uid"
        )->execute([
            ':m' => $isMuted,
            ':v' => $isVideoOff,
            ':s' => $isScreenSharing,
            ':mid' => $meetingId,
            ':uid' => $uid,
        ]);

        jsonResponse([
            'ok' => true,
            'is_muted' => (bool)$isMuted,
            'is_video_off' => (bool)$isVideoOff,
            'is_screen_sharing' => (bool)$isScreenSharing,
        ]);
    }

    if ($action === 'sync' && $method === 'GET') {
        $meetingId = (int)($_GET['meeting_id'] ?? 0);
        $afterChatId = (int)($_GET['after_chat_id'] ?? 0);
        if ($meetingId <= 0) {
            jsonError('Meeting ID required.');
        }

        // Heartbeat for caller
        $pdo->prepare("UPDATE meeting_participants SET last_heartbeat = :now WHERE meeting_id = :mid AND user_id = :uid AND left_at IS NULL")
            ->execute([':now' => date('Y-m-d H:i:s'), ':mid' => $meetingId, ':uid' => $uid]);

        // Clean stale peers
        expireStaleParticipants($pdo);

        $mStmt = $pdo->prepare("SELECT id, room_code, title, status, allow_screen_share, mute_on_entry, host_user_id FROM meetings WHERE id = :id");
        $mStmt->execute([':id' => $meetingId]);
        $meeting = $mStmt->fetch();
        if (!$meeting) {
            jsonError('Meeting not found.', 404);
        }

        $selfStmt = $pdo->prepare("SELECT * FROM meeting_participants WHERE meeting_id = :mid AND user_id = :uid LIMIT 1");
        $selfStmt->execute([':mid' => $meetingId, ':uid' => $uid]);
        $self = $selfStmt->fetch();

        $partStmt = $pdo->prepare(
            "SELECT mp.*, u.full_name, u.member_id, u.photo_path, u.role, u.title_position
             FROM meeting_participants mp
             JOIN users u ON u.id = mp.user_id
             WHERE mp.meeting_id = :mid AND mp.left_at IS NULL AND mp.is_kicked = 0
             ORDER BY mp.is_host DESC, mp.joined_at ASC"
        );
        $partStmt->execute([':mid' => $meetingId]);
        $participants = $partStmt->fetchAll();

        // Fetch pending signals atomically
        $sigStmt = $pdo->prepare(
            "SELECT id, from_user_id, signal_type, payload
             FROM meeting_signals
             WHERE meeting_id = :mid AND to_user_id = :uid AND consumed = 0
             ORDER BY id ASC
             LIMIT 100"
        );
        $sigStmt->execute([':mid' => $meetingId, ':uid' => $uid]);
        $signals = $sigStmt->fetchAll();
        if (!empty($signals)) {
            $ids = array_map(static fn($s) => (int)$s['id'], $signals);
            $in = implode(',', $ids);
            $pdo->exec("UPDATE meeting_signals SET consumed = 1 WHERE id IN ({$in})");
            foreach ($signals as &$s) {
                $decoded = json_decode($s['payload'], true);
                if ($decoded !== null) {
                    $s['payload'] = $decoded;
                }
            }
            unset($s);
        }

        $chatStmt = $pdo->prepare(
            "SELECT mc.*, u.full_name, u.member_id, u.role
             FROM meeting_chat mc
             JOIN users u ON u.id = mc.user_id
             WHERE mc.meeting_id = :mid AND mc.id > :after_id
             ORDER BY mc.id ASC
             LIMIT 100"
        );
        $chatStmt->execute([':mid' => $meetingId, ':after_id' => $afterChatId]);
        $chat = $chatStmt->fetchAll();

        jsonResponse([
            'ok' => true,
            'meeting' => $meeting,
            'self' => $self,
            'participants' => $participants,
            'signals' => $signals,
            'chat' => $chat,
        ]);
    }

    if ($action === 'chat' && $method === 'POST') {
        $data = !empty($_POST) ? $_POST : readJsonInput();
        $meetingId = (int)($data['meeting_id'] ?? 0);
        $message = trim((string)($data['message'] ?? ''));
        if ($meetingId <= 0 || $message === '') {
            jsonError('Meeting ID and message text are required.');
        }

        $stmt = $pdo->prepare("INSERT INTO meeting_chat (meeting_id, user_id, message) VALUES (:mid, :uid, :msg)");
        $stmt->execute([':mid' => $meetingId, ':uid' => $uid, ':msg' => $message]);
        $cid = (int)$pdo->lastInsertId();

        $fetch = $pdo->prepare(
            "SELECT mc.*, u.full_name, u.member_id, u.role FROM meeting_chat mc JOIN users u ON u.id = mc.user_id WHERE mc.id = :id"
        );
        $fetch->execute([':id' => $cid]);
        jsonResponse(['ok' => true, 'chat_message' => $fetch->fetch()], 201);
    }

    if ($action === 'host_action' && $method === 'POST') {
        $admin = requireAdmin();
        $data = !empty($_POST) ? $_POST : readJsonInput();
        $meetingId = (int)($data['meeting_id'] ?? 0);
        $subaction = (string)($data['subaction'] ?? '');
        $targetUserId = (int)($data['target_user_id'] ?? 0);

        if ($meetingId <= 0) {
            jsonError('Meeting ID required.');
        }

        $sendControl = function (int $toUid, array $cmd) use ($pdo, $meetingId, $admin): void {
            $pdo->prepare(
                "INSERT INTO meeting_signals (meeting_id, from_user_id, to_user_id, signal_type, payload)
                 VALUES (:mid, :from_u, :to_u, 'control', :payload)"
            )->execute([
                ':mid' => $meetingId,
                ':from_u' => (int)$admin['id'],
                ':to_u' => $toUid,
                ':payload' => json_encode($cmd),
            ]);
        };

        if ($subaction === 'mute_user' && $targetUserId > 0) {
            $pdo->prepare("UPDATE meeting_participants SET is_muted = 1, force_muted = 1 WHERE meeting_id = :mid AND user_id = :tid")
                ->execute([':mid' => $meetingId, ':tid' => $targetUserId]);
            $sendControl($targetUserId, ['cmd' => 'force_mute']);
            jsonResponse(['ok' => true, 'message' => 'Participant muted.']);
        }

        if ($subaction === 'unmute_user' && $targetUserId > 0) {
            $pdo->prepare("UPDATE meeting_participants SET force_muted = 0 WHERE meeting_id = :mid AND user_id = :tid")
                ->execute([':mid' => $meetingId, ':tid' => $targetUserId]);
            $sendControl($targetUserId, ['cmd' => 'allow_unmute']);
            jsonResponse(['ok' => true, 'message' => 'Participant allowed to unmute.']);
        }

        if ($subaction === 'mute_all') {
            $others = $pdo->prepare("SELECT user_id FROM meeting_participants WHERE meeting_id = :mid AND is_host = 0 AND left_at IS NULL");
            $others->execute([':mid' => $meetingId]);
            $pdo->prepare("UPDATE meeting_participants SET is_muted = 1, force_muted = 1 WHERE meeting_id = :mid AND is_host = 0 AND left_at IS NULL")
                ->execute([':mid' => $meetingId]);
            foreach ($others->fetchAll() as $row) {
                $sendControl((int)$row['user_id'], ['cmd' => 'force_mute']);
            }
            jsonResponse(['ok' => true, 'message' => 'All participants muted.']);
        }

        if ($subaction === 'kick_user' && $targetUserId > 0) {
            $pdo->prepare("UPDATE meeting_participants SET is_kicked = 1, left_at = NOW(), is_screen_sharing = 0 WHERE meeting_id = :mid AND user_id = :tid")
                ->execute([':mid' => $meetingId, ':tid' => $targetUserId]);
            $sendControl($targetUserId, ['cmd' => 'kicked']);
            jsonResponse(['ok' => true, 'message' => 'Participant removed from meeting.']);
        }

        if ($subaction === 'toggle_screen_share') {
            $allow = !empty($data['allow']) ? 1 : 0;
            $pdo->prepare("UPDATE meetings SET allow_screen_share = :allow WHERE id = :mid")
                ->execute([':allow' => $allow, ':mid' => $meetingId]);
            if (!$allow) {
                $others = $pdo->prepare("SELECT user_id FROM meeting_participants WHERE meeting_id = :mid AND is_host = 0 AND left_at IS NULL");
                $others->execute([':mid' => $meetingId]);
                $pdo->prepare("UPDATE meeting_participants SET is_screen_sharing = 0 WHERE meeting_id = :mid AND is_host = 0")
                    ->execute([':mid' => $meetingId]);
                foreach ($others->fetchAll() as $row) {
                    $sendControl((int)$row['user_id'], ['cmd' => 'disable_screen_share']);
                }
            }
            jsonResponse(['ok' => true, 'allow_screen_share' => (bool)$allow]);
        }

        if ($subaction === 'end_meeting') {
            $others = $pdo->prepare("SELECT user_id FROM meeting_participants WHERE meeting_id = :mid AND left_at IS NULL AND user_id != :aid");
            $others->execute([':mid' => $meetingId, ':aid' => (int)$admin['id']]);
            foreach ($others->fetchAll() as $row) {
                $sendControl((int)$row['user_id'], ['cmd' => 'meeting_ended']);
            }
            $pdo->prepare("UPDATE meetings SET status = 'ended', ended_at = NOW() WHERE id = :mid")->execute([':mid' => $meetingId]);
            $pdo->prepare("UPDATE meeting_participants SET left_at = NOW(), is_screen_sharing = 0 WHERE meeting_id = :mid AND left_at IS NULL")
                ->execute([':mid' => $meetingId]);
            jsonResponse(['ok' => true, 'message' => 'Meeting ended for all participants.']);
        }

        jsonError('Unknown host action.', 400);
    }

    if ($action === 'invitations' && $method === 'GET') {
        requireAdmin();
        $meetingId = (int)($_GET['meeting_id'] ?? 0);
        if ($meetingId <= 0) {
            jsonError('Meeting ID required.');
        }
        $stmt = $pdo->prepare(
            "SELECT mi.*, u.full_name, u.member_id, u.photo_path, u.phone
             FROM meeting_invitations mi
             JOIN users u ON u.id = mi.user_id
             WHERE mi.meeting_id = :mid
             ORDER BY CASE mi.status WHEN 'accepted' THEN 1 WHEN 'pending' THEN 2 ELSE 3 END, u.full_name ASC"
        );
        $stmt->execute([':mid' => $meetingId]);
        jsonResponse(['ok' => true, 'invitations' => $stmt->fetchAll()]);
    }

    jsonError('Unknown meetings action.', 404);
} catch (Throwable $e) {
    jsonError('Server error: ' . $e->getMessage(), 500);
}
