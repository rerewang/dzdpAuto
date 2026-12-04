-- 账号检查失败时记下页面证据（登记 UID、页面 UID、最终地址、标题、文字开头），不保存原始 HTML
ALTER TABLE agent_runs ADD COLUMN error_detail TEXT;
