<?php
declare(strict_types=1);

require_once __DIR__ . '/db.php';

$action = $_GET['action'] ?? $_POST['action'] ?? '';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

try {
    $pdo = db();

    if ($action === 'session' && $method === 'GET') {
        $user = currentUser(true);
        jsonResponse([
            'ok' => true,
            'authenticated' => $user !== null,
            'user' => $user ? formatUserSelf($user) : null,
            'csrf_token' => getCsrfToken(),
            'ice_servers' => WEBRTC_ICE_SERVERS,
        ]);
    }

    if ($action === 'register' && $method === 'POST') {
        $data = !empty($_POST) ? $_POST : readJsonInput();

        $fullName = trim((string)($data['full_name'] ?? ''));
        $age = (int)($data['age'] ?? 0);
        $phone = trim((string)($data['phone'] ?? ''));
        $email = strtolower(trim((string)($data['email'] ?? '')));
        $password = (string)($data['password'] ?? '');
        $nextOfKin = trim((string)($data['next_of_kin'] ?? ''));
        $stateOfOrigin = trim((string)($data['state_of_origin'] ?? ''));
        $lgaOfOrigin = trim((string)($data['lga_of_origin'] ?? ''));
        $permanentAddress = trim((string)($data['permanent_address'] ?? ''));
        $currentAddress = trim((string)($data['current_address'] ?? ''));
        $occupation = trim((string)($data['occupation'] ?? ''));
        $titlePosition = trim((string)($data['title_position'] ?? '')) ?: 'Member';
        $bio = trim((string)($data['bio'] ?? ''));

        if ($fullName === '' || strlen($fullName) < 2) {
            jsonError('Please enter your full name.');
        }
        if ($age < 13 || $age > 120) {
            jsonError('Please enter a valid age (13–120).');
        }
        if ($phone === '' || strlen($phone) < 7) {
            jsonError('Please enter a valid phone number.');
        }
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
            jsonError('Please enter a valid email address.');
        }
        if (strlen($password) < 6) {
            jsonError('Password must be at least 6 characters long.');
        }
        if ($nextOfKin === '') {
            jsonError('Please provide your Next of Kin details.');
        }
        if ($stateOfOrigin === '' || $lgaOfOrigin === '') {
            jsonError('Please select your State and Local Government of Origin.');
        }
        if ($permanentAddress === '' || $currentAddress === '') {
            jsonError('Please enter both your Permanent and Current addresses.');
        }
        if ($occupation === '') {
            jsonError('Please enter your Nature of Business / Occupation.');
        }

        // Duplicate email check
        $dup = $pdo->prepare("SELECT id FROM users WHERE email = :email LIMIT 1");
        $dup->execute([':email' => $email]);
        if ($dup->fetchColumn()) {
            jsonError('An account with this email address already exists. Please sign in instead.', 409);
        }

        // Handle passport photograph (multipart upload or base64 camera capture)
        $photoPath = null;
        if (!empty($_FILES['photo']) && ($_FILES['photo']['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_NO_FILE) {
            $uploaded = saveUploadedFile($_FILES['photo'], 'avatar');
            $photoPath = $uploaded['path'];
        } elseif (!empty($data['photo_base64']) && is_string($data['photo_base64'])) {
            $photoPath = saveBase64Avatar($data['photo_base64']);
        }

        $memberId = generateUniqueMemberId($pdo);
        $hash = password_hash($password, PASSWORD_DEFAULT);

        $stmt = $pdo->prepare(
            "INSERT INTO users (
                member_id, role, status, full_name, age, phone, email, password_hash,
                photo_path, next_of_kin, state_of_origin, lga_of_origin,
                permanent_address, current_address, occupation, title_position, bio,
                pwa_installed, last_seen_at
             ) VALUES (
                :member_id, 'member', 'active', :full_name, :age, :phone, :email, :password_hash,
                :photo_path, :next_of_kin, :state_of_origin, :lga_of_origin,
                :permanent_address, :current_address, :occupation, :title_position, :bio,
                1, NOW()
             )"
        );
        $stmt->execute([
            ':member_id' => $memberId,
            ':full_name' => $fullName,
            ':age' => $age,
            ':phone' => $phone,
            ':email' => $email,
            ':password_hash' => $hash,
            ':photo_path' => $photoPath,
            ':next_of_kin' => $nextOfKin,
            ':state_of_origin' => $stateOfOrigin,
            ':lga_of_origin' => $lgaOfOrigin,
            ':permanent_address' => $permanentAddress,
            ':current_address' => $currentAddress,
            ':occupation' => $occupation,
            ':title_position' => $titlePosition,
            ':bio' => $bio !== '' ? $bio : "{$occupation} from {$stateOfOrigin}",
        ]);

        $newUserId = (int)$pdo->lastInsertId();

        // Welcome notification for new member
        createNotification(
            $pdo,
            $newUserId,
            'system',
            'Welcome to Inuwa Membership Group!',
            "Your permanent Inuwa Membership Group Member ID is {$memberId}. You now have full access to the member directory, admin messaging, and live group meetings.",
            $newUserId
        );

        // Notify administrators
        $admins = $pdo->query("SELECT id FROM users WHERE role = 'admin' AND status = 'active'")->fetchAll();
        foreach ($admins as $adm) {
            createNotification(
                $pdo,
                (int)$adm['id'],
                'system',
                'New Member Registered',
                "{$fullName} ({$memberId}) joined Inuwa Membership Group from {$stateOfOrigin}.",
                $newUserId
            );
        }

        // Authenticate immediately (works on local PHP and Vercel serverless)
        setAuthSession($newUserId, 'member');

        $created = $pdo->prepare("SELECT * FROM users WHERE id = :id");
        $created->execute([':id' => $newUserId]);
        $userRow = $created->fetch();

        jsonResponse([
            'ok' => true,
            'message' => 'Registration successful! Your unique Inuwa Membership Group Member ID has been assigned.',
            'user' => formatUserSelf($userRow),
            'csrf_token' => getCsrfToken(),
        ], 201);
    }

    if ($action === 'login' && $method === 'POST') {
        $data = !empty($_POST) ? $_POST : readJsonInput();
        $identifier = trim((string)($data['identifier'] ?? $data['email'] ?? ''));
        $password = (string)($data['password'] ?? '');
        $adminOnly = !empty($data['admin_only']);

        if ($identifier === '' || $password === '') {
            jsonError('Please enter your email, phone, or Member ID and your password.');
        }

        $stmt = $pdo->prepare(
            "SELECT * FROM users WHERE LOWER(email) = LOWER(:id1) OR UPPER(member_id) = UPPER(:id2) OR phone = :id3 LIMIT 1"
        );
        $stmt->execute([
            ':id1' => $identifier,
            ':id2' => $identifier,
            ':id3' => $identifier,
        ]);
        $user = $stmt->fetch();

        if (!$user || !password_verify($password, $user['password_hash'])) {
            jsonError('Invalid credentials. Please check your login ID and password.', 401);
        }
        if ($user['status'] === 'suspended') {
            jsonError('Your account has been suspended by the administrator. Please contact Inuwa Membership Group Admin.', 403);
        }
        if ($adminOnly && $user['role'] !== 'admin') {
            jsonError('This portal is restricted to authorized Inuwa Membership Group Administrators.', 403);
        }

        setAuthSession((int)$user['id'], $user['role']);

        $upd = $pdo->prepare("UPDATE users SET pwa_installed = 1, last_seen_at = :now WHERE id = :id");
        $upd->execute([':now' => date('Y-m-d H:i:s'), ':id' => (int)$user['id']]);
        $user['pwa_installed'] = 1;

        jsonResponse([
            'ok' => true,
            'message' => 'Signed in successfully.',
            'user' => formatUserSelf($user),
            'csrf_token' => getCsrfToken(),
        ]);
    }

    if ($action === 'logout' && $method === 'POST') {
        clearAuthSession();
        jsonResponse(['ok' => true, 'message' => 'Logged out successfully.']);
    }

    if ($action === 'update_profile' && $method === 'POST') {
        $user = requireAuth();
        $data = !empty($_POST) ? $_POST : readJsonInput();

        $fullName = trim((string)($data['full_name'] ?? $user['full_name']));
        $age = isset($data['age']) && $data['age'] !== '' ? (int)$data['age'] : $user['age'];
        $phone = trim((string)($data['phone'] ?? $user['phone']));
        $nextOfKin = trim((string)($data['next_of_kin'] ?? $user['next_of_kin']));
        $stateOfOrigin = trim((string)($data['state_of_origin'] ?? $user['state_of_origin']));
        $lgaOfOrigin = trim((string)($data['lga_of_origin'] ?? $user['lga_of_origin']));
        $permanentAddress = trim((string)($data['permanent_address'] ?? $user['permanent_address']));
        $currentAddress = trim((string)($data['current_address'] ?? $user['current_address']));
        $occupation = trim((string)($data['occupation'] ?? $user['occupation']));
        $titlePosition = trim((string)($data['title_position'] ?? $user['title_position'])) ?: 'Member';
        $bio = trim((string)($data['bio'] ?? $user['bio']));

        if ($fullName === '' || $phone === '') {
            jsonError('Full name and phone number cannot be empty.');
        }

        $photoPath = $user['photo_path'];
        if (!empty($_FILES['photo']) && ($_FILES['photo']['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_NO_FILE) {
            $uploaded = saveUploadedFile($_FILES['photo'], 'avatar');
            $photoPath = $uploaded['path'];
        } elseif (!empty($data['photo_base64']) && is_string($data['photo_base64'])) {
            $photoPath = saveBase64Avatar($data['photo_base64']);
        }

        $passwordHash = $user['password_hash'];
        $newPassword = (string)($data['new_password'] ?? '');
        if ($newPassword !== '') {
            $currentPassword = (string)($data['current_password'] ?? '');
            if (!password_verify($currentPassword, $user['password_hash'])) {
                jsonError('Current password is incorrect.');
            }
            if (strlen($newPassword) < 6) {
                jsonError('New password must be at least 6 characters.');
            }
            $passwordHash = password_hash($newPassword, PASSWORD_DEFAULT);
        }

        $stmt = $pdo->prepare(
            "UPDATE users SET
                full_name = :full_name,
                age = :age,
                phone = :phone,
                photo_path = :photo_path,
                next_of_kin = :next_of_kin,
                state_of_origin = :state_of_origin,
                lga_of_origin = :lga_of_origin,
                permanent_address = :permanent_address,
                current_address = :current_address,
                occupation = :occupation,
                title_position = :title_position,
                bio = :bio,
                password_hash = :password_hash
             WHERE id = :id"
        );
        $stmt->execute([
            ':full_name' => $fullName,
            ':age' => $age,
            ':phone' => $phone,
            ':photo_path' => $photoPath,
            ':next_of_kin' => $nextOfKin,
            ':state_of_origin' => $stateOfOrigin,
            ':lga_of_origin' => $lgaOfOrigin,
            ':permanent_address' => $permanentAddress,
            ':current_address' => $currentAddress,
            ':occupation' => $occupation,
            ':title_position' => $titlePosition,
            ':bio' => $bio,
            ':password_hash' => $passwordHash,
            ':id' => (int)$user['id'],
        ]);

        $fresh = $pdo->prepare("SELECT * FROM users WHERE id = :id");
        $fresh->execute([':id' => (int)$user['id']]);
        jsonResponse([
            'ok' => true,
            'message' => 'Profile updated successfully.',
            'user' => formatUserSelf($fresh->fetch()),
        ]);
    }

    jsonError('Unknown auth action.', 404);
} catch (Throwable $e) {
    jsonError('Server error: ' . $e->getMessage(), 500);
}
