-- 平台账号审核状态：达人在前台新增/修改账号后进入 pending（待审核），超管在后台通过后变为 approved。
-- review_status：approved（已审核，历史账号默认视为已审核）/ pending（待审核）
-- review_snapshot：待审核期间，修改前最近一次审核通过的 phone/uid/vip_level/meituan_level（JSON），用于后台展示前后变化；新增账号为空
-- reviewed_at：最近一次审核通过的时间
-- Worker 也会在首次访问时幂等补列，CI 不执行迁移时无需手动运行。
ALTER TABLE platform_accounts ADD COLUMN review_status TEXT NOT NULL DEFAULT 'approved';
ALTER TABLE platform_accounts ADD COLUMN review_snapshot TEXT;
ALTER TABLE platform_accounts ADD COLUMN reviewed_at TEXT;
