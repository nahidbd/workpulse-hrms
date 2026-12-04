"""WorkPulse HRMS — Cloudflare Python Worker backed by Cloudflare D1."""

import base64
import calendar
import csv
import hashlib
import hmac
import io
import json
import re
import secrets
import time
from datetime import date, datetime, time as dtime, timedelta
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import parse_qs, urlparse

from js import Object, TextEncoder, Uint8Array, crypto as web_crypto
from pyodide.ffi import jsnull, to_js
from workers import Response, WorkerEntrypoint

APP_NAME = "WorkPulse HRMS"
VERSION = "1.0.0"
PBKDF2_ITERATIONS = 10_000
SHIFT_START = dtime(9, 0)
LATE_GRACE_MINUTES = 15
OVERTIME_MULTIPLIER = 1.5
TOKEN_TTL_SECONDS = 720 * 60

VALID_ROLES = {"admin", "hr", "manager", "employee"}
VALID_EMP_TYPES = {"full_time", "part_time", "contract", "intern"}
VALID_EMP_STATUSES = {"active", "on_leave", "suspended", "terminated"}
VALID_ATT_STATUSES = {"present", "late", "half_day", "absent", "on_leave", "holiday"}
VALID_WORK_MODES = {"office", "remote", "field"}


class ApiError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


def _to_py(val: Any) -> Any:
    return val.to_py() if hasattr(val, "to_py") else val


def _json_resp(data: Any, status: int = 200, extra_headers: Optional[Dict[str, str]] = None) -> Response:
    headers = {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
    }
    if extra_headers:
        headers.update(extra_headers)
    body = "" if status == 204 else json.dumps(data)
    return Response(body, status=status, headers=headers)


def _text_resp(body: str, content_type: str, status: int = 200, extra_headers: Optional[Dict[str, str]] = None) -> Response:
    headers = {
        "Content-Type": content_type,
        "Access-Control-Allow-Origin": "*",
    }
    if extra_headers:
        headers.update(extra_headers)
    return Response(body, status=status, headers=headers)


# ---------------------------------------------------------------------------
# Password & JWT helpers (stdlib PBKDF2 + HS256)
# ---------------------------------------------------------------------------
async def _pbkdf2_hex(password: str, salt: str, iterations: int) -> str:
    enc = TextEncoder.new()
    key = await web_crypto.subtle.importKey(
        "raw", enc.encode(password), "PBKDF2", False, to_js(["deriveBits"])
    )
    params = to_js(
        {"name": "PBKDF2", "salt": enc.encode(salt), "iterations": iterations, "hash": "SHA-256"},
        dict_converter=Object.fromEntries,
    )
    bits = await web_crypto.subtle.deriveBits(params, key, 256)
    return bytes(Uint8Array.new(bits).to_py()).hex()


async def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    digest = await _pbkdf2_hex(password, salt, PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt}${digest}"


async def verify_password(password: str, stored_hash: str) -> bool:
    try:
        scheme, iters_str, salt, expected = stored_hash.split("$")
        if scheme != "pbkdf2_sha256":
            return False
        iters = int(iters_str)
    except ValueError:
        return False
    computed = await _pbkdf2_hex(password, salt, iters)
    return hmac.compare_digest(computed, expected)


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    return base64.urlsafe_b64decode(data + "=" * (-len(data) % 4))


