"""Authentication and account profile endpoints."""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import Employee
from app.schemas import ChangePasswordRequest, LoginRequest, TokenResponse, UserProfile
from app.security import create_access_token, get_current_user, hash_password, verify_password

router = APIRouter(prefix="/api/v1/auth", tags=["Authentication"])


def _build_profile(emp: Employee) -> UserProfile:
    return UserProfile(
        id=emp.id,
        employee_code=emp.employee_code,
        first_name=emp.first_name,
        last_name=emp.last_name,
        full_name=emp.full_name,
        email=emp.email,
        role=emp.role,
        job_title=emp.job_title,
        department_id=emp.department_id,
        department_name=emp.department.name if emp.department else None,
        status=emp.status,
    )


@router.post("/login", response_model=TokenResponse)
def login(payload: LoginRequest, db: Session = Depends(get_db)) -> TokenResponse:
    email = payload.email.strip().lower()
    employee = db.scalar(select(Employee).where(Employee.email == email))
    if employee is None or not verify_password(payload.password, employee.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )
    if employee.status == "terminated":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This account has been deactivated",
        )

    token = create_access_token(
        subject=employee.email,
        role=employee.role,
        employee_id=employee.id,
    )
    return TokenResponse(access_token=token, user=_build_profile(employee))


@router.get("/me", response_model=UserProfile)
def get_me(current_user: Employee = Depends(get_current_user)) -> UserProfile:
    return _build_profile(current_user)


@router.post("/change-password")
def change_password(
    payload: ChangePasswordRequest,
    current_user: Employee = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if not verify_password(payload.current_password, current_user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect",
        )
    current_user.password_hash = hash_password(payload.new_password)
    db.commit()
    return {"message": "Password updated successfully"}
