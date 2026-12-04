-- 发评文案放在任务上。执行单复制给达人时取下一条未用文案，并记下发出去的原文。
ALTER TABLE tasks ADD COLUMN copy_outline_only INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN copy_image_count INTEGER;

CREATE TABLE IF NOT EXISTS task_copies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL,
  body TEXT NOT NULL,
  order_id INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (task_id) REFERENCES tasks(id),
  FOREIGN KEY (order_id) REFERENCES execution_orders(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS task_copies_task_id ON task_copies(task_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS task_copies_order ON task_copies(order_id) WHERE order_id IS NOT NULL;

ALTER TABLE execution_orders ADD COLUMN copy_id INTEGER;
ALTER TABLE execution_orders ADD COLUMN copy_text TEXT;
ALTER TABLE execution_orders ADD COLUMN copied_at TEXT;
