<?php
declare(strict_types=1);

require_once __DIR__ . '/config.php';

/**
 * Shared PDO database singleton supporting BOTH MySQL/MariaDB and PostgreSQL (Neon),
 * plus stateless HMAC-signed HTTP-only cookie auth (for Vercel serverless) and Cloudinary uploads.
 */
function dbDriver(): string
{
    static $driver = null;
    if ($driver !== null) {
        return $driver;
    }
    if (DATABASE_URL !== '') {
        $scheme = strtolower((string)parse_url(DATABASE_URL, PHP_URL_SCHEME));
        if (str_starts_with($scheme, 'postgres')) {
            return $driver = 'pgsql';
        }
    }
    return $driver = 'mysql';
}

function isPgsql(): bool
{
    return dbDriver() === 'pgsql';
}

function db(): PDO
{
    static $pdo = null;
    if ($pdo instanceof PDO) {
        return $pdo;
    }

    $options = [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ];

    if (DATABASE_URL !== '') {
        $parts = parse_url(DATABASE_URL);
        $scheme = strtolower((string)($parts['scheme'] ?? ''));
        $host = $parts['host'] ?? '127.0.0.1';
        $port = $parts['port'] ?? (str_starts_with($scheme, 'postgres') ? 5432 : 3306);
        $user = isset($parts['user']) ? urldecode($parts['user']) : '';
        $pass = isset($parts['pass']) ? urldecode($parts['pass']) : '';
        $name = ltrim((string)($parts['path'] ?? ''), '/');
        parse_str((string)($parts['query'] ?? ''), $query);

        if (str_starts_with($scheme, 'postgres')) {
            $sslmode = $query['sslmode'] ?? 'require';
            $dsn = sprintf('pgsql:host=%s;port=%d;dbname=%s;sslmode=%s', $host, $port, $name, $sslmode);
            $pdo = new PDO($dsn, $user, $pass, $options);
        } else {
            $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $host, $port, $name);
            $pdo = new PDO($dsn, $user, $pass, $options);
        }
    } else {
        try {
            $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', DB_HOST, DB_PORT, DB_NAME);
            $pdo = new PDO($dsn, DB_USER, DB_PASS, $options);
        } catch (PDOException $e) {
            if ((int)$e->getCode() === 1049 || str_contains($e->getMessage(), 'Unknown database')) {
                $rootDsn = sprintf('mysql:host=%s;port=%d;charset=utf8mb4', DB_HOST, DB_PORT);
                $rootPdo = new PDO($rootDsn, DB_USER, DB_PASS, $options);
                $dbName = preg_replace('/[^a-zA-Z0-9_]/', '', DB_NAME);
                $rootPdo->exec("CREATE DATABASE IF NOT EXISTS `{$dbName}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
                $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', DB_HOST, DB_PORT, $dbName);
                $pdo = new PDO($dsn, DB_USER, DB_PASS, $options);
            } else {
                throw $e;
            }
        }
    }

    ensureSchema($pdo);
    return $pdo;
}

