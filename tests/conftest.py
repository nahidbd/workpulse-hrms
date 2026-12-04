"""Shared pytest fixtures using an isolated in-memory SQLite database."""

from datetime import date
from typing import Dict, Generator

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base, get_db
from app.main import create_app
from app.models import Department, Employee, LeaveBalance, LeaveType
from app.security import create_access_token, hash_password


@pytest.fixture()
def db_session() -> Generator[Session, None, None]:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )

    @event.listens_for(engine, "connect")
    def _set_sqlite_pragma(dbapi_connection, _connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    Base.metadata.create_all(bind=engine)
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine, future=True)
    session = TestingSessionLocal()

    # Seed minimal deterministic baseline for tests
    eng = Department(code="ENG", name="Engineering", annual_budget=500000.0, is_active=True)
    hr = Department(code="HR", name="Human Resources", annual_budget=200000.0, is_active=True)
    session.add_all([eng, hr])
    session.flush()

    al = LeaveType(code="AL", name="Annual Leave", default_days_per_year=15, is_paid=True)
    ul = LeaveType(code="UL", name="Unpaid Leave", default_days_per_year=30, is_paid=False)
    session.add_all([al, ul])
    session.flush()

    admin = Employee(
        employee_code="EMP-0001",
        first_name="Admin",
        last_name="User",
        email="admin@test.io",
        password_hash=hash_password("Admin@123"),
        role="admin",
        job_title="System Admin",
        department_id=hr.id,
        base_salary=8000.0,
        housing_allowance=1000.0,
        transport_allowance=200.0,
        medical_allowance=200.0,
        tax_rate=10.0,
        pf_rate=5.0,
        standard_daily_hours=8.0,
    )
    emp = Employee(
        employee_code="EMP-0002",
        first_name="Jane",
        last_name="Doe",
        email="jane@test.io",
        password_hash=hash_password("Employee@123"),
        role="employee",
        job_title="Software Engineer",
        department_id=eng.id,
        base_salary=4400.0,
        housing_allowance=600.0,
        transport_allowance=200.0,
        medical_allowance=200.0,
        tax_rate=10.0,
        pf_rate=5.0,
        standard_daily_hours=8.0,
    )
    session.add_all([admin, emp])
    session.flush()

    for user in (admin, emp):
        for lt in (al, ul):
            session.add(
                LeaveBalance(
                    employee_id=user.id,
                    leave_type_id=lt.id,
                    year=date.today().year,
                    allocated_days=float(lt.default_days_per_year),
                    used_days=0.0,
                    pending_days=0.0,
                )
            )
    session.commit()

    try:
        yield session
    finally:
        session.close()
        Base.metadata.drop_all(bind=engine)


@pytest.fixture()
def client(db_session: Session) -> Generator[TestClient, None, None]:
    app = create_app()

    def _override_get_db():
        try:
            yield db_session
        finally:
            pass

    app.dependency_overrides[get_db] = _override_get_db
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture()
def admin_headers(db_session: Session) -> Dict[str, str]:
    admin = db_session.query(Employee).filter_by(email="admin@test.io").one()
    token = create_access_token(admin.email, admin.role, admin.id)
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture()
def employee_headers(db_session: Session) -> Dict[str, str]:
    emp = db_session.query(Employee).filter_by(email="jane@test.io").one()
    token = create_access_token(emp.email, emp.role, emp.id)
    return {"Authorization": f"Bearer {token}"}
