-- WorkPulse HR Portal (HRMS v2.0) — Initial Seed Data for Cloudflare D1

INSERT INTO system_settings (key, value) VALUES
  ('HR_DATA_FROM', '2026-11-01'),
  ('HR_HALF_DAY_AFTER', '13:00'),
  ('portal_title', 'HR Portal — Consultants Limited'),
  ('daily_email_time', '09:30'),
  ('backup_retention_days', '30'),
  ('smtp_sender', 'hrms@egenconsultants.com');

INSERT INTO organisations (id, code, name, weekends, shift_start, shift_end, grace_minutes, timezone, cl_quota, sl_quota, rl_expiry_days, late_threshold_days, late_deduction_days, cl_carry_forward_max) VALUES
  (1, 'EGEN', 'Consultants Limited', '5,6', '09:00', '18:00', 15, 'Asia/Dhaka', 10, 14, 90, 3, 1, 2),
  (2, 'IPAG', 'IPAG Advisory', '5,6', '09:00', '18:00', 15, 'Asia/Dhaka', 10, 14, 90, 3, 1, 2);

INSERT INTO shifts (id, organisation_id, name, start_time, end_time, grace_minutes, is_default) VALUES
  (1, 1, 'Regular Dhaka Shift (9:00 AM - 6:00 PM)', '09:00', '18:00', 15, 1),
  (2, 2, 'Advisory Standard Shift (9:00 AM - 6:00 PM)', '09:00', '18:00', 15, 1);

INSERT INTO departments (id, organisation_id, code, name, head_name, description) VALUES
  (1, 1, 'ENG', 'Engineering & IT', 'Tariqul Islam', 'Systems architecture, HRMS & consulting delivery'),
  (2, 1, 'HR', 'Human Resources & Admin', 'Nadia Rahman', 'People ops, biometric attendance & compliance'),
  (3, 1, 'FIN', 'Finance & Accounts', 'Kamrul Hasan', 'Corporate finance, audit and grants'),
  (4, 2, 'ADV', 'Policy & Advisory', 'Dr. Farhana Kabir', 'Public policy research and international advisory'),
  (5, 2, 'OPS', 'Field Operations', 'Tariqul Islam', 'Regional projects, logistics and client coordination');

INSERT INTO employees (id, employee_code, device_user_id, full_name, email, phone, blood_group, organisation_id, department_id, designation, location, shift_id, supervisor_id, join_date, leaving_date, status) VALUES
  (1, '507513401', '507513401', 'Mahmudul Haque', 'admin@egenconsultants.com', '+880-1711-000101', 'O+', 1, 1, 'Head of IT & Super Admin', 'Dhaka, Level 4', 1, NULL, '2023-01-15', NULL, 'active'),
  (2, '507513402', '507513402', 'Nadia Rahman', 'hrhead@egenconsultants.com', '+880-1711-000102', 'A+', 1, 2, 'Head of HR', 'Dhaka, Level 4', 1, 1, '2022-06-01', NULL, 'active'),
  (3, '507513403', '507513403', 'Sadia Afrin', 'hr@egenconsultants.com', '+880-1711-000103', 'B+', 1, 2, 'HR Executive', 'Dhaka, Level 4', 1, 2, '2024-02-10', NULL, 'active'),
  (4, '507513404', '507513404', 'Tariqul Islam', 'supervisor@egenconsultants.com', '+880-1711-000104', 'AB+', 1, 1, 'Principal Consultant & Team Lead', 'Dhaka, Level 4', 1, 1, '2022-09-01', NULL, 'active'),
  (5, '507513405', '507513405', 'Arif Mahmud', 'employee@egenconsultants.com', '+880-1711-000105', 'O+', 1, 1, 'Senior Software Consultant', 'Dhaka, Level 4', 1, 4, '2024-05-01', NULL, 'active'),
  (6, '507513406', '507513406', 'Tasnim Jahan', 'tasnim@egenconsultants.com', '+880-1711-000106', 'B-', 1, 1, 'Data Analyst', 'Dhaka, Level 4', 1, 4, '2025-01-12', NULL, 'active'),
  (7, '507513407', '507513407', 'Kamrul Hasan', 'kamrul@egenconsultants.com', '+880-1711-000107', 'A-', 1, 3, 'Finance Manager', 'Dhaka, Level 4', 1, 1, '2023-04-01', NULL, 'active'),
  (8, '507513408', '507513408', 'Dr. Farhana Kabir', 'farhana@ipagadvisory.com', '+880-1711-000108', 'O-', 2, 4, 'Senior Policy Advisor', 'IPAG Office, Gulshan', 2, 1, '2023-07-01', NULL, 'active'),
  (9, '507513409', '507513409', 'Rafiqul Alam', 'rafiq@ipagadvisory.com', '+880-1711-000109', 'A+', 2, 5, 'Field Operations Officer', 'IPAG Office, Gulshan', 2, 4, '2024-08-15', NULL, 'active'),
  (10, '507513410', '507513410', 'Mehnaz Chowdhury', 'mehnaz@ipagadvisory.com', '+880-1711-000110', 'B+', 2, 4, 'Research Associate', 'IPAG Office, Gulshan', 2, 8, '2025-03-01', NULL, 'active'),
  (11, '507513411', '507513411', 'Rupa Akter', 'reception@egenconsultants.com', '+880-1711-000111', 'O+', 1, 2, 'Front Desk Officer', 'Dhaka, Level 4', 1, 2, '2024-01-05', NULL, 'active'),
  (12, '507513412', '507513412', 'Imran Siddiqui', 'imran@egenconsultants.com', '+880-1711-000112', 'AB-', 1, 3, 'Junior Accountant', 'Dhaka, Level 4', 1, 7, '2024-03-01', '2026-11-25', 'inactive');