function ensureSchema(PDO $pdo): void
{
    static $checked = false;
    if ($checked) {
        return;
    }
    $checked = true;

    if (!getenv('VERCEL')) {
        foreach ([UPLOAD_BASE_DIR, UPLOAD_AVATARS_DIR, UPLOAD_MEDIA_DIR] as $dir) {
            if (!is_dir($dir)) {
                @mkdir($dir, 0775, true);
            }
        }
    }

    if (isPgsql()) {
        $exists = $pdo->query("SELECT to_regclass('public.users')")->fetchColumn();
        if (!$exists) {
            $schemaPath = dirname(__DIR__) . DIRECTORY_SEPARATOR . 'database' . DIRECTORY_SEPARATOR . 'schema.pgsql.sql';
            if (is_file($schemaPath)) {
                $sql = (string)file_get_contents($schemaPath);
                $sql = (string)preg_replace('/^\s*--.*$/m', '', $sql);
                $statements = array_filter(array_map('trim', explode(';', $sql)));
                foreach ($statements as $stmt) {
                    if ($stmt !== '') {
                        $pdo->exec($stmt);
                    }
                }
            }
        }
    } else {
        $exists = $pdo->query("SHOW TABLES LIKE 'users'")->fetchColumn();
        if (!$exists) {
            $schemaPath = dirname(__DIR__) . DIRECTORY_SEPARATOR . 'database' . DIRECTORY_SEPARATOR . 'schema.sql';
            if (is_file($schemaPath)) {
                $sql = (string)file_get_contents($schemaPath);
                $sql = (string)preg_replace('/^\s*--.*$/m', '', $sql);
                $sql = (string)preg_replace('/^\s*CREATE\s+DATABASE\b.*?;\s*$/ims', '', $sql);
                $sql = (string)preg_replace('/^\s*USE\s+`?[^`;]+`?\s*;\s*$/ims', '', $sql);
                $statements = array_filter(array_map('trim', explode(';', $sql)));
                foreach ($statements as $stmt) {
                    if ($stmt !== '') {
                        $pdo->exec($stmt);
                    }
                }
            }
        }
    }

    // Seed default administrator if none exists
    $adminCount = (int)$pdo->query("SELECT COUNT(*) FROM users WHERE role = 'admin'")->fetchColumn();
    if ($adminCount === 0) {
        $stmt = $pdo->prepare(
            "INSERT INTO users (member_id, role, status, full_name, age, phone, email, password_hash, state_of_origin, lga_of_origin, occupation, title_position, bio, pwa_installed)
             VALUES (:member_id, 'admin', 'active', :full_name, 35, :phone, :email, :password_hash, 'Kano', 'Municipal', 'Community Administration', 'Chief Administrator', 'Official Inuwa Membership Group Platform Administrator', 1)"
        );
        $stmt->execute([
            ':member_id' => 'UG-ADMIN-001',
            ':full_name' => DEFAULT_ADMIN_NAME,
            ':phone' => DEFAULT_ADMIN_PHONE,
            ':email' => DEFAULT_ADMIN_EMAIL,
            ':password_hash' => password_hash(DEFAULT_ADMIN_PASSWORD, PASSWORD_DEFAULT),
        ]);
    }
}

/**
 * Signed HTTP-only Auth Cookie (works seamlessly on Vercel Serverless AND Local PHP)
 */
const AUTH_COOKIE_NAME = 'UG_AUTH_TOKEN';

