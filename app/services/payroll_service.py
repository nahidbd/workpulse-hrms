"""Attendance-aware and leave-aware monthly payroll engine."""

import calendar
import csv
import io
from datetime import date, datetime
from typing import Dict, List, Optional, Tuple

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.models import AttendanceRecord, Employee, LeaveRequest, PayrollRecord
from app.schemas import (
    PayrollBulkGenerateRequest,
    PayrollGenerateRequest,
    PayrollResponse,
    PayrollStatusUpdateRequest,
    PayrollSummaryResponse,
)
from app.services.leave_service import iter_business_days


def count_working_days_in_month(year: int, month: int) -> int:
    last_day = calendar.monthrange(year, month)[1]
    return len(iter_business_days(date(year, month, 1), date(year, month, last_day)))


def _calculate_approved_leave_days_in_month(
    db: Session, employee_id: int, year: int, month: int
) -> Tuple[float, float]:
    """Return (paid_leave_days, unpaid_leave_days) clipped strictly to (year, month)."""
    month_start = date(year, month, 1)
    month_end = date(year, month, calendar.monthrange(year, month)[1])

    approved_requests = list(
        db.scalars(
            select(LeaveRequest).where(
                LeaveRequest.employee_id == employee_id,
                LeaveRequest.status == "approved",
                LeaveRequest.start_date <= month_end,
                LeaveRequest.end_date >= month_start,
            )
        ).all()
    )

    paid_days = 0.0
    unpaid_days = 0.0
    for req in approved_requests:
        clipped_start = max(req.start_date, month_start)
        clipped_end = min(req.end_date, month_end)
        days = float(len(iter_business_days(clipped_start, clipped_end)))
        if req.leave_type.is_paid:
            paid_days += days
        else:
            unpaid_days += days

    return round(paid_days, 2), round(unpaid_days, 2)


def _to_response(record: PayrollRecord) -> PayrollResponse:
    emp = record.employee
    return PayrollResponse(
        id=record.id,
        employee_id=record.employee_id,
        employee_code=emp.employee_code,
        employee_name=emp.full_name,
        job_title=emp.job_title,
        department_name=emp.department.name if emp.department else None,
        bank_account=emp.bank_account,
        year=record.year,
        month=record.month,
        working_days=record.working_days,
        present_days=record.present_days,
        late_days=record.late_days,
        paid_leave_days=record.paid_leave_days,
        unpaid_leave_days=record.unpaid_leave_days,
        absent_days=record.absent_days,
        overtime_hours=record.overtime_hours,
        base_salary=record.base_salary,
        allowances_total=record.allowances_total,
        overtime_pay=record.overtime_pay,
        bonus=record.bonus,
        gross_salary=record.gross_salary,
        unpaid_leave_deduction=record.unpaid_leave_deduction,
        tax_deduction=record.tax_deduction,
        pf_deduction=record.pf_deduction,
        other_deductions=record.other_deductions,
        total_deductions=record.total_deductions,
        net_salary=record.net_salary,
        status=record.status,
        paid_at=record.paid_at,
        payment_reference=record.payment_reference,
        notes=record.notes,
        created_at=record.created_at,
    )