INSERT INTO users (id, name, email, password_hash, role, organisation_id, employee_id, is_active) VALUES
  (1, 'Mahmudul Haque', 'admin@egenconsultants.com', 'pbkdf2:3a260d760d4578cfae652f93c312b58a:160eecf3b0277e3ff3c38afb7a32bb3e4a2f587547754df4f8fbd41b29b42daa', 'admin', 1, 1, 1),
  (2, 'Nadia Rahman', 'hrhead@egenconsultants.com', 'pbkdf2:3a260d760d4578cfae652f93c312b58a:160eecf3b0277e3ff3c38afb7a32bb3e4a2f587547754df4f8fbd41b29b42daa', 'hr_head', 1, 2, 1),
  (3, 'Sadia Afrin', 'hr@egenconsultants.com', 'pbkdf2:3a260d760d4578cfae652f93c312b58a:160eecf3b0277e3ff3c38afb7a32bb3e4a2f587547754df4f8fbd41b29b42daa', 'hr_employee', 1, 3, 1),
  (4, 'Tariqul Islam', 'supervisor@egenconsultants.com', 'pbkdf2:3a260d760d4578cfae652f93c312b58a:160eecf3b0277e3ff3c38afb7a32bb3e4a2f587547754df4f8fbd41b29b42daa', 'supervisor', 1, 4, 1),
  (5, 'Arif Mahmud', 'employee@egenconsultants.com', 'pbkdf2:3a260d760d4578cfae652f93c312b58a:160eecf3b0277e3ff3c38afb7a32bb3e4a2f587547754df4f8fbd41b29b42daa', 'employee', 1, 5, 1),
  (6, 'Rupa Akter', 'reception@egenconsultants.com', 'pbkdf2:3a260d760d4578cfae652f93c312b58a:160eecf3b0277e3ff3c38afb7a32bb3e4a2f587547754df4f8fbd41b29b42daa', 'receptionist', 1, 11, 1),
  (7, 'Leave Desk Notifier', 'notifier@egenconsultants.com', 'pbkdf2:3a260d760d4578cfae652f93c312b58a:160eecf3b0277e3ff3c38afb7a32bb3e4a2f587547754df4f8fbd41b29b42daa', 'leave_notifier', 1, 3, 1),
  (8, 'Executive Viewer', 'viewer@egenconsultants.com', 'pbkdf2:3a260d760d4578cfae652f93c312b58a:160eecf3b0277e3ff3c38afb7a32bb3e4a2f587547754df4f8fbd41b29b42daa', 'viewer', 1, 8, 1);

