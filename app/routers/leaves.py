"""Leave management REST API endpoints."""

from datetime import date
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import Employee
from app.schemas import (
    LeaveBalanceResponse,
    LeaveRequestCreate,
    LeaveRequestResponse,
    LeaveReviewRequest,
    LeaveTypeCreate,
    LeaveTypeResponse,
)
from app.security import get_current_user, require_roles
from app.services import leave_service

router = APIRouter(prefix="/api/v1/leaves", tags=["Leave Management"])


@router.get("/types", response_model=List[LeaveTypeResponse])
def list_leave_types(
    _current_user: Employee = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> List[LeaveTypeResponse]:
    return leave_service.list_leave_types(db)


@router.post("/types", response_model=LeaveTypeResponse, status_code=status.HTTP_201_CREATED)
def create_leave_type(
    payload: LeaveTypeCreate,
    _hr: Employee = Depends(require_roles(["admin", "hr"])),
    db: Session = Depends(get_db),
) -> LeaveTypeResponse:
    return leave_service.create_leave_type(db, payload)


@router.get("/balances", response_model=List[LeaveBalanceResponse])
def list_leave_balances(
    employee_id: Optional[int] = Query(default=None),
    year: int = Query(default_factory=lambda: date.today().year, ge=2000, le=2100),
    current_user: Employee = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> List[LeaveBalanceResponse]:
    target_id = employee_id or current_user.id
    if target_id != current_user.id and current_user.role == "employee":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only view your own leave balances",
        )
    return leave_service.list_leave_balances(db, employee_id=target_id, year=year)


@router.get("/requests", response_model=List[LeaveRequestResponse])
def list_leave_requests(
    employee_id: Optional[int] = Query(default=None),
    req_status: Optional[str] = Query(default=None, alias="status"),
    department_id: Optional[int] = Query(default=None),
    current_user: Employee = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> List[LeaveRequestResponse]:
    effective_employee_id = current_user.id if current_user.role == "employee" else employee_id
    return leave_service.list_leave_requests(
        db,
        employee_id=effective_employee_id,
        req_status=req_status,
        department_id=department_id,
    )


@router.post("/requests", response_model=LeaveRequestResponse, status_code=status.HTTP_201_CREATED)
def submit_leave_request(
    payload: LeaveRequestCreate,
    current_user: Employee = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> LeaveRequestResponse:
    target_id = payload.employee_id or current_user.id
    if target_id != current_user.id and current_user.role not in {"admin", "hr"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only HR or Admin can submit leave on behalf of another employee",
        )
    return leave_service.submit_leave_request(db, target_id, payload)


@router.post("/requests/{request_id}/review", response_model=LeaveRequestResponse)
def review_leave_request(
    request_id: int,
    payload: LeaveReviewRequest,
    reviewer: Employee = Depends(require_roles(["admin", "hr", "manager"])),
    db: Session = Depends(get_db),
) -> LeaveRequestResponse:
    return leave_service.review_leave_request(db, request_id, reviewer, payload)


@router.post("/requests/{request_id}/cancel", response_model=LeaveRequestResponse)
def cancel_leave_request(
    request_id: int,
    current_user: Employee = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> LeaveRequestResponse:
    return leave_service.cancel_leave_request(db, request_id, current_user)
