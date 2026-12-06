CREATE TABLE staff (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','manager','staff')),
  salt TEXT NOT NULL, password TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE sessions (token TEXT PRIMARY KEY, staff_id TEXT NOT NULL REFERENCES staff(id), expires INTEGER NOT NULL);
CREATE TABLE login_attempts (bucket TEXT, period INTEGER, count INTEGER NOT NULL, PRIMARY KEY(bucket,period));
CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK(id=1), rules TEXT NOT NULL, sheet_url TEXT);
INSERT INTO settings VALUES (1, '{"slots":[{"time":"09:00","qualification":"basic"},{"time":"18:00","qualification":"basic"}]}', NULL);
CREATE TABLE rooms (id TEXT PRIMARY KEY, species TEXT NOT NULL);
INSERT INTO rooms VALUES ('C01','貓'),('C02','貓'),('D01','狗'),('D02','狗');
CREATE TABLE line_events (id TEXT PRIMARY KEY, received_at INTEGER NOT NULL, reply TEXT NOT NULL, replied INTEGER NOT NULL DEFAULT 0);
CREATE TABLE conversations (line_id TEXT PRIMARY KEY, details TEXT NOT NULL, version INTEGER NOT NULL);
CREATE TABLE bookings (
  id TEXT PRIMARY KEY, line_id TEXT NOT NULL, pet TEXT NOT NULL, species TEXT NOT NULL, owner_name TEXT NOT NULL,
  checkin TEXT NOT NULL, checkout TEXT NOT NULL, room_id TEXT REFERENCES rooms(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','checked_out')),
  lead_id TEXT REFERENCES staff(id), lead_reason TEXT, lead_locked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE room_nights (
  room_id TEXT NOT NULL REFERENCES rooms(id), day TEXT NOT NULL, booking_id TEXT NOT NULL REFERENCES bookings(id),
  PRIMARY KEY(room_id, day)
);
CREATE TABLE shifts (
  month TEXT NOT NULL, staff_id TEXT NOT NULL REFERENCES staff(id), day TEXT NOT NULL,
  start TEXT NOT NULL, end TEXT NOT NULL, qualifications TEXT NOT NULL, PRIMARY KEY(staff_id,day,start)
);
CREATE TABLE sync_status (month TEXT PRIMARY KEY, imported_at INTEGER, error TEXT);
CREATE TABLE tasks (
  id TEXT PRIMARY KEY, booking_id TEXT NOT NULL REFERENCES bookings(id), day TEXT NOT NULL, time TEXT NOT NULL,
  qualification TEXT NOT NULL, assigned_to TEXT REFERENCES staff(id), reason TEXT, locked INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','done')), UNIQUE(booking_id,day,time)
);
CREATE TABLE records (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id), staff_id TEXT NOT NULL REFERENCES staff(id),
  facts TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE photos (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), staff_id TEXT NOT NULL REFERENCES staff(id), mime TEXT NOT NULL
);
CREATE TABLE drafts (
  id TEXT PRIMARY KEY, booking_id TEXT NOT NULL REFERENCES bookings(id), kind TEXT NOT NULL CHECK(kind IN ('daily','confirmation','checkout')),
  day TEXT NOT NULL, message TEXT NOT NULL, photos TEXT NOT NULL, created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK(status IN ('submitted','approved','sent')),
  UNIQUE(booking_id,kind,day)
);
CREATE TABLE deliveries (
  draft_id TEXT PRIMARY KEY REFERENCES drafts(id), retry_key TEXT NOT NULL UNIQUE, approved_at INTEGER NOT NULL,
  approved_by TEXT NOT NULL REFERENCES staff(id), status TEXT NOT NULL DEFAULT 'pending'
  CHECK(status IN ('pending','sent','uncertain')), error TEXT, payload TEXT NOT NULL
);
CREATE TABLE audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, action TEXT NOT NULL, subject TEXT NOT NULL,
  at INTEGER NOT NULL, result TEXT NOT NULL
);
CREATE INDEX tasks_day ON tasks(day,status);
CREATE INDEX shifts_day ON shifts(day);
CREATE INDEX bookings_status ON bookings(status);
CREATE INDEX photos_task ON photos(task_id);
CREATE TABLE mock_outbox (key TEXT PRIMARY KEY, target TEXT NOT NULL, messages TEXT NOT NULL);
CREATE TABLE write_guard (ok INTEGER NOT NULL CHECK(ok=1));
CREATE TABLE scheduling_revision (id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL);
INSERT INTO scheduling_revision VALUES (1,0);
