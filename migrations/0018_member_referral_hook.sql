-- 拉新试行钩子：仅记录首次注册时的直接邀请人，不创建返佣或多级分销。
ALTER TABLE members ADD COLUMN invited_by_member_id INTEGER REFERENCES members(id);
CREATE INDEX IF NOT EXISTS members_invited_by_member_id ON members(invited_by_member_id);