INSERT INTO devices (id, name, serial_number, ip_address, port, comm_key, organisation_id, direction, connection_type, location, last_contact_at, last_ip, is_known, status) VALUES
  (1, 'e.Gen IN', 'BAY5241400921', '192.168.10.201', 4370, 0, NULL, 'in', 'both', 'Dhaka, Level 4 Main Door', '2026-12-05 09:45:12', '103.48.16.44', 1, 'online'),
  (2, 'e.Gen Out', 'BAY5241400929', '', 4370, 0, NULL, 'out', 'adms', 'Dhaka, Level 4 Exit', '2026-12-05 09:42:08', '103.48.16.44', 1, 'online'),
  (3, 'IPAG IN', 'BAY5241400955', '192.168.20.105', 4370, 0, 2, 'both', 'both', 'IPAG Office, Gulshan', '2026-12-05 09:38:51', '103.92.201.18', 1, 'online'),
  (4, 'CEO Home', 'BAY5241401039', '', 4370, 0, NULL, 'both', 'adms', 'CEO Residence', '2026-12-04 18:10:00', '103.48.16.90', 1, 'online');

INSERT INTO leave_types (id, code, name, annual_quota, is_paid, is_unlimited, carry_forward_max, color, auto_deduct_priority, description) VALUES
  (1, 'CL', 'Casual Leave', 10, 1, 0, 2, '#2563eb', 1, 'Short-notice personal leave & half-day leave pool (0.5d auto/manual)'),
  (2, 'SL', 'Sick Leave', 14, 1, 0, 0, '#ef4444', 2, 'Paid medical recovery leave'),
  (3, 'RL', 'Replacement Leave', 0, 1, 0, 0, '#10b981', 3, 'Earned from weekend/holiday work credits (expires per policy)'),
  (4, 'LWP', 'Leave Without Pay', 0, 0, 1, 0, '#64748b', 90, 'Unpaid leave shown for unexplained absence');

INSERT INTO holidays (organisation_id, holiday_date, name, holiday_type, is_fixed, year) VALUES
  (NULL, '2026-12-16', 'Victory Day', 'general', 1, 2026),
  (NULL, '2026-12-25', 'Christmas Day', 'general', 1, 2026),
  (NULL, '2027-02-04', 'Shab-e-Barat', 'executive', 0, 2027),
  (NULL, '2027-02-21', 'Shaheed Day & International Mother Language Day', 'general', 1, 2027),
  (NULL, '2027-03-10', 'Eid-ul-Fitr (1st Day)', 'general', 0, 2027),
  (NULL, '2027-03-11', 'Eid-ul-Fitr (2nd Day)', 'executive', 0, 2027),
  (NULL, '2027-03-12', 'Eid-ul-Fitr (3rd Day)', 'executive', 0, 2027),
  (NULL, '2027-03-26', 'Independence & National Day', 'general', 1, 2027),
  (NULL, '2027-04-14', 'Bengali New Year (Pahela Baishakh)', 'executive', 1, 2027),
  (NULL, '2027-05-01', 'May Day', 'general', 1, 2027),
  (NULL, '2027-05-17', 'Eid-ul-Adha (1st Day)', 'general', 0, 2027),
  (NULL, '2027-05-18', 'Eid-ul-Adha (2nd Day)', 'executive', 0, 2027),
  (NULL, '2027-05-19', 'Eid-ul-Adha (3rd Day)', 'executive', 0, 2027),
  (NULL, '2027-05-20', 'Buddha Purnima', 'general', 0, 2027),
  (NULL, '2027-06-16', 'Ashura', 'executive', 0, 2027),
  (NULL, '2027-08-15', 'National Mourning Day / Janmashtami', 'general', 0, 2027),
  (NULL, '2027-08-26', 'Eid-e-Miladunnabi (S)', 'general', 0, 2027),
  (NULL, '2027-10-10', 'Durga Puja (Bijoya Dashami)', 'general', 0, 2027),
  (NULL, '2027-12-16', 'Victory Day', 'general', 1, 2027),
  (NULL, '2027-12-25', 'Christmas Day', 'general', 1, 2027);

INSERT INTO special_schedules (organisation_id, name, start_date, end_date, start_time, end_time, grace_minutes, half_day_after, is_active) VALUES
  (NULL, 'Ramadan 2027 Office Hours', '2027-02-08', '2027-03-09', '09:00', '15:30', 15, '12:15', 1);

