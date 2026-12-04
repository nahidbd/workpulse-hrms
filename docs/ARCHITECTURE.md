# WorkPulse HRMS — System Architecture & Design

## 1. Overview

**WorkPulse HRMS** is a modular, Python-based Human Resource Management System integrating five tightly coupled domains:

1. **Department Management** — organizational units, cost budgets, leadership assignment, and headcount/payroll rollups.
2. **Employee Management** — employee lifecycle, compensation profiles, reporting hierarchy, user credentials, and automatic leave entitlement onboarding.
3. **Attendance Management** — daily clock-in/clock-out tracking, remote/office/field modes, shift compliance (late & early-departure detection), overtime computation, HR manual overrides, and CSV exports.
4. **Leave Management** — configurable paid/unpaid leave policies, annual balance ledgers, overlap validation, approval workflows, and automatic synchronization with attendance records.
5. **Payroll Management** — attendance-aware and leave-aware monthly payroll engine computing gross earnings, allowances, overtime pay, unpaid leave/absence deductions, tax, provident fund/social security, net salary, approval/payment workflows, and printable payslips.

## 2. Layered Architecture

```mermaid
flowchart TB
    UI["Web Dashboard UI (HTML / CSS / Vanilla JS)"]
    Swagger["OpenAPI / Swagger Docs (/docs)"]
    API["FastAPI Routers (/api/v1/*)"]
    Auth["Security & RBAC Layer (PBKDF2 + HMAC-SHA256 JWT)"]
    Services["Domain Services Layer (Business Rules & Calculations)"]
    ORM["SQLAlchemy 2.0 ORM Models"]
    DB[("SQLite / PostgreSQL Database")]

    UI --> API
    Swagger --> API
    API --> Auth
    API --> Services
    Services --> ORM
    ORM --> DB
```

### Design Principles
- **Separation of Concerns**: HTTP routing (`app/routers/`), request/response validation (`app/schemas.py`), business rules (`app/services/`), and persistence (`app/models.py`) are cleanly decoupled.
- **Cross-Module Integrity**:
  - Creating an employee automatically initializes annual `LeaveBalance` allocations for all active leave types.
  - Approving a leave request deducts from `LeaveBalance` and automatically writes `on_leave` entries into `AttendanceRecord` for each business day in the leave range.
  - Cancelling an approved leave request restores the leave balance and removes generated `on_leave` attendance records.
  - Running monthly payroll reads the employee's compensation profile, actual `AttendanceRecord` overtime/absence logs, and approved unpaid `LeaveRequest` days for that `YYYY-MM` period.
- **Zero Native Crypto Build Friction**: Uses Python's standard library (`hashlib.pbkdf2_hmac`, `hmac`, `secrets`) for password hashing and JWT token signing/verification.

## 3. Entity-Relationship Diagram

```mermaid
erDiagram
    DEPARTMENT ||--o{ EMPLOYEE : "employs"
    EMPLOYEE ||--o{ EMPLOYEE : "manages"
    EMPLOYEE ||--o{ ATTENDANCE_RECORD : "logs"
    EMPLOYEE ||--o{ LEAVE_BALANCE : "holds"
    LEAVE_TYPE ||--o{ LEAVE_BALANCE : "defines"
    EMPLOYEE ||--o{ LEAVE_REQUEST : "submits"
    LEAVE_TYPE ||--o{ LEAVE_REQUEST : "categorizes"
    EMPLOYEE ||--o{ PAYROLL_RECORD : "receives"

    DEPARTMENT {
        int id PK
        string code UK
        string name UK
        text description
        float annual_budget
        int manager_id FK
        bool is_active
        datetime created_at
    }

    EMPLOYEE {
        int id PK
        string employee_code UK
        string first_name
        string last_name
        string email UK
        string phone
        string password_hash
        string role
        string job_title
        string employment_type
        string status
        date hire_date
        int department_id FK
        int manager_id FK
        float base_salary
        float housing_allowance
        float transport_allowance
        float medical_allowance
        float tax_rate
        float pf_rate
        float standard_daily_hours
        string bank_account
        datetime created_at
    }

    ATTENDANCE_RECORD {
        int id PK
        int employee_id FK
        date work_date
        datetime clock_in
        datetime clock_out
        string status
        string work_mode
        float worked_hours
        int late_minutes
        float overtime_hours
        text notes
    }

    LEAVE_TYPE {
        int id PK
        string code UK
        string name UK
        int default_days_per_year
        bool is_paid
        bool carry_forward
        bool is_active
    }

    LEAVE_BALANCE {
        int id PK
        int employee_id FK
        int leave_type_id FK
        int year
        float allocated_days
        float used_days
        float pending_days
    }

    LEAVE_REQUEST {
        int id PK
        int employee_id FK
        int leave_type_id FK
        date start_date
        date end_date
        float total_days
        text reason
        string status
        int reviewer_id FK
        text review_comment
        datetime reviewed_at
    }

    PAYROLL_RECORD {
        int id PK
        int employee_id FK
        int year
        int month
        int working_days
        int present_days
        int late_days
        float paid_leave_days
        float unpaid_leave_days
        int absent_days
        float overtime_hours
        float base_salary
        float allowances_total
        float overtime_pay
        float bonus
        float gross_salary
        float unpaid_leave_deduction
        float tax_deduction
        float pf_deduction
        float other_deductions
        float total_deductions
        float net_salary
        string status
        datetime paid_at
        string payment_reference
    }
```

