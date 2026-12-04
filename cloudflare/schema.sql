-- WorkPulse HRMS Cloudflare D1 (SQLite) Schema

CREATE TABLE IF NOT EXISTS departments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL UNIQUE,
    description TEXT,
    annual_budget REAL NOT NULL DEFAULT 0.0,
    manager_id INTEGER,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS employees (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_code TEXT NOT NULL UNIQUE,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    phone TEXT,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'employee',
    job_title TEXT NOT NULL,
    employment_type TEXT NOT NULL DEFAULT 'full_time',
    status TEXT NOT NULL DEFAULT 'active',
    hire_date TEXT NOT NULL,
    department_id INTEGER REFERENCES departments(id),
    manager_id INTEGER REFERENCES employees(id),
    base_salary REAL NOT NULL DEFAULT 0.0,
    housing_allowance REAL NOT NULL DEFAULT 0.0,
    transport_allowance REAL NOT NULL DEFAULT 0.0,
    medical_allowance REAL NOT NULL DEFAULT 0.0,
    tax_rate REAL NOT NULL DEFAULT 10.0,
    pf_rate REAL NOT NULL DEFAULT 5.0,
    standard_daily_hours REAL NOT NULL DEFAULT 8.0,
    bank_account TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS attendance_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    work_date TEXT NOT NULL,
    clock_in TEXT,
    clock_out TEXT,
    status TEXT NOT NULL DEFAULT 'present',
    work_mode TEXT NOT NULL DEFAULT 'office',
    worked_hours REAL NOT NULL DEFAULT 0.0,
    late_minutes INTEGER NOT NULL DEFAULT 0,
    overtime_hours REAL NOT NULL DEFAULT 0.0,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(employee_id, work_date)
);

CREATE TABLE IF NOT EXISTS leave_types (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL UNIQUE,
    description TEXT,
    default_days_per_year INTEGER NOT NULL DEFAULT 12,
    is_paid INTEGER NOT NULL DEFAULT 1,
    carry_forward INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS leave_balances (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    leave_type_id INTEGER NOT NULL REFERENCES leave_types(id) ON DELETE CASCADE,
    year INTEGER NOT NULL,
    allocated_days REAL NOT NULL DEFAULT 0.0,
    used_days REAL NOT NULL DEFAULT 0.0,
    pending_days REAL NOT NULL DEFAULT 0.0,
    UNIQUE(employee_id, leave_type_id, year)
);

CREATE TABLE IF NOT EXISTS leave_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    leave_type_id INTEGER NOT NULL REFERENCES leave_types(id),
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    total_days REAL NOT NULL,
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    reviewer_id INTEGER REFERENCES employees(id),
    review_comment TEXT,
    reviewed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS payroll_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    year INTEGER NOT NULL,
    month INTEGER NOT NULL,
    working_days INTEGER NOT NULL,
    present_days INTEGER NOT NULL DEFAULT 0,
    late_days INTEGER NOT NULL DEFAULT 0,
    paid_leave_days REAL NOT NULL DEFAULT 0.0,
    unpaid_leave_days REAL NOT NULL DEFAULT 0.0,
    absent_days INTEGER NOT NULL DEFAULT 0,
    overtime_hours REAL NOT NULL DEFAULT 0.0,
    base_salary REAL NOT NULL,
    allowances_total REAL NOT NULL DEFAULT 0.0,
    overtime_pay REAL NOT NULL DEFAULT 0.0,
    bonus REAL NOT NULL DEFAULT 0.0,
    gross_salary REAL NOT NULL,
    unpaid_leave_deduction REAL NOT NULL DEFAULT 0.0,
    tax_deduction REAL NOT NULL DEFAULT 0.0,
    pf_deduction REAL NOT NULL DEFAULT 0.0,
    other_deductions REAL NOT NULL DEFAULT 0.0,
    total_deductions REAL NOT NULL,
    net_salary REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    paid_at TEXT,
    payment_reference TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(employee_id, year, month)
);

CREATE INDEX IF NOT EXISTS idx_employees_dept ON employees(department_id);
CREATE INDEX IF NOT EXISTS idx_attendance_emp_date ON attendance_records(employee_id, work_date);
CREATE INDEX IF NOT EXISTS idx_leave_req_emp_status ON leave_requests(employee_id, status);
CREATE INDEX IF NOT EXISTS idx_payroll_period ON payroll_records(year, month);
