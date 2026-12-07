-- 同一人：多个达人档案指向同一个人。不合并账号，不改微信号唯一约束，也不复用邀请人字段。
CREATE TABLE IF NOT EXISTS member_identity_groups (
  id INTEGER PRIMARY KEY,
  note TEXT,
  created_by_admin_id INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS member_identity_members (
  group_id INTEGER NOT NULL,
  member_id INTEGER NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_identity_members_group ON member_identity_members(group_id);
