const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.LMS_DATA_DIR || path.join(__dirname, '..', 'data');
const DB_PATH = process.env.LMS_DB_PATH || path.join(DATA_DIR, 'hrms_portal.db');

let dbInstance = null;

function hashPasswordSync(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

function getDb() {
  if (dbInstance) return dbInstance;

  if (DB_PATH !== ':memory:') {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  }

  dbInstance = new DatabaseSync(DB_PATH);
  dbInstance.exec('PRAGMA foreign_keys = ON;');
  dbInstance.exec('PRAGMA journal_mode = WAL;');

  initSchema(dbInstance);
  seedIfEmpty(dbInstance);

  return dbInstance;
}

function closeDb() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS organisations (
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

    CREATE TABLE IF NOT EXISTS departments (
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

    CREATE TABLE IF NOT EXISTS shifts (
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

    CREATE TABLE IF NOT EXISTS employees (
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
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (organisation_id) REFERENCES organisations(id) ON DELETE RESTRICT,
      FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE RESTRICT,
      FOREIGN KEY (shift_id) REFERENCES shifts(id) ON DELETE SET NULL,
      FOREIGN KEY (supervisor_id) REFERENCES employees(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN (
        'admin', 'hr_head', 'hr_employee', 'supervisor',
        'employee', 'receptionist', 'leave_notifier', 'viewer'
      )),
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

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      csrf_token TEXT NOT NULL,
      ip_address TEXT DEFAULT '',
      user_agent TEXT DEFAULT '',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      serial_number TEXT NOT NULL UNIQUE,
      ip_address TEXT DEFAULT '',
      port INTEGER DEFAULT 4370,
      comm_key INTEGER DEFAULT 0,
      organisation_id INTEGER DEFAULT NULL,
      direction TEXT NOT NULL DEFAULT 'both' CHECK (direction IN ('in', 'out', 'both')),
      connection_type TEXT NOT NULL DEFAULT 'adms' CHECK (connection_type IN ('adms', 'udp', 'both')),
      location TEXT DEFAULT '',
      last_contact_at TEXT DEFAULT NULL,
      last_ip TEXT DEFAULT '',
      is_known INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'online',
      pending_command TEXT DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (organisation_id) REFERENCES organisations(id) ON DELETE SET NULL
    );

    -- Raw immutable biometric punches (ATT-10)
    CREATE TABLE IF NOT EXISTS attendance_events (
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
      source TEXT NOT NULL DEFAULT 'push' CHECK (source IN ('push', 'pull', 'import')),
      reference_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE SET NULL,
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL
    );

    -- Rebuilt daily attendance records (Section 6, REL-04)
    CREATE TABLE IF NOT EXISTS daily_attendance (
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

    CREATE TABLE IF NOT EXISTS attendance_corrections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      attendance_date TEXT NOT NULL,
      correction_type TEXT NOT NULL CHECK (correction_type IN ('official_duty_late', 'wrong_missing_punch')),
      requested_in TEXT DEFAULT NULL,
      requested_out TEXT DEFAULT NULL,
      od_minutes INTEGER NOT NULL DEFAULT 0,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
      reviewed_by TEXT DEFAULT NULL,
      review_remarks TEXT DEFAULT '',
      reviewed_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS leave_types (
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

    CREATE TABLE IF NOT EXISTS leave_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      leave_type_id INTEGER NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      is_half_day INTEGER NOT NULL DEFAULT 0,
      half_day_session TEXT DEFAULT NULL CHECK (half_day_session IN ('first_half', 'second_half') OR half_day_session IS NULL),
      session_start TEXT DEFAULT NULL,
      session_end TEXT DEFAULT NULL,
      total_days REAL NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      document_path TEXT DEFAULT NULL,
      document_name TEXT DEFAULT NULL,
      source TEXT NOT NULL DEFAULT 'application' CHECK (source IN ('application', 'manual')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'recommended', 'approved', 'rejected', 'cancelled')),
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

    -- Automatic half-day leave tracker (HD-01, BR-05, BR-07, BR-15)
    CREATE TABLE IF NOT EXISTS half_day_leaves (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      attendance_date TEXT NOT NULL,
      trigger_punch_time TEXT DEFAULT NULL,
      deduction_days REAL NOT NULL DEFAULT 0.5,
      status TEXT NOT NULL DEFAULT 'deducted' CHECK (status IN ('deducted', 'correction_pending', 'restored', 'cancelled', 'covered')),
      covered_by_leave_id INTEGER DEFAULT NULL,
      correction_id INTEGER DEFAULT NULL,
      notes TEXT DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(employee_id, attendance_date),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE,
      FOREIGN KEY (covered_by_leave_id) REFERENCES leave_requests(id) ON DELETE SET NULL,
      FOREIGN KEY (correction_id) REFERENCES attendance_corrections(id) ON DELETE SET NULL
    );

    -- Station Leave / Official Duty (STL-01, BR-13)
    CREATE TABLE IF NOT EXISTS station_leaves (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      destination TEXT NOT NULL DEFAULT '',
      purpose TEXT NOT NULL DEFAULT '',
      is_night_stay INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
      reviewed_by TEXT DEFAULT NULL,
      review_remarks TEXT DEFAULT '',
      reviewed_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS holidays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organisation_id INTEGER DEFAULT NULL,
      holiday_date TEXT NOT NULL,
      name TEXT NOT NULL,
      holiday_type TEXT NOT NULL DEFAULT 'general' CHECK (holiday_type IN ('general', 'executive', 'optional')),
      is_fixed INTEGER NOT NULL DEFAULT 1,
      year INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (organisation_id) REFERENCES organisations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS special_schedules (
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
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (organisation_id) REFERENCES organisations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS replacement_credits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      worked_date TEXT NOT NULL,
      credit_days REAL NOT NULL DEFAULT 1.0,
      used_days REAL NOT NULL DEFAULT 0,
      expires_on TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'used', 'expired')),
      is_night_stay INTEGER NOT NULL DEFAULT 0,
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(employee_id, worked_date),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS late_deductions (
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

    CREATE TABLE IF NOT EXISTS leave_balance_adjustments (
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

    CREATE TABLE IF NOT EXISTS leave_year_closings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      year INTEGER NOT NULL,
      organisation_id INTEGER DEFAULT NULL,
      closed_at TEXT NOT NULL DEFAULT (datetime('now')),
      closed_by TEXT NOT NULL,
      summary_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'important', 'urgent')),
      organisation_id INTEGER DEFAULT NULL,
      posted_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      link_view TEXT DEFAULT 'dashboard',
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS email_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      to_email TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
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

    CREATE TABLE IF NOT EXISTS backups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      checksum_sha256 TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'success',
      verified_at TEXT DEFAULT NULL,
      created_by TEXT NOT NULL DEFAULT 'Scheduler',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_emp_org_dept ON employees(organisation_id, department_id);
    CREATE INDEX IF NOT EXISTS idx_emp_supervisor ON employees(supervisor_id);
    CREATE INDEX IF NOT EXISTS idx_events_emp_date ON attendance_events(employee_id, punch_date);
    CREATE INDEX IF NOT EXISTS idx_daily_emp_date ON daily_attendance(employee_id, attendance_date);
    CREATE INDEX IF NOT EXISTS idx_leave_req_emp ON leave_requests(employee_id, status);
    CREATE INDEX IF NOT EXISTS idx_half_day_emp ON half_day_leaves(employee_id, attendance_date);
    CREATE INDEX IF NOT EXISTS idx_corr_emp ON attendance_corrections(employee_id, attendance_date);
    CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, is_read);
  `);

  const defaultSettings = [
    ['HR_DATA_FROM', process.env.HR_DATA_FROM || '2026-11-01'],
    ['HR_HALF_DAY_AFTER', process.env.HR_HALF_DAY_AFTER || '13:00'],
    ['portal_title', 'HR Portal — Consultants Limited'],
    ['daily_email_time', '09:30'],
    ['backup_retention_days', '30'],
    ['smtp_sender', 'hrms@egenconsultants.com']
  ];
  const insSet = db.prepare('INSERT OR IGNORE INTO system_settings (key, value) VALUES (?, ?)');
  for (const [k, v] of defaultSettings) {
    insSet.run(k, v);
  }
}

function seedIfEmpty(db) {
  const orgCount = db.prepare('SELECT COUNT(*) AS cnt FROM organisations').get().cnt;
  if (orgCount > 0) return;

  // 1. Seed Two Organisations (SRS 1.2 & 2.2)
  const insOrg = db.prepare(`
    INSERT INTO organisations (
      code, name, weekends, shift_start, shift_end, grace_minutes, timezone,
      cl_quota, sl_quota, rl_expiry_days, late_threshold_days, late_deduction_days, cl_carry_forward_max
    ) VALUES (?, ?, ?, ?, ?, ?, 'Asia/Dhaka', ?, ?, ?, ?, ?, ?)
  `);
  const org1 = Number(insOrg.run('EGEN', 'Consultants Limited', '5,6', '09:00', '18:00', 15, 10, 14, 90, 3, 1, 2).lastInsertRowid);
  const org2 = Number(insOrg.run('IPAG', 'IPAG Advisory', '5,6', '09:00', '18:00', 15, 10, 14, 90, 3, 1, 2).lastInsertRowid);

  // 2. Seed Shifts
  const insShift = db.prepare(`
    INSERT INTO shifts (organisation_id, name, start_time, end_time, grace_minutes, is_default)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const shift1 = Number(insShift.run(org1, 'Regular Dhaka Shift (9:00 AM – 6:00 PM)', '09:00', '18:00', 15, 1).lastInsertRowid);
  const shift2 = Number(insShift.run(org2, 'Advisory Standard Shift (9:00 AM – 6:00 PM)', '09:00', '18:00', 15, 1).lastInsertRowid);

  // 3. Seed Departments across both organisations
  const insDept = db.prepare(`
    INSERT INTO departments (organisation_id, code, name, head_name, description)
    VALUES (?, ?, ?, ?, ?)
  `);
  const deptIds = {
    ENG: Number(insDept.run(org1, 'ENG', 'Engineering & IT', 'Tariqul Islam', 'Systems architecture, HRMS & consulting delivery').lastInsertRowid),
    HR: Number(insDept.run(org1, 'HR', 'Human Resources & Admin', 'Nadia Rahman', 'People ops, biometric attendance & compliance').lastInsertRowid),
    FIN: Number(insDept.run(org1, 'FIN', 'Finance & Accounts', 'Kamrul Hasan', 'Corporate finance, audit and grants').lastInsertRowid),
    ADV: Number(insDept.run(org2, 'ADV', 'Policy & Advisory', 'Dr. Farhana Kabir', 'Public policy research and international advisory').lastInsertRowid),
    OPS: Number(insDept.run(org2, 'OPS', 'Field Operations', 'Tariqul Islam', 'Regional projects, logistics and client coordination').lastInsertRowid)
  };

  // 4. Seed Employees (IDs 5075134xx per SRS 2.6, with cross-org supervisor per EMP-02)
  const insEmp = db.prepare(`
    INSERT INTO employees (
      employee_code, device_user_id, full_name, email, phone, blood_group,
      organisation_id, department_id, designation, location, shift_id, supervisor_id, join_date, leaving_date, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const empAdmin = Number(insEmp.run('507513401', '507513401', 'Mahmudul Haque', 'admin@egenconsultants.com', '+880-1711-000101', 'O+', org1, deptIds.ENG, 'Head of IT & Super Admin', 'Dhaka, Level 4', shift1, null, '2023-01-15', null, 'active').lastInsertRowid);
  const empHrHead = Number(insEmp.run('507513402', '507513402', 'Nadia Rahman', 'hrhead@egenconsultants.com', '+880-1711-000102', 'A+', org1, deptIds.HR, 'Head of HR', 'Dhaka, Level 4', shift1, empAdmin, '2022-06-01', null, 'active').lastInsertRowid);
  const empHrStaff = Number(insEmp.run('507513403', '507513403', 'Sadia Afrin', 'hr@egenconsultants.com', '+880-1711-000103', 'B+', org1, deptIds.HR, 'HR Executive', 'Dhaka, Level 4', shift1, empHrHead, '2024-02-10', null, 'active').lastInsertRowid);
  const empSup = Number(insEmp.run('507513404', '507513404', 'Tariqul Islam', 'supervisor@egenconsultants.com', '+880-1711-000104', 'AB+', org1, deptIds.ENG, 'Principal Consultant & Team Lead', 'Dhaka, Level 4', shift1, empAdmin, '2022-09-01', null, 'active').lastInsertRowid);
  const emp1 = Number(insEmp.run('507513405', '507513405', 'Arif Mahmud', 'employee@egenconsultants.com', '+880-1711-000105', 'O+', org1, deptIds.ENG, 'Senior Software Consultant', 'Dhaka, Level 4', shift1, empSup, '2024-05-01', null, 'active').lastInsertRowid);
  const emp2 = Number(insEmp.run('507513406', '507513406', 'Tasnim Jahan', 'tasnim@egenconsultants.com', '+880-1711-000106', 'B-', org1, deptIds.ENG, 'Data Analyst', 'Dhaka, Level 4', shift1, empSup, '2025-01-12', null, 'active').lastInsertRowid);
  const emp3 = Number(insEmp.run('507513407', '507513407', 'Kamrul Hasan', 'kamrul@egenconsultants.com', '+880-1711-000107', 'A-', org1, deptIds.FIN, 'Finance Manager', 'Dhaka, Level 4', shift1, empAdmin, '2023-04-01', null, 'active').lastInsertRowid);
  const emp4 = Number(insEmp.run('507513408', '507513408', 'Dr. Farhana Kabir', 'farhana@ipagadvisory.com', '+880-1711-000108', 'O-', org2, deptIds.ADV, 'Senior Policy Advisor', 'IPAG Office, Gulshan', shift2, empAdmin, '2023-07-01', null, 'active').lastInsertRowid);
  // Cross-org reporting: IPAG employee supervised by Consultants Limited Team Lead (EMP-02)
  const emp5 = Number(insEmp.run('507513409', '507513409', 'Rafiqul Alam', 'rafiq@ipagadvisory.com', '+880-1711-000109', 'A+', org2, deptIds.OPS, 'Field Operations Officer', 'IPAG Office, Gulshan', shift2, empSup, '2024-08-15', null, 'active').lastInsertRowid);
  const emp6 = Number(insEmp.run('507513410', '507513410', 'Mehnaz Chowdhury', 'mehnaz@ipagadvisory.com', '+880-1711-000110', 'B+', org2, deptIds.ADV, 'Research Associate', 'IPAG Office, Gulshan', shift2, emp4, '2025-03-01', null, 'active').lastInsertRowid);
  const empRec = Number(insEmp.run('507513411', '507513411', 'Rupa Akter', 'reception@egenconsultants.com', '+880-1711-000111', 'O+', org1, deptIds.HR, 'Front Desk Officer', 'Dhaka, Level 4', shift1, empHrHead, '2024-01-05', null, 'active').lastInsertRowid);
  // Seed a leaver (EMP-04) who left on 2026-11-25
  Number(insEmp.run('507513412', '507513412', 'Imran Siddiqui', 'imran@egenconsultants.com', '+880-1711-000112', 'AB-', org1, deptIds.FIN, 'Junior Accountant', 'Dhaka, Level 4', shift1, emp3, '2024-03-01', '2026-11-25', 'inactive').lastInsertRowid);

  // 5. Seed Users for all 8 SRS roles (default demo password: Password@123)
  const defaultPwdHash = hashPasswordSync('Password@123');
  const insUser = db.prepare(`
    INSERT INTO users (name, email, password_hash, role, organisation_id, employee_id, is_active)
    VALUES (?, ?, ?, ?, ?, ?, 1)
  `);
  const uAdmin = Number(insUser.run('Mahmudul Haque', 'admin@egenconsultants.com', defaultPwdHash, 'admin', org1, empAdmin).lastInsertRowid);
  insUser.run('Nadia Rahman', 'hrhead@egenconsultants.com', defaultPwdHash, 'hr_head', org1, empHrHead);
  insUser.run('Sadia Afrin', 'hr@egenconsultants.com', defaultPwdHash, 'hr_employee', org1, empHrStaff);
  const uSup = Number(insUser.run('Tariqul Islam', 'supervisor@egenconsultants.com', defaultPwdHash, 'supervisor', org1, empSup).lastInsertRowid);
  const uEmp = Number(insUser.run('Arif Mahmud', 'employee@egenconsultants.com', defaultPwdHash, 'employee', org1, emp1).lastInsertRowid);
  insUser.run('Rupa Akter', 'reception@egenconsultants.com', defaultPwdHash, 'receptionist', org1, empRec);
  insUser.run('Leave Desk Notifier', 'notifier@egenconsultants.com', defaultPwdHash, 'leave_notifier', org1, empHrStaff);
  insUser.run('Executive Viewer', 'viewer@egenconsultants.com', defaultPwdHash, 'viewer', org1, emp4);

  // 6. Seed 4 ZKTeco Terminals (SRS 2.2 & 5.2 & 8.3)
  const insDev = db.prepare(`
    INSERT INTO devices (name, serial_number, ip_address, port, comm_key, organisation_id, direction, connection_type, location, last_contact_at, last_ip, is_known, status)
    VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 1, 'online')
  `);
  const devIn = Number(insDev.run('e.Gen IN', 'BAY5241400921', '192.168.10.201', 4370, null, 'in', 'both', 'Dhaka, Level 4 Main Door', '2026-12-05 09:45:12', '103.48.16.44').lastInsertRowid);
  const devOut = Number(insDev.run('e.Gen Out', 'BAY5241400929', '', 4370, null, 'out', 'adms', 'Dhaka, Level 4 Exit', '2026-12-05 09:42:08', '103.48.16.44').lastInsertRowid);
  const devIpag = Number(insDev.run('IPAG IN', 'BAY5241400955', '192.168.20.105', 4370, org2, 'both', 'both', 'IPAG Office, Gulshan', '2026-12-05 09:38:51', '103.92.201.18').lastInsertRowid);
  insDev.run('CEO Home', 'BAY5241401039', '', 4370, null, 'both', 'adms', 'CEO Residence', '2026-12-04 18:10:00', '103.48.16.90');

  // 7. Seed Leave Types (CL, SL, RL + LWP per SRS 1.3 & 3.5)
  const insType = db.prepare(`
    INSERT INTO leave_types (code, name, annual_quota, is_paid, is_unlimited, carry_forward_max, color, auto_deduct_priority, description)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const ltCL = Number(insType.run('CL', 'Casual Leave', 10, 1, 0, 2, '#2563eb', 1, 'Short-notice personal leave & half-day leave pool (0.5d auto/manual)').lastInsertRowid);
  const ltSL = Number(insType.run('SL', 'Sick Leave', 14, 1, 0, 0, '#ef4444', 2, 'Paid medical recovery leave').lastInsertRowid);
  const ltRL = Number(insType.run('RL', 'Replacement Leave', 0, 1, 0, 0, '#10b981', 3, 'Earned from weekend/holiday work credits (expires per policy)').lastInsertRowid);
  insType.run('LWP', 'Leave Without Pay', 0, 0, 1, 0, '#64748b', 90, 'Unpaid leave shown for unexplained absence');

  // 8. Seed Holidays: Dec 2026 + 2027 Bangladesh Ministry of Public Administration Notice (HOL-01)
  const insHol = db.prepare(`
    INSERT INTO holidays (organisation_id, holiday_date, name, holiday_type, is_fixed, year)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const holidaysList = [
    ['2026-12-16', 'Victory Day', 'general', 1, 2026],
    ['2026-12-25', 'Christmas Day', 'general', 1, 2026],
    ['2027-02-21', 'Shaheed Day & International Mother Language Day', 'general', 1, 2027],
    ['2027-02-04', 'Shab-e-Barat', 'executive', 0, 2027],
    ['2027-03-10', 'Eid-ul-Fitr (1st Day)', 'general', 0, 2027],
    ['2027-03-11', 'Eid-ul-Fitr (2nd Day)', 'executive', 0, 2027],
    ['2027-03-12', 'Eid-ul-Fitr (3rd Day)', 'executive', 0, 2027],
    ['2027-03-26', 'Independence & National Day', 'general', 1, 2027],
    ['2027-04-14', 'Bengali New Year (Pahela Baishakh)', 'executive', 1, 2027],
    ['2027-05-01', 'May Day', 'general', 1, 2027],
    ['2027-05-17', 'Eid-ul-Adha (1st Day)', 'general', 0, 2027],
    ['2027-05-18', 'Eid-ul-Adha (2nd Day)', 'executive', 0, 2027],
    ['2027-05-19', 'Eid-ul-Adha (3rd Day)', 'executive', 0, 2027],
    ['2027-05-20', 'Buddha Purnima', 'general', 0, 2027],
    ['2027-06-16', 'Ashura', 'executive', 0, 2027],
    ['2027-08-15', 'National Mourning Day / Janmashtami', 'general', 0, 2027],
    ['2027-08-26', 'Eid-e-Miladunnabi (S)', 'general', 0, 2027],
    ['2027-10-10', 'Durga Puja (Bijoya Dashami)', 'general', 0, 2027],
    ['2027-12-16', 'Victory Day', 'general', 1, 2027],
    ['2027-12-25', 'Christmas Day', 'general', 1, 2027]
  ];
  for (const [d, name, type, fixed, yr] of holidaysList) {
    insHol.run(null, d, name, type, fixed, yr);
  }

  // 9. Seed Special Schedule (Ramadan 2027 — HOL-02)
  db.prepare(`
    INSERT INTO special_schedules (organisation_id, name, start_date, end_date, start_time, end_time, grace_minutes, half_day_after, is_active)
    VALUES (NULL, 'Ramadan 2027 Office Hours', '2027-02-08', '2027-03-09', '09:00', '15:30', 15, '12:15', 1)
  `).run();

  // 10. Seed Biometric Attendance Events (Immutable Raw Punches from Nov–Dec 2026)
  const insEvt = db.prepare(`
    INSERT INTO attendance_events (
      device_id, device_sn, device_user_id, employee_id, punch_time, punch_date, punch_hhmmss, in_out_state, source, reference_key
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'push', ?)
  `);
  const addPunch = (devId, sn, code, empId, date, hhmmss, state = '0') => {
    const pt = `${date} ${hhmmss}`;
    insEvt.run(devId, sn, code, empId, pt, date, hhmmss, state, `${code}|${pt}`);
  };

  // Working days in early Dec 2026: Sun 2026-11-29, Mon 2026-11-30, Tue 2026-12-01, Wed 2026-12-02, Thu 2026-12-03
  // Weekend: Fri 2026-12-04, Sat 2026-12-05
  const recentWorkdays = ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'];
  for (const d of recentWorkdays) {
    addPunch(devIn, 'BAY5241400921', '507513401', empAdmin, d, '08:54:10', '0');
    addPunch(devOut, 'BAY5241400929', '507513401', empAdmin, d, '18:14:22', '1');
    addPunch(devIn, 'BAY5241400921', '507513402', empHrHead, d, '09:02:05', '0');
    addPunch(devOut, 'BAY5241400929', '507513402', empHrHead, d, '18:05:40', '1');
    addPunch(devIn, 'BAY5241400921', '507513404', empSup, d, '08:58:31', '0');
    addPunch(devOut, 'BAY5241400929', '507513404', empSup, d, '18:20:00', '1');
    addPunch(devIpag, 'BAY5241400955', '507513408', emp4, d, '09:08:11', '0');
    addPunch(devIpag, 'BAY5241400955', '507513408', emp4, d, '18:02:15', '1');
  }

  // Arif Mahmud (507513405): late on 11-29, 11-30, 12-01 (triggers late policy!), and after 1:00 PM on 12-02 (triggers Auto Half-Day HL!)
  addPunch(devIn, 'BAY5241400921', '507513405', emp1, '2026-11-29', '09:32:10', '0');
  addPunch(devOut, 'BAY5241400929', '507513405', emp1, '2026-11-29', '18:05:00', '1');
  addPunch(devIn, 'BAY5241400921', '507513405', emp1, '2026-11-30', '09:44:00', '0');
  addPunch(devOut, 'BAY5241400929', '507513405', emp1, '2026-11-30', '17:40:00', '1'); // L/E
  addPunch(devIn, 'BAY5241400921', '507513405', emp1, '2026-12-01', '09:28:15', '0');
  addPunch(devOut, 'BAY5241400929', '507513405', emp1, '2026-12-01', '18:10:00', '1');
  addPunch(devIn, 'BAY5241400921', '507513405', emp1, '2026-12-02', '13:24:00', '0'); // Auto Half-Day HL!
  addPunch(devOut, 'BAY5241400929', '507513405', emp1, '2026-12-02', '18:12:00', '1');
  addPunch(devIn, 'BAY5241400921', '507513405', emp1, '2026-12-03', '09:04:00', '0');
  addPunch(devOut, 'BAY5241400929', '507513405', emp1, '2026-12-03', '18:04:00', '1');

  // Tasnim Jahan (507513406): Holiday Work on Friday 2026-12-04 -> earns Replacement Leave Credit!
  addPunch(devIn, 'BAY5241400921', '507513406', emp2, '2026-12-01', '08:55:00', '0');
  addPunch(devOut, 'BAY5241400929', '507513406', emp2, '2026-12-01', '18:01:00', '1');
  addPunch(devIn, 'BAY5241400921', '507513406', emp2, '2026-12-02', '09:01:00', '0');
  addPunch(devOut, 'BAY5241400929', '507513406', emp2, '2026-12-02', '18:05:00', '1');
  addPunch(devIn, 'BAY5241400921', '507513406', emp2, '2026-12-04', '10:00:00', '0'); // Friday HW!
  addPunch(devOut, 'BAY5241400929', '507513406', emp2, '2026-12-04', '16:30:00', '1');

  // Today (2026-12-05) punches for Live Board demonstration
  addPunch(devIn, 'BAY5241400921', '507513401', empAdmin, '2026-12-05', '09:10:00', '0');
  addPunch(devIn, 'BAY5241400921', '507513402', empHrHead, '2026-12-05', '09:15:00', '0');
  addPunch(devIn, 'BAY5241400921', '507513404', empSup, '2026-12-05', '09:22:00', '0');
  addPunch(devIpag, 'BAY5241400955', '507513409', emp5, '2026-12-05', '09:30:00', '0');

  // Unmatched punch for HR review (ATT-04)
  insEvt.run(devIn, 'BAY5241400921', '507513999', null, '2026-12-03 09:12:44', '2026-12-03', '09:12:44', '0', '507513999|2026-12-03 09:12:44');

  // 11. Seed Leave Requests (Approved, Recommended awaiting Super Admin, Pending awaiting Supervisor, Manual Half-Day)
  const insLeave = db.prepare(`
    INSERT INTO leave_requests (
      employee_id, leave_type_id, start_date, end_date, is_half_day, half_day_session,
      session_start, session_end, total_days, reason, source, status,
      applied_by, recommended_by, recommendation_remarks, recommended_at, reviewed_by, review_remarks, reviewed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  // Approved Sick Leave
  insLeave.run(
    emp3, ltSL, '2026-12-01', '2026-12-02', 0, null, null, null, 2,
    'Seasonal fever & doctor rest', 'application', 'approved',
    'Kamrul Hasan', 'Mahmudul Haque', 'Recommended', '2026-11-30 15:00:00',
    'Mahmudul Haque', 'Approved — get well soon.', '2026-11-30 16:00:00'
  );
  // Recommended by Supervisor -> Ready for Super Admin final approval!
  insLeave.run(
    emp1, ltCL, '2026-12-08', '2026-12-09', 0, null, null, null, 2,
    'Family travel to Sylhet', 'application', 'recommended',
    'Arif Mahmud', 'Tariqul Islam', 'Sprint deliverables covered; recommended for approval.', '2026-12-04 14:20:00',
    null, '', null
  );
  // Pending Supervisor recommendation (IPAG staff under Consultants Ltd supervisor — EMP-02!)
  insLeave.run(
    emp5, ltCL, '2026-12-10', '2026-12-10', 0, null, null, null, 1,
    'Personal bank & passport work', 'application', 'pending',
    'Rafiqul Alam', null, '', null, null, '', null
  );
  // Pending Manual Half-Day Leave (First Half) for Super Admin on Half-Day Approval page
  insLeave.run(
    emp2, ltCL, '2026-12-07', '2026-12-07', 1, 'first_half', '09:00', '13:30', 0.5,
    'Morning dental checkup', 'application', 'pending',
    'Tasnim Jahan', null, '', null, null, '', null
  );

  // 12. Seed Pending Attendance Correction (COR-01)
  db.prepare(`
    INSERT INTO attendance_corrections (employee_id, attendance_date, correction_type, requested_in, requested_out, od_minutes, reason, status)
    VALUES (?, '2026-12-01', 'official_duty_late', '09:00', '18:10', 30, 'Client briefing at Bangladesh Bank before reaching office', 'pending')
  `).run(emp1);

  // 13. Seed Approved Station Leave / Official Duty (STL-01)
  db.prepare(`
    INSERT INTO station_leaves (employee_id, start_date, end_date, destination, purpose, is_night_stay, status, reviewed_by, review_remarks, reviewed_at)
    VALUES (?, '2026-12-03', '2026-12-03', 'Chattogram Port Authority', 'Project site inspection and stakeholder workshop', 0, 'approved', 'Mahmudul Haque', 'Approved official duty', '2026-12-02 17:00:00')
  `).run(emp6);

  // 14. Seed Replacement Credit for Holiday Work on Fri 2026-12-04 (RL-01)
  db.prepare(`
    INSERT INTO replacement_credits (employee_id, worked_date, credit_days, used_days, expires_on, status, is_night_stay, notes)
    VALUES (?, '2026-12-04', 1.0, 0, '2027-03-04', 'active', 0, 'Friday deployment & data migration support')
  `).run(emp2);

  // 15. Seed Notices (NOT-01)
  const insNotice = db.prepare(`
    INSERT INTO notices (title, body, priority, organisation_id, posted_by)
    VALUES (?, ?, ?, NULL, ?)
  `);
  insNotice.run(
    '2027 Government Holiday Calendar Published',
    'The official Ministry of Public Administration holiday schedule for 2027 (issued 5 Nov 2026) has been loaded into the HR Portal. Optional religious holidays (max 3/year) may be applied as leave per policy.',
    'important',
    'Nadia Rahman'
  );
  insNotice.run(
    'Half-Day Auto-Deduction & Correction Policy Reminder',
    'Per BR-05, first check-in after 1:00 PM on working days automatically deducts 0.5 day Casual Leave (HL). If your punch was missed or you were on official duty, submit an Attendance Correction request promptly.',
    'normal',
    'Mahmudul Haque'
  );

  // 16. Seed Initial Notifications & Audit Log
  const insNotif = db.prepare(`
    INSERT INTO notifications (user_id, title, message, link_view, is_read)
    VALUES (?, ?, ?, ?, 0)
  `);
  insNotif.run(uAdmin, 'Leave Ready for Final Approval', 'Arif Mahmud (CL, 2 days) was recommended by Tariqul Islam and awaits Super Admin approval.', 'leaves');
  insNotif.run(uAdmin, 'Half-Day Request Pending', 'Tasnim Jahan applied for First Half CL on Mon, 07 Dec 2026.', 'half-day');
  insNotif.run(uSup, 'Team Leave Awaiting Recommendation', 'Rafiqul Alam (IPAG Advisory) requested 1 day CL on Thu, 10 Dec 2026.', 'leaves');
  insNotif.run(uEmp, 'Auto Half-Day Recorded', 'First punch at 1:24 PM on Wed, 02 Dec 2026 triggered 0.5 day CL (HL). Submit a correction if applicable.', 'corrections');

  db.prepare(`
    INSERT INTO audit_logs (actor_user_id, actor_name, actor_role, action, entity_type, entity_id, details, ip_address)
    VALUES (?, 'Mahmudul Haque', 'admin', 'SYSTEM_INIT', 'portal', 'v2.0', 'Initialized HR Portal database with 2027 holidays, 2 organisations, and 4 ZKTeco terminals', '127.0.0.1')
  `).run(uAdmin);
}

module.exports = {
  getDb,
  closeDb,
  hashPasswordSync,
  DB_PATH
};
