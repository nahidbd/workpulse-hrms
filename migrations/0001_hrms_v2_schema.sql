-- WorkPulse HR Portal (HRMS v2.0) — Cloudflare D1 Schema
-- Aligns with SRS Section 6 (all 16 core entities + settings/sessions/emails)

PRAGMA foreign_keys = OFF;

DROP TABLE IF EXISTS payroll_records;
DROP TABLE IF EXISTS attendance_records;
DROP TABLE IF EXISTS leave_balances;
DROP TABLE IF EXISTS audit_logs;
DROP TABLE IF EXISTS backups;
DROP TABLE IF EXISTS email_logs;
DROP TABLE IF EXISTS notifications;
DROP TABLE IF EXISTS notices;
DROP TABLE IF EXISTS leave_year_closings;
DROP TABLE IF EXISTS leave_balance_adjustments;
DROP TABLE IF EXISTS late_deductions;
DROP TABLE IF EXISTS replacement_credits;
DROP TABLE IF EXISTS special_schedules;
DROP TABLE IF EXISTS holidays;
DROP TABLE IF EXISTS station_leaves;
DROP TABLE IF EXISTS half_day_leaves;
DROP TABLE IF EXISTS leave_requests;
DROP TABLE IF EXISTS leave_types;
DROP TABLE IF EXISTS attendance_corrections;
DROP TABLE IF EXISTS daily_attendance;
DROP TABLE IF EXISTS attendance_events;
DROP TABLE IF EXISTS devices;
DROP TABLE IF EXISTS sessions;
DROP TABLE IF EXISTS users;
DROP TABLE IF EXISTS employees;
DROP TABLE IF EXISTS shifts;
DROP TABLE IF EXISTS departments;
DROP TABLE IF EXISTS organisations;
DROP TABLE IF EXISTS system_settings;

PRAGMA foreign_keys = ON;

CREATE TABLE system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE organisations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE,
  weekends TEXT NOT NULL DEFAULT '5,6',
  shift_start TEXT NOT NULL DEFAULT '09:00',
  shift_end TEXT NOT NULL DEFAULT '18:00',
  grace_minutes INTEGER NOT NULL DEFAULT 15,
  timezone TEXT NOT NULL DEFAULT 'Asia/Dhaka',
  cl_quota REAL NOT NULL DEFAULT 10,
  sl_quota REAL NOT NULL DEFAULT 14,
  rl_expiry_days INTEGER NOT NULL DEFAULT 90,
  late_threshold_days INTEGER NOT NULL DEFAULT 3,
  late_deduction_days REAL NOT NULL DEFAULT 1,
  late_deduction_leave_code TEXT NOT NULL DEFAULT 'CL',
  cl_carry_forward_max REAL NOT NULL DEFAULT 0,
  sl_carry_forward_max REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE departments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organisation_id INTEGER NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  head_name TEXT DEFAULT '',
  description TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(organisation_id, code),
  FOREIGN KEY (organisation_id) REFERENCES organisations(id) ON DELETE CASCADE
);

CREATE TABLE shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organisation_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  start_time TEXT NOT NULL DEFAULT '09:00',
  end_time TEXT NOT NULL DEFAULT '18:00',
  grace_minutes INTEGER NOT NULL DEFAULT 15,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (organisation_id) REFERENCES organisations(id) ON DELETE CASCADE
);

CREATE TABLE employees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_code TEXT NOT NULL UNIQUE,
  device_user_id TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT DEFAULT '',
  blood_group TEXT DEFAULT '',
  organisation_id INTEGER NOT NULL,
  department_id INTEGER NOT NULL,
  designation TEXT NOT NULL DEFAULT 'Consultant',
  location TEXT NOT NULL DEFAULT 'Dhaka, Level 4',
  shift_id INTEGER DEFAULT NULL,
  supervisor_id INTEGER DEFAULT NULL,
  join_date TEXT NOT NULL,
  leaving_date TEXT DEFAULT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (organisation_id) REFERENCES organisations(id) ON DELETE RESTRICT,
  FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE RESTRICT,
  FOREIGN KEY (shift_id) REFERENCES shifts(id) ON DELETE SET NULL,
  FOREIGN KEY (supervisor_id) REFERENCES employees(id) ON DELETE SET NULL
);

CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  organisation_id INTEGER NOT NULL,
  employee_id INTEGER DEFAULT NULL,
  totp_secret_enc TEXT DEFAULT NULL,
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  last_login_at TEXT DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (organisation_id) REFERENCES organisations(id) ON DELETE RESTRICT,
  FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL
);

CREATE TABLE sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  csrf_token TEXT NOT NULL,
  ip_address TEXT DEFAULT '',
  user_agent TEXT DEFAULT '',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  serial_number TEXT NOT NULL UNIQUE,
  ip_address TEXT DEFAULT '',
  port INTEGER DEFAULT 4370,
  comm_key INTEGER DEFAULT 0,
  organisation_id INTEGER DEFAULT NULL,
  direction TEXT NOT NULL DEFAULT 'both',
  connection_type TEXT NOT NULL DEFAULT 'adms',
  location TEXT DEFAULT '',
  last_contact_at TEXT DEFAULT NULL,
  last_ip TEXT DEFAULT '',
  is_known INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'online',
  pending_command TEXT DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (organisation_id) REFERENCES organisations(id) ON DELETE SET NULL
);

CREATE TABLE attendance_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER DEFAULT NULL,
  device_sn TEXT DEFAULT '',
  device_user_id TEXT NOT NULL,
  employee_id INTEGER DEFAULT NULL,
  punch_time TEXT NOT NULL,
  punch_date TEXT NOT NULL,
  punch_hhmmss TEXT NOT NULL,
  in_out_state TEXT DEFAULT '0',
  verify_mode TEXT DEFAULT '1',
  source TEXT NOT NULL DEFAULT 'push',
  reference_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE SET NULL,
  FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL
);

CREATE TABLE daily_attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL,
  attendance_date TEXT NOT NULL,
  raw_first_in TEXT DEFAULT NULL,
  raw_last_out TEXT DEFAULT NULL,
  effective_in TEXT DEFAULT NULL,
  effective_out TEXT DEFAULT NULL,
  shift_start TEXT DEFAULT '09:00',
  shift_end TEXT DEFAULT '18:00',
  shift_midpoint TEXT DEFAULT '13:30',
  status_code TEXT NOT NULL DEFAULT 'A',
  late_minutes INTEGER NOT NULL DEFAULT 0,
  early_leave_minutes INTEGER NOT NULL DEFAULT 0,
  worked_minutes INTEGER NOT NULL DEFAULT 0,
  od_credit_minutes INTEGER NOT NULL DEFAULT 0,
  is_late INTEGER NOT NULL DEFAULT 0,
  is_early_leave INTEGER NOT NULL DEFAULT 0,
  is_holiday_work INTEGER NOT NULL DEFAULT 0,
  half_day_state TEXT DEFAULT NULL,
  correction_id INTEGER DEFAULT NULL,
  leave_request_id INTEGER DEFAULT NULL,
  station_leave_id INTEGER DEFAULT NULL,
  notes TEXT DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(employee_id, attendance_date),
  FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
);

CREATE TABLE attendance_corrections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL,
  attendance_date TEXT NOT NULL,
  correction_type TEXT NOT NULL,
  requested_in TEXT DEFAULT NULL,
  requested_out TEXT DEFAULT NULL,
  od_minutes INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  reviewed_by TEXT DEFAULT NULL,
  review_remarks TEXT DEFAULT '',
  reviewed_at TEXT DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
);

CREATE TABLE leave_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE,
  annual_quota REAL NOT NULL DEFAULT 0,
  is_paid INTEGER NOT NULL DEFAULT 1,
  is_unlimited INTEGER NOT NULL DEFAULT 0,
  carry_forward_max REAL NOT NULL DEFAULT 0,
  color TEXT NOT NULL DEFAULT '#2563eb',
  auto_deduct_priority INTEGER NOT NULL DEFAULT 99,
  description TEXT DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE leave_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL,
  leave_type_id INTEGER NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  is_half_day INTEGER NOT NULL DEFAULT 0,
  half_day_session TEXT DEFAULT NULL,
  session_start TEXT DEFAULT NULL,
  session_end TEXT DEFAULT NULL,
  total_days REAL NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  document_path TEXT DEFAULT NULL,
  document_name TEXT DEFAULT NULL,
  document_data_b64 TEXT DEFAULT NULL,
  source TEXT NOT NULL DEFAULT 'application',
  status TEXT NOT NULL DEFAULT 'pending',
  applied_by TEXT NOT NULL DEFAULT 'Employee',
  recommended_by TEXT DEFAULT NULL,
  recommendation_remarks TEXT DEFAULT '',
  recommended_at TEXT DEFAULT NULL,
  reviewed_by TEXT DEFAULT NULL,
  review_remarks TEXT DEFAULT '',
  reviewed_at TEXT DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE,
  FOREIGN KEY (leave_type_id) REFERENCES leave_types(id) ON DELETE RESTRICT
);

