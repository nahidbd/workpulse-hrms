"""Department management REST API endpoints."""

from typing import List

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import Employee
from app.schemas import DepartmentCreate, DepartmentResponse, DepartmentUpdate
from app.security import get_current_user, require_roles
from app.services import department_service

router = APIRouter(prefix="/api/v1/departments", tags=["Departments"])


@router.get("", response_model=List[DepartmentResponse])
def list_departments(
    include_inactive: bool = Query(default=False),
    _current_user: Employee = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> List[DepartmentResponse]:
    return department_service.list_departments(db, include_inactive=include_inactive)


@router.get("/{department_id}", response_model=DepartmentResponse)
def get_department(
    department_id: int,
    _current_user: Employee = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DepartmentResponse:
    return department_service.get_department(db, department_id)


@router.post("", response_model=DepartmentResponse, status_code=status.HTTP_201_CREATED)
def create_department(
    payload: DepartmentCreate,
    _admin: Employee = Depends(require_roles(["admin", "hr"])),
    db: Session = Depends(get_db),
) -> DepartmentResponse:
    return department_service.create_department(db, payload)


@router.put("/{department_id}", response_model=DepartmentResponse)
def update_department(
    department_id: int,
    payload: DepartmentUpdate,
    _admin: Employee = Depends(require_roles(["admin", "hr"])),
    db: Session = Depends(get_db),
) -> DepartmentResponse:
    return department_service.update_department(db, department_id, payload)


@router.delete("/{department_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_department(
    department_id: int,
    _admin: Employee = Depends(require_roles(["admin", "hr"])),
    db: Session = Depends(get_db),
) -> None:
    department_service.delete_department(db, department_id)
