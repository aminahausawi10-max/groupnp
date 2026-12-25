-- Inuwa Membership Group Community Platform - PostgreSQL (Neon) Schema
-- Auto-executed when DATABASE_URL / POSTGRES_URL points to PostgreSQL (e.g. Neon on Vercel)

CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  member_id VARCHAR(32) NOT NULL UNIQUE,
  role VARCHAR(16) NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin')),
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'suspended')),
  full_name VARCHAR(150) NOT NULL,
  age INTEGER NULL,
  phone VARCHAR(40) NOT NULL,
  email VARCHAR(160) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  photo_path TEXT NULL,
  next_of_kin VARCHAR(200) NULL,
  state_of_origin VARCHAR(100) NULL,
  lga_of_origin VARCHAR(120) NULL,
  permanent_address TEXT NULL,
  current_address TEXT NULL,
  occupation VARCHAR(150) NULL,
  title_position VARCHAR(120) DEFAULT 'Member',
  bio TEXT NULL,
  pwa_installed SMALLINT NOT NULL DEFAULT 0,
  last_seen_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_users_role_status ON users (role, status);
CREATE INDEX IF NOT EXISTS idx_users_phone ON users (phone);
CREATE INDEX IF NOT EXISTS idx_users_last_seen ON users (last_seen_at);

CREATE TABLE IF NOT EXISTS messages (
  id BIGSERIAL PRIMARY KEY,
  member_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender_role VARCHAR(16) NOT NULL CHECK (sender_role IN ('member', 'admin')),
  body TEXT NULL,
  attachment_path TEXT NULL,
  attachment_type VARCHAR(16) NOT NULL DEFAULT 'none' CHECK (attachment_type IN ('none', 'image', 'video', 'document')),
  attachment_name VARCHAR(255) NULL,
  attachment_size BIGINT NOT NULL DEFAULT 0,
  is_read_by_member SMALLINT NOT NULL DEFAULT 0,
  is_read_by_admin SMALLINT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages (member_user_id, id);

CREATE TABLE IF NOT EXISTS announcements (
  id BIGSERIAL PRIMARY KEY,
  created_by BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(200) NOT NULL,
  content TEXT NOT NULL,
  priority VARCHAR(16) NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'important', 'urgent')),
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS notifications (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type VARCHAR(24) NOT NULL DEFAULT 'system' CHECK (type IN ('message', 'announcement', 'meeting', 'system')),
  title VARCHAR(200) NOT NULL,
  body TEXT NULL,
  reference_id BIGINT NULL,
  is_read SMALLINT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id, is_read, id);

CREATE TABLE IF NOT EXISTS meetings (
  id BIGSERIAL PRIMARY KEY,
  room_code VARCHAR(32) NOT NULL UNIQUE,
  title VARCHAR(200) NOT NULL,
  description TEXT NULL,
  host_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status VARCHAR(16) NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'live', 'ended')),
  allow_screen_share SMALLINT NOT NULL DEFAULT 1,
  mute_on_entry SMALLINT NOT NULL DEFAULT 0,
  scheduled_at TIMESTAMP NULL,
  started_at TIMESTAMP NULL,
  ended_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS meeting_invitations (
  id BIGSERIAL PRIMARY KEY,
  meeting_id BIGINT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
  notified_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  responded_at TIMESTAMP NULL,
  UNIQUE (meeting_id, user_id)
);

CREATE TABLE IF NOT EXISTS meeting_participants (
  id BIGSERIAL PRIMARY KEY,
  meeting_id BIGINT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  peer_id VARCHAR(64) NOT NULL,
  is_host SMALLINT NOT NULL DEFAULT 0,
  is_muted SMALLINT NOT NULL DEFAULT 0,
  force_muted SMALLINT NOT NULL DEFAULT 0,
  is_video_off SMALLINT NOT NULL DEFAULT 0,
  is_screen_sharing SMALLINT NOT NULL DEFAULT 0,
  is_kicked SMALLINT NOT NULL DEFAULT 0,
  joined_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_heartbeat TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  left_at TIMESTAMP NULL,
  UNIQUE (meeting_id, user_id)
);

CREATE TABLE IF NOT EXISTS meeting_signals (
  id BIGSERIAL PRIMARY KEY,
  meeting_id BIGINT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  from_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  signal_type VARCHAR(16) NOT NULL CHECK (signal_type IN ('offer', 'answer', 'ice', 'control')),
  payload TEXT NOT NULL,
  consumed SMALLINT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_signals_fetch ON meeting_signals (meeting_id, to_user_id, consumed, id);

CREATE TABLE IF NOT EXISTS meeting_chat (
  id BIGSERIAL PRIMARY KEY,
  meeting_id BIGINT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
