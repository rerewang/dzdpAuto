-- Agent 账号检查：运行记录、交给采集插件的抓页任务、交给 Codex 的判断任务、检查历史、采集插件令牌
-- CI 只部署代码不跑迁移，src/agent/store.js 的 ensureAgentTables 会幂等建表
CREATE TABLE IF NOT EXISTS agent_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent TEXT NOT NULL,
  subject_type TEXT NOT NULL,
  subject_id INTEGER NOT NULL,
  trigger TEXT NOT NULL,
  triggered_by INTEGER,
  status TEXT NOT NULL,
  step TEXT,
  context_json TEXT,
  output_json TEXT,
  decision TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS agent_runs_subject ON agent_runs(subject_type, subject_id);
CREATE INDEX IF NOT EXISTS agent_runs_status ON agent_runs(status);
CREATE INDEX IF NOT EXISTS agent_runs_created ON agent_runs(created_at);

CREATE TABLE IF NOT EXISTS browser_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  purpose TEXT NOT NULL,
  url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  runner_id INTEGER,
  claimed_at TEXT,
  finished_at TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (run_id) REFERENCES agent_runs(id)
);
CREATE INDEX IF NOT EXISTS browser_jobs_status ON browser_jobs(status);
CREATE INDEX IF NOT EXISTS browser_jobs_run ON browser_jobs(run_id);

CREATE TABLE IF NOT EXISTS llm_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  input_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  executor TEXT,
  claimed_by INTEGER,
  claimed_at TEXT,
  finished_at TEXT,
  result_json TEXT,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (run_id) REFERENCES agent_runs(id)
);
CREATE INDEX IF NOT EXISTS llm_jobs_status ON llm_jobs(status);
CREATE INDEX IF NOT EXISTS llm_jobs_run ON llm_jobs(run_id);

CREATE TABLE IF NOT EXISTS account_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform_account_id INTEGER NOT NULL,
  run_id INTEGER,
  decision TEXT NOT NULL,
  risk_points INTEGER,
  confidence TEXT,
  report_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS account_checks_account ON account_checks(platform_account_id, id);

CREATE TABLE IF NOT EXISTS agent_runners (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at TEXT,
  version TEXT,
  revoked_at TEXT
);
