"""Tests for employee onboarding, search, leave initialization, and RBAC."""


def test_employee_lifecycle_and_auto_leave_balances(client, admin_headers, employee_headers):
    depts = client.get("/api/v1/departments", headers=admin_headers).json()
    eng_id = next(d["id"] for d in depts if d["code"] == "ENG")

    # Onboard new employee
    created = client.post(
        "/api/v1/employees",
        json={
            "first_name": "Sam",
            "last_name": "Taylor",
            "email": "sam@test.io",
            "job_title": "DevOps Engineer",
            "department_id": eng_id,
            "base_salary": 6500.0,
            "housing_allowance": 700.0,
            "tax_rate": 12.0,
            "pf_rate": 5.0,
        },
        headers=admin_headers,
    )
    assert created.status_code == 201
    emp = created.json()
    assert emp["employee_code"].startswith("EMP-")
    assert emp["department_name"] == "Engineering"

    # Automatic leave balances created
    balances = client.get(
        f"/api/v1/leaves/balances?employee_id={emp['id']}", headers=admin_headers
    ).json()
    assert len(balances) == 2
    annual = next(b for b in balances if b["leave_type_code"] == "AL")
    assert annual["allocated_days"] == 15.0
    assert annual["remaining_days"] == 15.0

    # Search filter
    found = client.get("/api/v1/employees?search=Taylor", headers=admin_headers).json()
    assert len(found) == 1
    assert found[0]["email"] == "sam@test.io"

    # Employee role can only see themselves
    self_only = client.get("/api/v1/employees", headers=employee_headers).json()
    assert len(self_only) == 1
    assert self_only[0]["email"] == "jane@test.io"

    # Update & terminate
    upd = client.put(
        f"/api/v1/employees/{emp['id']}",
        json={"base_salary": 7200.0, "job_title": "Lead DevOps Engineer"},
        headers=admin_headers,
    )
    assert upd.status_code == 200
    assert upd.json()["base_salary"] == 7200.0

    term = client.delete(f"/api/v1/employees/{emp['id']}", headers=admin_headers)
    assert term.status_code == 200
    assert term.json()["status"] == "terminated"
