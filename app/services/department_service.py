"""Department management business logic."""

from typing import List, Optional

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Department, Employee
from app.schemas import DepartmentCreate, DepartmentResponse, DepartmentUpdate


def _to_response(db: Session, dept: Department) -> DepartmentResponse:
    active_employees = [e for e in dept.employees if e.status != "terminated"]
    monthly_est = round(
        sum(
            e.base_salary + e.housing_allowance + e.transport_allowance + e.medical_allowance
            for e in active_employees
        ),
        2,
    )
    manager_name = dept.manager.full_name if dept.manager else None
    return DepartmentResponse(
        id=dept.id,
        code=dept.code,
        name=dept.name,
        description=dept.description,
        annual_budget=dept.annual_budget,
        manager_id=dept.manager_id,
        manager_name=manager_name,
        employee_count=len(active_employees),
        monthly_payroll_estimate=monthly_est,
        is_active=dept.is_active,
        created_at=dept.created_at,
    )


def list_departments(db: Session, include_inactive: bool = False) -> List[DepartmentResponse]:
    stmt = select(Department).order_by(Department.name.asc())
    if not include_inactive:
        stmt = stmt.where(Department.is_active.is_(True))
    departments = list(db.scalars(stmt).all())
    return [_to_response(db, d) for d in departments]


def get_department(db: Session, department_id: int) -> DepartmentResponse:
    dept = db.get(Department, department_id)
    if dept is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Department not found")
    return _to_response(db, dept)


def create_department(db: Session, payload: DepartmentCreate) -> DepartmentResponse:
    existing_code = db.scalar(select(Department).where(Department.code == payload.code))
    if existing_code:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Department code '{payload.code}' already exists",
        )
    existing_name = db.scalar(select(Department).where(Department.name == payload.name.strip()))
    if existing_name:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Department name '{payload.name}' already exists",
        )

    if payload.manager_id is not None:
        manager = db.get(Employee, payload.manager_id)
        if manager is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Assigned manager not found"
            )

    dept = Department(
        code=payload.code,
        name=payload.name.strip(),
        description=payload.description,
        annual_budget=payload.annual_budget,
        manager_id=payload.manager_id,
        is_active=True,
    )
    db.add(dept)
    db.commit()
    db.refresh(dept)
    return _to_response(db, dept)


def update_department(
    db: Session, department_id: int, payload: DepartmentUpdate
) -> DepartmentResponse:
    dept = db.get(Department, department_id)
    if dept is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Department not found")

    if payload.code is not None and payload.code != dept.code:
        dup = db.scalar(select(Department).where(Department.code == payload.code))
        if dup:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Department code '{payload.code}' already exists",
            )
        dept.code = payload.code

    if payload.name is not None and payload.name.strip() != dept.name:
        dup = db.scalar(select(Department).where(Department.name == payload.name.strip()))
        if dup:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Department name '{payload.name}' already exists",
            )
        dept.name = payload.name.strip()

    if payload.manager_id is not None:
        manager = db.get(Employee, payload.manager_id)
        if manager is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Assigned manager not found"
            )
        dept.manager_id = payload.manager_id

    if payload.description is not None:
        dept.description = payload.description
    if payload.annual_budget is not None:
        dept.annual_budget = payload.annual_budget
    if payload.is_active is not None:
        dept.is_active = payload.is_active

    db.commit()
    db.refresh(dept)
    return _to_response(db, dept)


def delete_department(db: Session, department_id: int) -> None:
    dept = db.get(Department, department_id)
    if dept is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Department not found")

    active_members = [e for e in dept.employees if e.status != "terminated"]
    if active_members:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot delete department with active employees. Reassign employees first.",
        )

    db.delete(dept)
    db.commit()