function setAuthSession(int $userId, string $role): void
{
    $exp = time() + (60 * 60 * 24 * 14); // 14 days
    $payload = rtrim(strtr(base64_encode(json_encode(['uid' => $userId, 'role' => $role, 'exp' => $exp])), '+/', '-_'), '=');
    $sig = hash_hmac('sha256', $payload, APP_SECRET);
    $token = $payload . '.' . $sig;

    setcookie(AUTH_COOKIE_NAME, $token, [
        'expires' => $exp,
        'path' => '/',
        'secure' => isHttpsRequest(),
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
    $_COOKIE[AUTH_COOKIE_NAME] = $token;

    if (session_status() === PHP_SESSION_ACTIVE) {
        @session_regenerate_id(true);
        $_SESSION['user_id'] = $userId;
        $_SESSION['user_role'] = $role;
    }
}

function clearAuthSession(): void
{
    setcookie(AUTH_COOKIE_NAME, '', [
        'expires' => time() - 3600,
        'path' => '/',
        'secure' => isHttpsRequest(),
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
    unset($_COOKIE[AUTH_COOKIE_NAME]);

    if (session_status() === PHP_SESSION_ACTIVE) {
        $_SESSION = [];
        @session_destroy();
    }
}

function getAuthenticatedUserId(): ?int
{
    // 1. Verify HMAC-signed HTTP-only cookie first (works across Vercel serverless invocations)
    $token = $_COOKIE[AUTH_COOKIE_NAME] ?? '';
    if (is_string($token) && str_contains($token, '.')) {
        [$payload, $sig] = explode('.', $token, 2);
        $expected = hash_hmac('sha256', $payload, APP_SECRET);
        if (hash_equals($expected, $sig)) {
            $json = base64_decode(strtr($payload, '-_', '+/'), true);
            $data = $json ? json_decode($json, true) : null;
            if (is_array($data) && !empty($data['uid']) && (int)($data['exp'] ?? 0) > time()) {
                return (int)$data['uid'];
            }
        }
    }
    // 2. Fallback to PHP session
    if (session_status() === PHP_SESSION_ACTIVE && !empty($_SESSION['user_id'])) {
        return (int)$_SESSION['user_id'];
    }
    return null;
}

/**
 * JSON response helpers & auth middleware
 */
function jsonResponse(array $payload, int $status = 200): never
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store, no-cache, must-revalidate');
    echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function jsonError(string $message, int $status = 400, array $extra = []): never
{
    jsonResponse(array_merge(['ok' => false, 'error' => $message], $extra), $status);
}

function readJsonInput(): array
{
    $raw = file_get_contents('php://input');
    if (!$raw) {
        return [];
    }
    $decoded = json_decode($raw, true);
    return is_array($decoded) ? $decoded : [];
}

function getCsrfToken(): string
{
    $uid = getAuthenticatedUserId() ?? 0;
    return hash_hmac('sha256', 'csrf_' . $uid . '_' . date('Y-m-d'), APP_SECRET);
}

function currentUser(bool $refreshLastSeen = true): ?array
{
    $uid = getAuthenticatedUserId();
    if (!$uid) {
        return null;
    }
    $pdo = db();
    $stmt = $pdo->prepare("SELECT * FROM users WHERE id = :id LIMIT 1");
    $stmt->execute([':id' => $uid]);
    $user = $stmt->fetch();
    if (!$user || $user['status'] === 'suspended') {
        clearAuthSession();
        return null;
    }
    if ($refreshLastSeen) {
        $upd = $pdo->prepare("UPDATE users SET last_seen_at = :now WHERE id = :id");
        $upd->execute([':now' => date('Y-m-d H:i:s'), ':id' => (int)$user['id']]);
    }
    return $user;
}

function requireAuth(): array
{
    $user = currentUser();
    if (!$user) {
        jsonError('Authentication required. Please sign in.', 401);
    }
    return $user;
}

function requireAdmin(): array
{
    $user = requireAuth();
    if ($user['role'] !== 'admin') {
        jsonError('Administrator access required.', 403);
    }
    return $user;
}

function formatUserSelf(array $u): array
{
    return [
        'id' => (int)$u['id'],
        'member_id' => $u['member_id'],
        'role' => $u['role'],
        'status' => $u['status'],
        'full_name' => $u['full_name'],
        'age' => $u['age'] !== null ? (int)$u['age'] : null,
        'phone' => $u['phone'],
        'email' => $u['email'],
        'photo_url' => $u['photo_path'] ? $u['photo_path'] : null,
        'next_of_kin' => $u['next_of_kin'],
        'state_of_origin' => $u['state_of_origin'],
        'lga_of_origin' => $u['lga_of_origin'],
        'permanent_address' => $u['permanent_address'],
        'current_address' => $u['current_address'],
        'occupation' => $u['occupation'],
        'title_position' => $u['title_position'] ?: 'Member',
        'bio' => $u['bio'],
        'pwa_installed' => (bool)$u['pwa_installed'],
        'last_seen_at' => $u['last_seen_at'],
        'created_at' => $u['created_at'],
    ];
}

function formatUserPublic(array $u): array
{
    $isOnline = false;
    if (!empty($u['last_seen_at'])) {
        $isOnline = (time() - strtotime((string)$u['last_seen_at'])) <= 180;
    }
    return [
        'id' => (int)$u['id'],
        'member_id' => $u['member_id'],
        'role' => $u['role'],
        'status' => $u['status'],
        'full_name' => $u['full_name'],
        'photo_url' => $u['photo_path'] ? $u['photo_path'] : null,
        'state_of_origin' => $u['state_of_origin'],
        'occupation' => $u['occupation'],
        'title_position' => $u['title_position'] ?: 'Member',
        'bio' => $u['bio'],
        'is_online' => $isOnline,
        'joined_at' => $u['created_at'],
    ];
}

function generateUniqueMemberId(PDO $pdo): string
{
    $year = date('Y');
    for ($i = 0; $i < 25; $i++) {
        $num = str_pad((string)random_int(10000, 99999), 5, '0', STR_PAD_LEFT);
        $candidate = "UG-{$year}-{$num}";
        $stmt = $pdo->prepare("SELECT 1 FROM users WHERE member_id = :mid LIMIT 1");
        $stmt->execute([':mid' => $candidate]);
        if (!$stmt->fetchColumn()) {
            return $candidate;
        }
    }
    return "UG-{$year}-" . strtoupper(bin2hex(random_bytes(3)));
}

/**
 * Upload file or data-URI to Cloudinary when CLOUDINARY_URL is configured.
 * Supports images, videos, and raw documents via Cloudinary's signed /auto/upload endpoint.
 */
function parseCloudinaryConfig(): ?array
{
    $url = trim(CLOUDINARY_URL);
    if ($url === '' || !str_starts_with($url, 'cloudinary://') || str_contains($url, '<your_api_key>')) {
        return null;
    }
    $parts = parse_url($url);
    if (empty($parts['host']) || empty($parts['user']) || empty($parts['pass'])) {
        return null;
    }
    return [
        'cloud_name' => $parts['host'],
        'api_key' => urldecode($parts['user']),
        'api_secret' => urldecode($parts['pass']),
    ];
}

function uploadToCloudinary(string $fileSource, string $folder = 'unity-group/media', string $resourceType = 'auto'): ?string
{
    $cfg = parseCloudinaryConfig();
    if (!$cfg) {
        return null;
    }

    $timestamp = time();
    $paramsToSign = "folder={$folder}&timestamp={$timestamp}";
    $signature = sha1($paramsToSign . $cfg['api_secret']);
    $endpoint = "https://api.cloudinary.com/v1_1/{$cfg['cloud_name']}/{$resourceType}/upload";

    if (function_exists('curl_init')) {
        $postFields = [
            'api_key' => $cfg['api_key'],
            'timestamp' => (string)$timestamp,
            'folder' => $folder,
            'signature' => $signature,
            'file' => str_starts_with($fileSource, 'data:') ? $fileSource : new CURLFile($fileSource),
        ];
        $ch = curl_init($endpoint);
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $postFields,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 60,
        ]);
        $resp = curl_exec($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);

        if ($resp && $code >= 200 && $code < 300) {
            $json = json_decode($resp, true);
            if (!empty($json['secure_url'])) {
                return (string)$json['secure_url'];
            }
        }
        jsonError('Cloud media upload failed. Please verify CLOUDINARY_URL credentials.', 502);
    }

    // Fallback using base64 data URI over PHP streams if curl extension is unavailable
    $dataUri = str_starts_with($fileSource, 'data:')
        ? $fileSource
        : 'data:application/octet-stream;base64,' . base64_encode((string)file_get_contents($fileSource));

    $body = http_build_query([
        'api_key' => $cfg['api_key'],
        'timestamp' => (string)$timestamp,
        'folder' => $folder,
        'signature' => $signature,
        'file' => $dataUri,
    ]);
    $ctx = stream_context_create([
        'http' => [
            'method' => 'POST',
            'header' => "Content-Type: application/x-www-form-urlencoded\r\n",
            'content' => $body,
            'timeout' => 60,
        ],
    ]);
    $resp = @file_get_contents($endpoint, false, $ctx);
    $json = $resp ? json_decode($resp, true) : null;
    if (!empty($json['secure_url'])) {
        return (string)$json['secure_url'];
    }
    jsonError('Cloud media upload failed. Please verify CLOUDINARY_URL credentials.', 502);
}

function saveUploadedFile(array $file, string $category = 'media'): array
{
    if (($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
        jsonError('File upload failed (code ' . ($file['error'] ?? -1) . ').', 400);
    }

    $tmpPath = $file['tmp_name'];
    $origName = basename((string)($file['name'] ?? 'file'));
    $size = (int)($file['size'] ?? 0);

    $finfo = new finfo(FILEINFO_MIME_TYPE);
    $mime = $finfo->file($tmpPath) ?: 'application/octet-stream';

    $imageMimes = ['image/jpeg' => 'jpg', 'image/png' => 'png', 'image/webp' => 'webp', 'image/gif' => 'gif'];
    $videoMimes = ['video/mp4' => 'mp4', 'video/webm' => 'webm', 'video/quicktime' => 'mov', 'video/ogg' => 'ogv'];
    $docMimes = [
        'application/pdf' => 'pdf',
        'text/plain' => 'txt',
        'application/msword' => 'doc',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document' => 'docx',
        'application/vnd.ms-excel' => 'xls',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' => 'xlsx',
        'application/zip' => 'zip',
    ];

    $type = 'none';
    $ext = null;
    $cloudResource = 'auto';
    if (isset($imageMimes[$mime])) {
        $type = 'image';
        $ext = $imageMimes[$mime];
        $cloudResource = 'image';
        $max = ($category === 'avatar') ? MAX_AVATAR_BYTES : MAX_IMAGE_BYTES;
        if ($size > $max) {
            jsonError('Image exceeds maximum allowed size.', 400);
        }
    } elseif ($category !== 'avatar' && isset($videoMimes[$mime])) {
        $type = 'video';
        $ext = $videoMimes[$mime];
        $cloudResource = 'video';
        if ($size > MAX_VIDEO_BYTES) {
            jsonError('Video exceeds 50 MB limit.', 400);
        }
    } elseif ($category !== 'avatar' && isset($docMimes[$mime])) {
        $type = 'document';
        $ext = $docMimes[$mime];
        $cloudResource = 'raw';
        if ($size > MAX_DOC_BYTES) {
            jsonError('Document exceeds 15 MB limit.', 400);
        }
    } else {
        jsonError("Unsupported file type ({$mime}).", 400);
    }

    // Prefer Cloudinary when CLOUDINARY_URL is configured (essential on Vercel!)
    $cloudFolder = ($category === 'avatar') ? 'unity-group/avatars' : 'unity-group/media';
    $cloudUrl = uploadToCloudinary($tmpPath, $cloudFolder, $cloudResource);
    if ($cloudUrl !== null) {
        return [
            'path' => $cloudUrl,
            'type' => $type,
            'name' => $origName,
            'size' => $size,
            'mime' => $mime,
        ];
    }

    if (getenv('VERCEL')) {
        jsonError('Please configure CLOUDINARY_URL in Vercel Environment Variables to store uploaded media.', 500);
    }

    $targetDir = ($category === 'avatar') ? UPLOAD_AVATARS_DIR : UPLOAD_MEDIA_DIR;
    if (!is_dir($targetDir)) {
        @mkdir($targetDir, 0775, true);
    }

    $safeFile = bin2hex(random_bytes(12)) . '.' . $ext;
    $destPath = $targetDir . DIRECTORY_SEPARATOR . $safeFile;
    if (!move_uploaded_file($tmpPath, $destPath)) {
        if (!@rename($tmpPath, $destPath) && !@copy($tmpPath, $destPath)) {
            jsonError('Unable to store uploaded file.', 500);
        }
    }

    $webPrefix = ($category === 'avatar') ? 'uploads/avatars/' : 'uploads/media/';
    return [
        'path' => $webPrefix . $safeFile,
        'type' => $type,
        'name' => $origName,
        'size' => $size,
        'mime' => $mime,
    ];
}

function saveBase64Avatar(string $dataUrl): string
{
    if (!preg_match('#^data:image/(jpeg|jpg|png|webp);base64,(.+)$#i', $dataUrl, $m)) {
        jsonError('Invalid camera image format.', 400);
    }
    $ext = strtolower($m[1]) === 'jpeg' ? 'jpg' : strtolower($m[1]);
    $raw = base64_decode($m[2], true);
    if ($raw === false || strlen($raw) > MAX_AVATAR_BYTES) {
        jsonError('Camera image is invalid or exceeds 5 MB.', 400);
    }

    $cloudUrl = uploadToCloudinary($dataUrl, 'unity-group/avatars', 'image');
    if ($cloudUrl !== null) {
        return $cloudUrl;
    }

    if (getenv('VERCEL')) {
        jsonError('Please configure CLOUDINARY_URL in Vercel Environment Variables to store passport photos.', 500);
    }

    if (!is_dir(UPLOAD_AVATARS_DIR)) {
        @mkdir(UPLOAD_AVATARS_DIR, 0775, true);
    }
    $safeFile = bin2hex(random_bytes(12)) . '.' . $ext;
    file_put_contents(UPLOAD_AVATARS_DIR . DIRECTORY_SEPARATOR . $safeFile, $raw);
    return 'uploads/avatars/' . $safeFile;
}

function createNotification(PDO $pdo, int $userId, string $type, string $title, string $body, ?int $refId = null): void
{
    $stmt = $pdo->prepare(
        "INSERT INTO notifications (user_id, type, title, body, reference_id) VALUES (:uid, :type, :title, :body, :ref)"
    );
    $stmt->execute([
        ':uid' => $userId,
        ':type' => $type,
        ':title' => $title,
        ':body' => $body,
        ':ref' => $refId,
    ]);
}