def generate_payroll_for_employee(
    db: Session, payload: PayrollGenerateRequest
) -> PayrollResponse:
    emp = db.get(Employee, payload.employee_id)
    if emp is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Employee not found")

    existing = db.scalar(
        select(PayrollRecord).where(
            PayrollRecord.employee_id == emp.id,
            PayrollRecord.year == payload.year,
            PayrollRecord.month == payload.month,
        )
    )
    if existing is not None:
        if existing.status == "paid":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot regenerate payroll that has already been marked as paid",
            )
        if not payload.overwrite:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    f"Payroll already exists for {emp.employee_code} "
                    f"({payload.year}-{payload.month:02d}). Set overwrite=true to recalculate."
                ),
            )

    working_days = count_working_days_in_month(payload.year, payload.month)
    month_start = date(payload.year, payload.month, 1)
    month_end = date(payload.year, payload.month, calendar.monthrange(payload.year, payload.month)[1])

    att_records = list(
        db.scalars(
            select(AttendanceRecord).where(
                AttendanceRecord.employee_id == emp.id,
                AttendanceRecord.work_date >= month_start,
                AttendanceRecord.work_date <= month_end,
            )
        ).all()
    )

    present_days = sum(1 for r in att_records if r.status in {"present", "late", "half_day"})
    late_days = sum(1 for r in att_records if r.status == "late")
    absent_days = sum(1 for r in att_records if r.status == "absent")
    overtime_hours = round(sum(r.overtime_hours for r in att_records), 2)

    paid_leave_days, unpaid_leave_days = _calculate_approved_leave_days_in_month(
        db, emp.id, payload.year, payload.month
    )

    # Financial computations
    base_salary = round(emp.base_salary, 2)
    allowances_total = round(
        emp.housing_allowance + emp.transport_allowance + emp.medical_allowance, 2
    )
    daily_rate = base_salary / max(working_days, 1)
    hourly_rate = daily_rate / max(emp.standard_daily_hours, 1.0)
    overtime_pay = round(overtime_hours * hourly_rate * settings.overtime_multiplier, 2)
    bonus = round(payload.bonus, 2)
    gross_salary = round(base_salary + allowances_total + overtime_pay + bonus, 2)

    unpaid_deduction = round((unpaid_leave_days + absent_days) * daily_rate, 2)
    taxable_income = max(0.0, gross_salary - unpaid_deduction)
    tax_deduction = round(taxable_income * (emp.tax_rate / 100.0), 2)
    pf_deduction = round(base_salary * (emp.pf_rate / 100.0), 2)
    other_deductions = round(payload.other_deductions, 2)
    total_deductions = round(
        unpaid_deduction + tax_deduction + pf_deduction + other_deductions, 2
    )
    net_salary = round(max(0.0, gross_salary - total_deductions), 2)

    record = existing or PayrollRecord(
        employee_id=emp.id,
        year=payload.year,
        month=payload.month,
    )
    record.working_days = working_days
    record.present_days = present_days
    record.late_days = late_days
    record.paid_leave_days = paid_leave_days
    record.unpaid_leave_days = unpaid_leave_days
    record.absent_days = absent_days
    record.overtime_hours = overtime_hours
    record.base_salary = base_salary
    record.allowances_total = allowances_total
    record.overtime_pay = overtime_pay
    record.bonus = bonus
    record.gross_salary = gross_salary
    record.unpaid_leave_deduction = unpaid_deduction
    record.tax_deduction = tax_deduction
    record.pf_deduction = pf_deduction
    record.other_deductions = other_deductions
    record.total_deductions = total_deductions
    record.net_salary = net_salary
    record.status = "draft"
    record.notes = payload.notes

    if existing is None:
        db.add(record)

    db.commit()
    db.refresh(record)
    return _to_response(record)


def bulk_generate_payroll(
    db: Session, payload: PayrollBulkGenerateRequest
) -> List[PayrollResponse]:
    stmt = select(Employee).where(Employee.status != "terminated").order_by(Employee.employee_code)
    if payload.department_id is not None:
        stmt = stmt.where(Employee.department_id == payload.department_id)
    employees = list(db.scalars(stmt).all())

    results: List[PayrollResponse] = []
    for emp in employees:
        existing = db.scalar(
            select(PayrollRecord).where(
                PayrollRecord.employee_id == emp.id,
                PayrollRecord.year == payload.year,
                PayrollRecord.month == payload.month,
            )
        )
        if existing is not None and (existing.status == "paid" or not payload.overwrite):
            results.append(_to_response(existing))
            continue

        req = PayrollGenerateRequest(
            employee_id=emp.id,
            year=payload.year,
            month=payload.month,
            overwrite=payload.overwrite,
        )
        results.append(generate_payroll_for_employee(db, req))

    return results


