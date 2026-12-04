"""Tests for attendance clock-in/out, late detection, overtime, and CSV export."""


def test_clock_in_out_overtime_and_late(client, admin_headers, employee_headers):
    # Late arrival (09:30 with 09:00 shift & 15m grace -> 30m late)
    cin = client.post(
        "/api/v1/attendance/clock-in",
        json={"work_mode": "remote", "timestamp": "2026-03-09T09:30:00"},
        headers=employee_headers,
    )
    assert cin.status_code == 201
    rec = cin.json()
    assert rec["status"] == "late"
    assert rec["late_minutes"] == 30

    # Duplicate clock-in same date rejected
    dup = client.post(
        "/api/v1/attendance/clock-in",
        json={"work_mode": "office", "timestamp": "2026-03-09T10:00:00"},
        headers=employee_headers,
    )
    assert dup.status_code == 409

    # Clock out at 19:30 -> 10.0 worked hours, 2.0 overtime hours
    cout = client.post(
        "/api/v1/attendance/clock-out",
        json={"timestamp": "2026-03-09T19:30:00", "notes": "Release deployment"},
        headers=employee_headers,
    )
    assert cout.status_code == 200
    done = cout.json()
    assert done["worked_hours"] == 10.0
    assert done["overtime_hours"] == 2.0
    assert done["status"] == "late"

    # Half-day scenario (< 4 hours worked)
    client.post(
        "/api/v1/attendance/clock-in",
        json={"work_mode": "office", "timestamp": "2026-03-10T09:05:00"},
        headers=employee_headers,
    )
    half = client.post(
        "/api/v1/attendance/clock-out",
        json={"timestamp": "2026-03-10T12:05:00"},
        headers=employee_headers,
    )
    assert half.status_code == 200
    assert half.json()["worked_hours"] == 3.0
    assert half.json()["status"] == "half_day"

    # Monthly summary
    summary = client.get(
        "/api/v1/attendance/summary?year=2026&month=3", headers=employee_headers
    ).json()
    assert summary["total_records"] == 2
    assert summary["late_days"] == 1
    assert summary["half_days"] == 1
    assert summary["total_overtime_hours"] == 2.0

    # CSV export by admin
    csv_res = client.get("/api/v1/attendance/export", headers=admin_headers)
    assert csv_res.status_code == 200
    assert "text/csv" in csv_res.headers["content-type"]
    assert "EMP-0002" in csv_res.text
