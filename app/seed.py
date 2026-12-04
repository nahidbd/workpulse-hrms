"""Idempotent demo dataset seeder for WorkPulse HRMS."""

from datetime import date, datetime, time, timedelta
from typing import Dict

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import (
    AttendanceRecord,
    Department,
    Employee,
    LeaveBalance,
    LeaveRequest,
    LeaveType,
)
from app.schemas import LeaveReviewRequest, PayrollBulkGenerateRequest
from app.security import hash_password
from app.services import attendance_service, leave_service, payroll_service


def seed_demo_data(db: Session) -> None:
    """Populate realistic initial data if the database is empty."""
    existing_employees = db.scalar(select(func.count(Employee.id))) or 0
    if existing_employees > 0:
        return

    # 1. Leave Types
    leave_types_spec = [
        ("AL", "Annual Leave", "Paid annual vacation leave", 20, True, True),
        ("SL", "Sick Leave", "Paid medical and recovery leave", 10, True, False),
        ("CL", "Casual Leave", "Short-notice personal leave", 7, True, False),
        ("PL", "Parental Leave", "Maternity / Paternity leave", 30, True, False),
        ("UL", "Unpaid Leave", "Leave without pay", 30, False, False),
    ]
    leave_types: Dict[str, LeaveType] = {}
    for code, name, desc, days, is_paid, carry in leave_types_spec:
        lt = LeaveType(
            code=code,
            name=name,
            description=desc,
            default_days_per_year=days,
            is_paid=is_paid,
            carry_forward=carry,
            is_active=True,
        )
        db.add(lt)
        leave_types[code] = lt
    db.flush()

    # 2. Departments
    departments_spec = [
        ("ENG", "Engineering", "Software architecture, platform & product engineering", 650000.0),
        ("HR", "Human Resources", "People operations, talent & payroll administration", 220000.0),
        ("FIN", "Finance", "Accounting, budgeting & compliance", 310000.0),
        ("OPS", "Operations", "Business operations, IT & facilities", 260000.0),
    ]
    departments: Dict[str, Department] = {}
    for code, name, desc, budget in departments_spec:
        dept = Department(
            code=code,
            name=name,
            description=desc,
            annual_budget=budget,
            is_active=True,
        )
        db.add(dept)
        departments[code] = dept
    db.flush()

    # 3. Employees
    today = date.today()
    employees_spec = [
        (
            "EMP-0001", "Nahid", "Rahman", "admin@workpulse.io", "+1-555-0101",
            "Admin@123", "admin", "Head of Operations & Admin", "OPS",
            8500.0, 1200.0, 350.0, 250.0, 15.0, 5.0, "BANK-US-1001",
        ),
        (
            "EMP-0002", "Maya", "Lin", "hr@workpulse.io", "+1-555-0102",
            "Hr@12345", "hr", "HR & Payroll Manager", "HR",
            7200.0, 1000.0, 300.0, 250.0, 12.0, 5.0, "BANK-US-1002",
        ),
        (
            "EMP-0003", "David", "Chen", "manager@workpulse.io", "+1-555-0103",
            "Manager@123", "manager", "Engineering Manager", "ENG",
            9200.0, 1300.0, 350.0, 300.0, 18.0, 5.0, "BANK-US-1003",
        ),
        (
            "EMP-0004", "Alice", "Morgan", "alice@workpulse.io", "+1-555-0104",
            "Employee@123", "employee", "Senior Python Engineer", "ENG",
            7800.0, 1100.0, 300.0, 250.0, 14.0, 5.0, "BANK-US-1004",
        ),
        (
            "EMP-0005", "Bob", "Patel", "bob@workpulse.io", "+1-555-0105",
            "Employee@123", "employee", "Senior Financial Analyst", "FIN",
            6800.0, 900.0, 250.0, 200.0, 12.0, 5.0, "BANK-US-1005",
        ),
        (
            "EMP-0006", "Clara", "Vance", "clara@workpulse.io", "+1-555-0106",
            "Employee@123", "employee", "Operations Coordinator", "OPS",
            5600.0, 750.0, 250.0, 200.0, 10.0, 5.0, "BANK-US-1006",
        ),
    ]

    employees: Dict[str, Employee] = {}
    for (
        code, first, last, email, phone, pwd, role, title, dept_code,
        base, housing, transport, medical, tax, pf, bank
    ) in employees_spec:
        emp = Employee(
            employee_code=code,
            first_name=first,
            last_name=last,
            email=email,
            phone=phone,
            password_hash=hash_password(pwd),
            role=role,
            job_title=title,
            employment_type="full_time",
            status="active",
            hire_date=today - timedelta(days=365),
            department_id=departments[dept_code].id,
            base_salary=base,
            housing_allowance=housing,
            transport_allowance=transport,
            medical_allowance=medical,
            tax_rate=tax,
            pf_rate=pf,
            standard_daily_hours=8.0,
            bank_account=bank,
        )
        db.add(emp)
        employees[code] = emp
    db.flush()

    # Assign department managers & reporting lines
    departments["OPS"].manager_id = employees["EMP-0001"].id
    departments["HR"].manager_id = employees["EMP-0002"].id
    departments["ENG"].manager_id = employees["EMP-0003"].id
    departments["FIN"].manager_id = employees["EMP-0005"].id
    employees["EMP-0004"].manager_id = employees["EMP-0003"].id
    employees["EMP-0006"].manager_id = employees["EMP-0001"].id

    # 4. Leave Balances for current year
    for emp in employees.values():
        for lt in leave_types.values():
            db.add(
                LeaveBalance(
                    employee_id=emp.id,
                    leave_type_id=lt.id,
                    year=today.year,
                    allocated_days=float(lt.default_days_per_year),
                    used_days=0.0,
                    pending_days=0.0,
                )
            )
    db.flush()

    # 5. Recent Attendance Logs (up to 7 recent weekdays in current month)
    recent_weekdays = []
    cursor = today
    while len(recent_weekdays) < 7 and cursor.month == today.month:
        if cursor.weekday() < 5:
            recent_weekdays.append(cursor)
        cursor -= timedelta(days=1)

    emp_list = list(employees.values())
    for idx, work_day in enumerate(reversed(recent_weekdays)):
        for emp_idx, emp in enumerate(emp_list):
            # Vary arrival/departure realistically
            if idx == len(recent_weekdays) - 1 and emp_idx == 5:
                # Leave Clara not yet clocked in today so user can test clock-in or see variety
                continue
            in_minute = 5 if (emp_idx + idx) % 4 != 0 else 28  # occasional late arrival
            out_hour = 17 if (emp_idx + idx) % 3 != 0 else 19  # occasional overtime
            cin = datetime.combine(work_day, time(9, in_minute))
            cout = None if (work_day == today and emp_idx == 0) else datetime.combine(work_day, time(out_hour, 15))
            late_m, worked_h, ot_h, st = attendance_service.compute_shift_metrics(
                work_day, cin, cout, emp.standard_daily_hours
            )
            db.add(
                AttendanceRecord(
                    employee_id=emp.id,
                    work_date=work_day,
                    clock_in=cin,
                    clock_out=cout,
                    status=st,
                    work_mode="remote" if emp_idx % 2 == 1 else "office",
                    worked_hours=worked_h,
                    late_minutes=late_m,
                    overtime_hours=ot_h,
                    notes="Seeded attendance record",
                )
            )
    db.commit()

    # 6. Sample Leave Requests (one pending, one approved)
    next_monday = today + timedelta(days=(7 - today.weekday()))
    # Pending request for Alice
    req_pending = LeaveRequest(
        employee_id=employees["EMP-0004"].id,
        leave_type_id=leave_types["AL"].id,
        start_date=next_monday,
        end_date=next_monday + timedelta(days=2),
        total_days=3.0,
        reason="Family trip planned for next week",
        status="pending",
    )
    db.add(req_pending)
    alice_al_bal = db.scalar(
        select(LeaveBalance).where(
            LeaveBalance.employee_id == employees["EMP-0004"].id,
            LeaveBalance.leave_type_id == leave_types["AL"].id,
            LeaveBalance.year == today.year,
        )
    )
    if alice_al_bal:
        alice_al_bal.pending_days = 3.0

    # Approved request for Bob next month (or 2 weeks out)
    two_weeks_mon = next_monday + timedelta(days=7)
    req_to_approve = LeaveRequest(
        employee_id=employees["EMP-0005"].id,
        leave_type_id=leave_types["CL"].id,
        start_date=two_weeks_mon,
        end_date=two_weeks_mon + timedelta(days=1),
        total_days=2.0,
        reason="Personal errands and home maintenance",
        status="pending",
    )
    db.add(req_to_approve)
    bob_cl_bal = db.scalar(
        select(LeaveBalance).where(
            LeaveBalance.employee_id == employees["EMP-0005"].id,
            LeaveBalance.leave_type_id == leave_types["CL"].id,
            LeaveBalance.year == today.year,
        )
    )
    if bob_cl_bal:
        bob_cl_bal.pending_days = 2.0
    db.commit()

    leave_service.review_leave_request(
        db,
        req_to_approve.id,
        employees["EMP-0002"],
        LeaveReviewRequest(action="approve", comment="Approved by HR"),
    )

    # 7. Generate current-month draft payroll for all active employees
    payroll_service.bulk_generate_payroll(
        db,
        PayrollBulkGenerateRequest(year=today.year, month=today.month, overwrite=True),
    )
