ALTER TABLE conversations ADD COLUMN last_event_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE deliveries ADD COLUMN first_attempt_at INTEGER;
UPDATE deliveries SET first_attempt_at=approved_at WHERE status<>'pending' OR error IS NOT NULL;
ALTER TABLE sync_status ADD COLUMN source_version INTEGER;

CREATE VIEW task_eligible_staff AS
SELECT DISTINCT t.id AS task_id, s.staff_id
FROM tasks t
JOIN shifts s ON s.day=t.day AND s.start<=t.time AND t.time<s.end
JOIN staff a ON a.id=s.staff_id AND a.active=1
WHERE EXISTS (SELECT 1 FROM json_each(s.qualifications) q WHERE q.value=t.qualification);
