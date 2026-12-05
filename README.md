# HR Portal (HRMS v2.0) — Consultants Limited

Web-based Human Resource Management System built per the **Software Requirements Specification — HR Portal (HRMS)** using **Node.js (v22.5+ / v24+)**, **SQLite (`node:sqlite`)**, and a zero-dependency responsive SPA frontend.

> **Note on Runtime:** Implemented on Node.js + SQLite (zero external dependencies) with full functional fidelity to all 15 SRS modules, 16 Business Rules (`BR-01`–`BR-16`), ZKTeco `/iclock` ADMS protocol, 8-role RBAC matrix (Appendix B), Appendix A Reports, and Appendix C Day Status Codes.

## Implemented SRS Modules (15 / 15)

1. **Authentication & Access (`AUTH-01`–`AUTH-06`)**: Scrypt password hashing, TOTP 2FA (`RFC 6238`), rate limiting (10/min per email+IP, 120/min per IP), HTTP-only cookies, CSRF protection with form-preserving 419 handling, 8 roles with org/team RBAC, instant deactivation lockout.
2. **Employee Management (`EMP-01`–`EMP-05`)**: Multi-organisation (`Consultants Limited` & `IPAG Advisory`), `5075134xx` IDs, blood group badges, cross-organisation supervisors preserved on transfer, leavers automatically excluded after leaving date, live search + Search button, Employee Profile drawer.
3. **Attendance & Biometric Devices (`ATT-01`–`ATT-10`)**: ZKTeco Cloud Server Push (`/iclock/cdata`, `/iclock/getrequest`, `/iclock/devicecmd`, `/iclock/querydata`, 1,200 req/min limit), UDP pull, ZKTeco `.dat` & CSV import, deduplication via reference key, `HR_DATA_FROM` (`2026-11-01`) cutoff, unknown terminal tracking, unmatched punches linker, immutable raw punches, Live Attendance Board.
4. **Attendance Corrections (`COR-01`–`COR-05`)**: `Official Duty Late` & `Wrong / Missing Punch`, direct Super Admin approval, pending wrong-punch restores automatic half-day until reviewed, recent correctable days list.
5. **Leave Management (`LV-01`–`LV-08`)**: Casual (`CL`), Sick (`SL`), Replacement (`RL`), LWP & custom types; weekends (`Fri, Sat`) & holidays excluded; 2-tier flow (Supervisor recommends → Super Admin final approval inside SQLite transaction); immediate past-day recalculation; overlap prevention; bell + email alerts.
6. **Half-Day Leave (`HD-01`–`HD-07`)**: Automatic `0.5d CL` (`HL`) when first punch > `1:00 PM`; Manual First/Second Half (`HL1`/`HL2`) following shift midpoint (including Ramadan schedule) with optional PDF/JPG/PNG document upload (≤ 5 MB, private storage); no double deduction (`BR-07`); dedicated Half-Day Approval view with punches, CL balance & auto-deduction status.
7. **Late Attendance Policy (`LATE-01`–`LATE-03`)**: Monthly late day counter & automatic deduction calculation updated on every recalculation/approval.
8. **Holiday Work & Replacement Leave (`RL-01`–`RL-04`)**: Weekend/holiday punches mark `HW` and auto-grant expiring Replacement Leave credits usable for `RL` applications.
9. **Station Leave / Official Duty (`STL-01`)**: Official work away from office (`StL` / `NL` night stay) — counts as work, never deducts leave.
10. **Holidays & Special Schedules (`HOL-01`–`HOL-03`)**: Pre-loaded **2027 Bangladesh Ministry of Public Administration Holiday Calendar** + **Ramadan 2027 Office Hours** override schedule.
11. **Notices & Notifications (`NOT-01`–`NOT-03`)**: Dashboard Notice Board, Notification Bell with unread badge, and Outgoing Email Log.
12. **HR Reports Catalogue (`Appendix A`, `REP-01`–`REP-03`)**: 11 reports with auto-applying filters exported to **CSV**, **Excel (`.xls`)**, and **Classic HRIS Print/PDF**.
13. **Administration (`ADM-01`–`ADM-03`)**: Role-hierarchy user management, organisation/department/shift/policy management, immutable Audit Log.
14. **Encrypted Backups (`BAK-01`–`BAK-03`)**: AES-256-GCM encrypted SQLite backups (`HR_BACKUP_KEY` env var), SHA-256 checksums, Restore Verification Test, portal restore gated behind `HR_ALLOW_PORTAL_RESTORE=true`.
15. **Annual Leave Reset (`ANN-01`)**: Preview and execute year-end carry-forward & next-year entitlement opening.

## Running Locally

```bash
cd /Users/nahid/.gemini/antigravity/scratch/leave-management-system
npm start
```

Open **http://127.0.0.1:3456**. Demo accounts for all 8 SRS roles are available right on the sign-in page (password: `Password@123`, Super Admin: `admin@egenconsultants.com`).

## Automated Verification Tests

```bash
npm test
```
