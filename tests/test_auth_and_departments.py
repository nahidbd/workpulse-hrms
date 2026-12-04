"""Tests for authentication, RBAC, and department management."""


def test_health_and_login_flow(client):
    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["status"] == "healthy"

    bad = client.post("/api/v1/auth/login", json={"email": "admin@test.io", "password": "wrong"})
    assert bad.status_code == 401

    ok = client.post("/api/v1/auth/login", json={"email": "admin@test.io", "password": "Admin@123"})
    assert ok.status_code == 200
    data = ok.json()
    assert data["token_type"] == "bearer"
    assert data["user"]["role"] == "admin"

    me = client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {data['access_token']}"})
    assert me.status_code == 200
    assert me.json()["email"] == "admin@test.io"


def test_department_crud_and_rbac(client, admin_headers, employee_headers):
    # Regular employee cannot create department
    forbidden = client.post(
        "/api/v1/departments",
        json={"code": "MKT", "name": "Marketing", "annual_budget": 120000},
        headers=employee_headers,
    )
    assert forbidden.status_code == 403

    # Admin creates department
    created = client.post(
        "/api/v1/departments",
        json={"code": "mkt", "name": "Marketing", "annual_budget": 120000, "description": "Growth"},
        headers=admin_headers,
    )
    assert created.status_code == 201
    dept = created.json()
    assert dept["code"] == "MKT"
    assert dept["employee_count"] == 0

    # Duplicate code rejected
    dup = client.post(
        "/api/v1/departments",
        json={"code": "MKT", "name": "Marketing 2", "annual_budget": 50000},
        headers=admin_headers,
    )
    assert dup.status_code == 409

    # Update department
    updated = client.put(
        f"/api/v1/departments/{dept['id']}",
        json={"annual_budget": 180000},
        headers=admin_headers,
    )
    assert updated.status_code == 200
    assert updated.json()["annual_budget"] == 180000

    # Delete empty department succeeds
    deleted = client.delete(f"/api/v1/departments/{dept['id']}", headers=admin_headers)
    assert deleted.status_code == 204

    # Deleting department with active employees fails
    depts = client.get("/api/v1/departments", headers=admin_headers).json()
    eng = next(d for d in depts if d["code"] == "ENG")
    blocked = client.delete(f"/api/v1/departments/{eng['id']}", headers=admin_headers)
    assert blocked.status_code == 400
