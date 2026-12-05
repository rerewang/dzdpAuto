-- 运营自己的便签。只属于写下它的管理员，用来记「今天要约几个」这类系统里没有的话。
CREATE TABLE IF NOT EXISTS operator_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id INTEGER NOT NULL,
  body TEXT NOT NULL,
  shop_id INTEGER,
  task_id INTEGER,
  due_on TEXT NOT NULL,
  done_on TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (admin_id) REFERENCES admins(id)
);
CREATE INDEX IF NOT EXISTS operator_notes_admin_due ON operator_notes(admin_id, due_on);
