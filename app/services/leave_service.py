"""Leave types, balances, request workflows, and attendance synchronization."""

from datetime import date, datetime, timedelta
from typing import List, Optional

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import AttendanceRecord, Employee, LeaveBalance, LeaveRequest, LeaveType
from app.schemas import (
    LeaveBalanceResponse,
    LeaveRequestCreate,
    LeaveRequestResponse,
    LeaveReviewRequest,
    LeaveTypeCreate,
    LeaveTypeResponse,
)


def iter_business_days(start_date: date, end_date: date) -> List[date]:
    days: List[date] = []
    cursor = start_date
    while cursor <= end_date:
        if cursor.weekday() < 5:  # Monday=0 .. Friday=4
            days.append(cursor)
        cursor += timedelta(days=1)
    return days


def _balance_to_response(balance: LeaveBalance) -> LeaveBalanceResponse:
    return LeaveBalanceResponse(
        id=balance.id,
        employee_id=balance.employee_id,
        employee_name=balance.employee.full_name,
        leave_type_id=balance.leave_type_id,
        leave_type_code=balance.leave_type.code,
        leave_type_name=balance.leave_type.name,
        is_paid=balance.leave_type.is_paid,
        year=balance.year,
        allocated_days=balance.allocated_days,
        used_days=balance.used_days,
        pending_days=balance.pending_days,
        remaining_days=balance.remaining_days,
    )


def _request_to_response(req: LeaveRequest) -> LeaveRequestResponse:
    return LeaveRequestResponse(
        id=req.id,
        employee_id=req.employee_id,
        employee_code=req.employee.employee_code,
        employee_name=req.employee.full_name,
        department_name=req.employee.department.name if req.employee.department else None,
        leave_type_id=req.leave_type_id,
        leave_type_name=req.leave_type.name,
        is_paid=req.leave_type.is_paid,
        start_date=req.start_date,
        end_date=req.end_date,
        total_days=req.total_days,
        reason=req.reason,
        status=req.status,
        reviewer_id=req.reviewer_id,
        reviewer_name=req.reviewer.full_name if req.reviewer else None,
        review_comment=req.review_comment,
        reviewed_at=req.reviewed_at,
        created_at=req.created_at,
    )


def list_leave_types(db: Session) -> List[LeaveTypeResponse]:
    items = list(
        db.scalars(select(LeaveType).where(LeaveType.is_active.is_(True)).order_by(LeaveType.name)).all()
    )
    return [LeaveTypeResponse.model_validate(lt) for lt in items]


def create_leave_type(db: Session, payload: LeaveTypeCreate) -> LeaveTypeResponse:
    if db.scalar(select(LeaveType).where(LeaveType.code == payload.code)):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Leave type code '{payload.code}' already exists",
        )
    if db.scalar(select(LeaveType).where(LeaveType.name == payload.name.strip())):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Leave type name '{payload.name}' already exists",
        )

    lt = LeaveType(
        code=payload.code,
        name=payload.name.strip(),
        description=payload.description,
        default_days_per_year=payload.default_days_per_year,
        is_paid=payload.is_paid,
        carry_forward=payload.carry_forward,
        is_active=True,
    )
    db.add(lt)
    db.flush()

    # Auto-provision this leave type for all active employees in current year
    current_year = date.today().year
    active_employees = list(
        db.scalars(select(Employee).where(Employee.status != "terminated")).all()
    )
    for emp in active_employees:
        db.add(
            LeaveBalance(
                employee_id=emp.id,
                leave_type_id=lt.id,
                year=current_year,
                allocated_days=float(lt.default_days_per_year),
                used_days=0.0,
                pending_days=0.0,
            )
        )

    db.commit()
    db.refresh(lt)
    return LeaveTypeResponse.model_validate(lt)


def _get_or_create_balance(
    db: Session, employee_id: int, leave_type: LeaveType, year: int
) -> LeaveBalance:
    balance = db.scalar(
        select(LeaveBalance).where(
            LeaveBalance.employee_id == employee_id,
            LeaveBalance.leave_type_id == leave_type.id,
            LeaveBalance.year == year,
        )
    )
    if balance is None:
        balance = LeaveBalance(
            employee_id=employee_id,
            leave_type_id=leave_type.id,
            year=year,
            allocated_days=float(leave_type.default_days_per_year),
            used_days=0.0,
            pending_days=0.0,
        )
        db.add(balance)
        db.flush()
    return balance


def list_leave_balances(
    db: Session, employee_id: int, year: Optional[int] = None
) -> List[LeaveBalanceResponse]:
    target_year = year or date.today().year
    emp = db.get(Employee, employee_id)
    if emp is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Employee not found")

    leave_types = list(
        db.scalars(select(LeaveType).where(LeaveType.is_active.is_(True)).order_by(LeaveType.name)).all()
    )
    balances: List[LeaveBalance] = []
    for lt in leave_types:
        balances.append(_get_or_create_balance(db, employee_id, lt, target_year))
    db.commit()
    for b in balances:
        db.refresh(b)
    return [_balance_to_response(b) for b in balances]


