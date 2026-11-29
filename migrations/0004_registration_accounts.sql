CREATE TABLE IF NOT EXISTS registration_accounts (
  registration_id INTEGER NOT NULL,
  platform_account_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (registration_id, platform_account_id)
);