def create_token(secret_key: str, subject: str, role: str, employee_id: int) -> str:
    now = int(time.time())
    header = _b64url_encode(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
    payload = _b64url_encode(
        json.dumps(
            {"sub": subject, "role": role, "eid": employee_id, "iat": now, "exp": now + TOKEN_TTL_SECONDS},
            separators=(",", ":"),
        ).encode()
    )
    sig = hmac.new(secret_key.encode("utf-8"), f"{header}.{payload}".encode("ascii"), hashlib.sha256).digest()
    return f"{header}.{payload}.{_b64url_encode(sig)}"


def decode_token(secret_key: str, token: str) -> Dict[str, Any]:
    parts = token.split(".")
    if len(parts) != 3:
        raise ApiError(401, "Invalid access token")
    h, p, s = parts
    expected = hmac.new(secret_key.encode("utf-8"), f"{h}.{p}".encode("ascii"), hashlib.sha256).digest()
    try:
        provided = _b64url_decode(s)
        payload = json.loads(_b64url_decode(p).decode("utf-8"))
    except Exception:
        raise ApiError(401, "Invalid access token")
    if not hmac.compare_digest(expected, provided):
        raise ApiError(401, "Invalid token signature")
    if time.time() > payload.get("exp", 0):
        raise ApiError(401, "Access token expired")
    return payload


# ---------------------------------------------------------------------------
# Date, Shift & Payroll calculation helpers
# ---------------------------------------------------------------------------
def iter_business_days(start: date, end: date) -> List[date]:
    days: List[date] = []
    cur = start
    while cur <= end:
        if cur.weekday() < 5:
            days.append(cur)
        cur += timedelta(days=1)
    return days


def parse_iso_date(val: str, field: str) -> date:
    try:
        return date.fromisoformat(str(val)[:10])
    except Exception:
        raise ApiError(400, f"Invalid date for '{field}' (expected YYYY-MM-DD)")


def parse_iso_dt(val: Optional[str]) -> Optional[datetime]:
    if not val:
        return None
    try:
        return datetime.fromisoformat(str(val).replace("Z", "")).replace(microsecond=0)
    except Exception:
        raise ApiError(400, f"Invalid datetime value '{val}'")


def compute_shift_metrics(
    work_date: date,
    clock_in: Optional[datetime],
    clock_out: Optional[datetime],
    standard_daily_hours: float,
) -> Tuple[int, float, float, str]:
    late_minutes = 0
    worked_hours = 0.0
    overtime_hours = 0.0
    derived = "present"

    if clock_in is not None:
        shift_dt = datetime.combine(work_date, SHIFT_START)
        grace_dt = shift_dt + timedelta(minutes=LATE_GRACE_MINUTES)
        if clock_in > grace_dt:
            late_minutes = int((clock_in - shift_dt).total_seconds() // 60)
            derived = "late"

    if clock_in is not None and clock_out is not None:
        if clock_out < clock_in:
            raise ApiError(400, "Clock-out time cannot be earlier than clock-in time")
        worked_hours = round((clock_out - clock_in).total_seconds() / 3600.0, 2)
        overtime_hours = round(max(0.0, worked_hours - standard_daily_hours), 2)
        if worked_hours < (standard_daily_hours / 2.0):
            derived = "half_day"

    return late_minutes, worked_hours, overtime_hours, derived


# ---------------------------------------------------------------------------
# D1 helper wrapper
# ---------------------------------------------------------------------------
class D1Client:
    def __init__(self, db: Any):
        self.db = db

    def _stmt(self, sql: str, params: Tuple[Any, ...] = ()):
        stmt = self.db.prepare(sql)
        if params:
            stmt = stmt.bind(*(jsnull if p is None else p for p in params))
        return stmt

    async def all(self, sql: str, params: Tuple[Any, ...] = ()) -> List[Dict[str, Any]]:
        res = await self._stmt(sql, params).all()
        rows = _to_py(res.results) if hasattr(res, "results") else []
        return [dict(r) for r in (rows or [])]

    async def first(self, sql: str, params: Tuple[Any, ...] = ()) -> Optional[Dict[str, Any]]:
        res = await self._stmt(sql, params).first()
        row = _to_py(res)
        return dict(row) if row else None

    async def run(self, sql: str, params: Tuple[Any, ...] = ()) -> Dict[str, Any]:
        res = await self._stmt(sql, params).run()
        meta = _to_py(res.meta) if hasattr(res, "meta") else {}
        return dict(meta or {})


def _full_name(row: Dict[str, Any]) -> str:
    return f"{row['first_name']} {row['last_name']}".strip()


def _format_emp(row: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": row["id"],
        "employee_code": row["employee_code"],
        "first_name": row["first_name"],
        "last_name": row["last_name"],
        "full_name": _full_name(row),
        "email": row["email"],
        "phone": row.get("phone"),
        "role": row["role"],
        "job_title": row["job_title"],
        "employment_type": row["employment_type"],
        "status": row["status"],
        "hire_date": row["hire_date"],
        "department_id": row.get("department_id"),
        "department_name": row.get("department_name"),
        "manager_id": row.get("manager_id"),
        "manager_name": row.get("manager_name"),
        "base_salary": float(row["base_salary"]),
        "housing_allowance": float(row["housing_allowance"]),
        "transport_allowance": float(row["transport_allowance"]),
        "medical_allowance": float(row["medical_allowance"]),
        "tax_rate": float(row["tax_rate"]),
        "pf_rate": float(row["pf_rate"]),
        "standard_daily_hours": float(row["standard_daily_hours"]),
        "bank_account": row.get("bank_account"),
        "created_at": row["created_at"],
    }


def _openapi_spec() -> Dict[str, Any]:
    return {
        "openapi": "3.1.0",
        "info": {
            "title": APP_NAME,
            "version": VERSION,
            "description": "Cloudflare Python Worker + D1 REST API for Attendance, Leave Management, Payroll, Departments & Employees.",
        },
        "components": {
            "securitySchemes": {
                "BearerAuth": {"type": "http", "scheme": "bearer", "bearerFormat": "JWT"}
            }
        },
        "security": [{"BearerAuth": []}],
        "paths": {
            "/health": {"get": {"summary": "Health check", "security": [], "responses": {"200": {"description": "OK"}}}},
            "/api/v1/auth/login": {"post": {"summary": "Sign in", "security": [], "responses": {"200": {"description": "JWT token"}}}},
            "/api/v1/auth/me": {"get": {"summary": "Current user profile", "responses": {"200": {"description": "User profile"}}}},
            "/api/v1/dashboard/summary": {"get": {"summary": "Executive dashboard summary", "responses": {"200": {"description": "Metrics"}}}},
            "/api/v1/departments": {"get": {"summary": "List departments"}, "post": {"summary": "Create department"}},
            "/api/v1/employees": {"get": {"summary": "List employees"}, "post": {"summary": "Onboard employee"}},
            "/api/v1/attendance": {"get": {"summary": "List attendance records"}},
            "/api/v1/attendance/clock-in": {"post": {"summary": "Clock in"}},
            "/api/v1/attendance/clock-out": {"post": {"summary": "Clock out"}},
            "/api/v1/attendance/mark": {"post": {"summary": "HR manual attendance mark"}},
            "/api/v1/attendance/export": {"get": {"summary": "Export attendance CSV"}},
            "/api/v1/leaves/types": {"get": {"summary": "List leave types"}, "post": {"summary": "Create leave type"}},
            "/api/v1/leaves/balances": {"get": {"summary": "View leave balances"}},
            "/api/v1/leaves/requests": {"get": {"summary": "List leave requests"}, "post": {"summary": "Apply for leave"}},
            "/api/v1/payroll": {"get": {"summary": "List payroll records"}},
            "/api/v1/payroll/generate": {"post": {"summary": "Generate single employee payroll"}},
            "/api/v1/payroll/bulk-generate": {"post": {"summary": "Bulk generate monthly payroll"}},
            "/api/v1/payroll/summary": {"get": {"summary": "Monthly payroll summary"}},
            "/api/v1/payroll/export": {"get": {"summary": "Export payroll CSV"}},
        },
    }


SWAGGER_HTML = """<!DOCTYPE html>
<html><head><meta charset="utf-8"/><title>WorkPulse HRMS — API Docs</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui.css"/>
</head><body><div id="swagger-ui"></div>
<script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
<script>SwaggerUIBundle({url: '/openapi.json', dom_id: '#swagger-ui'});</script>
</body></html>"""


class Default(WorkerEntrypoint):
    def _secret_key(self) -> str:
        val = getattr(self.env, "SECRET_KEY", None)
        if not val:
            raise ApiError(500, "Server SECRET_KEY binding is not configured")
        return str(val)

    async def _body(self, request: Any) -> Dict[str, Any]:
        try:
            text = await request.text()
            if not text or not text.strip():
                return {}
            data = json.loads(text)
            return data if isinstance(data, dict) else {}
        except Exception:
            raise ApiError(400, "Invalid JSON request body")

    async def _current_user(self, request: Any, db: D1Client) -> Dict[str, Any]:
        auth = request.headers.get("Authorization") or request.headers.get("authorization") or ""
        if not auth.startswith("Bearer "):
            raise ApiError(401, "Authentication required")
        payload = decode_token(self._secret_key(), auth[7:].strip())
        emp = await db.first(
            """SELECT e.*, d.name AS department_name
               FROM employees e LEFT JOIN departments d ON d.id = e.department_id
               WHERE e.id = ?""",
            (int(payload["eid"]),),
        )
        if not emp or emp["status"] == "terminated":
            raise ApiError(401, "Account is inactive or no longer exists")
        return emp

    def _require_roles(self, user: Dict[str, Any], roles: set) -> None:
        if user["role"] not in roles:
            raise ApiError(403, f"Access denied. Required role: {', '.join(sorted(roles))}")

    async def _ensure_seeded(self, db: D1Client) -> None:
        cnt = await db.first("SELECT COUNT(*) AS c FROM employees")
        if cnt and int(cnt["c"]) > 0:
            return

        # 1. Leave Types
        lt_spec = [
            ("AL", "Annual Leave", "Paid annual vacation leave", 20, 1, 1),
            ("SL", "Sick Leave", "Paid medical and recovery leave", 10, 1, 0),
            ("CL", "Casual Leave", "Short-notice personal leave", 7, 1, 0),
            ("PL", "Parental Leave", "Maternity / Paternity leave", 30, 1, 0),
            ("UL", "Unpaid Leave", "Leave without pay", 30, 0, 0),
        ]
        lt_ids: Dict[str, int] = {}
        for code, name, desc, days, is_paid, carry in lt_spec:
            await db.run(
                """INSERT OR IGNORE INTO leave_types
                   (code, name, description, default_days_per_year, is_paid, carry_forward, is_active)
                   VALUES (?, ?, ?, ?, ?, ?, 1)""",
                (code, name, desc, days, is_paid, carry),
            )
            row = await db.first("SELECT id FROM leave_types WHERE code = ?", (code,))
            lt_ids[code] = int(row["id"])

        # 2. Departments
        dept_spec = [
            ("ENG", "Engineering", "Software architecture, platform & product engineering", 650000.0),
            ("HR", "Human Resources", "People operations, talent & payroll administration", 220000.0),
            ("FIN", "Finance", "Accounting, budgeting & compliance", 310000.0),
            ("OPS", "Operations", "Business operations, IT & facilities", 260000.0),
        ]
        dept_ids: Dict[str, int] = {}
        for code, name, desc, budget in dept_spec:
            await db.run(
                """INSERT OR IGNORE INTO departments (code, name, description, annual_budget, is_active)
                   VALUES (?, ?, ?, ?, 1)""",
                (code, name, desc, budget),
            )
            row = await db.first("SELECT id FROM departments WHERE code = ?", (code,))
            dept_ids[code] = int(row["id"])

        # 3. Employees
        today = date.today()
        hire_str = (today - timedelta(days=365)).isoformat()
        emp_spec = [
            ("EMP-0001", "Nahid", "Rahman", "admin@workpulse.io", "+1-555-0101", "Admin@123", "admin", "Head of Operations & Admin", "OPS", 8500.0, 1200.0, 350.0, 250.0, 15.0, 5.0, "BANK-US-1001"),
            ("EMP-0002", "Maya", "Lin", "hr@workpulse.io", "+1-555-0102", "Hr@12345", "hr", "HR & Payroll Manager", "HR", 7200.0, 1000.0, 300.0, 250.0, 12.0, 5.0, "BANK-US-1002"),
            ("EMP-0003", "David", "Chen", "manager@workpulse.io", "+1-555-0103", "Manager@123", "manager", "Engineering Manager", "ENG", 9200.0, 1300.0, 350.0, 300.0, 18.0, 5.0, "BANK-US-1003"),
            ("EMP-0004", "Alice", "Morgan", "alice@workpulse.io", "+1-555-0104", "Employee@123", "employee", "Senior Python Engineer", "ENG", 7800.0, 1100.0, 300.0, 250.0, 14.0, 5.0, "BANK-US-1004"),
            ("EMP-0005", "Bob", "Patel", "bob@workpulse.io", "+1-555-0105", "Employee@123", "employee", "Senior Financial Analyst", "FIN", 6800.0, 900.0, 250.0, 200.0, 12.0, 5.0, "BANK-US-1005"),
            ("EMP-0006", "Clara", "Vance", "clara@workpulse.io", "+1-555-0106", "Employee@123", "employee", "Operations Coordinator", "OPS", 5600.0, 750.0, 250.0, 200.0, 10.0, 5.0, "BANK-US-1006"),
        ]
        emp_ids: Dict[str, int] = {}
        for code, first, last, email, phone, pwd, role, title, dcode, base, house, trans, med, tax, pf, bank in emp_spec:
            await db.run(
                """INSERT OR IGNORE INTO employees
                   (employee_code, first_name, last_name, email, phone, password_hash, role,
                    job_title, employment_type, status, hire_date, department_id,
                    base_salary, housing_allowance, transport_allowance, medical_allowance,
                    tax_rate, pf_rate, standard_daily_hours, bank_account)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'full_time', 'active', ?, ?, ?, ?, ?, ?, ?, ?, 8.0, ?)""",
                (code, first, last, email, phone, await hash_password(pwd), role, title, hire_str, dept_ids[dcode], base, house, trans, med, tax, pf, bank),
            )
            row = await db.first("SELECT id FROM employees WHERE employee_code = ?", (code,))
            emp_ids[code] = int(row["id"])

        await db.run("UPDATE departments SET manager_id = ? WHERE code = 'OPS'", (emp_ids["EMP-0001"],))
        await db.run("UPDATE departments SET manager_id = ? WHERE code = 'HR'", (emp_ids["EMP-0002"],))
        await db.run("UPDATE departments SET manager_id = ? WHERE code = 'ENG'", (emp_ids["EMP-0003"],))
        await db.run("UPDATE departments SET manager_id = ? WHERE code = 'FIN'", (emp_ids["EMP-0005"],))
        await db.run("UPDATE employees SET manager_id = ? WHERE employee_code = 'EMP-0004'", (emp_ids["EMP-0003"],))
        await db.run("UPDATE employees SET manager_id = ? WHERE employee_code = 'EMP-0006'", (emp_ids["EMP-0001"],))

        # 4. Leave Balances
        for eid in emp_ids.values():
            for code, _, _, days, _, _ in lt_spec:
                await db.run(
                    """INSERT OR IGNORE INTO leave_balances
                       (employee_id, leave_type_id, year, allocated_days, used_days, pending_days)
                       VALUES (?, ?, ?, ?, 0.0, 0.0)""",
                    (eid, lt_ids[code], today.year, float(days)),
                )

        # 5. Recent weekday attendance
        recent: List[date] = []
        cur = today
        while len(recent) < 5 and cur.month == today.month:
            if cur.weekday() < 5:
                recent.append(cur)
            cur -= timedelta(days=1)

        all_emps = list(emp_ids.values())
        for idx, wd in enumerate(reversed(recent)):
            for eidx, eid in enumerate(all_emps):
                in_m = 5 if (eidx + idx) % 4 != 0 else 28
                out_h = 17 if (eidx + idx) % 3 != 0 else 19
                cin = datetime.combine(wd, dtime(9, in_m))
                cout = datetime.combine(wd, dtime(out_h, 15))
                late_m, wh, ot_h, st = compute_shift_metrics(wd, cin, cout, 8.0)
                await db.run(
                    """INSERT OR IGNORE INTO attendance_records
                       (employee_id, work_date, clock_in, clock_out, status, work_mode,
                        worked_hours, late_minutes, overtime_hours, notes)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Seeded attendance record')""",
                    (eid, wd.isoformat(), cin.isoformat(), cout.isoformat(), st, "remote" if eidx % 2 == 1 else "office", wh, late_m, ot_h),
                )

        # 6. Sample Leave Requests
        next_mon = today + timedelta(days=(7 - today.weekday()))
        await db.run(
            """INSERT INTO leave_requests (employee_id, leave_type_id, start_date, end_date, total_days, reason, status)
               VALUES (?, ?, ?, ?, 3.0, 'Family trip planned for next week', 'pending')""",
            (emp_ids["EMP-0004"], lt_ids["AL"], next_mon.isoformat(), (next_mon + timedelta(days=2)).isoformat()),
        )
        await db.run(
            "UPDATE leave_balances SET pending_days = 3.0 WHERE employee_id = ? AND leave_type_id = ? AND year = ?",
            (emp_ids["EMP-0004"], lt_ids["AL"], today.year),
        )

        # 7. Generate current-month payroll
        await self._bulk_generate_payroll(db, today.year, today.month, None, True)

    async def _generate_payroll_one(
        self,
        db: D1Client,
        employee_id: int,
        year: int,
        month: int,
        bonus: float = 0.0,
        other_deductions: float = 0.0,
        notes: Optional[str] = None,
        overwrite: bool = False,
    ) -> Dict[str, Any]:
        emp = await db.first(
            """SELECT e.*, d.name AS department_name
               FROM employees e LEFT JOIN departments d ON d.id = e.department_id
               WHERE e.id = ?""",
            (employee_id,),
        )
        if not emp:
            raise ApiError(404, "Employee not found")

        existing = await db.first(
            "SELECT * FROM payroll_records WHERE employee_id = ? AND year = ? AND month = ?",
            (employee_id, year, month),
        )
        if existing:
            if existing["status"] == "paid":
                raise ApiError(400, "Cannot regenerate payroll that has already been marked as paid")
            if not overwrite:
                raise ApiError(409, f"Payroll already exists for {emp['employee_code']} ({year}-{month:02d})")

        last_day = calendar.monthrange(year, month)[1]
        m_start = date(year, month, 1)
        m_end = date(year, month, last_day)
        working_days = len(iter_business_days(m_start, m_end))

        att_rows = await db.all(
            """SELECT status, overtime_hours FROM attendance_records
               WHERE employee_id = ? AND work_date >= ? AND work_date <= ?""",
            (employee_id, m_start.isoformat(), m_end.isoformat()),
        )
        present_days = sum(1 for r in att_rows if r["status"] in {"present", "late", "half_day"})
        late_days = sum(1 for r in att_rows if r["status"] == "late")
        absent_days = sum(1 for r in att_rows if r["status"] == "absent")
        overtime_hours = round(sum(float(r["overtime_hours"] or 0.0) for r in att_rows), 2)

        leave_rows = await db.all(
            """SELECT lr.start_date, lr.end_date, lt.is_paid
               FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id
               WHERE lr.employee_id = ? AND lr.status = 'approved'
                 AND lr.start_date <= ? AND lr.end_date >= ?""",
            (employee_id, m_end.isoformat(), m_start.isoformat()),
        )
        paid_leave = 0.0
        unpaid_leave = 0.0
        for lr in leave_rows:
            cs = max(date.fromisoformat(lr["start_date"]), m_start)
            ce = min(date.fromisoformat(lr["end_date"]), m_end)
            cnt = float(len(iter_business_days(cs, ce)))
            if int(lr["is_paid"]):
                paid_leave += cnt
            else:
                unpaid_leave += cnt

        base = round(float(emp["base_salary"]), 2)
        allowances = round(
            float(emp["housing_allowance"]) + float(emp["transport_allowance"]) + float(emp["medical_allowance"]), 2
        )
        daily_rate = base / max(working_days, 1)
        hourly_rate = daily_rate / max(float(emp["standard_daily_hours"]), 1.0)
        ot_pay = round(overtime_hours * hourly_rate * OVERTIME_MULTIPLIER, 2)
        bonus = round(float(bonus), 2)
        gross = round(base + allowances + ot_pay + bonus, 2)

        unpaid_ded = round((unpaid_leave + absent_days) * daily_rate, 2)
        taxable = max(0.0, gross - unpaid_ded)
        tax_ded = round(taxable * (float(emp["tax_rate"]) / 100.0), 2)
        pf_ded = round(base * (float(emp["pf_rate"]) / 100.0), 2)
        other_ded = round(float(other_deductions), 2)
        total_ded = round(unpaid_ded + tax_ded + pf_ded + other_ded, 2)
        net = round(max(0.0, gross - total_ded), 2)

        if existing:
            await db.run(
                """UPDATE payroll_records SET
                   working_days=?, present_days=?, late_days=?, paid_leave_days=?, unpaid_leave_days=?,
                   absent_days=?, overtime_hours=?, base_salary=?, allowances_total=?, overtime_pay=?,
                   bonus=?, gross_salary=?, unpaid_leave_deduction=?, tax_deduction=?, pf_deduction=?,
                   other_deductions=?, total_deductions=?, net_salary=?, status='draft', notes=?,
                   updated_at=datetime('now')
                   WHERE id=?""",
                (working_days, present_days, late_days, paid_leave, unpaid_leave, absent_days, overtime_hours,
                 base, allowances, ot_pay, bonus, gross, unpaid_ded, tax_ded, pf_ded, other_ded, total_ded, net, notes, existing["id"]),
            )
            pid = int(existing["id"])
        else:
            meta = await db.run(
                """INSERT INTO payroll_records
                   (employee_id, year, month, working_days, present_days, late_days, paid_leave_days,
                    unpaid_leave_days, absent_days, overtime_hours, base_salary, allowances_total,
                    overtime_pay, bonus, gross_salary, unpaid_leave_deduction, tax_deduction,
                    pf_deduction, other_deductions, total_deductions, net_salary, status, notes)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)""",
                (employee_id, year, month, working_days, present_days, late_days, paid_leave,
                 unpaid_leave, absent_days, overtime_hours, base, allowances, ot_pay, bonus,
                 gross, unpaid_ded, tax_ded, pf_ded, other_ded, total_ded, net, notes),
            )
            pid = int(meta["last_row_id"])

        return await self._get_payroll_by_id(db, pid)

    async def _bulk_generate_payroll(
        self, db: D1Client, year: int, month: int, department_id: Optional[int], overwrite: bool
    ) -> List[Dict[str, Any]]:
        if department_id is not None:
            emps = await db.all(
                "SELECT id FROM employees WHERE status != 'terminated' AND department_id = ? ORDER BY employee_code",
                (department_id,),
            )
        else:
            emps = await db.all("SELECT id FROM employees WHERE status != 'terminated' ORDER BY employee_code")

        out: List[Dict[str, Any]] = []
        for e in emps:
            existing = await db.first(
                "SELECT id, status FROM payroll_records WHERE employee_id = ? AND year = ? AND month = ?",
                (e["id"], year, month),
            )
            if existing and (existing["status"] == "paid" or not overwrite):
                out.append(await self._get_payroll_by_id(db, int(existing["id"])))
            else:
                out.append(await self._generate_payroll_one(db, int(e["id"]), year, month, overwrite=overwrite))
        return out

    async def _get_payroll_by_id(self, db: D1Client, pid: int) -> Dict[str, Any]:
        row = await db.first(
            """SELECT p.*, e.employee_code, e.first_name, e.last_name, e.job_title, e.bank_account,
                      d.name AS department_name
               FROM payroll_records p
               JOIN employees e ON e.id = p.employee_id
               LEFT JOIN departments d ON d.id = e.department_id
               WHERE p.id = ?""",
            (pid,),
        )
        if not row:
            raise ApiError(404, "Payroll record not found")
        return {
            "id": row["id"],
            "employee_id": row["employee_id"],
            "employee_code": row["employee_code"],
            "employee_name": _full_name(row),
            "job_title": row["job_title"],
            "department_name": row.get("department_name"),
            "bank_account": row.get("bank_account"),
            "year": int(row["year"]),
            "month": int(row["month"]),
            "working_days": int(row["working_days"]),
            "present_days": int(row["present_days"]),
            "late_days": int(row["late_days"]),
            "paid_leave_days": float(row["paid_leave_days"]),
            "unpaid_leave_days": float(row["unpaid_leave_days"]),
            "absent_days": int(row["absent_days"]),
            "overtime_hours": float(row["overtime_hours"]),
            "base_salary": float(row["base_salary"]),
            "allowances_total": float(row["allowances_total"]),
            "overtime_pay": float(row["overtime_pay"]),
            "bonus": float(row["bonus"]),
            "gross_salary": float(row["gross_salary"]),
            "unpaid_leave_deduction": float(row["unpaid_leave_deduction"]),
            "tax_deduction": float(row["tax_deduction"]),
            "pf_deduction": float(row["pf_deduction"]),
            "other_deductions": float(row["other_deductions"]),
            "total_deductions": float(row["total_deductions"]),
            "net_salary": float(row["net_salary"]),
            "status": row["status"],
            "paid_at": row.get("paid_at"),
            "payment_reference": row.get("payment_reference"),
            "notes": row.get("notes"),
            "created_at": row["created_at"],
        }

    async def fetch(self, request: Any) -> Response:
        parsed = urlparse(str(request.url))
        path = parsed.path.rstrip("/") or "/"
        method = str(request.method).upper()
        qs = {k: v[0] for k, v in parse_qs(parsed.query).items() if v}

        if method == "OPTIONS":
            return _json_resp({}, status=204)

        try:
            # Docs & OpenAPI (Static UI assets are served by Cloudflare Workers Static Assets)
            if method == "GET" and path == "/docs":
                return _text_resp(SWAGGER_HTML, "text/html; charset=utf-8")
            if method == "GET" and path == "/openapi.json":
                return _json_resp(_openapi_spec())

            db = D1Client(self.env.DB)

            if method == "GET" and path == "/health":
                await self._ensure_seeded(db)
                return _json_resp({"status": "healthy", "service": APP_NAME, "version": VERSION, "runtime": "cloudflare-python-workers-d1"})

            await self._ensure_seeded(db)
            return await self._route_api(method, path, qs, request, db)

        except ApiError as err:
            print(json.dumps({"level": "warn", "method": method, "path": path, "status": err.status, "detail": err.detail}))
            return _json_resp({"detail": err.detail}, status=err.status)
        except Exception as exc:
            print(json.dumps({"level": "error", "method": method, "path": path, "error": str(exc)}))
            return _json_resp({"detail": f"Internal server error: {str(exc)}"}, status=500)

    async def _route_api(self, method: str, path: str, qs: Dict[str, str], request: Any, db: D1Client) -> Response:
        # ---- AUTH ----
        if path == "/api/v1/auth/login" and method == "POST":
            body = await self._body(request)
            email = str(body.get("email", "")).strip().lower()
            password = str(body.get("password", ""))
            emp = await db.first(
                """SELECT e.*, d.name AS department_name
                   FROM employees e LEFT JOIN departments d ON d.id = e.department_id
                   WHERE e.email = ?""",
                (email,),
            )
            if not emp or not await verify_password(password, emp["password_hash"]):
                raise ApiError(401, "Invalid email or password")
            if emp["status"] == "terminated":
                raise ApiError(403, "This account has been deactivated")
            token = create_token(self._secret_key(), emp["email"], emp["role"], int(emp["id"]))
            return _json_resp({
                "access_token": token,
                "token_type": "bearer",
                "user": {
                    "id": emp["id"], "employee_code": emp["employee_code"],
                    "first_name": emp["first_name"], "last_name": emp["last_name"],
                    "full_name": _full_name(emp), "email": emp["email"],
                    "role": emp["role"], "job_title": emp["job_title"],
                    "department_id": emp.get("department_id"),
                    "department_name": emp.get("department_name"),
                    "status": emp["status"],
                },
            })

        # Authenticated endpoints below
        user = await self._current_user(request, db)

        if path == "/api/v1/auth/me" and method == "GET":
            return _json_resp({
                "id": user["id"], "employee_code": user["employee_code"],
                "first_name": user["first_name"], "last_name": user["last_name"],
                "full_name": _full_name(user), "email": user["email"],
                "role": user["role"], "job_title": user["job_title"],
                "department_id": user.get("department_id"),
                "department_name": user.get("department_name"),
                "status": user["status"],
            })

        if path == "/api/v1/auth/change-password" and method == "POST":
            body = await self._body(request)
            if not await verify_password(str(body.get("current_password", "")), user["password_hash"]):
                raise ApiError(400, "Current password is incorrect")
            new_pwd = str(body.get("new_password", ""))
            if len(new_pwd) < 6:
                raise ApiError(400, "New password must be at least 6 characters")
            await db.run("UPDATE employees SET password_hash = ? WHERE id = ?", (await hash_password(new_pwd), user["id"]))
            return _json_resp({"message": "Password updated successfully"})

        # ---- DASHBOARD ----
        if path == "/api/v1/dashboard/summary" and method == "GET":
            today = date.today()
            depts = await db.all("SELECT * FROM departments WHERE is_active = 1 ORDER BY name")
            emps = await db.all("SELECT * FROM employees")
            today_att = await db.all("SELECT employee_id, status FROM attendance_records WHERE work_date = ?", (today.isoformat(),))
            pending = await db.first("SELECT COUNT(*) AS c FROM leave_requests WHERE status = 'pending'")
            payrolls = await db.all("SELECT net_salary FROM payroll_records WHERE year = ? AND month = ?", (today.year, today.month))

            present_ids = {int(r["employee_id"]) for r in today_att if r["status"] in {"present", "late", "half_day"}}
            breakdown = []
            for d in depts:
                members = [e for e in emps if e.get("department_id") == d["id"] and e["status"] != "terminated"]
                est = round(sum(float(e["base_salary"]) + float(e["housing_allowance"]) + float(e["transport_allowance"]) + float(e["medical_allowance"]) for e in members), 2)
                breakdown.append({
                    "department_id": d["id"], "department_code": d["code"], "department_name": d["name"],
                    "employee_count": len(members),
                    "present_today": sum(1 for e in members if int(e["id"]) in present_ids),
                    "monthly_base_payroll": est,
                })

            return _json_resp({
                "total_departments": len(depts),
                "total_employees": len(emps),
                "active_employees": sum(1 for e in emps if e["status"] == "active"),
                "present_today": len(present_ids),
                "late_today": sum(1 for r in today_att if r["status"] == "late"),
                "on_leave_today": sum(1 for r in today_att if r["status"] == "on_leave"),
                "pending_leave_requests": int(pending["c"]) if pending else 0,
                "current_month_payroll_net": round(sum(float(p["net_salary"]) for p in payrolls), 2),
                "current_month_payroll_count": len(payrolls),
                "department_breakdown": breakdown,
            })

        # ---- DEPARTMENTS ----
        if path == "/api/v1/departments":
            if method == "GET":
                inc = qs.get("include_inactive", "false").lower() == "true"
                where = "" if inc else "WHERE d.is_active = 1"
                depts = await db.all(
                    f"""SELECT d.*, m.first_name AS m_first, m.last_name AS m_last
                        FROM departments d LEFT JOIN employees m ON m.id = d.manager_id
                        {where} ORDER BY d.name ASC"""
                )
                emps = await db.all("SELECT department_id, base_salary, housing_allowance, transport_allowance, medical_allowance FROM employees WHERE status != 'terminated'")
                res = []
                for d in depts:
                    members = [e for e in emps if e.get("department_id") == d["id"]]
                    est = round(sum(float(e["base_salary"]) + float(e["housing_allowance"]) + float(e["transport_allowance"]) + float(e["medical_allowance"]) for e in members), 2)
                    res.append({
                        "id": d["id"], "code": d["code"], "name": d["name"], "description": d.get("description"),
                        "annual_budget": float(d["annual_budget"]), "manager_id": d.get("manager_id"),
                        "manager_name": f"{d['m_first']} {d['m_last']}".strip() if d.get("m_first") else None,
                        "employee_count": len(members), "monthly_payroll_estimate": est,
                        "is_active": bool(d["is_active"]), "created_at": d["created_at"],
                    })
                return _json_resp(res)

            if method == "POST":
                self._require_roles(user, {"admin", "hr"})
                b = await self._body(request)
                code = str(b.get("code", "")).strip().upper()
                name = str(b.get("name", "")).strip()
                if len(code) < 2 or len(name) < 2:
                    raise ApiError(400, "Department code and name are required (min 2 chars)")
                if await db.first("SELECT id FROM departments WHERE code = ? OR name = ?", (code, name)):
                    raise ApiError(409, "Department code or name already exists")
                meta = await db.run(
                    "INSERT INTO departments (code, name, description, annual_budget, manager_id, is_active) VALUES (?, ?, ?, ?, ?, 1)",
                    (code, name, b.get("description"), float(b.get("annual_budget", 0.0)), b.get("manager_id")),
                )
                d = await db.first("SELECT * FROM departments WHERE id = ?", (meta["last_row_id"],))
                return _json_resp({
                    "id": d["id"], "code": d["code"], "name": d["name"], "description": d.get("description"),
                    "annual_budget": float(d["annual_budget"]), "manager_id": d.get("manager_id"),
                    "manager_name": None, "employee_count": 0, "monthly_payroll_estimate": 0.0,
                    "is_active": bool(d["is_active"]), "created_at": d["created_at"],
                }, status=201)

        m_dept = re.fullmatch(r"/api/v1/departments/(\d+)", path)
        if m_dept:
            did = int(m_dept.group(1))
            if method == "PUT":
                self._require_roles(user, {"admin", "hr"})
                b = await self._body(request)
                d = await db.first("SELECT * FROM departments WHERE id = ?", (did,))
                if not d:
                    raise ApiError(404, "Department not found")
                await db.run(
                    """UPDATE departments SET code=?, name=?, description=?, annual_budget=?, manager_id=?, is_active=?, updated_at=datetime('now')
                       WHERE id=?""",
                    (
                        str(b.get("code", d["code"])).strip().upper(),
                        str(b.get("name", d["name"])).strip(),
                        b.get("description", d.get("description")),
                        float(b.get("annual_budget", d["annual_budget"])),
                        b.get("manager_id", d.get("manager_id")),
                        1 if b.get("is_active", bool(d["is_active"])) else 0,
                        did,
                    ),
                )
                d2 = await db.first("SELECT * FROM departments WHERE id = ?", (did,))
                return _json_resp({"id": d2["id"], "code": d2["code"], "name": d2["name"], "description": d2.get("description"), "annual_budget": float(d2["annual_budget"]), "manager_id": d2.get("manager_id"), "manager_name": None, "employee_count": 0, "monthly_payroll_estimate": 0.0, "is_active": bool(d2["is_active"]), "created_at": d2["created_at"]})
            if method == "DELETE":
                self._require_roles(user, {"admin", "hr"})
                cnt = await db.first("SELECT COUNT(*) AS c FROM employees WHERE department_id = ? AND status != 'terminated'", (did,))
                if cnt and int(cnt["c"]) > 0:
                    raise ApiError(400, "Cannot delete department with active employees")
                await db.run("DELETE FROM departments WHERE id = ?", (did,))
                return _json_resp(None, status=204)

        # ---- EMPLOYEES ----
        if path == "/api/v1/employees":
            if method == "GET":
                sql = """SELECT e.*, d.name AS department_name,
                                (m.first_name || ' ' || m.last_name) AS manager_name
                         FROM employees e
                         LEFT JOIN departments d ON d.id = e.department_id
                         LEFT JOIN employees m ON m.id = e.manager_id
                         WHERE 1=1"""
                params: List[Any] = []
                if user["role"] == "employee":
                    sql += " AND e.id = ?"
                    params.append(user["id"])
                else:
                    if qs.get("department_id"):
                        sql += " AND e.department_id = ?"
                        params.append(int(qs["department_id"]))
                    if qs.get("status"):
                        sql += " AND e.status = ?"
                        params.append(qs["status"].strip().lower())
                    if qs.get("search"):
                        pat = f"%{qs['search'].strip()}%"
                        sql += " AND (e.first_name LIKE ? OR e.last_name LIKE ? OR e.email LIKE ? OR e.employee_code LIKE ? OR e.job_title LIKE ?)"
                        params.extend([pat, pat, pat, pat, pat])
                sql += " ORDER BY e.employee_code ASC"
                rows = await db.all(sql, tuple(params))
                return _json_resp([_format_emp(r) for r in rows])

            if method == "POST":
                self._require_roles(user, {"admin", "hr"})
                b = await self._body(request)
                email = str(b.get("email", "")).strip().lower()
                if "@" not in email:
                    raise ApiError(400, "Valid email is required")
                if await db.first("SELECT id FROM employees WHERE email = ?", (email,)):
                    raise ApiError(409, f"Employee with email '{email}' already exists")
                role = str(b.get("role", "employee")).strip().lower()
                if role not in VALID_ROLES:
                    raise ApiError(400, "Invalid role")
                base_salary = float(b.get("base_salary", 0))
                if base_salary <= 0:
                    raise ApiError(400, "Base salary must be positive")
                mx = await db.first("SELECT COALESCE(MAX(id), 0) AS m FROM employees")
                code = str(b.get("employee_code") or f"EMP-{int(mx['m']) + 1:04d}").strip().upper()
                hire_date = str(b.get("hire_date") or date.today().isoformat())
                pwd_hash = await hash_password(str(b.get("password", "Welcome@123")))
                meta = await db.run(
                    """INSERT INTO employees
                       (employee_code, first_name, last_name, email, phone, password_hash, role,
                        job_title, employment_type, status, hire_date, department_id, manager_id,
                        base_salary, housing_allowance, transport_allowance, medical_allowance,
                        tax_rate, pf_rate, standard_daily_hours, bank_account)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        code, str(b.get("first_name", "")).strip(), str(b.get("last_name", "")).strip(),
                        email, b.get("phone"), pwd_hash, role,
                        str(b.get("job_title", "Staff")).strip(), str(b.get("employment_type", "full_time")),
                        hire_date, b.get("department_id"), b.get("manager_id"), base_salary,
                        float(b.get("housing_allowance", 0.0)), float(b.get("transport_allowance", 0.0)),
                        float(b.get("medical_allowance", 0.0)), float(b.get("tax_rate", 10.0)),
                        float(b.get("pf_rate", 5.0)), float(b.get("standard_daily_hours", 8.0)), b.get("bank_account"),
                    ),
                )
                eid = int(meta["last_row_id"])
                lts = await db.all("SELECT id, default_days_per_year FROM leave_types WHERE is_active = 1")
                yr = date.today().year
                for lt in lts:
                    await db.run(
                        "INSERT OR IGNORE INTO leave_balances (employee_id, leave_type_id, year, allocated_days, used_days, pending_days) VALUES (?, ?, ?, ?, 0, 0)",
                        (eid, lt["id"], yr, float(lt["default_days_per_year"])),
                    )
                emp = await db.first(
                    "SELECT e.*, d.name AS department_name FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?",
                    (eid,),
                )
                return _json_resp(_format_emp(emp), status=201)

        m_emp = re.fullmatch(r"/api/v1/employees/(\d+)", path)
        if m_emp:
            eid = int(m_emp.group(1))
            if method == "GET":
                if user["role"] == "employee" and int(user["id"]) != eid:
                    raise ApiError(403, "You can only view your own profile")
                emp = await db.first(
                    "SELECT e.*, d.name AS department_name FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?",
                    (eid,),
                )
                if not emp:
                    raise ApiError(404, "Employee not found")
                return _json_resp(_format_emp(emp))
            if method == "DELETE":
                self._require_roles(user, {"admin", "hr"})
                await db.run("UPDATE employees SET status = 'terminated' WHERE id = ?", (eid,))
                emp = await db.first(
                    "SELECT e.*, d.name AS department_name FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?",
                    (eid,),
                )
                if not emp:
                    raise ApiError(404, "Employee not found")
                return _json_resp(_format_emp(emp))

        # ---- ATTENDANCE ----
        if path == "/api/v1/attendance/clock-in" and method == "POST":
            b = await self._body(request)
            tid = int(b.get("employee_id") or user["id"])
            if tid != int(user["id"]):
                self._require_roles(user, {"admin", "hr"})
            emp = await db.first("SELECT * FROM employees WHERE id = ? AND status != 'terminated'", (tid,))
            if not emp:
                raise ApiError(404, "Active employee not found")
            mode = str(b.get("work_mode", "office")).strip().lower()
            if mode not in VALID_WORK_MODES:
                raise ApiError(400, "Invalid work mode")
            now = parse_iso_dt(b.get("timestamp")) or datetime.utcnow().replace(microsecond=0)
            wd = now.date()
            existing = await db.first("SELECT * FROM attendance_records WHERE employee_id = ? AND work_date = ?", (tid, wd.isoformat()))
            if existing:
                if existing["status"] == "on_leave":
                    raise ApiError(400, "Employee is marked on approved leave for this date")
                if existing.get("clock_in"):
                    raise ApiError(409, f"Employee already clocked in on {wd.isoformat()}")
            late_m, _, _, st = compute_shift_metrics(wd, now, None, float(emp["standard_daily_hours"]))
            if existing:
                await db.run(
                    "UPDATE attendance_records SET clock_in=?, work_mode=?, late_minutes=?, status=?, notes=? WHERE id=?",
                    (now.isoformat(), mode, late_m, st, b.get("notes"), existing["id"]),
                )
                aid = int(existing["id"])
            else:
                meta = await db.run(
                    """INSERT INTO attendance_records (employee_id, work_date, clock_in, status, work_mode, worked_hours, late_minutes, overtime_hours, notes)
                       VALUES (?, ?, ?, ?, ?, 0.0, ?, 0.0, ?)""",
                    (tid, wd.isoformat(), now.isoformat(), st, mode, late_m, b.get("notes")),
                )
                aid = int(meta["last_row_id"])
            row = await db.first(
                """SELECT a.*, e.employee_code, e.first_name, e.last_name, d.name AS department_name
                   FROM attendance_records a JOIN employees e ON e.id = a.employee_id
                   LEFT JOIN departments d ON d.id = e.department_id WHERE a.id = ?""",
                (aid,),
            )
            return _json_resp(self._fmt_att(row), status=201)

        if path == "/api/v1/attendance/clock-out" and method == "POST":
            b = await self._body(request)
            tid = int(b.get("employee_id") or user["id"])
            if tid != int(user["id"]):
                self._require_roles(user, {"admin", "hr"})
            emp = await db.first("SELECT * FROM employees WHERE id = ? AND status != 'terminated'", (tid,))
            if not emp:
                raise ApiError(404, "Active employee not found")
            now = parse_iso_dt(b.get("timestamp")) or datetime.utcnow().replace(microsecond=0)
            wd = now.date()
            rec = await db.first("SELECT * FROM attendance_records WHERE employee_id = ? AND work_date = ?", (tid, wd.isoformat()))
            if not rec or not rec.get("clock_in"):
                raise ApiError(400, f"No active clock-in found for {wd.isoformat()}")
            if rec.get("clock_out"):
                raise ApiError(409, f"Employee already clocked out on {wd.isoformat()}")
            cin = parse_iso_dt(rec["clock_in"])
            late_m, wh, ot_h, st = compute_shift_metrics(wd, cin, now, float(emp["standard_daily_hours"]))
            notes = f"{rec['notes']} | {b['notes']}" if rec.get("notes") and b.get("notes") else (b.get("notes") or rec.get("notes"))
            await db.run(
                "UPDATE attendance_records SET clock_out=?, late_minutes=?, worked_hours=?, overtime_hours=?, status=?, notes=? WHERE id=?",
                (now.isoformat(), late_m, wh, ot_h, st, notes, rec["id"]),
            )
            row = await db.first(
                """SELECT a.*, e.employee_code, e.first_name, e.last_name, d.name AS department_name
                   FROM attendance_records a JOIN employees e ON e.id = a.employee_id
                   LEFT JOIN departments d ON d.id = e.department_id WHERE a.id = ?""",
                (rec["id"],),
            )
            return _json_resp(self._fmt_att(row))

        if path == "/api/v1/attendance/mark" and method == "POST":
            self._require_roles(user, {"admin", "hr"})
            b = await self._body(request)
            eid = int(b["employee_id"])
            wd = parse_iso_date(b["work_date"], "work_date")
            st = str(b.get("status", "present")).strip().lower()
            mode = str(b.get("work_mode", "office")).strip().lower()
            if st not in VALID_ATT_STATUSES or mode not in VALID_WORK_MODES:
                raise ApiError(400, "Invalid attendance status or work mode")
            emp = await db.first("SELECT * FROM employees WHERE id = ?", (eid,))
            if not emp:
                raise ApiError(404, "Employee not found")
            cin = parse_iso_dt(b.get("clock_in"))
            cout = parse_iso_dt(b.get("clock_out"))
            late_m, wh, ot_h = 0, 0.0, 0.0
            if cin:
                late_m, wh, ot_h, derived = compute_shift_metrics(wd, cin, cout, float(emp["standard_daily_hours"]))
                if st == "present" and derived in {"late", "half_day"}:
                    st = derived
            existing = await db.first("SELECT id FROM attendance_records WHERE employee_id = ? AND work_date = ?", (eid, wd.isoformat()))
            if existing:
                await db.run(
                    "UPDATE attendance_records SET clock_in=?, clock_out=?, status=?, work_mode=?, worked_hours=?, late_minutes=?, overtime_hours=?, notes=? WHERE id=?",
                    (cin.isoformat() if cin else None, cout.isoformat() if cout else None, st, mode, wh, late_m, ot_h, b.get("notes"), existing["id"]),
                )
                aid = int(existing["id"])
            else:
                meta = await db.run(
                    "INSERT INTO attendance_records (employee_id, work_date, clock_in, clock_out, status, work_mode, worked_hours, late_minutes, overtime_hours, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (eid, wd.isoformat(), cin.isoformat() if cin else None, cout.isoformat() if cout else None, st, mode, wh, late_m, ot_h, b.get("notes")),
                )
                aid = int(meta["last_row_id"])
            row = await db.first(
                """SELECT a.*, e.employee_code, e.first_name, e.last_name, d.name AS department_name
                   FROM attendance_records a JOIN employees e ON e.id = a.employee_id
                   LEFT JOIN departments d ON d.id = e.department_id WHERE a.id = ?""",
                (aid,),
            )
            return _json_resp(self._fmt_att(row))

        if path in {"/api/v1/attendance", "/api/v1/attendance/export"} and method == "GET":
            if path.endswith("/export"):
                self._require_roles(user, {"admin", "hr", "manager"})
            sql = """SELECT a.*, e.employee_code, e.first_name, e.last_name, d.name AS department_name
                     FROM attendance_records a
                     JOIN employees e ON e.id = a.employee_id
                     LEFT JOIN departments d ON d.id = e.department_id WHERE 1=1"""
            params = []
            if user["role"] == "employee":
                sql += " AND a.employee_id = ?"
                params.append(user["id"])
            elif qs.get("employee_id"):
                sql += " AND a.employee_id = ?"
                params.append(int(qs["employee_id"]))
            if qs.get("department_id"):
                sql += " AND e.department_id = ?"
                params.append(int(qs["department_id"]))
            if qs.get("date_from"):
                sql += " AND a.work_date >= ?"
                params.append(qs["date_from"])
            if qs.get("date_to"):
                sql += " AND a.work_date <= ?"
                params.append(qs["date_to"])
            if qs.get("status"):
                sql += " AND a.status = ?"
                params.append(qs["status"].strip().lower())
            sql += " ORDER BY a.work_date DESC, e.employee_code ASC"
            rows = [self._fmt_att(r) for r in await db.all(sql, tuple(params))]
            if path.endswith("/export"):
                buf = io.StringIO()
                w = csv.writer(buf)
                w.writerow(["Employee Code", "Employee Name", "Department", "Date", "Clock In", "Clock Out", "Status", "Work Mode", "Worked Hours", "Late Minutes", "Overtime Hours", "Notes"])
                for r in rows:
                    w.writerow([r["employee_code"], r["employee_name"], r["department_name"] or "", r["work_date"], r["clock_in"] or "", r["clock_out"] or "", r["status"], r["work_mode"], r["worked_hours"], r["late_minutes"], r["overtime_hours"], r["notes"] or ""])
                return _text_resp(buf.getvalue(), "text/csv; charset=utf-8", extra_headers={"Content-Disposition": 'attachment; filename="attendance_report.csv"'})
            return _json_resp(rows)

        # ---- LEAVES ----
        if path == "/api/v1/leaves/types":
            if method == "GET":
                rows = await db.all("SELECT * FROM leave_types WHERE is_active = 1 ORDER BY name")
                return _json_resp([{**r, "is_paid": bool(r["is_paid"]), "carry_forward": bool(r["carry_forward"]), "is_active": bool(r["is_active"])} for r in rows])
            if method == "POST":
                self._require_roles(user, {"admin", "hr"})
                b = await self._body(request)
                code = str(b.get("code", "")).strip().upper()
                name = str(b.get("name", "")).strip()
                if len(code) < 2 or len(name) < 2:
                    raise ApiError(400, "Leave type code and name required")
                meta = await db.run(
                    "INSERT INTO leave_types (code, name, description, default_days_per_year, is_paid, carry_forward, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)",
                    (code, name, b.get("description"), int(b.get("default_days_per_year", 12)), 1 if b.get("is_paid", True) else 0, 1 if b.get("carry_forward", False) else 0),
                )
                lt = await db.first("SELECT * FROM leave_types WHERE id = ?", (meta["last_row_id"],))
                return _json_resp({**lt, "is_paid": bool(lt["is_paid"]), "carry_forward": bool(lt["carry_forward"]), "is_active": bool(lt["is_active"])}, status=201)

        if path == "/api/v1/leaves/balances" and method == "GET":
            tid = int(qs.get("employee_id") or user["id"])
            if tid != int(user["id"]) and user["role"] == "employee":
                raise ApiError(403, "You can only view your own leave balances")
            year = int(qs.get("year") or date.today().year)
            lts = await db.all("SELECT * FROM leave_types WHERE is_active = 1 ORDER BY name")
            for lt in lts:
                await db.run(
                    "INSERT OR IGNORE INTO leave_balances (employee_id, leave_type_id, year, allocated_days, used_days, pending_days) VALUES (?, ?, ?, ?, 0, 0)",
                    (tid, lt["id"], year, float(lt["default_days_per_year"])),
                )
            rows = await db.all(
                """SELECT b.*, e.first_name, e.last_name, lt.code AS lt_code, lt.name AS lt_name, lt.is_paid
                   FROM leave_balances b
                   JOIN employees e ON e.id = b.employee_id
                   JOIN leave_types lt ON lt.id = b.leave_type_id
                   WHERE b.employee_id = ? AND b.year = ? ORDER BY lt.name""",
                (tid, year),
            )
            return _json_resp([
                {
                    "id": r["id"], "employee_id": r["employee_id"], "employee_name": _full_name(r),
                    "leave_type_id": r["leave_type_id"], "leave_type_code": r["lt_code"],
                    "leave_type_name": r["lt_name"], "is_paid": bool(r["is_paid"]), "year": int(r["year"]),
                    "allocated_days": float(r["allocated_days"]), "used_days": float(r["used_days"]),
                    "pending_days": float(r["pending_days"]),
                    "remaining_days": round(max(0.0, float(r["allocated_days"]) - float(r["used_days"]) - float(r["pending_days"])), 2),
                }
                for r in rows
            ])

        if path == "/api/v1/leaves/requests":
            if method == "GET":
                sql = """SELECT lr.*, e.employee_code, e.first_name, e.last_name, d.name AS department_name,
                                lt.name AS leave_type_name, lt.is_paid,
                                (rv.first_name || ' ' || rv.last_name) AS reviewer_name
                         FROM leave_requests lr
                         JOIN employees e ON e.id = lr.employee_id
                         LEFT JOIN departments d ON d.id = e.department_id
                         JOIN leave_types lt ON lt.id = lr.leave_type_id
                         LEFT JOIN employees rv ON rv.id = lr.reviewer_id WHERE 1=1"""
                params = []
                if user["role"] == "employee":
                    sql += " AND lr.employee_id = ?"
                    params.append(user["id"])
                elif qs.get("employee_id"):
                    sql += " AND lr.employee_id = ?"
                    params.append(int(qs["employee_id"]))
                if qs.get("status"):
                    sql += " AND lr.status = ?"
                    params.append(qs["status"].strip().lower())
                sql += " ORDER BY lr.created_at DESC"
                rows = await db.all(sql, tuple(params))
                return _json_resp([self._fmt_leave(r) for r in rows])

            if method == "POST":
                b = await self._body(request)
                tid = int(b.get("employee_id") or user["id"])
                if tid != int(user["id"]):
                    self._require_roles(user, {"admin", "hr"})
                lt_id = int(b["leave_type_id"])
                s_date = parse_iso_date(b["start_date"], "start_date")
                e_date = parse_iso_date(b["end_date"], "end_date")
                if e_date < s_date:
                    raise ApiError(400, "End date must be on or after start date")
                bdays = iter_business_days(s_date, e_date)
                if not bdays:
                    raise ApiError(400, "Leave range must include at least one weekday (Mon-Fri)")
                total_days = float(len(bdays))
                lt = await db.first("SELECT * FROM leave_types WHERE id = ? AND is_active = 1", (lt_id,))
                if not lt:
                    raise ApiError(404, "Leave type not found")
                ov = await db.first(
                    """SELECT id, status FROM leave_requests
                       WHERE employee_id = ? AND status IN ('pending', 'approved')
                         AND start_date <= ? AND end_date >= ?""",
                    (tid, e_date.isoformat(), s_date.isoformat()),
                )
                if ov:
                    raise ApiError(409, f"Overlaps with existing {ov['status']} leave request (#{ov['id']})")
                await db.run(
                    "INSERT OR IGNORE INTO leave_balances (employee_id, leave_type_id, year, allocated_days, used_days, pending_days) VALUES (?, ?, ?, ?, 0, 0)",
                    (tid, lt_id, s_date.year, float(lt["default_days_per_year"])),
                )
                bal = await db.first(
                    "SELECT * FROM leave_balances WHERE employee_id = ? AND leave_type_id = ? AND year = ?",
                    (tid, lt_id, s_date.year),
                )
                rem = round(max(0.0, float(bal["allocated_days"]) - float(bal["used_days"]) - float(bal["pending_days"])), 2)
                if int(lt["is_paid"]) and rem < total_days:
                    raise ApiError(400, f"Insufficient {lt['name']} balance: requested {total_days}, available {rem}")
                await db.run(
                    "UPDATE leave_balances SET pending_days = ROUND(pending_days + ?, 2) WHERE id = ?",
                    (total_days, bal["id"]),
                )
                meta = await db.run(
                    "INSERT INTO leave_requests (employee_id, leave_type_id, start_date, end_date, total_days, reason, status) VALUES (?, ?, ?, ?, ?, ?, 'pending')",
                    (tid, lt_id, s_date.isoformat(), e_date.isoformat(), total_days, str(b.get("reason", "")).strip()),
                )
                row = await self._get_leave_by_id(db, int(meta["last_row_id"]))
                return _json_resp(row, status=201)

        m_lr_rev = re.fullmatch(r"/api/v1/leaves/requests/(\d+)/review", path)
        if m_lr_rev and method == "POST":
            self._require_roles(user, {"admin", "hr", "manager"})
            rid = int(m_lr_rev.group(1))
            b = await self._body(request)
            action = str(b.get("action", "")).strip().lower()
            if action not in {"approve", "reject"}:
                raise ApiError(400, "Action must be 'approve' or 'reject'")
            req = await db.first(
                "SELECT lr.*, lt.name AS lt_name FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.id = ?",
                (rid,),
            )
            if not req:
                raise ApiError(404, "Leave request not found")
            if req["status"] != "pending":
                raise ApiError(400, f"Only pending requests can be reviewed (current: {req['status']})")
            yr = date.fromisoformat(req["start_date"]).year
            await db.run(
                "UPDATE leave_balances SET pending_days = MAX(0, ROUND(pending_days - ?, 2)) WHERE employee_id = ? AND leave_type_id = ? AND year = ?",
                (float(req["total_days"]), req["employee_id"], req["leave_type_id"], yr),
            )
            new_st = "approved" if action == "approve" else "rejected"
            if action == "approve":
                await db.run(
                    "UPDATE leave_balances SET used_days = ROUND(used_days + ?, 2) WHERE employee_id = ? AND leave_type_id = ? AND year = ?",
                    (float(req["total_days"]), req["employee_id"], req["leave_type_id"], yr),
                )
                for wd in iter_business_days(date.fromisoformat(req["start_date"]), date.fromisoformat(req["end_date"])):
                    await db.run(
                        """INSERT INTO attendance_records (employee_id, work_date, status, work_mode, worked_hours, late_minutes, overtime_hours, notes)
                           VALUES (?, ?, 'on_leave', 'office', 0, 0, 0, ?)
                           ON CONFLICT(employee_id, work_date) DO UPDATE SET status='on_leave', notes=excluded.notes""",
                        (req["employee_id"], wd.isoformat(), f"Approved {req['lt_name']} (#{rid})"),
                    )
            await db.run(
                "UPDATE leave_requests SET status=?, reviewer_id=?, review_comment=?, reviewed_at=datetime('now') WHERE id=?",
                (new_st, user["id"], b.get("comment"), rid),
            )
            return _json_resp(await self._get_leave_by_id(db, rid))

        m_lr_can = re.fullmatch(r"/api/v1/leaves/requests/(\d+)/cancel", path)
        if m_lr_can and method == "POST":
            rid = int(m_lr_can.group(1))
            req = await db.first("SELECT * FROM leave_requests WHERE id = ?", (rid,))
            if not req:
                raise ApiError(404, "Leave request not found")
            if user["role"] not in {"admin", "hr"} and int(req["employee_id"]) != int(user["id"]):
                raise ApiError(403, "You can only cancel your own leave requests")
            if req["status"] not in {"pending", "approved"}:
                raise ApiError(400, f"Cannot cancel leave request with status '{req['status']}'")
            yr = date.fromisoformat(req["start_date"]).year
            if req["status"] == "pending":
                await db.run(
                    "UPDATE leave_balances SET pending_days = MAX(0, ROUND(pending_days - ?, 2)) WHERE employee_id = ? AND leave_type_id = ? AND year = ?",
                    (float(req["total_days"]), req["employee_id"], req["leave_type_id"], yr),
                )
            else:
                await db.run(
                    "UPDATE leave_balances SET used_days = MAX(0, ROUND(used_days - ?, 2)) WHERE employee_id = ? AND leave_type_id = ? AND year = ?",
                    (float(req["total_days"]), req["employee_id"], req["leave_type_id"], yr),
                )
                for wd in iter_business_days(date.fromisoformat(req["start_date"]), date.fromisoformat(req["end_date"])):
                    await db.run(
                        "DELETE FROM attendance_records WHERE employee_id = ? AND work_date = ? AND status = 'on_leave'",
                        (req["employee_id"], wd.isoformat()),
                    )
            await db.run("UPDATE leave_requests SET status = 'cancelled' WHERE id = ?", (rid,))
            return _json_resp(await self._get_leave_by_id(db, rid))

        # ---- PAYROLL ----
        if path == "/api/v1/payroll/generate" and method == "POST":
            self._require_roles(user, {"admin", "hr"})
            b = await self._body(request)
            rec = await self._generate_payroll_one(
                db, int(b["employee_id"]), int(b["year"]), int(b["month"]),
                bonus=float(b.get("bonus", 0.0)), other_deductions=float(b.get("other_deductions", 0.0)),
                notes=b.get("notes"), overwrite=bool(b.get("overwrite", False)),
            )
            return _json_resp(rec, status=201)

        if path == "/api/v1/payroll/bulk-generate" and method == "POST":
            self._require_roles(user, {"admin", "hr"})
            b = await self._body(request)
            dept_id = int(b["department_id"]) if b.get("department_id") is not None else None
            rows = await self._bulk_generate_payroll(db, int(b["year"]), int(b["month"]), dept_id, bool(b.get("overwrite", False)))
            return _json_resp(rows)

        if path == "/api/v1/payroll/summary" and method == "GET":
            self._require_roles(user, {"admin", "hr"})
            year = int(qs.get("year") or date.today().year)
            month = int(qs.get("month") or date.today().month)
            rows = await db.all("SELECT gross_salary, total_deductions, net_salary, overtime_pay, status FROM payroll_records WHERE year = ? AND month = ?", (year, month))
            breakdown = {"draft": 0, "approved": 0, "paid": 0}
            for r in rows:
                breakdown[r["status"]] = breakdown.get(r["status"], 0) + 1
            return _json_resp({
                "year": year, "month": month, "employee_count": len(rows),
                "total_gross": round(sum(float(r["gross_salary"]) for r in rows), 2),
                "total_deductions": round(sum(float(r["total_deductions"]) for r in rows), 2),
                "total_net": round(sum(float(r["net_salary"]) for r in rows), 2),
                "total_overtime_pay": round(sum(float(r["overtime_pay"]) for r in rows), 2),
                "status_breakdown": breakdown,
            })

        if path in {"/api/v1/payroll", "/api/v1/payroll/export"} and method == "GET":
            if path.endswith("/export"):
                self._require_roles(user, {"admin", "hr"})
            sql = """SELECT p.*, e.employee_code, e.first_name, e.last_name, e.job_title, e.bank_account, d.name AS department_name
                     FROM payroll_records p
                     JOIN employees e ON e.id = p.employee_id
                     LEFT JOIN departments d ON d.id = e.department_id WHERE 1=1"""
            params = []
            if user["role"] not in {"admin", "hr"}:
                sql += " AND p.employee_id = ?"
                params.append(user["id"])
            elif qs.get("employee_id"):
                sql += " AND p.employee_id = ?"
                params.append(int(qs["employee_id"]))
            if qs.get("year"):
                sql += " AND p.year = ?"
                params.append(int(qs["year"]))
            if qs.get("month"):
                sql += " AND p.month = ?"
                params.append(int(qs["month"]))
            if qs.get("status"):
                sql += " AND p.status = ?"
                params.append(qs["status"].strip().lower())
            sql += " ORDER BY p.year DESC, p.month DESC, e.employee_code ASC"
            raw_rows = await db.all(sql, tuple(params))
            rows = [await self._get_payroll_by_id(db, int(r["id"])) for r in raw_rows]
            if path.endswith("/export"):
                buf = io.StringIO()
                w = csv.writer(buf)
                w.writerow(["Employee Code", "Employee Name", "Department", "Period", "Working Days", "Present Days", "Paid Leave", "Unpaid Leave", "Absent", "OT Hours", "Base", "Allowances", "OT Pay", "Bonus", "Gross", "Unpaid Ded", "Tax", "PF", "Other Ded", "Total Ded", "Net Salary", "Status", "Payment Ref"])
                for r in rows:
                    w.writerow([r["employee_code"], r["employee_name"], r["department_name"] or "", f"{r['year']}-{r['month']:02d}", r["working_days"], r["present_days"], r["paid_leave_days"], r["unpaid_leave_days"], r["absent_days"], r["overtime_hours"], r["base_salary"], r["allowances_total"], r["overtime_pay"], r["bonus"], r["gross_salary"], r["unpaid_leave_deduction"], r["tax_deduction"], r["pf_deduction"], r["other_deductions"], r["total_deductions"], r["net_salary"], r["status"], r["payment_reference"] or ""])
                return _text_resp(buf.getvalue(), "text/csv; charset=utf-8", extra_headers={"Content-Disposition": 'attachment; filename="payroll_report.csv"'})
            return _json_resp(rows)

        m_pay = re.fullmatch(r"/api/v1/payroll/(\d+)", path)
        if m_pay and method == "GET":
            rec = await self._get_payroll_by_id(db, int(m_pay.group(1)))
            if user["role"] not in {"admin", "hr"} and int(rec["employee_id"]) != int(user["id"]):
                raise ApiError(403, "You can only view your own payslips")
            return _json_resp(rec)

        m_pay_app = re.fullmatch(r"/api/v1/payroll/(\d+)/approve", path)
        if m_pay_app and method == "POST":
            self._require_roles(user, {"admin", "hr"})
            pid = int(m_pay_app.group(1))
            rec = await db.first("SELECT * FROM payroll_records WHERE id = ?", (pid,))
            if not rec:
                raise ApiError(404, "Payroll record not found")
            if rec["status"] != "draft":
                raise ApiError(400, f"Only draft payroll records can be approved (current: {rec['status']})")
            await db.run("UPDATE payroll_records SET status = 'approved', updated_at = datetime('now') WHERE id = ?", (pid,))
            return _json_resp(await self._get_payroll_by_id(db, pid))

        m_pay_paid = re.fullmatch(r"/api/v1/payroll/(\d+)/mark-paid", path)
        if m_pay_paid and method == "POST":
            self._require_roles(user, {"admin", "hr"})
            pid = int(m_pay_paid.group(1))
            b = await self._body(request)
            rec = await db.first("SELECT * FROM payroll_records WHERE id = ?", (pid,))
            if not rec:
                raise ApiError(404, "Payroll record not found")
            if rec["status"] == "paid":
                raise ApiError(400, "Payroll record is already paid")
            ref = b.get("payment_reference") or f"PAY-{rec['year']}{int(rec['month']):02d}-{pid:05d}"
            await db.run(
                "UPDATE payroll_records SET status = 'paid', paid_at = datetime('now'), payment_reference = ?, updated_at = datetime('now') WHERE id = ?",
                (ref, pid),
            )
            return _json_resp(await self._get_payroll_by_id(db, pid))

        raise ApiError(404, f"Route not found: {method} {path}")

    def _fmt_att(self, r: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "id": r["id"], "employee_id": r["employee_id"], "employee_code": r["employee_code"],
            "employee_name": _full_name(r), "department_name": r.get("department_name"),
            "work_date": r["work_date"], "clock_in": r.get("clock_in"), "clock_out": r.get("clock_out"),
            "status": r["status"], "work_mode": r["work_mode"],
            "worked_hours": float(r["worked_hours"]), "late_minutes": int(r["late_minutes"]),
            "overtime_hours": float(r["overtime_hours"]), "notes": r.get("notes"),
        }

    def _fmt_leave(self, r: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "id": r["id"], "employee_id": r["employee_id"], "employee_code": r["employee_code"],
            "employee_name": _full_name(r), "department_name": r.get("department_name"),
            "leave_type_id": r["leave_type_id"], "leave_type_name": r["leave_type_name"],
            "is_paid": bool(r["is_paid"]), "start_date": r["start_date"], "end_date": r["end_date"],
            "total_days": float(r["total_days"]), "reason": r["reason"], "status": r["status"],
            "reviewer_id": r.get("reviewer_id"), "reviewer_name": r.get("reviewer_name"),
            "review_comment": r.get("review_comment"), "reviewed_at": r.get("reviewed_at"),
            "created_at": r["created_at"],
        }

    async def _get_leave_by_id(self, db: D1Client, rid: int) -> Dict[str, Any]:
        r = await db.first(
            """SELECT lr.*, e.employee_code, e.first_name, e.last_name, d.name AS department_name,
                      lt.name AS leave_type_name, lt.is_paid,
                      (rv.first_name || ' ' || rv.last_name) AS reviewer_name
               FROM leave_requests lr
               JOIN employees e ON e.id = lr.employee_id
               LEFT JOIN departments d ON d.id = e.department_id
               JOIN leave_types lt ON lt.id = lr.leave_type_id
               LEFT JOIN employees rv ON rv.id = lr.reviewer_id WHERE lr.id = ?""",
            (rid,),
        )
        if not r:
            raise ApiError(404, "Leave request not found")
        return self._fmt_leave(r)
