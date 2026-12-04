-- 执行说明模板：建任务时复制步骤；图片用引用，文字里的占位符在展示时替换
CREATE TABLE IF NOT EXISTS brief_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  task_type TEXT,
  steps TEXT NOT NULL DEFAULT '[]',
  scope TEXT NOT NULL DEFAULT 'private',
  version INTEGER NOT NULL DEFAULT 1,
  owner_admin_id INTEGER REFERENCES admins(id),
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS brief_templates_owner ON brief_templates(owner_admin_id, status);

ALTER TABLE tasks ADD COLUMN brief_template_id INTEGER REFERENCES brief_templates(id);
ALTER TABLE tasks ADD COLUMN brief_template_version INTEGER;
