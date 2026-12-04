"""Tests for leave applications, balance updates, approvals, cancellations, and attendance sync."""


def test_leave_workflow_and_attendance_sync(client, admin_headers, employee_headers):
    leave_types = client.get("/api/v1/leaves/types", headers=employee_headers).json()
    al_id = next(lt["id"] for lt in leave_types if lt["code"] == "AL")

    # Weekend-only leave rejected (2026-04-04 Sat to 2026-04-05 Sun)
    wknd = client.post(
        "/api/v1/leaves/requests",
        json={
            "leave_type_id": al_id,
            "start_date": "2026-04-04",
            "end_date": "2026-04-05",
            "reason": "Weekend test",
        },
        headers=employee_headers,
    )
    assert wknd.status_code == 400

    # Valid 3-weekday leave (Mon 2026-04-06 to Wed 2026-04-08)
    sub = client.post(
        "/api/v1/leaves/requests",
        json={
            "leave_type_id": al_id,
            "start_date": "2026-04-06",
            "end_date": "2026-04-08",
            "reason": "Spring vacation",
        },
        headers=employee_headers,
    )
    assert sub.status_code == 201
    req = sub.json()
    assert req["total_days"] == 3.0
    assert req["status"] == "pending"

    # Overlapping leave rejected
    overlap = client.post(
        "/api/v1/leaves/requests",
        json={
            "leave_type_id": al_id,
            "start_date": "2026-04-08",
            "end_date": "2026-04-10",
            "reason": "Overlap attempt",
        },
        headers=employee_headers,
    )
    assert overlap.status_code == 409

    # Balance reflects pending days
    bal = next(
        b
        for b in client.get("/api/v1/leaves/balances?year=2026", headers=employee_headers).json()
        if b["leave_type_code"] == "AL"
    )
    assert bal["pending_days"] == 3.0
    assert bal["remaining_days"] == 12.0

    # Admin approves request
    approved = client.post(
        f"/api/v1/leaves/requests/{req['id']}/review",
        json={"action": "approve", "comment": "Enjoy your time off"},
        headers=admin_headers,
    )
    assert approved.status_code == 200
    assert approved.json()["status"] == "approved"

    # Attendance records automatically synced as on_leave for all 3 days
    att = client.get(
        "/api/v1/attendance?date_from=2026-04-06&date_to=2026-04-08",
        headers=employee_headers,
    ).json()
    assert len(att) == 3
    assert all(r["status"] == "on_leave" for r in att)

    # Cancel approved leave restores balance & removes synced attendance
    cancelled = client.post(
        f"/api/v1/leaves/requests/{req['id']}/cancel", headers=employee_headers
    )
    assert cancelled.status_code == 200
    assert cancelled.json()["status"] == "cancelled"

    bal_after = next(
        b
        for b in client.get("/api/v1/leaves/balances?year=2026", headers=employee_headers).json()
        if b["leave_type_code"] == "AL"
    )
    assert bal_after["used_days"] == 0.0
    assert bal_after["remaining_days"] == 15.0

    att_after = client.get(
        "/api/v1/attendance?date_from=2026-04-06&date_to=2026-04-08",
        headers=employee_headers,
    ).json()
    assert len(att_after) == 0
