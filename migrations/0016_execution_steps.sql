-- 执行步骤：派单 → 前置 → 核销（线上买券）/到店（线下）→ 发评 → 验收 → 结算
ALTER TABLE execution_orders ADD COLUMN voucher_required INTEGER NOT NULL DEFAULT 0;
ALTER TABLE execution_orders ADD COLUMN current_step TEXT;
ALTER TABLE execution_orders ADD COLUMN settle_amount INTEGER;
ALTER TABLE execution_orders ADD COLUMN settle_note TEXT;
ALTER TABLE execution_orders ADD COLUMN settled_on TEXT;

CREATE TABLE IF NOT EXISTS execution_steps (
  order_id INTEGER NOT NULL,
  step TEXT NOT NULL,
  planned_date TEXT,
  done_on TEXT,
  merged_into TEXT,
  done_batch TEXT,
  updated_by INTEGER,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (order_id, step),
  FOREIGN KEY (order_id) REFERENCES execution_orders(id)
);
CREATE INDEX IF NOT EXISTS execution_steps_planned_date ON execution_steps(planned_date);

-- 已有执行单：未完成的从派单开始；已完成的视为全部完成
UPDATE execution_orders SET current_step = CASE WHEN status = 'completed' THEN 'done' ELSE 'dispatch' END WHERE current_step IS NULL;