## 4. Attendance Calculation Rules

Given configurable company shift settings (default `09:00`–`17:00`, grace period `15` min, standard day `8.0` hours):

1. **Late Minutes**: `max(0, (clock_in - shift_start) in minutes)` when arrival exceeds `shift_start + grace_minutes`.
2. **Worked Hours**: `(clock_out - clock_in)` in hours, rounded to 2 decimal places.
3. **Overtime Hours**: `max(0.0, worked_hours - employee.standard_daily_hours)`.
4. **Status Classification**:
   - If `clock_out` exists and `worked_hours < standard_daily_hours / 2`: `half_day`
   - Else if `late_minutes > 0`: `late`
   - Else: `present`

## 5. Payroll Calculation Formula

For a target pay period `(year, month)` and an employee:

1. **Working Days (`W`)**: Number of weekdays (Monday–Friday) in `(year, month)`.
2. **Daily Rate**: `daily_rate = base_salary / W`
3. **Hourly Rate**: `hourly_rate = daily_rate / standard_daily_hours`
4. **Allowances**: `allowances_total = housing_allowance + transport_allowance + medical_allowance`
5. **Overtime Pay**: `overtime_pay = overtime_hours * hourly_rate * overtime_multiplier` (default multiplier `1.5x`)
6. **Gross Salary**: `gross_salary = base_salary + allowances_total + overtime_pay + bonus`
7. **Unpaid Deductions**: `unpaid_leave_deduction = (unpaid_leave_days + absent_days) * daily_rate`
8. **Taxable Income**: `taxable = max(0, gross_salary - unpaid_leave_deduction)`
9. **Income Tax**: `tax_deduction = taxable * (tax_rate / 100)`
10. **Provident Fund / Social Security**: `pf_deduction = base_salary * (pf_rate / 100)`
11. **Total Deductions**: `total_deductions = unpaid_leave_deduction + tax_deduction + pf_deduction + other_deductions`
12. **Net Salary**: `net_salary = max(0, gross_salary - total_deductions)`

## 6. Role-Based Access Control (RBAC)

| Capability | Admin | HR | Manager | Employee |
| :--- | :---: | :---: | :---: | :---: |
| Manage Departments (CRUD) | Yes | Yes | View | View |
| Manage Employees (CRUD) | Yes | Yes | View Team/All | View Self |
| Clock In / Clock Out (Self) | Yes | Yes | Yes | Yes |
| Manual Attendance Marking / All Reports | Yes | Yes | View | Self Only |
| Manage Leave Types | Yes | Yes | View | View |
| Apply / Cancel Own Leave | Yes | Yes | Yes | Yes |
| Approve / Reject Leave Requests | Yes | Yes | Yes | No |
| Run / Approve / Pay Payroll | Yes | Yes | No | No |
| View Own Payslips | Yes | Yes | Yes | Yes |
