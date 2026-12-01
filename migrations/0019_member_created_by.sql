-- 达人创建人：0 表示达人在报名页自助注册，否则为代建达人的管理员 ID。
ALTER TABLE members ADD COLUMN created_by_admin_id INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS members_created_by_admin_id ON members(created_by_admin_id);
