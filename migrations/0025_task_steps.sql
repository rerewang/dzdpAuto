-- 任务步骤：每步包含标题、正文和可选图片地址，供后台维护并展示给达人
ALTER TABLE tasks ADD COLUMN task_steps TEXT NOT NULL DEFAULT '[]';
