"""Attendance management REST API endpoints."""

from datetime import date
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import Employee
from app.schemas import (
    AttendanceMarkRequest,
    AttendanceResponse,
    AttendanceSummaryResponse,
    ClockInRequest,
    ClockOutRequest,
)
from app.security import get_current_user, require_roles
from app.services import attendance_service

router = APIRouter(prefix="/api/v1/attendance", tags=["Attendance"])


@router.post("/clock-in", response_model=AttendanceResponse, status_code=status.HTTP_201_CREATED)
def clock_in(
    payload: ClockInRequest,
    current_user: Employee = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AttendanceResponse:
    target_id = payload.employee_id or current_user.id
    if target_id != current_user.id and current_user.role not in {"admin", "hr"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only HR or Admin can clock in another employee",
        )
    return attendance_service.clock_in(db, target_id, payload)


@router.post("/clock-out", response_model=AttendanceResponse)
def clock_out(
    payload: ClockOutRequest,
    current_user: Employee = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AttendanceResponse:
    target_id = payload.employee_id or current_user.id
    if target_id != current_user.id and current_user.role not in {"admin", "hr"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only HR or Admin can clock out another employee",
        )
    return attendance_service.clock_out(db, target_id, payload)


@router.post("/mark", response_model=AttendanceResponse)
def mark_attendance(
    payload: AttendanceMarkRequest,
    _hr: Employee = Depends(require_roles(["admin", "hr"])),
    db: Session = Depends(get_db),
) -> AttendanceResponse:
    return attendance_service.mark_attendance(db, payload)


@router.get("", response_model=List[AttendanceResponse])
def list_attendance(
    employee_id: Optional[int] = Query(default=None),
    department_id: Optional[int] = Query(default=None),
    date_from: Optional[date] = Query(default=None),
    date_to: Optional[date] = Query(default=None),
    att_status: Optional[str] = Query(default=None, alias="status"),
    current_user: Employee = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> List[AttendanceResponse]:
    effective_employee_id = employee_id
    if current_user.role == "employee":
        effective_employee_id = current_user.id
    return attendance_service.list_attendance(
        db,
        employee_id=effective_employee_id,
        department_id=department_id,
        date_from=date_from,
        date_to=date_to,
        att_status=att_status,
    )


@router.get("/summary", response_model=AttendanceSummaryResponse)
def attendance_summary(
    year: int = Query(default_factory=lambda: date.today().year, ge=2000, le=2100),
    month: int = Query(default_factory=lambda: date.today().month, ge=1, le=12),
    employee_id: Optional[int] = Query(default=None),
    department_id: Optional[int] = Query(default=None),
    current_user: Employee = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AttendanceSummaryResponse:
    effective_employee_id = current_user.id if current_user.role == "employee" else employee_id
    return attendance_service.get_monthly_summary(
        db,
        year=year,
        month=month,
        employee_id=effective_employee_id,
        department_id=department_id,
    )


@router.get("/export")
def export_attendance_csv(
    employee_id: Optional[int] = Query(default=None),
    department_id: Optional[int] = Query(default=None),
    date_from: Optional[date] = Query(default=None),
    date_to: Optional[date] = Query(default=None),
    _staff: Employee = Depends(require_roles(["admin", "hr", "manager"])),
    db: Session = Depends(get_db),
) -> Response:
    csv_data = attendance_service.export_attendance_csv(
        db,
        employee_id=employee_id,
        department_id=department_id,
        date_from=date_from,
        date_to=date_to,
    )
    return Response(
        content=csv_data,
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="attendance_report.csv"'},
    )
