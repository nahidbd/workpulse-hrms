"""Attendance tracking, shift compliance, overtime calculation, and CSV export."""

import calendar
import csv
import io
from datetime import date, datetime, timedelta
from typing import List, Optional, Tuple

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.models import AttendanceRecord, Employee
from app.schemas import (
    AttendanceMarkRequest,
    AttendanceResponse,
    AttendanceSummaryResponse,
    ClockInRequest,
    ClockOutRequest,
)


def _to_response(record: AttendanceRecord) -> AttendanceResponse:
    emp = record.employee
    return AttendanceResponse(
        id=record.id,
        employee_id=record.employee_id,
        employee_code=emp.employee_code,
        employee_name=emp.full_name,
        department_name=emp.department.name if emp.department else None,
        work_date=record.work_date,
        clock_in=record.clock_in,
        clock_out=record.clock_out,
        status=record.status,
        work_mode=record.work_mode,
        worked_hours=record.worked_hours,
        late_minutes=record.late_minutes,
        overtime_hours=record.overtime_hours,
        notes=record.notes,
    )


def compute_shift_metrics(
    work_date: date,
    clock_in: Optional[datetime],
    clock_out: Optional[datetime],
    standard_daily_hours: float,
) -> Tuple[int, float, float, str]:
    """Return (late_minutes, worked_hours, overtime_hours, derived_status)."""
    late_minutes = 0
    worked_hours = 0.0
    overtime_hours = 0.0
    derived_status = "present"

    if clock_in is not None:
        shift_start_dt = datetime.combine(work_date, settings.shift_start)
        grace_cutoff = shift_start_dt + timedelta(minutes=settings.late_grace_minutes)
        if clock_in > grace_cutoff:
            late_minutes = int((clock_in - shift_start_dt).total_seconds() // 60)
            derived_status = "late"

    if clock_in is not None and clock_out is not None:
        if clock_out < clock_in:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Clock-out time cannot be earlier than clock-in time",
            )
        duration_hours = (clock_out - clock_in).total_seconds() / 3600.0
        worked_hours = round(duration_hours, 2)
        overtime_hours = round(max(0.0, worked_hours - standard_daily_hours), 2)
        if worked_hours < (standard_daily_hours / 2.0):
            derived_status = "half_day"

    return late_minutes, worked_hours, overtime_hours, derived_status


def clock_in(db: Session, employee_id: int, payload: ClockInRequest) -> AttendanceResponse:
    emp = db.get(Employee, employee_id)
    if emp is None or emp.status == "terminated":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Active employee not found")

    now = payload.timestamp or datetime.now().replace(microsecond=0)
    work_date = now.date()

    existing = db.scalar(
        select(AttendanceRecord).where(
            AttendanceRecord.employee_id == employee_id,
            AttendanceRecord.work_date == work_date,
        )
    )
    if existing is not None:
        if existing.status == "on_leave":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Employee is marked on approved leave for this date",
            )
        if existing.clock_in is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Employee already clocked in on {work_date.isoformat()}",
            )

    late_minutes, _, _, derived_status = compute_shift_metrics(
        work_date, now, None, emp.standard_daily_hours
    )

    record = existing or AttendanceRecord(employee_id=employee_id, work_date=work_date)
    record.clock_in = now
    record.work_mode = payload.work_mode
    record.late_minutes = late_minutes
    record.status = derived_status
    if payload.notes:
        record.notes = payload.notes

    if existing is None:
        db.add(record)

    db.commit()
    db.refresh(record)
    return _to_response(record)


def clock_out(db: Session, employee_id: int, payload: ClockOutRequest) -> AttendanceResponse:
    emp = db.get(Employee, employee_id)
    if emp is None or emp.status == "terminated":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Active employee not found")

    now = payload.timestamp or datetime.now().replace(microsecond=0)
    work_date = now.date()

    record = db.scalar(
        select(AttendanceRecord).where(
            AttendanceRecord.employee_id == employee_id,
            AttendanceRecord.work_date == work_date,
        )
    )
    if record is None or record.clock_in is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"No active clock-in found for {work_date.isoformat()}",
        )
    if record.clock_out is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Employee already clocked out on {work_date.isoformat()}",
        )

    late_minutes, worked_hours, overtime_hours, derived_status = compute_shift_metrics(
        work_date, record.clock_in, now, emp.standard_daily_hours
    )
    record.clock_out = now
    record.late_minutes = late_minutes
    record.worked_hours = worked_hours
    record.overtime_hours = overtime_hours
    record.status = derived_status
    if payload.notes:
        record.notes = f"{record.notes} | {payload.notes}" if record.notes else payload.notes

    db.commit()
    db.refresh(record)
    return _to_response(record)


