ALTER TABLE tasks ADD COLUMN internal_quote TEXT;
CREATE TABLE IF NOT EXISTS admin_sessions (token TEXT PRIMARY KEY, admin_id INTEGER NOT NULL, expires_at TEXT NOT NULL);
