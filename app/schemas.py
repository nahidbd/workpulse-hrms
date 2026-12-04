"""Pydantic v2 request and response schemas for WorkPulse HRMS."""

from datetime import date, datetime
from typing import Dict, List, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator


# ---------------------------------------------------------------------------
# Auth Schemas
# ---------------------------------------------------------------------------
class LoginRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=150)
    password: str = Field(..., min_length=4, max_length=128)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(..., min_length=4, max_length=128)
    new_password: str = Field(..., min_length=6, max_length=128)


class UserProfile(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    employee_code: str
    first_name: str
    last_name: str
    full_name: str
    email: str
    role: str
    job_title: str
    department_id: Optional[int] = None
    department_name: Optional[str] = None
    status: str


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserProfile


# ---------------------------------------------------------------------------
# Department Schemas
# ---------------------------------------------------------------------------
class DepartmentCreate(BaseModel):
    code: str = Field(..., min_length=2, max_length=20)
    name: str = Field(..., min_length=2, max_length=120)
    description: Optional[str] = None
    annual_budget: float = Field(default=0.0, ge=0.0)
    manager_id: Optional[int] = None

    @field_validator("code")
    @classmethod
    def normalize_code(cls, v: str) -> str:
        return v.strip().upper()


class DepartmentUpdate(BaseModel):
    code: Optional[str] = Field(default=None, min_length=2, max_length=20)
    name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    description: Optional[str] = None
    annual_budget: Optional[float] = Field(default=None, ge=0.0)
    manager_id: Optional[int] = None
    is_active: Optional[bool] = None

    @field_validator("code")
    @classmethod
    def normalize_code(cls, v: Optional[str]) -> Optional[str]:
        return v.strip().upper() if v is not None else None


class DepartmentResponse(BaseModel):
    id: int
    code: str
    name: str
    description: Optional[str] = None
    annual_budget: float
    manager_id: Optional[int] = None
    manager_name: Optional[str] = None
    employee_count: int = 0
    monthly_payroll_estimate: float = 0.0
    is_active: bool
    created_at: datetime


# ---------------------------------------------------------------------------
# Employee Schemas
# ---------------------------------------------------------------------------
VALID_ROLES = {"admin", "hr", "manager", "employee"}
VALID_EMPLOYMENT_TYPES = {"full_time", "part_time", "contract", "intern"}
VALID_EMPLOYEE_STATUSES = {"active", "on_leave", "suspended", "terminated"}


class EmployeeCreate(BaseModel):
    employee_code: Optional[str] = Field(default=None, max_length=30)
    first_name: str = Field(..., min_length=1, max_length=80)
    last_name: str = Field(..., min_length=1, max_length=80)
    email: str = Field(..., min_length=5, max_length=150)
    phone: Optional[str] = Field(default=None, max_length=40)
    password: str = Field(default="Welcome@123", min_length=6, max_length=128)
    role: str = Field(default="employee")
    job_title: str = Field(..., min_length=2, max_length=120)
    employment_type: str = Field(default="full_time")
    status: str = Field(default="active")
    hire_date: date = Field(default_factory=date.today)
    department_id: Optional[int] = None
    manager_id: Optional[int] = None

    base_salary: float = Field(..., gt=0.0)
    housing_allowance: float = Field(default=0.0, ge=0.0)
    transport_allowance: float = Field(default=0.0, ge=0.0)
    medical_allowance: float = Field(default=0.0, ge=0.0)
    tax_rate: float = Field(default=10.0, ge=0.0, le=60.0)
    pf_rate: float = Field(default=5.0, ge=0.0, le=30.0)
    standard_daily_hours: float = Field(default=8.0, gt=0.0, le=16.0)
    bank_account: Optional[str] = Field(default=None, max_length=80)

    @field_validator("email")
    @classmethod
    def validate_email(cls, v: str) -> str:
        email = v.strip().lower()
        if "@" not in email or "." not in email.split("@")[-1]:
            raise ValueError("Invalid email address")
        return email

    @field_validator("role")
    @classmethod
    def validate_role(cls, v: str) -> str:
        val = v.strip().lower()
        if val not in VALID_ROLES:
            raise ValueError(f"Role must be one of {sorted(VALID_ROLES)}")
        return val

    @field_validator("employment_type")
    @classmethod
    def validate_emp_type(cls, v: str) -> str:
        val = v.strip().lower()
        if val not in VALID_EMPLOYMENT_TYPES:
            raise ValueError(f"Employment type must be one of {sorted(VALID_EMPLOYMENT_TYPES)}")
        return val

    @field_validator("status")
    @classmethod
    def validate_status(cls, v: str) -> str:
        val = v.strip().lower()
        if val not in VALID_EMPLOYEE_STATUSES:
            raise ValueError(f"Status must be one of {sorted(VALID_EMPLOYEE_STATUSES)}")
        return val


class EmployeeUpdate(BaseModel):
    first_name: Optional[str] = Field(default=None, min_length=1, max_length=80)
    last_name: Optional[str] = Field(default=None, min_length=1, max_length=80)
    email: Optional[str] = Field(default=None, min_length=5, max_length=150)
    phone: Optional[str] = Field(default=None, max_length=40)
    role: Optional[str] = None
    job_title: Optional[str] = Field(default=None, min_length=2, max_length=120)
    employment_type: Optional[str] = None
    status: Optional[str] = None
    hire_date: Optional[date] = None
    department_id: Optional[int] = None
    manager_id: Optional[int] = None

    base_salary: Optional[float] = Field(default=None, gt=0.0)
    housing_allowance: Optional[float] = Field(default=None, ge=0.0)
    transport_allowance: Optional[float] = Field(default=None, ge=0.0)
    medical_allowance: Optional[float] = Field(default=None, ge=0.0)
    tax_rate: Optional[float] = Field(default=None, ge=0.0, le=60.0)
    pf_rate: Optional[float] = Field(default=None, ge=0.0, le=30.0)
    standard_daily_hours: Optional[float] = Field(default=None, gt=0.0, le=16.0)
    bank_account: Optional[str] = Field(default=None, max_length=80)

    @field_validator("role")
    @classmethod
    def validate_role(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        val = v.strip().lower()
        if val not in VALID_ROLES:
            raise ValueError(f"Role must be one of {sorted(VALID_ROLES)}")
        return val

    @field_validator("employment_type")
    @classmethod
    def validate_emp_type(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        val = v.strip().lower()
        if val not in VALID_EMPLOYMENT_TYPES:
            raise ValueError(f"Employment type must be one of {sorted(VALID_EMPLOYMENT_TYPES)}")
        return val

    @field_validator("status")
    @classmethod
    def validate_status(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        val = v.strip().lower()
        if val not in VALID_EMPLOYEE_STATUSES:
            raise ValueError(f"Status must be one of {sorted(VALID_EMPLOYEE_STATUSES)}")
        return val


class EmployeeResponse(BaseModel):
    id: int
    employee_code: str
    first_name: str
    last_name: str
    full_name: str
    email: str
    phone: Optional[str] = None
    role: str
    job_title: str
    employment_type: str
    status: str
    hire_date: date
    department_id: Optional[int] = None
    department_name: Optional[str] = None
    manager_id: Optional[int] = None
    manager_name: Optional[str] = None
    base_salary: float
    housing_allowance: float
    transport_allowance: float
    medical_allowance: float
    tax_rate: float
    pf_rate: float
    standard_daily_hours: float
    bank_account: Optional[str] = None
    created_at: datetime


# ---------------------------------------------------------------------------
# Attendance Schemas
# ---------------------------------------------------------------------------
VALID_ATTENDANCE_STATUSES = {"present", "late", "half_day", "absent", "on_leave", "holiday"}
VALID_WORK_MODES = {"office", "remote", "field"}


class ClockInRequest(BaseModel):
    employee_id: Optional[int] = None
    work_mode: str = Field(default="office")
    notes: Optional[str] = None
    timestamp: Optional[datetime] = None

    @field_validator("work_mode")
    @classmethod
    def validate_mode(cls, v: str) -> str:
        val = v.strip().lower()
        if val not in VALID_WORK_MODES:
            raise ValueError(f"Work mode must be one of {sorted(VALID_WORK_MODES)}")
        return val


class ClockOutRequest(BaseModel):
    employee_id: Optional[int] = None
    notes: Optional[str] = None
    timestamp: Optional[datetime] = None


class AttendanceMarkRequest(BaseModel):
    employee_id: int
    work_date: date
    status: str = Field(default="present")
    work_mode: str = Field(default="office")
    clock_in: Optional[datetime] = None
    clock_out: Optional[datetime] = None
    notes: Optional[str] = None

    @field_validator("status")
    @classmethod
    def validate_status(cls, v: str) -> str:
        val = v.strip().lower()
        if val not in VALID_ATTENDANCE_STATUSES:
            raise ValueError(f"Status must be one of {sorted(VALID_ATTENDANCE_STATUSES)}")
        return val

    @field_validator("work_mode")
    @classmethod
    def validate_mode(cls, v: str) -> str:
        val = v.strip().lower()
        if val not in VALID_WORK_MODES:
            raise ValueError(f"Work mode must be one of {sorted(VALID_WORK_MODES)}")
        return val


class AttendanceResponse(BaseModel):
    id: int
    employee_id: int
    employee_code: str
    employee_name: str
    department_name: Optional[str] = None
    work_date: date
    clock_in: Optional[datetime] = None
    clock_out: Optional[datetime] = None
    status: str
    work_mode: str
    worked_hours: float
    late_minutes: int
    overtime_hours: float
    notes: Optional[str] = None


class AttendanceSummaryResponse(BaseModel):
    year: int
    month: int
    total_records: int
    present_days: int
    late_days: int
    half_days: int
    absent_days: int
    on_leave_days: int
    total_worked_hours: float
    total_overtime_hours: float
    average_daily_hours: float


# ---------------------------------------------------------------------------
# Leave Management Schemas
# ---------------------------------------------------------------------------
class LeaveTypeCreate(BaseModel):
    code: str = Field(..., min_length=2, max_length=20)
    name: str = Field(..., min_length=2, max_length=80)
    description: Optional[str] = None
    default_days_per_year: int = Field(default=12, ge=0, le=365)
    is_paid: bool = True
    carry_forward: bool = False

    @field_validator("code")
    @classmethod
    def normalize_code(cls, v: str) -> str:
        return v.strip().upper()


class LeaveTypeResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    code: str
    name: str
    description: Optional[str] = None
    default_days_per_year: int
    is_paid: bool
    carry_forward: bool
    is_active: bool


class LeaveBalanceResponse(BaseModel):
    id: int
    employee_id: int
    employee_name: str
    leave_type_id: int
    leave_type_code: str
    leave_type_name: str
    is_paid: bool
    year: int
    allocated_days: float
    used_days: float
    pending_days: float
    remaining_days: float


class LeaveRequestCreate(BaseModel):
    employee_id: Optional[int] = None
    leave_type_id: int
    start_date: date
    end_date: date
    reason: str = Field(..., min_length=3, max_length=500)


class LeaveReviewRequest(BaseModel):
    action: str = Field(..., description="'approve' or 'reject'")
    comment: Optional[str] = Field(default=None, max_length=500)

    @field_validator("action")
    @classmethod
    def validate_action(cls, v: str) -> str:
        val = v.strip().lower()
        if val not in {"approve", "reject"}:
            raise ValueError("Action must be 'approve' or 'reject'")
        return val


class LeaveRequestResponse(BaseModel):
    id: int
    employee_id: int
    employee_code: str
    employee_name: str
    department_name: Optional[str] = None
    leave_type_id: int
    leave_type_name: str
    is_paid: bool
    start_date: date
    end_date: date
    total_days: float
    reason: str
    status: str
    reviewer_id: Optional[int] = None
    reviewer_name: Optional[str] = None
    review_comment: Optional[str] = None
    reviewed_at: Optional[datetime] = None
    created_at: datetime


# ---------------------------------------------------------------------------
# Payroll Schemas
# ---------------------------------------------------------------------------
class PayrollGenerateRequest(BaseModel):
    employee_id: int
    year: int = Field(..., ge=2000, le=2100)
    month: int = Field(..., ge=1, le=12)
    bonus: float = Field(default=0.0, ge=0.0)
    other_deductions: float = Field(default=0.0, ge=0.0)
    notes: Optional[str] = None
    overwrite: bool = False


class PayrollBulkGenerateRequest(BaseModel):
    year: int = Field(..., ge=2000, le=2100)
    month: int = Field(..., ge=1, le=12)
    department_id: Optional[int] = None
    overwrite: bool = False


class PayrollStatusUpdateRequest(BaseModel):
    payment_reference: Optional[str] = Field(default=None, max_length=100)
    notes: Optional[str] = Field(default=None, max_length=500)


class PayrollResponse(BaseModel):
    id: int
    employee_id: int
    employee_code: str
    employee_name: str
    job_title: str
    department_name: Optional[str] = None
    bank_account: Optional[str] = None
    year: int
    month: int
    working_days: int
    present_days: int
    late_days: int
    paid_leave_days: float
    unpaid_leave_days: float
    absent_days: int
    overtime_hours: float
    base_salary: float
    allowances_total: float
    overtime_pay: float
    bonus: float
    gross_salary: float
    unpaid_leave_deduction: float
    tax_deduction: float
    pf_deduction: float
    other_deductions: float
    total_deductions: float
    net_salary: float
    status: str
    paid_at: Optional[datetime] = None
    payment_reference: Optional[str] = None
    notes: Optional[str] = None
    created_at: datetime


class PayrollSummaryResponse(BaseModel):
    year: int
    month: int
    employee_count: int
    total_gross: float
    total_deductions: float
    total_net: float
    total_overtime_pay: float
    status_breakdown: Dict[str, int]


# ---------------------------------------------------------------------------
# Dashboard Schemas
# ---------------------------------------------------------------------------
class DepartmentBreakdownItem(BaseModel):
    department_id: int
    department_code: str
    department_name: str
    employee_count: int
    present_today: int
    monthly_base_payroll: float


class DashboardSummaryResponse(BaseModel):
    total_departments: int
    total_employees: int
    active_employees: int
    present_today: int
    late_today: int
    on_leave_today: int
    pending_leave_requests: int
    current_month_payroll_net: float
    current_month_payroll_count: int
    department_breakdown: List[DepartmentBreakdownItem]
