# WorkPulse HRMS

A modular, Python-based **Attendance, Leave Management, Payroll, Department, and Employee Management System** built with **FastAPI**, **SQLAlchemy 2.0**, **Pydantic v2**, and an interactive **Web Dashboard UI** — also published live on **Cloudflare Workers (Python + D1 + Workers Static Assets)**.

## Live Deployment (Cloudflare)

- **Web Dashboard**: https://workpulse-hrms.sabbir-nahid.workers.dev
- **Interactive API Docs (Swagger)**: https://workpulse-hrms.sabbir-nahid.workers.dev/docs
- **Health Check**: https://workpulse-hrms.sabbir-nahid.workers.dev/health
- **Runtime**: Cloudflare Python Workers + Cloudflare D1 (`workpulse-hrms-db`) + Workers Static Assets + Workers Logs & Traces observability.

## Key Features

- **Department Management**: Organizational units with unique codes, annual budgets, department managers, live headcounts, and monthly payroll estimates.
- **Employee Management**: Complete onboarding/lifecycle CRUD, auto-generated employee codes (`EMP-0001`), search & department filtering, compensation structures (base salary, allowances, tax %, provident fund %), and automatic annual leave balance provisioning.
- **Attendance Management**: Daily clock-in/clock-out (Office, Remote, Field), automatic late arrival detection (configurable shift start & grace window), half-day detection, overtime calculation, HR manual attendance overrides, monthly summaries, and CSV exports.
- **Leave Management**: Configurable paid/unpaid leave policies, annual balance ledgers (`allocated`, `used`, `pending`, `remaining`), weekday calculation, overlap detection, approval/rejection/cancellation workflows, and **automatic synchronization with Attendance records**.
- **Payroll Engine**: Attendance-aware and leave-aware monthly payroll processing (single or bulk runs) calculating gross salary, allowances, overtime pay (`1.5x`), bonuses, unpaid leave/absence deductions, income tax, provident fund, and net salary — complete with `Draft -> Approved -> Paid` workflows, printable payslips, and CSV exports.
- **Security & RBAC**: PBKDF2-HMAC-SHA256 password hashing, HS256 JWT bearer authentication, and role-based access control (`admin`, `hr`, `manager`, `employee`).
- **Interactive Dashboard + OpenAPI Docs**: Ready-to-use dark-mode web dashboard at `/` and auto-generated Swagger UI at `/docs`.

## Architecture

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the layered architecture diagram, Entity-Relationship Diagram (ERD), shift compliance rules, payroll calculation formulas, and RBAC matrix.

```text
workpulse-hrms/
├── app/
│   ├── main.py                  # FastAPI entrypoint, middleware & UI routes
│   ├── config.py                # Environment-driven application settings
│   ├── database.py              # SQLAlchemy engine & session lifecycle
│   ├── models.py                # ORM models (7 normalized tables)
│   ├── schemas.py               # Pydantic v2 validation & response DTOs
│   ├── security.py              # PBKDF2 hashing, HS256 JWT & RBAC guards
│   ├── seed.py                  # Idempotent demo data seeder
│   ├── services/                # Pure business logic layer per domain
│   ├── routers/                 # Versioned REST API endpoints (/api/v1/*)
│   ├── templates/index.html     # Interactive Web Dashboard UI
│   └── static/                  # Stylesheet and frontend API client
├── docs/ARCHITECTURE.md         # System design & ERD documentation
├── tests/                       # Pytest unit & integration test suite
├── run.py                       # Local server launcher
├── pyproject.toml
└── requirements.txt
```

## Quick Start

### 1. Clone & Set Up Environment

```bash
git clone https://github.com/nahidbd/workpulse-hrms.git
cd workpulse-hrms

python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

### 2. Run the Application

```bash
python run.py
```

Open your browser:
- **Web Dashboard**: http://localhost:8000
- **Interactive API Docs (Swagger)**: http://localhost:8000/docs
- **Health Check**: http://localhost:8000/health

### 3. Demo Accounts (Seeded Automatically)

| Role | Email | Password |
| :--- | :--- | :--- |
| **Admin** | `admin@workpulse.io` | `Admin@123` |
| **HR Manager** | `hr@workpulse.io` | `Hr@12345` |
| **Engineering Manager** | `manager@workpulse.io` | `Manager@123` |
| **Employee** | `alice@workpulse.io` | `Employee@123` |

*(Set `WORKPULSE_SEED_DEMO_DATA=false` in `.env` to start with a clean database.)*

## API Overview

| Module | Endpoints |
| :--- | :--- |
| **Auth** | `POST /api/v1/auth/login`, `GET /api/v1/auth/me`, `POST /api/v1/auth/change-password` |
| **Dashboard** | `GET /api/v1/dashboard/summary` |
| **Departments** | `GET/POST /api/v1/departments`, `GET/PUT/DELETE /api/v1/departments/{id}` |
| **Employees** | `GET/POST /api/v1/employees`, `GET/PUT/DELETE /api/v1/employees/{id}` |
| **Attendance** | `POST /api/v1/attendance/clock-in`, `POST /api/v1/attendance/clock-out`, `POST /api/v1/attendance/mark`, `GET /api/v1/attendance`, `GET /api/v1/attendance/summary`, `GET /api/v1/attendance/export` |
| **Leaves** | `GET/POST /api/v1/leaves/types`, `GET /api/v1/leaves/balances`, `GET/POST /api/v1/leaves/requests`, `POST /api/v1/leaves/requests/{id}/review`, `POST /api/v1/leaves/requests/{id}/cancel` |
| **Payroll** | `POST /api/v1/payroll/generate`, `POST /api/v1/payroll/bulk-generate`, `GET /api/v1/payroll`, `GET /api/v1/payroll/{id}`, `POST /api/v1/payroll/{id}/approve`, `POST /api/v1/payroll/{id}/mark-paid`, `GET /api/v1/payroll/summary`, `GET /api/v1/payroll/export` |

## Running Tests

```bash
pytest -v
```

## Configuration

Copy `.env.example` to `.env` to customize database connection (`WORKPULSE_DATABASE_URL`, supports SQLite or PostgreSQL), shift hours (`WORKPULSE_SHIFT_START`, `WORKPULSE_LATE_GRACE_MINUTES`), overtime multiplier (`WORKPULSE_OVERTIME_MULTIPLIER`), and JWT signing secret (`WORKPULSE_SECRET_KEY`).

## License

MIT — see [LICENSE](LICENSE).
