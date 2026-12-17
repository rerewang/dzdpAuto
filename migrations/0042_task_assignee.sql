-- 任务执行人：归属不变，待办交给协助来做。按店指派是一次改掉这家店里归属人的全部任务。
ALTER TABLE tasks ADD COLUMN assignee_admin_id INTEGER;
CREATE INDEX IF NOT EXISTS tasks_assignee_admin_id ON tasks(assignee_admin_id);

-- 一个运营只协助一个人。principal 是把活交出去的管理员。
CREATE TABLE IF NOT EXISTS admin_assistants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  principal_admin_id INTEGER NOT NULL REFERENCES admins(id),
  assistant_admin_id INTEGER NOT NULL UNIQUE REFERENCES admins(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS admin_assistants_principal ON admin_assistants(principal_admin_id);

-- 便签仍属于写下的人。执行人能勾完，不能改正文。
ALTER TABLE operator_notes ADD COLUMN assignee_admin_id INTEGER;
CREATE INDEX IF NOT EXISTS operator_notes_assignee_due ON operator_notes(assignee_admin_id, due_on);