def list_leave_requests(
    db: Session,
    employee_id: Optional[int] = None,
    req_status: Optional[str] = None,
    department_id: Optional[int] = None,
) -> List[LeaveRequestResponse]:
    stmt = (
        select(LeaveRequest)
        .join(Employee, LeaveRequest.employee_id == Employee.id)
        .order_by(LeaveRequest.created_at.desc())
    )
    if employee_id is not None:
        stmt = stmt.where(LeaveRequest.employee_id == employee_id)
    if req_status:
        stmt = stmt.where(LeaveRequest.status == req_status.strip().lower())
    if department_id is not None:
        stmt = stmt.where(Employee.department_id == department_id)
    items = list(db.scalars(stmt).all())
    return [_request_to_response(r) for r in items]


def submit_leave_request(
    db: Session, employee_id: int, payload: LeaveRequestCreate
) -> LeaveRequestResponse:
    emp = db.get(Employee, employee_id)
    if emp is None or emp.status == "terminated":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Active employee not found")

    leave_type = db.get(LeaveType, payload.leave_type_id)
    if leave_type is None or not leave_type.is_active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Leave type not found")

    if payload.end_date < payload.start_date:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="End date must be on or after start date",
        )

    business_days = iter_business_days(payload.start_date, payload.end_date)
    if not business_days:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Leave range must include at least one working weekday (Mon-Fri)",
        )
    total_days = float(len(business_days))

    # Check overlapping pending/approved requests
    overlap = db.scalar(
        select(LeaveRequest).where(
            LeaveRequest.employee_id == employee_id,
            LeaveRequest.status.in_(["pending", "approved"]),
            LeaveRequest.start_date <= payload.end_date,
            LeaveRequest.end_date >= payload.start_date,
        )
    )
    if overlap is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Overlaps with existing {overlap.status} leave request (#{overlap.id})",
        )

    balance = _get_or_create_balance(db, employee_id, leave_type, payload.start_date.year)
    if leave_type.is_paid and balance.remaining_days < total_days:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Insufficient {leave_type.name} balance: requested {total_days} day(s), "
                f"available {balance.remaining_days} day(s)"
            ),
        )

    balance.pending_days = round(balance.pending_days + total_days, 2)
    req = LeaveRequest(
        employee_id=employee_id,
        leave_type_id=leave_type.id,
        start_date=payload.start_date,
        end_date=payload.end_date,
        total_days=total_days,
        reason=payload.reason.strip(),
        status="pending",
    )
    db.add(req)
    db.commit()
    db.refresh(req)
    return _request_to_response(req)


def review_leave_request(
    db: Session,
    request_id: int,
    reviewer: Employee,
    payload: LeaveReviewRequest,
) -> LeaveRequestResponse:
    req = db.get(LeaveRequest, request_id)
    if req is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Leave request not found")

    if req.status != "pending":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Only pending requests can be reviewed (current status: {req.status})",
        )

    balance = _get_or_create_balance(db, req.employee_id, req.leave_type, req.start_date.year)
    balance.pending_days = round(max(0.0, balance.pending_days - req.total_days), 2)

    if payload.action == "approve":
        req.status = "approved"
        balance.used_days = round(balance.used_days + req.total_days, 2)
        # Sync approved leave days into AttendanceRecord
        for day in iter_business_days(req.start_date, req.end_date):
            att = db.scalar(
                select(AttendanceRecord).where(
                    AttendanceRecord.employee_id == req.employee_id,
                    AttendanceRecord.work_date == day,
                )
            )
            if att is None:
                db.add(
                    AttendanceRecord(
                        employee_id=req.employee_id,
                        work_date=day,
                        status="on_leave",
                        work_mode="office",
                        worked_hours=0.0,
                        late_minutes=0,
                        overtime_hours=0.0,
                        notes=f"Approved {req.leave_type.name} (#{req.id})",
                    )
                )
            else:
                att.status = "on_leave"
                att.notes = f"Approved {req.leave_type.name} (#{req.id})"
    else:
        req.status = "rejected"

    req.reviewer_id = reviewer.id
    req.review_comment = payload.comment
    req.reviewed_at = datetime.utcnow()

    db.commit()
    db.refresh(req)
    return _request_to_response(req)


def cancel_leave_request(
    db: Session, request_id: int, actor: Employee
) -> LeaveRequestResponse:
    req = db.get(LeaveRequest, request_id)
    if req is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Leave request not found")

    if actor.role not in {"admin", "hr"} and req.employee_id != actor.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only cancel your own leave requests",
        )

    if req.status not in {"pending", "approved"}:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Cannot cancel a leave request with status '{req.status}'",
        )

    balance = _get_or_create_balance(db, req.employee_id, req.leave_type, req.start_date.year)
    if req.status == "pending":
        balance.pending_days = round(max(0.0, balance.pending_days - req.total_days), 2)
    elif req.status == "approved":
        balance.used_days = round(max(0.0, balance.used_days - req.total_days), 2)
        for day in iter_business_days(req.start_date, req.end_date):
            att = db.scalar(
                select(AttendanceRecord).where(
                    AttendanceRecord.employee_id == req.employee_id,
                    AttendanceRecord.work_date == day,
                    AttendanceRecord.status == "on_leave",
                )
            )
            if att is not None:
                db.delete(att)

    req.status = "cancelled"
    db.commit()
    db.refresh(req)
    return _request_to_response(req)
