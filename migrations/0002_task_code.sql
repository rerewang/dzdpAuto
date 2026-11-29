ALTER TABLE tasks ADD COLUMN task_code TEXT;
UPDATE tasks SET task_code = CASE id
  WHEN 1 THEN 'A7K9Q2'
  WHEN 2 THEN 'M3P8X1'
  ELSE 'A' || printf('%05d', id)
END WHERE task_code IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS tasks_task_code_unique ON tasks(task_code);
CREATE UNIQUE INDEX IF NOT EXISTS members_wechat_id_unique ON members(wechat_id);
