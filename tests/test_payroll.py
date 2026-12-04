"""Tests for payroll calculation accuracy, unpaid leave deductions, overtime, and status workflow."""

import pytest


def test_payroll_calculation_and_payment_workflow(client, admin_headers, employee_headers):
    emps = client.get("/api/v1/employees", headers=admin_headers).json()
    jane = next(e for e in emps if e["email"] == "jane@test.io")
    leave_types = client.get("/api/v1/leaves/types", headers=admin_headers).json()
    ul_id = next(lt["id"] for lt in leave_types if lt["code"] == "UL")

    # April 2026 has 22 working weekdays (Mon-Fri).
    # Jane base_salary = 4400 -> daily_rate = 200.0, hourly_rate = 25.0
    # Allowances = 600 + 200 + 200 = 1000.0
    # Add 4 hours overtime on 2026-04-01 (09:00 -> 21:00 = 12h worked, 4h OT)
    # Overtime pay = 4 * 25 * 1.5 = 150.0
    client.post(
        "/api/v1/attendance/mark",
        json={
            "employee_id": jane["id"],
            "work_date": "2026-04-01",
            "status": "present",
            "clock_in": "2026-04-01T09:00:00",
            "clock_out": "2026-04-01T21:00:00",
        },
        headers=admin_headers,
    )

    # Add 1 absent day on 2026-04-02
    client.post(
        "/api/v1/attendance/mark",
        json={
            "employee_id": jane["id"],
            "work_date": "2026-04-02",
            "status": "absent",
        },
        headers=admin_headers,
    )

    # Add 2 days approved unpaid leave (Mon 2026-04-06 to Tue 2026-04-07)
    ul_req = client.post(
        "/api/v1/leaves/requests",
        json={
            "leave_type_id": ul_id,
            "start_date": "2026-04-06",
            "end_date": "2026-04-07",
            "reason": "Personal unpaid leave",
        },
        headers=employee_headers,
    ).json()
    client.post(
        f"/api/v1/leaves/requests/{ul_req['id']}/review",
        json={"action": "approve"},
        headers=admin_headers,
    )

    # Generate payroll with $250 bonus
    gen = client.post(
        "/api/v1/payroll/generate",
        json={"employee_id": jane["id"], "year": 2026, "month": 4, "bonus": 250.0},
        headers=admin_headers,
    )
    assert gen.status_code == 201
    p = gen.json()

    assert p["working_days"] == 22
    assert p["overtime_hours"] == 4.0
    assert p["overtime_pay"] == pytest.approx(150.0)
    assert p["allowances_total"] == pytest.approx(1000.0)
    # Gross = 4400 + 1000 + 150 + 250 = 5800
    assert p["gross_salary"] == pytest.approx(5800.0)
    # Unpaid + absent = (2 + 1) * 200 = 600
    assert p["unpaid_leave_deduction"] == pytest.approx(600.0)
    # Tax = (5800 - 600) * 10% = 520
    assert p["tax_deduction"] == pytest.approx(520.0)
    # PF = 4400 * 5% = 220
    assert p["pf_deduction"] == pytest.approx(220.0)
    # Total deductions = 600 + 520 + 220 = 1340 -> Net = 4460
    assert p["total_deductions"] == pytest.approx(1340.0)
    assert p["net_salary"] == pytest.approx(4460.0)

    # Approve and mark paid
    approved = client.post(f"/api/v1/payroll/{p['id']}/approve", headers=admin_headers)
    assert approved.status_code == 200
    assert approved.json()["status"] == "approved"

    paid = client.post(
        f"/api/v1/payroll/{p['id']}/mark-paid",
        json={"payment_reference": "WIRE-202604-001"},
        headers=admin_headers,
    )
    assert paid.status_code == 200
    assert paid.json()["status"] == "paid"
    assert paid.json()["payment_reference"] == "WIRE-202604-001"

    # Regenerating paid payroll is blocked
    regen = client.post(
        "/api/v1/payroll/generate",
        json={"employee_id": jane["id"], "year": 2026, "month": 4, "overwrite": True},
        headers=admin_headers,
    )
    assert regen.status_code == 400

    # Employee can view their own payslip
    own = client.get(f"/api/v1/payroll/{p['id']}", headers=employee_headers)
    assert own.status_code == 200
    assert own.json()["net_salary"] == pytest.approx(4460.0)

    # Summary & CSV export & dashboard
    summary = client.get("/api/v1/payroll/summary?year=2026&month=4", headers=admin_headers).json()
    assert summary["employee_count"] == 1
    assert summary["status_breakdown"]["paid"] == 1

    csv_res = client.get("/api/v1/payroll/export?year=2026&month=4", headers=admin_headers)
    assert csv_res.status_code == 200
    assert "WIRE-202604-001" in csv_res.text

    dash = client.get("/api/v1/dashboard/summary", headers=admin_headers)
    assert dash.status_code == 200
    assert dash.json()["total_departments"] == 2
