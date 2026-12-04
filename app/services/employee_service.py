"""Employee management business logic."""

from datetime import date
from typing import List, Optional

from fastapi import HTTPException, status
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.models import Department, Employee, LeaveBalance, LeaveType
from app.schemas import EmployeeCreate, EmployeeResponse, EmployeeUpdate
from app.security import hash_password


def _to_response(emp: Employee) -> EmployeeResponse:
    return EmployeeResponse(
        id=emp.id,
        employee_code=emp.employee_code,
        first_name=emp.first_name,
        last_name=emp.last_name,
        full_name=emp.full_name,
        email=emp.email,
        phone=emp.phone,
        role=emp.role,
        job_title=emp.job_title,
        employment_type=emp.employment_type,
        status=emp.status,
        hire_date=emp.hire_date,
        department_id=emp.department_id,
        department_name=emp.department.name if emp.department else None,
        manager_id=emp.manager_id,
        manager_name=emp.manager.full_name if emp.manager else None,
        base_salary=emp.base_salary,
        housing_allowance=emp.housing_allowance,
        transport_allowance=emp.transport_allowance,
        medical_allowance=emp.medical_allowance,
        tax_rate=emp.tax_rate,
        pf_rate=emp.pf_rate,
        standard_daily_hours=emp.standard_daily_hours,
        bank_account=emp.bank_account,
        created_at=emp.created_at,
    )


def _generate_employee_code(db: Session) -> str:
    max_id = db.scalar(select(func.max(Employee.id))) or 0
    candidate_num = max_id + 1
    while True:
        code = f"EMP-{candidate_num:04d}"
        exists = db.scalar(select(Employee.id).where(Employee.employee_code == code))
        if not exists:
            return code
        candidate_num += 1


def initialize_leave_balances_for_employee(
    db: Session, employee_id: int, year: Optional[int] = None
) -> None:
    """Provision annual leave balances for all active leave types for an employee."""
    target_year = year or date.today().year
    leave_types = list(
        db.scalars(select(LeaveType).where(LeaveType.is_active.is_(True))).all()
    )
    for lt in leave_types:
        existing = db.scalar(
            select(LeaveBalance).where(
                LeaveBalance.employee_id == employee_id,
                LeaveBalance.leave_type_id == lt.id,
                LeaveBalance.year == target_year,
            )
        )
        if existing is None:
            db.add(
                LeaveBalance(
                    employee_id=employee_id,
                    leave_type_id=lt.id,
                    year=target_year,
                    allocated_days=float(lt.default_days_per_year),
                    used_days=0.0,
                    pending_days=0.0,
                )
            )


def list_employees(
    db: Session,
    department_id: Optional[int] = None,
    emp_status: Optional[str] = None,
    search: Optional[str] = None,
) -> List[EmployeeResponse]:
    stmt = select(Employee).order_by(Employee.employee_code.asc())
    if department_id is not None:
        stmt = stmt.where(Employee.department_id == department_id)
    if emp_status:
        stmt = stmt.where(Employee.status == emp_status.strip().lower())
    if search:
        pattern = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                Employee.first_name.ilike(pattern),
                Employee.last_name.ilike(pattern),
                Employee.email.ilike(pattern),
                Employee.employee_code.ilike(pattern),
                Employee.job_title.ilike(pattern),
            )
        )
    employees = list(db.scalars(stmt).all())
    return [_to_response(e) for e in employees]


def get_employee(db: Session, employee_id: int) -> EmployeeResponse:
    emp = db.get(Employee, employee_id)
    if emp is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Employee not found")
    return _to_response(emp)


def create_employee(db: Session, payload: EmployeeCreate) -> EmployeeResponse:
    if db.scalar(select(Employee).where(Employee.email == payload.email)):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Employee with email '{payload.email}' already exists",
        )

    code = payload.employee_code.strip().upper() if payload.employee_code else _generate_employee_code(db)
    if db.scalar(select(Employee).where(Employee.employee_code == code)):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Employee code '{code}' already exists",
        )

    if payload.department_id is not None and db.get(Department, payload.department_id) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Department not found")

    if payload.manager_id is not None and db.get(Employee, payload.manager_id) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Manager not found")

    emp = Employee(
        employee_code=code,
        first_name=payload.first_name.strip(),
        last_name=payload.last_name.strip(),
        email=payload.email,
        phone=payload.phone,
        password_hash=hash_password(payload.password),
        role=payload.role,
        job_title=payload.job_title.strip(),
        employment_type=payload.employment_type,
        status=payload.status,
        hire_date=payload.hire_date,
        department_id=payload.department_id,
        manager_id=payload.manager_id,
        base_salary=payload.base_salary,
        housing_allowance=payload.housing_allowance,
        transport_allowance=payload.transport_allowance,
        medical_allowance=payload.medical_allowance,
        tax_rate=payload.tax_rate,
        pf_rate=payload.pf_rate,
        standard_daily_hours=payload.standard_daily_hours,
        bank_account=payload.bank_account,
    )
    db.add(emp)
    db.flush()
    initialize_leave_balances_for_employee(db, emp.id, date.today().year)
    db.commit()
    db.refresh(emp)
    return _to_response(emp)


def update_employee(db: Session, employee_id: int, payload: EmployeeUpdate) -> EmployeeResponse:
    emp = db.get(Employee, employee_id)
    if emp is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Employee not found")

    if payload.email is not None:
        normalized_email = payload.email.strip().lower()
        if normalized_email != emp.email:
            dup = db.scalar(select(Employee).where(Employee.email == normalized_email))
            if dup:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Email '{normalized_email}' is already in use",
                )
            emp.email = normalized_email

    if payload.department_id is not None:
        if db.get(Department, payload.department_id) is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Department not found"
            )
        emp.department_id = payload.department_id

    if payload.manager_id is not None:
        if payload.manager_id == employee_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Employee cannot be their own manager",
            )
        if db.get(Employee, payload.manager_id) is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Manager not found")
        emp.manager_id = payload.manager_id

    simple_fields = [
        "first_name",
        "last_name",
        "phone",
        "role",
        "job_title",
        "employment_type",
        "status",
        "hire_date",
        "base_salary",
        "housing_allowance",
        "transport_allowance",
        "medical_allowance",
        "tax_rate",
        "pf_rate",
        "standard_daily_hours",
        "bank_account",
    ]
    for field_name in simple_fields:
        value = getattr(payload, field_name)
        if value is not None:
            setattr(emp, field_name, value.strip() if isinstance(value, str) else value)

    db.commit()
    db.refresh(emp)
    return _to_response(emp)


def terminate_employee(db: Session, employee_id: int) -> EmployeeResponse:
    emp = db.get(Employee, employee_id)
    if emp is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Employee not found")
    emp.status = "terminated"
    db.commit()
    db.refresh(emp)
    return _to_response(emp)
