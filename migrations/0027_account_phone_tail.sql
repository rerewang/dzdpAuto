-- 大众点评账号可以只登记手机号后 4 位。
-- phone 仍保存达人提交的内容：11 位为完整号码，4 位为尾号。
-- phone_tail 始终是后 4 位，方便检索。完整号码继续唯一，尾号允许重复。
-- 如果历史数据里已有重复的 11 位手机号，重建唯一索引会失败，需要先清理后再执行。
-- Worker 首次访问时也会补列并替换索引，所以线上不必手动执行本迁移。
ALTER TABLE platform_accounts ADD COLUMN phone_tail TEXT;
UPDATE platform_accounts
  SET phone_tail = substr(phone, -4)
  WHERE (phone_tail IS NULL OR phone_tail = '')
    AND length(phone) >= 4
    AND phone NOT GLOB '*[^0-9]*';
DROP INDEX IF EXISTS platform_accounts_phone_unique;
CREATE UNIQUE INDEX platform_accounts_phone_unique ON platform_accounts(platform, phone) WHERE length(phone) = 11;
