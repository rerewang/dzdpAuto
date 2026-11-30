-- 多管理员与运营数据隔离：区分 super_admin / operator，任务与微信群归属到具体管理员
ALTER TABLE admins ADD COLUMN role TEXT NOT NULL DEFAULT 'operator';
ALTER TABLE admins ADD COLUMN display_name TEXT;

-- 升级前已存在的管理员统一设为超级管理员
UPDATE admins SET role = 'super_admin';

ALTER TABLE tasks ADD COLUMN owner_admin_id INTEGER REFERENCES admins(id);
ALTER TABLE groups ADD COLUMN owner_admin_id INTEGER REFERENCES admins(id);

-- 历史任务与群默认归属到第一位超级管理员
UPDATE tasks SET owner_admin_id = (SELECT id FROM admins WHERE role = 'super_admin' ORDER BY id LIMIT 1) WHERE owner_admin_id IS NULL;
UPDATE groups SET owner_admin_id = (SELECT id FROM admins WHERE role = 'super_admin' ORDER BY id LIMIT 1) WHERE owner_admin_id IS NULL;

CREATE INDEX IF NOT EXISTS tasks_owner_admin_id ON tasks(owner_admin_id);
CREATE INDEX IF NOT EXISTS groups_owner_admin_id ON groups(owner_admin_id);