INSERT INTO attendance_events (device_id, device_sn, device_user_id, employee_id, punch_time, punch_date, punch_hhmmss, in_out_state, source, reference_key) VALUES
  (1, 'BAY5241400921', '507513401', 1, '2026-12-01 08:54:10', '2026-12-01', '08:54:10', '0', 'push', '507513401|2026-12-01 08:54:10'),
  (2, 'BAY5241400929', '507513401', 1, '2026-12-01 18:14:22', '2026-12-01', '18:14:22', '1', 'push', '507513401|2026-12-01 18:14:22'),
  (1, 'BAY5241400921', '507513402', 2, '2026-12-01 09:02:05', '2026-12-01', '09:02:05', '0', 'push', '507513402|2026-12-01 09:02:05'),
  (2, 'BAY5241400929', '507513402', 2, '2026-12-01 18:05:40', '2026-12-01', '18:05:40', '1', 'push', '507513402|2026-12-01 18:05:40'),
  (1, 'BAY5241400921', '507513404', 4, '2026-12-01 08:58:31', '2026-12-01', '08:58:31', '0', 'push', '507513404|2026-12-01 08:58:31'),
  (2, 'BAY5241400929', '507513404', 4, '2026-12-01 18:20:00', '2026-12-01', '18:20:00', '1', 'push', '507513404|2026-12-01 18:20:00'),
  (1, 'BAY5241400921', '507513405', 5, '2026-12-01 09:28:15', '2026-12-01', '09:28:15', '0', 'push', '507513405|2026-12-01 09:28:15'),
  (2, 'BAY5241400929', '507513405', 5, '2026-12-01 18:10:00', '2026-12-01', '18:10:00', '1', 'push', '507513405|2026-12-01 18:10:00'),
  (1, 'BAY5241400921', '507513405', 5, '2026-12-02 13:24:00', '2026-12-02', '13:24:00', '0', 'push', '507513405|2026-12-02 13:24:00'),
  (2, 'BAY5241400929', '507513405', 5, '2026-12-02 18:12:00', '2026-12-02', '18:12:00', '1', 'push', '507513405|2026-12-02 18:12:00'),
  (1, 'BAY5241400921', '507513405', 5, '2026-12-03 09:04:00', '2026-12-03', '09:04:00', '0', 'push', '507513405|2026-12-03 09:04:00'),
  (2, 'BAY5241400929', '507513405', 5, '2026-12-03 18:04:00', '2026-12-03', '18:04:00', '1', 'push', '507513405|2026-12-03 18:04:00'),
  (1, 'BAY5241400921', '507513406', 6, '2026-12-01 08:55:00', '2026-12-01', '08:55:00', '0', 'push', '507513406|2026-12-01 08:55:00'),
  (2, 'BAY5241400929', '507513406', 6, '2026-12-01 18:01:00', '2026-12-01', '18:01:00', '1', 'push', '507513406|2026-12-01 18:01:00'),
  (1, 'BAY5241400921', '507513406', 6, '2026-12-04 10:00:00', '2026-12-04', '10:00:00', '0', 'push', '507513406|2026-12-04 10:00:00'),
  (2, 'BAY5241400929', '507513406', 6, '2026-12-04 16:30:00', '2026-12-04', '16:30:00', '1', 'push', '507513406|2026-12-04 16:30:00'),
  (3, 'BAY5241400955', '507513408', 8, '2026-12-01 09:08:11', '2026-12-01', '09:08:11', '0', 'push', '507513408|2026-12-01 09:08:11'),
  (3, 'BAY5241400955', '507513408', 8, '2026-12-01 18:02:15', '2026-12-01', '18:02:15', '1', 'push', '507513408|2026-12-01 18:02:15'),
  (1, 'BAY5241400921', '507513401', 1, '2026-12-05 09:10:00', '2026-12-05', '09:10:00', '0', 'push', '507513401|2026-12-05 09:10:00'),
  (1, 'BAY5241400921', '507513402', 2, '2026-12-05 09:15:00', '2026-12-05', '09:15:00', '0', 'push', '507513402|2026-12-05 09:15:00'),
  (1, 'BAY5241400921', '507513404', 4, '2026-12-05 09:22:00', '2026-12-05', '09:22:00', '0', 'push', '507513404|2026-12-05 09:22:00'),
  (3, 'BAY5241400955', '507513409', 9, '2026-12-05 09:30:00', '2026-12-05', '09:30:00', '0', 'push', '507513409|2026-12-05 09:30:00'),
  (1, 'BAY5241400921', '507513999', NULL, '2026-12-03 09:12:44', '2026-12-03', '09:12:44', '0', 'push', '507513999|2026-12-03 09:12:44');

