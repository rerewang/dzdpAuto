-- 执行步骤改成一篇正文。旧的 task_steps / steps 仍可读，读的时候编成正文。
ALTER TABLE tasks ADD COLUMN brief_body TEXT;
ALTER TABLE brief_templates ADD COLUMN body TEXT;
