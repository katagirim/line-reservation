CREATE TABLE staff (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  google_calendar_id TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE menus (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL,
  price INTEGER,
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- weekday: 0=日 ... 6=土。open/close は0時からの分
CREATE TABLE business_hours (
  weekday INTEGER PRIMARY KEY,
  open_minute INTEGER NOT NULL,
  close_minute INTEGER NOT NULL,
  is_closed INTEGER NOT NULL DEFAULT 0
);

-- 臨時休業・スタッフ不在。staff_id が NULL なら店舗全体
CREATE TABLE closures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id INTEGER REFERENCES staff(id),
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  note TEXT
);
CREATE INDEX idx_closures_range ON closures(start_at, end_at);

CREATE TABLE customers (
  line_user_id TEXT PRIMARY KEY,
  name TEXT,
  created_at INTEGER NOT NULL
);

-- 時刻はすべてUNIX秒(UTC)
CREATE TABLE reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  line_user_id TEXT,
  customer_name TEXT NOT NULL,
  staff_id INTEGER NOT NULL REFERENCES staff(id),
  menu_id INTEGER NOT NULL REFERENCES menus(id),
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed',
  note TEXT,
  google_event_id TEXT,
  reminder_at INTEGER,
  reminded_at INTEGER,
  created_at INTEGER NOT NULL,
  cancelled_at INTEGER
);
CREATE INDEX idx_res_staff_start ON reservations(staff_id, start_at);
CREATE INDEX idx_res_user ON reservations(line_user_id, start_at);
CREATE INDEX idx_res_reminder ON reservations(reminder_at);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT INTO business_hours (weekday, open_minute, close_minute, is_closed) VALUES
  (0, 600, 1140, 0), (1, 600, 1140, 0), (2, 600, 1140, 0), (3, 600, 1140, 0),
  (4, 600, 1140, 0), (5, 600, 1140, 0), (6, 600, 1140, 0);

INSERT INTO settings (key, value) VALUES
  ('slot_minutes', '30'),
  ('lead_minutes', '60'),
  ('max_days_ahead', '60'),
  ('cancel_deadline_hours', '3'),
  ('reminder_hour', '18'),
  ('max_active_per_user', '3');
