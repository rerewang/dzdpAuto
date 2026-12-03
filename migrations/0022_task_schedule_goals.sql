CREATE TABLE IF NOT EXISTS task_schedule_goals (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  cadence TEXT NOT NULL CHECK (cadence IN ('daily', 'weekly')),
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 1000),
  step TEXT NOT NULL CHECK (step IN ('review', 'visit')),
  start_on TEXT NOT NULL,
  end_on TEXT,
  include_weekends INTEGER NOT NULL CHECK (include_weekends IN (0, 1))
);