CREATE TABLE half_day_leaves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL,
  attendance_date TEXT NOT NULL,
  trigger_punch_time TEXT DEFAULT NULL,
  deduction_days REAL NOT NULL DEFAULT 0.5,
  status TEXT NOT NULL DEFAULT 'deducted',
  covered_by_leave_id INTEGER DEFAULT NULL,
  correction_id INTEGER DEFAULT NULL,
  notes TEXT DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(employee_id, attendance_date),
  FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
);

CREATE TABLE station_leaves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  destination TEXT NOT NULL DEFAULT '',
  purpose TEXT NOT NULL DEFAULT '',
  is_night_stay INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  reviewed_by TEXT DEFAULT NULL,
  review_remarks TEXT DEFAULT '',
  reviewed_at TEXT DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
);

CREATE TABLE holidays (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organisation_id INTEGER DEFAULT NULL,
  holiday_date TEXT NOT NULL,
  name TEXT NOT NULL,
  holiday_type TEXT NOT NULL DEFAULT 'general',
  is_fixed INTEGER NOT NULL DEFAULT 1,
  year INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE special_schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organisation_id INTEGER DEFAULT NULL,
  name TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  grace_minutes INTEGER NOT NULL DEFAULT 15,
  half_day_after TEXT NOT NULL DEFAULT '12:15',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE replacement_credits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL,
  worked_date TEXT NOT NULL,
  credit_days REAL NOT NULL DEFAULT 1.0,
  used_days REAL NOT NULL DEFAULT 0,
  expires_on TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  is_night_stay INTEGER NOT NULL DEFAULT 0,
  notes TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(employee_id, worked_date),
  FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
);

CREATE TABLE late_deductions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL,
  year_month TEXT NOT NULL,
  late_days INTEGER NOT NULL DEFAULT 0,
  threshold INTEGER NOT NULL DEFAULT 3,
  deduction_days REAL NOT NULL DEFAULT 0,
  leave_type_code TEXT NOT NULL DEFAULT 'CL',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(employee_id, year_month),
  FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
);

CREATE TABLE leave_balance_adjustments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL,
  leave_type_id INTEGER NOT NULL,
  year INTEGER NOT NULL,
  adjustment_days REAL NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  adjusted_by TEXT NOT NULL DEFAULT 'Super Admin',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE,
  FOREIGN KEY (leave_type_id) REFERENCES leave_types(id) ON DELETE CASCADE
);

CREATE TABLE leave_year_closings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  year INTEGER NOT NULL,
  organisation_id INTEGER DEFAULT NULL,
  closed_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_by TEXT NOT NULL,
  summary_json TEXT NOT NULL
);

CREATE TABLE notices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal',
  organisation_id INTEGER DEFAULT NULL,
  posted_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  link_view TEXT DEFAULT 'dashboard',
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE email_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'logged',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id INTEGER DEFAULT NULL,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL DEFAULT 'system',
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT DEFAULT '',
  details TEXT DEFAULT '',
  ip_address TEXT DEFAULT '127.0.0.1',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE backups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  checksum_sha256 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'success',
  verified_at TEXT DEFAULT NULL,
  created_by TEXT NOT NULL DEFAULT 'Scheduler',
  payload_enc TEXT DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_emp_org_dept ON employees(organisation_id, department_id);
CREATE INDEX idx_emp_supervisor ON employees(supervisor_id);
CREATE INDEX idx_events_emp_date ON attendance_events(employee_id, punch_date);
CREATE INDEX idx_daily_emp_date ON daily_attendance(employee_id, attendance_date);
CREATE INDEX idx_leave_req_emp ON leave_requests(employee_id, status);
CREATE INDEX idx_half_day_emp ON half_day_leaves(employee_id, attendance_date);
CREATE INDEX idx_corr_emp ON attendance_corrections(employee_id, attendance_date);
CREATE INDEX idx_notif_user ON notifications(user_id, is_read);
