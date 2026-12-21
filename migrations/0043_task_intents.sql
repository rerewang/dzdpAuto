-- 运营从微信记下的意向。还没定账号和日期，不占名额，也不生成执行单。
CREATE TABLE IF NOT EXISTS task_intents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id INTEGER NOT NULL,
  task_id INTEGER,
  shop_id INTEGER,
  member_id INTEGER,
  who_text TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (admin_id) REFERENCES admins(id)
);
CREATE INDEX IF NOT EXISTS task_intents_task_status ON task_intents(task_id, status);
CREATE INDEX IF NOT EXISTS task_intents_shop_status ON task_intents(shop_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS task_intents_open_member
  ON task_intents(task_id, member_id) WHERE status = 'open' AND member_id IS NOT NULL AND task_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS task_intents_open_who
  ON task_intents(task_id, who_text) WHERE status = 'open' AND member_id IS NULL AND task_id IS NOT NULL;
