# Inuwa Membership Group — Community Platform (PWA + Member Portal + Chat + Live WebRTC Meetings)

A full-stack **HTML5 / CSS3 (Glassmorphism) / JavaScript / PHP / MySQL / WebRTC / PWA** community platform preserving Inuwa Membership Group's emerald-and-gold branding and bilingual (English / Hausa) registration workflow.

## Key Features
1. **Mandatory PWA Installation Gate (`index.html`, `manifest.json`, `sw.js`, `assets/js/pwa.js`)**
   - First screen shown to all visitors until genuine Progressive Web App installation is verified (`beforeinstallprompt` + `appinstalled` + `display-mode: standalone` / iOS `navigator.standalone` / `getInstalledRelatedApps`).
   - Automatically displays tailored iPhone/Safari "Add to Home Screen" instructions when native prompt is unavailable.
   - Automatically redirects to **Registration & Sign In** immediately after installation.
2. **Member Registration, Login & Unique Permanent Member ID (`api/auth.php`)**
   - Bilingual English/Hausa registration with gallery or live camera passport photograph capture.
   - Generates a guaranteed-unique permanent ID (`UG-YYYY-XXXXX`) bound to each member's account.
   - Secure bcrypt password hashing (`password_hash`) and HTTP-only session cookies.
3. **Personal Member Dashboard & Official ID Card (`index.html`, `assets/js/app.js`)**
   - Glassmorphism mobile-app interface with welcome hero, copyable Member ID, live stats, announcements, upcoming/live meetings, printable ID card, notifications, edit profile, and logout.
4. **Live Community Member Directory (`api/members.php`)**
   - Auto-refreshing community directory where newly registered members appear automatically.
   - Search by name, Member ID, occupation, role, or state; public profile modal strictly protects private data (passwords, phone, email, addresses, next of kin).
5. **Private Member ↔ Admin Messaging (`api/messages.php`)**
   - Text, photographs, inline HTML5 videos, and downloadable documents (PDF, Office, TXT, ZIP).
   - Real-time admin reply notifications and a central Admin Inbox organized by Member Name & ID.
6. **Zoom-Style Real-Time Group Video Meetings (`api/meetings.php`, `assets/js/webrtc.js`)**
   - Real multi-participant WebRTC video, audio, camera flip, screen sharing (`getDisplayMedia`), and live in-meeting chat backed by PHP/MySQL signaling.
   - Incoming group call overlay with ringtone and Accept/Decline when Admin starts a meeting.
   - Full Host Controls: call entire community, mute individual / Mute All, remove (kick) participant, lock/unlock participant screen sharing, view RSVP invitations, and End Meeting for All.
7. **Separate Secure Administrator Portal (`admin.html`, `assets/js/admin.js`, `api/admin.php`)**
   - Role-verified admin authentication, member management (search, inspect full records, approve/suspend/reactivate), central inbox, announcements, notifications, and live meeting host controls.

## Default Seeded Administrator Login
> **Change this password immediately after your first login!**
- **Admin Portal URL:** `admin.html`
- **Email / ID:** `admin@unitygroup.org` (or `UG-ADMIN-001`)
- **Password:** `UnityAdmin@2026`

## Local Setup & Running
1. Start MySQL / MariaDB (port `3306`, user `root`, empty password by default — customizable in `api/config.php` or via `UG_DB_*` environment variables).
2. The database `unity_group_db` and all 9 tables in `database/schema.sql` are created and seeded automatically on first API request (or import `database/schema.sql` manually via phpMyAdmin/CLI).
3. Run `.\start-local.ps1` (or `php -S 127.0.0.1:8080`) and open `http://localhost:8080/`.

## Production Hosting Notes (cPanel / HTTPS)
- **HTTPS Required:** Progressive Web App installation, Service Workers, camera/microphone access, and WebRTC require **HTTPS** in production (or `http://localhost` for local testing).
- **Database Credentials:** Edit `api/config.php` (or set `UG_DB_HOST`, `UG_DB_NAME`, `UG_DB_USER`, `UG_DB_PASS`).
- **TURN Servers for Cellular Networks:** Google & Cloudflare STUN servers are enabled by default in `api/config.php` (`WEBRTC_ICE_SERVERS`). For reliable video calls across strict 4G/5G carrier NATs, add a TURN server (e.g., Metered, Twilio, or self-hosted Coturn) to `WEBRTC_ICE_SERVERS`.