def list_payroll(
    db: Session,
    year: Optional[int] = None,
    month: Optional[int] = None,
    employee_id: Optional[int] = None,
    department_id: Optional[int] = None,
    pay_status: Optional[str] = None,
) -> List[PayrollResponse]:
    stmt = (
        select(PayrollRecord)
        .join(Employee, PayrollRecord.employee_id == Employee.id)
        .order_by(
            PayrollRecord.year.desc(),
            PayrollRecord.month.desc(),
            Employee.employee_code.asc(),
        )
    )
    if year is not None:
        stmt = stmt.where(PayrollRecord.year == year)
    if month is not None:
        stmt = stmt.where(PayrollRecord.month == month)
    if employee_id is not None:
        stmt = stmt.where(PayrollRecord.employee_id == employee_id)
    if department_id is not None:
        stmt = stmt.where(Employee.department_id == department_id)
    if pay_status:
        stmt = stmt.where(PayrollRecord.status == pay_status.strip().lower())

    records = list(db.scalars(stmt).all())
    return [_to_response(r) for r in records]


def get_payroll_record(db: Session, payroll_id: int) -> PayrollResponse:
    record = db.get(PayrollRecord, payroll_id)
    if record is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Payroll record not found")
    return _to_response(record)


def approve_payroll(
    db: Session, payroll_id: int, payload: Optional[PayrollStatusUpdateRequest] = None
) -> PayrollResponse:
    record = db.get(PayrollRecord, payroll_id)
    if record is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Payroll record not found")
    if record.status != "draft":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Only draft payroll records can be approved (current: {record.status})",
        )
    record.status = "approved"
    if payload and payload.notes:
        record.notes = payload.notes
    db.commit()
    db.refresh(record)
    return _to_response(record)


def mark_payroll_paid(
    db: Session, payroll_id: int, payload: Optional[PayrollStatusUpdateRequest] = None
) -> PayrollResponse:
    record = db.get(PayrollRecord, payroll_id)
    if record is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Payroll record not found")
    if record.status not in {"draft", "approved"}:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Payroll record is already '{record.status}'",
        )
    record.status = "paid"
    record.paid_at = datetime.utcnow()
    record.payment_reference = (
        payload.payment_reference
        if payload and payload.payment_reference
        else f"PAY-{record.year}{record.month:02d}-{record.id:05d}"
    )
    if payload and payload.notes:
        record.notes = payload.notes
    db.commit()
    db.refresh(record)
    return _to_response(record)


def get_payroll_summary(db: Session, year: int, month: int) -> PayrollSummaryResponse:
    records = list_payroll(db, year=year, month=month)
    status_breakdown: Dict[str, int] = {"draft": 0, "approved": 0, "paid": 0}
    for r in records:
        status_breakdown[r.status] = status_breakdown.get(r.status, 0) + 1

    return PayrollSummaryResponse(
        year=year,
        month=month,
        employee_count=len(records),
        total_gross=round(sum(r.gross_salary for r in records), 2),
        total_deductions=round(sum(r.total_deductions for r in records), 2),
        total_net=round(sum(r.net_salary for r in records), 2),
        total_overtime_pay=round(sum(r.overtime_pay for r in records), 2),
        status_breakdown=status_breakdown,
    )


def export_payroll_csv(db: Session, year: int, month: int) -> str:
    records = list_payroll(db, year=year, month=month)
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "Employee Code",
            "Employee Name",
            "Department",
            "Period",
            "Working Days",
            "Present Days",
            "Paid Leave",
            "Unpaid Leave",
            "Absent Days",
            "Overtime Hours",
            "Base Salary",
            "Allowances",
            "Overtime Pay",
            "Bonus",
            "Gross Salary",
            "Unpaid Deduction",
            "Tax",
            "PF",
            "Other Deductions",
            "Total Deductions",
            "Net Salary",
            "Status",
            "Payment Reference",
        ]
    )
    for r in records:
        writer.writerow(
            [
                r.employee_code,
                r.employee_name,
                r.department_name or "",
                f"{r.year}-{r.month:02d}",
                r.working_days,
                r.present_days,
                r.paid_leave_days,
                r.unpaid_leave_days,
                r.absent_days,
                r.overtime_hours,
                r.base_salary,
                r.allowances_total,
                r.overtime_pay,
                r.bonus,
                r.gross_salary,
                r.unpaid_leave_deduction,
                r.tax_deduction,
                r.pf_deduction,
                r.other_deductions,
                r.total_deductions,
                r.net_salary,
                r.status,
                r.payment_reference or "",
            ]
        )
    return buf.getvalue()
