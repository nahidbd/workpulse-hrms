"""Employee management REST API endpoints."""

from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import Employee
from app.schemas import EmployeeCreate, EmployeeResponse, EmployeeUpdate
from app.security import get_current_user, require_roles
from app.services import employee_service

router = APIRouter(prefix="/api/v1/employees", tags=["Employees"])


@router.get("", response_model=List[EmployeeResponse])
def list_employees(
    department_id: Optional[int] = Query(default=None),
    emp_status: Optional[str] = Query(default=None, alias="status"),
    search: Optional[str] = Query(default=None),
    current_user: Employee = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> List[EmployeeResponse]:
    if current_user.role == "employee":
        return [employee_service.get_employee(db, current_user.id)]
    return employee_service.list_employees(
        db,
        department_id=department_id,
        emp_status=emp_status,
        search=search,
    )


@router.get("/{employee_id}", response_model=EmployeeResponse)
def get_employee(
    employee_id: int,
    current_user: Employee = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> EmployeeResponse:
    if current_user.role == "employee" and current_user.id != employee_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only view your own employee profile",
        )
    return employee_service.get_employee(db, employee_id)


@router.post("", response_model=EmployeeResponse, status_code=status.HTTP_201_CREATED)
def create_employee(
    payload: EmployeeCreate,
    _hr: Employee = Depends(require_roles(["admin", "hr"])),
    db: Session = Depends(get_db),
) -> EmployeeResponse:
    return employee_service.create_employee(db, payload)


@router.put("/{employee_id}", response_model=EmployeeResponse)
def update_employee(
    employee_id: int,
    payload: EmployeeUpdate,
    _hr: Employee = Depends(require_roles(["admin", "hr"])),
    db: Session = Depends(get_db),
) -> EmployeeResponse:
    return employee_service.update_employee(db, employee_id, payload)


@router.delete("/{employee_id}", response_model=EmployeeResponse)
def terminate_employee(
    employee_id: int,
    _hr: Employee = Depends(require_roles(["admin", "hr"])),
    db: Session = Depends(get_db),
) -> EmployeeResponse:
    return employee_service.terminate_employee(db, employee_id)