INSERT INTO leave_requests (employee_id, leave_type_id, start_date, end_date, is_half_day, half_day_session, session_start, session_end, total_days, reason, source, status, applied_by, recommended_by, recommendation_remarks, recommended_at, reviewed_by, review_remarks, reviewed_at) VALUES
  (7, 2, '2026-12-01', '2026-12-02', 0, NULL, NULL, NULL, 2, 'Seasonal fever & doctor rest', 'application', 'approved', 'Kamrul Hasan', 'Mahmudul Haque', 'Recommended', '2026-11-30 15:00:00', 'Mahmudul Haque', 'Approved — get well soon.', '2026-11-30 16:00:00'),
  (5, 1, '2026-12-08', '2026-12-09', 0, NULL, NULL, NULL, 2, 'Family travel to Sylhet', 'application', 'recommended', 'Arif Mahmud', 'Tariqul Islam', 'Sprint deliverables covered; recommended.', '2026-12-04 14:20:00', NULL, '', NULL),
  (9, 1, '2026-12-10', '2026-12-10', 0, NULL, NULL, NULL, 1, 'Personal bank & passport work', 'application', 'pending', 'Rafiqul Alam', NULL, '', NULL, NULL, '', NULL),
  (6, 1, '2026-12-07', '2026-12-07', 1, 'first_half', '09:00', '13:30', 0.5, 'Morning dental checkup', 'application', 'pending', 'Tasnim Jahan', NULL, '', NULL, NULL, '', NULL);

INSERT INTO attendance_corrections (employee_id, attendance_date, correction_type, requested_in, requested_out, od_minutes, reason, status) VALUES
  (5, '2026-12-01', 'official_duty_late', '09:00', '18:10', 30, 'Client briefing at Bangladesh Bank before reaching office', 'pending');

INSERT INTO station_leaves (employee_id, start_date, end_date, destination, purpose, is_night_stay, status, reviewed_by, review_remarks, reviewed_at) VALUES
  (10, '2026-12-03', '2026-12-03', 'Chattogram Port Authority', 'Project site inspection and stakeholder workshop', 0, 'approved', 'Mahmudul Haque', 'Approved official duty', '2026-12-02 17:00:00');

INSERT INTO replacement_credits (employee_id, worked_date, credit_days, used_days, expires_on, status, is_night_stay, notes) VALUES
  (6, '2026-12-04', 1.0, 0, '2027-03-04', 'active', 0, 'Friday deployment & data migration support');

INSERT INTO notices (title, body, priority, organisation_id, posted_by) VALUES
  ('2027 Government Holiday Calendar Published', 'The official Ministry of Public Administration holiday schedule for 2027 (issued 5 Nov 2026) has been loaded into the HR Portal. Optional religious holidays (max 3/year) may be applied as leave per policy.', 'important', NULL, 'Nadia Rahman'),
  ('Half-Day Auto-Deduction & Correction Policy Reminder', 'Per BR-05, first check-in after 1:00 PM on working days automatically deducts 0.5 day Casual Leave (HL). Submit an Attendance Correction request if your punch was missed or on official duty.', 'normal', NULL, 'Mahmudul Haque');

INSERT INTO notifications (user_id, title, message, link_view, is_read) VALUES
  (1, 'Leave Ready for Final Approval', 'Arif Mahmud (CL, 2 days) was recommended by Tariqul Islam and awaits Super Admin approval.', 'leaves', 0),
  (1, 'Half-Day Request Pending', 'Tasnim Jahan applied for First Half CL on Mon, 07 Dec 2026.', 'half-day', 0),
  (4, 'Team Leave Awaiting Recommendation', 'Rafiqul Alam (IPAG Advisory) requested 1 day CL on Thu, 10 Dec 2026.', 'leaves', 0),
  (5, 'Auto Half-Day Recorded', 'First punch at 1:24 PM on Wed, 02 Dec 2026 triggered 0.5 day CL (HL). Submit a correction if applicable.', 'corrections', 0);

INSERT INTO audit_logs (actor_user_id, actor_name, actor_role, action, entity_type, entity_id, details, ip_address) VALUES
  (1, 'Mahmudul Haque', 'admin', 'SYSTEM_DEPLOY_V2', 'portal', 'v2.0', 'Migrated WorkPulse HRMS on Cloudflare D1 with 2027 holidays, 2 organisations, 8 SRS roles, and 4 ZKTeco terminals', '127.0.0.1');
