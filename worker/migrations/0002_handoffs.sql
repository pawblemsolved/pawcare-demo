CREATE TABLE handoffs (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id),
  author TEXT NOT NULL REFERENCES staff(id),
  note TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
