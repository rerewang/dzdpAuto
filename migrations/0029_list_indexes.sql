-- 报名匹配、达人清单和报名总表会按账号、达人反查执行单与报名
CREATE INDEX IF NOT EXISTS execution_orders_platform_account_id ON execution_orders(platform_account_id);
CREATE INDEX IF NOT EXISTS task_registrations_member_id ON task_registrations(member_id);
CREATE INDEX IF NOT EXISTS registration_accounts_platform_account_id ON registration_accounts(platform_account_id);
