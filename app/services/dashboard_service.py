"""Executive dashboard aggregation metrics."""

from datetime import date
from typing import List

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import AttendanceRecord, Department, Employee, LeaveRequest, PayrollRecord
from app.schemas import DashboardSummaryResponse, DepartmentBreakdownItem


def get_dashboard_summary(db: Session) -> DashboardSummaryResponse:
    today = date.today()

    total_departments = db.scalar(
        select(func.count(Department.id)).where(Department.is_active.is_(True))
    ) or 0
    total_employees = db.scalar(select(func.count(Employee.id))) or 0
    active_employees = db.scalar(
        select(func.count(Employee.id)).where(Employee.status == "active")
    ) or 0

    today_attendance = list(
        db.scalars(select(AttendanceRecord).where(AttendanceRecord.work_date == today)).all()
    )
    present_today = sum(1 for r in today_attendance if r.status in {"present", "late", "half_day"})
    late_today = sum(1 for r in today_attendance if r.status == "late")
    on_leave_today = sum(1 for r in today_attendance if r.status == "on_leave")

    pending_leaves = db.scalar(
        select(func.count(LeaveRequest.id)).where(LeaveRequest.status == "pending")
    ) or 0

    month_payrolls = list(
        db.scalars(
            select(PayrollRecord).where(
                PayrollRecord.year == today.year,
                PayrollRecord.month == today.month,
            )
        ).all()
    )
    current_month_payroll_net = round(sum(p.net_salary for p in month_payrolls), 2)

    present_ids_today = {
        r.employee_id for r in today_attendance if r.status in {"present", "late", "half_day"}
    }

    departments = list(
        db.scalars(
            select(Department).where(Department.is_active.is_(True)).order_by(Department.name)
        ).all()
    )
    breakdown: List[DepartmentBreakdownItem] = []
    for dept in departments:
        members = [e for e in dept.employees if e.status != "terminated"]
        dept_present = sum(1 for e in members if e.id in present_ids_today)
        dept_payroll = round(
            sum(
                e.base_salary + e.housing_allowance + e.transport_allowance + e.medical_allowance
                for e in members
            ),
            2,
        )
        breakdown.append(
            DepartmentBreakdownItem(
                department_id=dept.id,
                department_code=dept.code,
                department_name=dept.name,
                employee_count=len(members),
                present_today=dept_present,
                monthly_base_payroll=dept_payroll,
            )
        )

    return DashboardSummaryResponse(
        total_departments=total_departments,
        total_employees=total_employees,
        active_employees=active_employees,
        present_today=present_today,
        late_today=late_today,
        on_leave_today=on_leave_today,
        pending_leave_requests=pending_leaves,
        current_month_payroll_net=current_month_payroll_net,
        current_month_payroll_count=len(month_payrolls),
        department_breakdown=breakdown,
    )
