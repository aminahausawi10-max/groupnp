<?php
declare(strict_types=1);

/**
 * Inuwa Membership Group Community Platform - Core Configuration
 * Works out-of-the-box for:
 *   1) Local / cPanel PHP + MySQL/MariaDB
 *   2) Vercel Serverless PHP + Neon PostgreSQL (DATABASE_URL) + Cloudinary (CLOUDINARY_URL)
 */

define('APP_NAME', 'Inuwa Membership Group');
define('APP_VERSION', '2.1.0');

// Connection URL override (supports Neon PostgreSQL DATABASE_URL / POSTGRES_URL or MYSQL_URL)
define('DATABASE_URL', getenv('DATABASE_URL') ?: (getenv('POSTGRES_URL') ?: (getenv('MYSQL_URL') ?: '')));

// Traditional MySQL / MariaDB connection settings
define('DB_HOST', getenv('UG_DB_HOST') ?: '127.0.0.1');
define('DB_PORT', (int)(getenv('UG_DB_PORT') ?: 3306));
define('DB_NAME', getenv('UG_DB_NAME') ?: 'unity_group_db');
define('DB_USER', getenv('UG_DB_USER') ?: 'root');
define('DB_PASS', getenv('UG_DB_PASS') !== false ? getenv('UG_DB_PASS') : '');

// Cloudinary cloud storage (set CLOUDINARY_URL in Vercel env vars for persistent cloud media)
define('CLOUDINARY_URL', getenv('CLOUDINARY_URL') ?: '');

// Secret key for stateless signed HTTP-only auth cookies (required for Vercel serverless)
define('APP_SECRET', getenv('APP_SECRET') ?: hash('sha256', 'ug_secret_' . (DATABASE_URL ?: DB_HOST . DB_NAME) . '_' . CLOUDINARY_URL));

// Upload directories and limits (local fallback when CLOUDINARY_URL is empty)
define('UPLOAD_BASE_DIR', dirname(__DIR__) . DIRECTORY_SEPARATOR . 'uploads');
define('UPLOAD_AVATARS_DIR', UPLOAD_BASE_DIR . DIRECTORY_SEPARATOR . 'avatars');
define('UPLOAD_MEDIA_DIR', UPLOAD_BASE_DIR . DIRECTORY_SEPARATOR . 'media');
define('MAX_AVATAR_BYTES', 5 * 1024 * 1024);    // 5 MB
define('MAX_IMAGE_BYTES', 10 * 1024 * 1024);    // 10 MB
define('MAX_VIDEO_BYTES', 50 * 1024 * 1024);    // 50 MB
define('MAX_DOC_BYTES', 15 * 1024 * 1024);      // 15 MB

// Default seeded administrator account (override via Vercel env vars or change after login!)
define('DEFAULT_ADMIN_EMAIL', getenv('UG_ADMIN_EMAIL') ?: 'admin@gmail.com');
define('DEFAULT_ADMIN_PASSWORD', getenv('UG_ADMIN_PASSWORD') ?: '123456');
define('DEFAULT_ADMIN_NAME', getenv('UG_ADMIN_NAME') ?: 'Inuwa Membership Group Administrator');
define('DEFAULT_ADMIN_PHONE', getenv('UG_ADMIN_PHONE') ?: '0800 000 0001');

// WebRTC ICE Servers (STUN + OpenRelay TURN for reliable audio/video across 4G/5G cellular NATs)
define('WEBRTC_ICE_SERVERS', [
    ['urls' => 'stun:stun.l.google.com:19302'],
    ['urls' => 'stun:stun1.l.google.com:19302'],
    ['urls' => 'stun:stun.cloudflare.com:3478'],
    [
        'urls' => 'turn:openrelay.metered.ca:80',
        'username' => 'openrelayproject',
        'credential' => 'openrelayproject',
    ],
    [
        'urls' => 'turn:openrelay.metered.ca:443',
        'username' => 'openrelayproject',
        'credential' => 'openrelayproject',
    ],
    [
        'urls' => 'turn:openrelay.metered.ca:443?transport=tcp',
        'username' => 'openrelayproject',
        'credential' => 'openrelayproject',
    ],
]);

function isHttpsRequest(): bool
{
    return (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
        || (($_SERVER['SERVER_PORT'] ?? null) == 443)
        || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https')
        || !empty(getenv('VERCEL'));
}

// Start PHP session only when writable (local/cPanel); auth also uses signed HTTP-only cookie for Vercel serverless
if (session_status() === PHP_SESSION_NONE && !getenv('VERCEL')) {
    session_set_cookie_params([
        'lifetime' => 60 * 60 * 24 * 14,
        'path' => '/',
        'secure' => isHttpsRequest(),
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
    session_name('UNITY_GROUP_SESS');
    @session_start();
}

date_default_timezone_set('Africa/Lagos');
