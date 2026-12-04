-- 名额周期：每天、每周或每月。数量仍在 tasks.headcount。
-- 按天开放今天起 7 天，按周、按月开放这一期和下一期，按北京时间现算。
ALTER TABLE tasks ADD COLUMN quota_cadence TEXT;
