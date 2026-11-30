-- 报名账号的「拒绝」标记：管理员在报名总表/任务详情对某个报名账号点拒绝后写入时间。
-- 批准 = 为该报名账号生成执行单（原有逻辑），生成执行单时会清除拒绝标记；有未取消执行单的报名账号不能被拒绝。
-- Worker 也会在首次访问时幂等补列，CI 不执行迁移时无需手动运行。
ALTER TABLE registration_accounts ADD COLUMN rejected_at TEXT;
