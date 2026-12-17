-- 达人活动区域、账号美团昵称。都可以空着。
ALTER TABLE members ADD COLUMN activity_area TEXT;
ALTER TABLE platform_accounts ADD COLUMN meituan_nickname TEXT;
