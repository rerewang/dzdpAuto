-- 按天/按周的发评、到店排期目标已不用。名额改由 tasks.headcount 和 quota_cadence 管理。
DROP TABLE IF EXISTS task_schedule_goals;
