-- 达人身份联系方式：手机号与微信昵称独立保存；wechat_id 保留为兼容唯一标识。
ALTER TABLE members ADD COLUMN contact_phone TEXT;
ALTER TABLE members ADD COLUMN wechat_nickname TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS members_contact_phone_unique ON members(contact_phone) WHERE contact_phone IS NOT NULL AND contact_phone <> '';
