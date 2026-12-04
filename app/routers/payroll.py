"""Payroll processing, payslips, approval, payment, and export endpoints."""

from datetime import date
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import Employee
from app.schemas import (
    PayrollBulkGenerateRequest,
    PayrollGenerateRequest,
    PayrollResponse,
    PayrollStatusUpdateRequest,
    PayrollSummaryResponse,
)
from app.security import get_current_user, require_roles
from app.services import payroll_service

router = APIRouter(prefix="/api/v1/payroll", tags=["Payroll"])


@router.post("/generate", response_model=PayrollResponse, status_code=status.HTTP_201_CREATED)
def generate_payroll(
    payload: PayrollGenerateRequest,
    _hr: Employee = Depends(require_roles(["admin", "hr"])),
    db: Session = Depends(get_db),
) -> PayrollResponse:
    return payroll_service.generate_payroll_for_employee(db, payload)


@router.post("/bulk-generate", response_model=List[PayrollResponse])
def bulk_generate_payroll(
    payload: PayrollBulkGenerateRequest,
    _hr: Employee = Depends(require_roles(["admin", "hr"])),
    db: Session = Depends(get_db),
) -> List[PayrollResponse]:
    return payroll_service.bulk_generate_payroll(db, payload)


@router.get("", response_model=List[PayrollResponse])
def list_payroll(
    year: Optional[int] = Query(default=None, ge=2000, le=2100),
    month: Optional[int] = Query(default=None, ge=1, le=12),
    employee_id: Optional[int] = Query(default=None),
    department_id: Optional[int] = Query(default=None),
    pay_status: Optional[str] = Query(default=None, alias="status"),
    current_user: Employee = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> List[PayrollResponse]:
    effective_employee_id = (
        employee_id if current_user.role in {"admin", "hr"} else current_user.id
    )
    return payroll_service.list_payroll(
        db,
        year=year,
        month=month,
        employee_id=effective_employee_id,
        department_id=department_id if current_user.role in {"admin", "hr"} else None,
        pay_status=pay_status,
    )


@router.get("/summary", response_model=PayrollSummaryResponse)
def payroll_summary(
    year: int = Query(default_factory=lambda: date.today().year, ge=2000, le=2100),
    month: int = Query(default_factory=lambda: date.today().month, ge=1, le=12),
    _hr: Employee = Depends(require_roles(["admin", "hr"])),
    db: Session = Depends(get_db),
) -> PayrollSummaryResponse:
    return payroll_service.get_payroll_summary(db, year=year, month=month)


@router.get("/export")
def export_payroll_csv(
    year: int = Query(default_factory=lambda: date.today().year, ge=2000, le=2100),
    month: int = Query(default_factory=lambda: date.today().month, ge=1, le=12),
    _hr: Employee = Depends(require_roles(["admin", "hr"])),
    db: Session = Depends(get_db),
) -> Response:
    csv_data = payroll_service.export_payroll_csv(db, year=year, month=month)
    filename = f"payroll_{year}_{month:02d}.csv"
    return Response(
        content=csv_data,
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/{payroll_id}", response_model=PayrollResponse)
def get_payroll(
    payroll_id: int,
    current_user: Employee = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PayrollResponse:
    record = payroll_service.get_payroll_record(db, payroll_id)
    if current_user.role not in {"admin", "hr"} and record.employee_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only view your own payslips",
        )
    return record


@router.post("/{payroll_id}/approve", response_model=PayrollResponse)
def approve_payroll(
    payroll_id: int,
    payload: Optional[PayrollStatusUpdateRequest] = None,
    _hr: Employee = Depends(require_roles(["admin", "hr"])),
    db: Session = Depends(get_db),
) -> PayrollResponse:
    return payroll_service.approve_payroll(db, payroll_id, payload)


@router.post("/{payroll_id}/mark-paid", response_model=PayrollResponse)
def mark_payroll_paid(
    payroll_id: int,
    payload: Optional[PayrollStatusUpdateRequest] = None,
    _hr: Employee = Depends(require_roles(["admin", "hr"])),
    db: Session = Depends(get_db),
) -> PayrollResponse:
    return payroll_service.mark_payroll_paid(db, payroll_id, payload)
