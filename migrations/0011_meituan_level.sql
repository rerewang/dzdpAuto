-- 大众点评账号增加美团等级（可不填，没有美团可填「无」）
ALTER TABLE platform_accounts ADD COLUMN meituan_level TEXT;