def mark_attendance(db: Session, payload: AttendanceMarkRequest) -> AttendanceResponse:
    emp = db.get(Employee, payload.employee_id)
    if emp is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Employee not found")

    late_minutes = 0
    worked_hours = 0.0
    overtime_hours = 0.0
    final_status = payload.status

    if payload.clock_in is not None:
        late_minutes, worked_hours, overtime_hours, derived = compute_shift_metrics(
            payload.work_date, payload.clock_in, payload.clock_out, emp.standard_daily_hours
        )
        if payload.status == "present" and derived in {"late", "half_day"}:
            final_status = derived

    record = db.scalar(
        select(AttendanceRecord).where(
            AttendanceRecord.employee_id == payload.employee_id,
            AttendanceRecord.work_date == payload.work_date,
        )
    )
    if record is None:
        record = AttendanceRecord(employee_id=payload.employee_id, work_date=payload.work_date)
        db.add(record)

    record.clock_in = payload.clock_in
    record.clock_out = payload.clock_out
    record.status = final_status
    record.work_mode = payload.work_mode
    record.late_minutes = late_minutes
    record.worked_hours = worked_hours
    record.overtime_hours = overtime_hours
    record.notes = payload.notes

    db.commit()
    db.refresh(record)
    return _to_response(record)


def list_attendance(
    db: Session,
    employee_id: Optional[int] = None,
    department_id: Optional[int] = None,
    date_from: Optional[date] = None,
    date_to: Optional[date] = None,
    att_status: Optional[str] = None,
) -> List[AttendanceResponse]:
    stmt = (
        select(AttendanceRecord)
        .join(Employee, AttendanceRecord.employee_id == Employee.id)
        .order_by(AttendanceRecord.work_date.desc(), Employee.employee_code.asc())
    )
    if employee_id is not None:
        stmt = stmt.where(AttendanceRecord.employee_id == employee_id)
    if department_id is not None:
        stmt = stmt.where(Employee.department_id == department_id)
    if date_from is not None:
        stmt = stmt.where(AttendanceRecord.work_date >= date_from)
    if date_to is not None:
        stmt = stmt.where(AttendanceRecord.work_date <= date_to)
    if att_status:
        stmt = stmt.where(AttendanceRecord.status == att_status.strip().lower())

    records = list(db.scalars(stmt).all())
    return [_to_response(r) for r in records]


def get_monthly_summary(
    db: Session,
    year: int,
    month: int,
    employee_id: Optional[int] = None,
    department_id: Optional[int] = None,
) -> AttendanceSummaryResponse:
    last_day = calendar.monthrange(year, month)[1]
    start = date(year, month, 1)
    end = date(year, month, last_day)

    records = list_attendance(
        db,
        employee_id=employee_id,
        department_id=department_id,
        date_from=start,
        date_to=end,
    )
    present_days = sum(1 for r in records if r.status == "present")
    late_days = sum(1 for r in records if r.status == "late")
    half_days = sum(1 for r in records if r.status == "half_day")
    absent_days = sum(1 for r in records if r.status == "absent")
    on_leave_days = sum(1 for r in records if r.status == "on_leave")
    total_worked = round(sum(r.worked_hours for r in records), 2)
    total_overtime = round(sum(r.overtime_hours for r in records), 2)
    worked_entries = sum(1 for r in records if r.worked_hours > 0)
    avg_hours = round(total_worked / worked_entries, 2) if worked_entries > 0 else 0.0

    return AttendanceSummaryResponse(
        year=year,
        month=month,
        total_records=len(records),
        present_days=present_days,
        late_days=late_days,
        half_days=half_days,
        absent_days=absent_days,
        on_leave_days=on_leave_days,
        total_worked_hours=total_worked,
        total_overtime_hours=total_overtime,
        average_daily_hours=avg_hours,
    )


def export_attendance_csv(
    db: Session,
    employee_id: Optional[int] = None,
    department_id: Optional[int] = None,
    date_from: Optional[date] = None,
    date_to: Optional[date] = None,
) -> str:
    records = list_attendance(
        db,
        employee_id=employee_id,
        department_id=department_id,
        date_from=date_from,
        date_to=date_to,
    )
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "Employee Code",
            "Employee Name",
            "Department",
            "Date",
            "Clock In",
            "Clock Out",
            "Status",
            "Work Mode",
            "Worked Hours",
            "Late Minutes",
            "Overtime Hours",
            "Notes",
        ]
    )
    for r in records:
        writer.writerow(
            [
                r.employee_code,
                r.employee_name,
                r.department_name or "",
                r.work_date.isoformat(),
                r.clock_in.isoformat(sep=" ") if r.clock_in else "",
                r.clock_out.isoformat(sep=" ") if r.clock_out else "",
                r.status,
                r.work_mode,
                r.worked_hours,
                r.late_minutes,
                r.overtime_hours,
                r.notes or "",
            ]
        )
    return buf.getvalue()
