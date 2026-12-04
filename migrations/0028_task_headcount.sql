-- 任务名额：这个任务要几个账号。空表示还没设。已入选按未取消的执行单计算，不在这里冗余。
ALTER TABLE tasks ADD COLUMN headcount INTEGER;
