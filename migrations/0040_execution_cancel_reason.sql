-- 执行单取消原因：flaked 达人鸽了，operator 我们取消。旧的已取消保持 NULL。
ALTER TABLE execution_orders ADD COLUMN cancel_reason TEXT;
