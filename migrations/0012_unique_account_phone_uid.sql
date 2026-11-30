-- 大众点评账号：手机号、UID 在同一平台内唯一
-- 如果历史数据里已有重复的手机号或 UID，创建索引会失败，需要先清理重复数据后再执行。
-- Worker 启动时也会尽力创建这两个索引（失败则跳过，由接口层校验兜底），所以线上不必手动执行本迁移。
CREATE UNIQUE INDEX IF NOT EXISTS platform_accounts_phone_unique ON platform_accounts(platform, phone);
CREATE UNIQUE INDEX IF NOT EXISTS platform_accounts_uid_unique ON platform_accounts(platform, uid);
