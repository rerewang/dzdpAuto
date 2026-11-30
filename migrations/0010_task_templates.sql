-- 任务模板：线上/线下类型、勾选的要求项、补充要求、线下地址与时间、自由填写
-- 旧任务 task_type 为空，继续按 content 原样展示
ALTER TABLE tasks ADD COLUMN task_type TEXT;
ALTER TABLE tasks ADD COLUMN requirement_ids TEXT;
ALTER TABLE tasks ADD COLUMN extra_requirements TEXT;
ALTER TABLE tasks ADD COLUMN visit_address TEXT;
ALTER TABLE tasks ADD COLUMN visit_time TEXT;
ALTER TABLE tasks ADD COLUMN free_text TEXT;
