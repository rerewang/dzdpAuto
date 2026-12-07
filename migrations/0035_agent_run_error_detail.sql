-- 账号检查失败时记下页面证据（登记 UID、页面 UID、最终地址、标题、文字开头），不保存原始 HTML。
-- 测试库已经用旧文件名 0033_agent_run_error_detail.sql 加过 error_detail。
-- 这个 SQLite 不支持 ADD COLUMN IF NOT EXISTS，再执行 ALTER 会报 duplicate column。
-- 新库由 schema.sql 建出这一列，已有库由 src/agent/store.js 的 ensureAgentTables 补齐。
SELECT 1;
