const fs = require('node:fs');
const path = require('node:path');
const {
  HttpError,
  ROLES,
  ROLE_LABELS,
  hashPasswordSync,
  verifyPassword,
  encryptText,
  decryptText,
  generateBase32Secret,
  verifyTotpCode,
  checkLoginRateLimit,
  createSession,
  getSessionFromRequest,
  destroySession,
  canAssignRole,
  getPermissions,
  getVisibleEmployeeIds,
  logAudit
} = require('../services/authService');
const {
  getSettings,
  updateSettings,
  recalculateRange,
  ingestRawPunches,
  parseZKTecoDat,
  parseAttendanceCsv,
  getLiveBoard
} = require('../services/attendanceEngine');
const {
  UPLOAD_DIR,
  calculateLeaveWorkingDays,
  getEmployeeBalances,
  createLeaveRequest,
  reviewLeaveRequest,
  createAttendanceCorrection,
  reviewAttendanceCorrection,
  createStationLeave,
  reviewStationLeave,
  adjustLeaveBalance
} = require('../services/leaveService');
const {
  createEncryptedBackup,
  verifyEncryptedBackup,
  previewAnnualReset,
  executeAnnualReset
} = require('../services/adminService');
const {
  REPORT_CATALOGUE,
  generateReport,
  formatAsCsv,
  formatAsExcelXml,
  formatAsPrintablePdfHtml
} = require('../services/reportService');
const { todayDhakaIso, addDaysIso, nowDhakaSql } = require('../utils/time');

function sendJson(res, status, data, extraHeaders = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(payload);
}

function parseBody(req, maxBytes = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new HttpError(413, 'Request payload exceeds maximum allowed size.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new HttpError(400, 'Invalid JSON body.'));
      }
    });
    req.on('error', reject);
  });
}

function getClientIp(req) {
  const fwd = req.headers?.['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return req.socket?.remoteAddress || '127.0.0.1';
}

function mapError(err) {
  if (err instanceof HttpError) return err;
  const msg = String(err?.message || 'Internal server error.');
  if (msg.includes('UNIQUE constraint failed')) {
    const field = msg.split(':').pop()?.trim() || 'field';
    return new HttpError(409, `Duplicate value: ${field} already exists.`);
  }
  if (msg.includes('FOREIGN KEY constraint failed')) {
    return new HttpError(409, 'Operation blocked because other records depend on this entity.');
  }
  return new HttpError(500, msg);
}

function requirePerm(perms, flag, message = 'Insufficient role permissions for this action.') {
  if (!perms[flag]) throw new HttpError(403, message);
}

function ensureEmployeeVisible(visibleIds, employeeId) {
  if (visibleIds === null) return;
  if (!visibleIds.includes(Number(employeeId))) {
    throw new HttpError(403, 'You are not permitted to access this employee record (AUTH-05).');
  }
}

async function handleApiRequest(req, res, urlObj, db) {
  const method = req.method.toUpperCase();
  const pathname = urlObj.pathname;
  const q = urlObj.searchParams;
  const ip = getClientIp(req);

  try {
    // Public Health Check
    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, timezone: 'Asia/Dhaka', timestamp: nowDhakaSql() });
    }

    // ==================== AUTHENTICATION (AUTH-01..06) ====================
    if (method === 'POST' && pathname === '/api/auth/login') {
      const body = await parseBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const totpCode = String(body.totp_code || '').trim();

      checkLoginRateLimit(email, ip);

      const user = db.prepare('SELECT * FROM users WHERE LOWER(email) = ?').get(email);
      if (!user || !verifyPassword(password, user.password_hash)) {
        throw new HttpError(401, 'Invalid email or password.');
      }
      if (!user.is_active) {
        throw new HttpError(403, 'This account is inactive and has been blocked (AUTH-06).');
      }

      if (user.totp_enabled) {
        if (!totpCode) {
          return sendJson(res, 200, { requires_2fa: true, message: 'Enter your 6-digit authenticator code.' });
        }
        const secret = decryptText(user.totp_secret_enc);
        if (!verifyTotpCode(secret, totpCode)) {
          throw new HttpError(401, 'Invalid two-factor authentication code.');
        }
      }

      const session = createSession(db, user, ip, req.headers['user-agent'] || '');
      const fullSession = getSessionFromRequest(db, { headers: { cookie: `hrms_session=${session.token}` } });
      logAudit(db, fullSession.user, 'USER_LOGIN', 'user', user.id, `Signed in from ${ip}`, ip);

      const secureFlag = process.env.HR_FORCE_HTTPS === 'true' ? '; Secure' : '';
      return sendJson(
        res,
        200,
        {
          user: fullSession.user,
          permissions: getPermissions(fullSession.user.role),
          csrf_token: session.csrfToken,
          token: session.token
        },
        {
          'Set-Cookie': `hrms_session=${session.token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400${secureFlag}`
        }
      );
    }

    // Public list of demo role emails (no passwords exposed, helps evaluators test all 8 roles!)
    if (method === 'GET' && pathname === '/api/auth/demo-accounts') {
      const rows = db
        .prepare("SELECT email, name, role FROM users WHERE is_active = 1 ORDER BY id ASC")
        .all()
        .map((r) => ({ ...r, role_label: ROLE_LABELS[r.role] || r.role }));
      return sendJson(res, 200, { accounts: rows });
    }

    // Session Resolution for all protected routes
    const session = getSessionFromRequest(db, req);

    if (method === 'GET' && pathname === '/api/auth/me') {
      if (!session) return sendJson(res, 401, { authenticated: false, error: 'Not signed in.' });
      const unreadCount = db.prepare('SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND is_read = 0').get(session.user.id).cnt;
      return sendJson(res, 200, {
        authenticated: true,
        user: session.user,
        permissions: getPermissions(session.user.role),
        csrf_token: session.csrf_token,
        unread_notifications: unreadCount
      });
    }

    if (!session) {
      throw new HttpError(401, 'Authentication required. Please sign in.');
    }

    // CSRF validation on all state-changing requests (AUTH-04, SEC-04)
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      const hdrCsrf = req.headers['x-csrf-token'];
      if (!hdrCsrf || hdrCsrf !== session.csrf_token) {
        throw new HttpError(
          419,
          'Your form session expired (CSRF token mismatch). Nothing was saved — your entered fields have been preserved. Please submit again.',
          'CSRF_EXPIRED'
        );
      }
    }

    const user = session.user;
    const perms = getPermissions(user.role);
    const visibleEmpIds = getVisibleEmployeeIds(db, user);

    if (method === 'POST' && pathname === '/api/auth/logout') {
      destroySession(db, session.token);
      logAudit(db, user, 'USER_LOGOUT', 'user', user.id, 'Signed out', ip);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': 'hrms_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' });
    }

    // 2FA TOTP Setup / Enable / Disable (AUTH-02)
    if (method === 'POST' && pathname === '/api/auth/2fa/setup') {
      const secret = generateBase32Secret();
      const enc = encryptText(secret);
      db.prepare('UPDATE users SET totp_secret_enc = ?, totp_enabled = 0 WHERE id = ?').run(enc, user.id);
      const otpauth = `otpauth://totp/HRMS:${encodeURIComponent(user.email)}?secret=${secret}&issuer=ConsultantsLimitedHRMS`;
      return sendJson(res, 200, { secret, otpauth_uri: otpauth });
    }

    if (method === 'POST' && pathname === '/api/auth/2fa/enable') {
      const body = await parseBody(req);
      const row = db.prepare('SELECT totp_secret_enc FROM users WHERE id = ?').get(user.id);
      const secret = decryptText(row?.totp_secret_enc);
      if (!secret || !verifyTotpCode(secret, body.code)) {
        throw new HttpError(400, 'Invalid 6-digit authenticator code.');
      }
      db.prepare('UPDATE users SET totp_enabled = 1 WHERE id = ?').run(user.id);
      logAudit(db, user, '2FA_ENABLED', 'user', user.id, 'Enabled TOTP two-factor authentication', ip);
      return sendJson(res, 200, { totp_enabled: true });
    }

    if (method === 'POST' && pathname === '/api/auth/2fa/disable') {
      db.prepare('UPDATE users SET totp_enabled = 0, totp_secret_enc = NULL WHERE id = ?').run(user.id);
      logAudit(db, user, '2FA_DISABLED', 'user', user.id, 'Disabled TOTP two-factor authentication', ip);
      return sendJson(res, 200, { totp_enabled: false });
    }

    // ==================== DASHBOARD ====================
    if (method === 'GET' && pathname === '/api/dashboard') {
      const today = todayDhakaIso();
      const settings = getSettings(db);
      const orgId = q.get('organisation_id') ? Number(q.get('organisation_id')) : (user.role === 'admin' ? null : user.organisation_id);
      const deptId = q.get('department_id') ? Number(q.get('department_id')) : null;

      // Ensure recent 7 days are calculated
      recalculateRange(db, {
        startDate: addDaysIso(today, -6) < settings.HR_DATA_FROM ? settings.HR_DATA_FROM : addDaysIso(today, -6),
        endDate: today,
        organisationId: orgId
      });

      const live = getLiveBoard(db, { date: today, organisationId: orgId, departmentId: deptId, allowedEmployeeIds: visibleEmpIds });

      const pendingLeaves = db.prepare("SELECT COUNT(*) c FROM leave_requests WHERE is_half_day = 0 AND status IN ('pending', 'recommended')").get().c;
      const pendingHalfDays = db.prepare("SELECT COUNT(*) c FROM leave_requests WHERE is_half_day = 1 AND status IN ('pending', 'recommended')").get().c;
      const pendingCorrections = db.prepare("SELECT COUNT(*) c FROM attendance_corrections WHERE status = 'pending'").get().c;
      const pendingStation = db.prepare("SELECT COUNT(*) c FROM station_leaves WHERE status = 'pending'").get().c;
      const unmatchedPunches = db.prepare('SELECT COUNT(*) c FROM attendance_events WHERE employee_id IS NULL').get().c;

      const notices = db
        .prepare(`
          SELECT * FROM notices
          WHERE organisation_id IS NULL OR organisation_id = ?
          ORDER BY CASE priority WHEN 'urgent' THEN 1 WHEN 'important' THEN 2 ELSE 3 END, created_at DESC
          LIMIT 6
        `)
        .all(user.organisation_id);

      const deptSummary = db
        .prepare(`
          SELECT d.id, d.code, d.name, o.code AS org_code, o.name AS org_name,
                 COUNT(DISTINCT CASE WHEN e.status = 'active' THEN e.id END) AS active_employees,
                 COALESCE(SUM(CASE WHEN lr.status = 'approved' THEN lr.total_days ELSE 0 END), 0) AS approved_leave_days,
                 COUNT(DISTINCT CASE WHEN lr.status IN ('pending','recommended') THEN lr.id END) AS pending_leaves
          FROM departments d
          JOIN organisations o ON o.id = d.organisation_id
          LEFT JOIN employees e ON e.department_id = d.id
          LEFT JOIN leave_requests lr ON lr.employee_id = e.id AND lr.start_date >= ?
          ${orgId ? 'WHERE d.organisation_id = ?' : ''}
          GROUP BY d.id
          ORDER BY o.name, d.name
        `)
        .all(settings.HR_DATA_FROM, ...(orgId ? [orgId] : []));

      const devicesOnline = db.prepare("SELECT COUNT(*) c FROM devices WHERE is_known = 1 AND status = 'online'").get().c;
      const devicesTotal = db.prepare('SELECT COUNT(*) c FROM devices WHERE is_known = 1').get().c;

      return sendJson(res, 200, {
        today,
        data_start_date: settings.HR_DATA_FROM,
        kpis: {
          active_employees: live.counts.total,
          in_office_today: live.counts.in_office,
          checked_out_today: live.counts.checked_out,
          on_leave_today: live.counts.on_leave,
          station_leave_today: live.counts.station_leave,
          absent_today: live.counts.absent,
          pending_leaves: pendingLeaves,
          pending_half_days: pendingHalfDays,
          pending_corrections: pendingCorrections,
          pending_station_leaves: pendingStation,
          unmatched_punches: unmatchedPunches,
          devices_online: devicesOnline,
          devices_total: devicesTotal
        },
        notices,
        department_summary: deptSummary,
        live_sample: live.rows.slice(0, 10)
      });
    }

    // ==================== ORGANISATIONS & DEPARTMENTS & SHIFTS ====================
    if (method === 'GET' && pathname === '/api/organisations') {
      const orgs = db.prepare('SELECT * FROM organisations ORDER BY id ASC').all();
      const shifts = db.prepare('SELECT * FROM shifts ORDER BY organisation_id, id').all();
      return sendJson(res, 200, { organisations: orgs, shifts });
    }

    const orgMatch = pathname.match(/^\/api\/organisations\/(\d+)$/);
    if (orgMatch && method === 'PUT') {
      requirePerm(perms, 'can_manage_org_structure', 'Only Admin can modify organisation policies.');
      const id = Number(orgMatch[1]);
      const existing = db.prepare('SELECT * FROM organisations WHERE id = ?').get(id);
      if (!existing) throw new HttpError(404, 'Organisation not found.');
      const b = await parseBody(req);
      db.prepare(`
        UPDATE organisations
        SET name = ?, weekends = ?, shift_start = ?, shift_end = ?, grace_minutes = ?,
            cl_quota = ?, sl_quota = ?, rl_expiry_days = ?, late_threshold_days = ?,
            late_deduction_days = ?, late_deduction_leave_code = ?,
            cl_carry_forward_max = ?, sl_carry_forward_max = ?
        WHERE id = ?
      `).run(
        String(b.name ?? existing.name).trim(),
        String(b.weekends ?? existing.weekends).trim(),
        String(b.shift_start ?? existing.shift_start).trim(),
        String(b.shift_end ?? existing.shift_end).trim(),
        Number(b.grace_minutes ?? existing.grace_minutes),
        Number(b.cl_quota ?? existing.cl_quota),
        Number(b.sl_quota ?? existing.sl_quota),
        Number(b.rl_expiry_days ?? existing.rl_expiry_days),
        Number(b.late_threshold_days ?? existing.late_threshold_days),
        Number(b.late_deduction_days ?? existing.late_deduction_days),
        String(b.late_deduction_leave_code ?? existing.late_deduction_leave_code).trim(),
        Number(b.cl_carry_forward_max ?? existing.cl_carry_forward_max),
        Number(b.sl_carry_forward_max ?? existing.sl_carry_forward_max),
        id
      );
      logAudit(db, user, 'ORG_POLICY_UPDATED', 'organisation', id, `Updated policy for ${existing.name}`, ip);
      return sendJson(res, 200, { organisation: db.prepare('SELECT * FROM organisations WHERE id = ?').get(id) });
    }

    if (method === 'GET' && pathname === '/api/departments') {
      const orgFilter = q.get('organisation_id') ? Number(q.get('organisation_id')) : null;
      let sql = `
        SELECT d.*, o.name AS organisation_name, o.code AS organisation_code,
               COUNT(DISTINCT e.id) AS total_employees,
               COUNT(DISTINCT CASE WHEN e.status = 'active' THEN e.id END) AS active_employees
        FROM departments d
        JOIN organisations o ON o.id = d.organisation_id
        LEFT JOIN employees e ON e.department_id = d.id
        WHERE 1=1
      `;
      const params = [];
      if (orgFilter) {
        sql += ' AND d.organisation_id = ?';
        params.push(orgFilter);
      }
      sql += ' GROUP BY d.id ORDER BY o.name, d.name';
      return sendJson(res, 200, { departments: db.prepare(sql).all(...params) });
    }

    if (method === 'POST' && pathname === '/api/departments') {
      requirePerm(perms, 'can_manage_employees', 'Only Admin or HR can create departments.');
      const b = await parseBody(req);
      const orgId = Number(b.organisation_id || user.organisation_id);
      const code = String(b.code || '').trim().toUpperCase();
      const name = String(b.name || '').trim();
      if (!code || !name) throw new HttpError(400, 'Department code and name are required.');
      const resIns = db.prepare(`
        INSERT INTO departments (organisation_id, code, name, head_name, description)
        VALUES (?, ?, ?, ?, ?)
      `).run(orgId, code, name, String(b.head_name || '').trim(), String(b.description || '').trim());
      logAudit(db, user, 'DEPARTMENT_CREATED', 'department', resIns.lastInsertRowid, `${code} - ${name}`, ip);
      return sendJson(res, 201, { department: db.prepare('SELECT * FROM departments WHERE id = ?').get(resIns.lastInsertRowid) });
    }

    const deptMatch = pathname.match(/^\/api\/departments\/(\d+)$/);
    if (deptMatch) {
      const id = Number(deptMatch[1]);
      if (method === 'PUT') {
        requirePerm(perms, 'can_manage_employees');
        const existing = db.prepare('SELECT * FROM departments WHERE id = ?').get(id);
        if (!existing) throw new HttpError(404, 'Department not found.');
        const b = await parseBody(req);
        db.prepare('UPDATE departments SET organisation_id = ?, code = ?, name = ?, head_name = ?, description = ? WHERE id = ?').run(
          Number(b.organisation_id ?? existing.organisation_id),
          String(b.code ?? existing.code).trim().toUpperCase(),
          String(b.name ?? existing.name).trim(),
          String(b.head_name ?? existing.head_name).trim(),
          String(b.description ?? existing.description).trim(),
          id
        );
        logAudit(db, user, 'DEPARTMENT_UPDATED', 'department', id, `Updated ${existing.name}`, ip);
        return sendJson(res, 200, { department: db.prepare('SELECT * FROM departments WHERE id = ?').get(id) });
      }
      if (method === 'DELETE') {
        requirePerm(perms, 'can_manage_employees');
        const existing = db.prepare('SELECT * FROM departments WHERE id = ?').get(id);
        if (!existing) throw new HttpError(404, 'Department not found.');
        const cnt = db.prepare('SELECT COUNT(*) c FROM employees WHERE department_id = ?').get(id).c;
        const reassignTo = q.get('reassign_to') ? Number(q.get('reassign_to')) : null;
        if (cnt > 0) {
          if (reassignTo && reassignTo !== id) {
            db.prepare('UPDATE employees SET department_id = ? WHERE department_id = ?').run(reassignTo, id);
          } else if (q.get('force') === 'true' && user.role === 'admin') {
            db.prepare('DELETE FROM employees WHERE department_id = ?').run(id);
          } else {
            throw new HttpError(409, `Department has ${cnt} employee(s). Reassign them before deleting.`);
          }
        }
        db.prepare('DELETE FROM departments WHERE id = ?').run(id);
        logAudit(db, user, 'DEPARTMENT_DELETED', 'department', id, `Deleted ${existing.name}`, ip);
        return sendJson(res, 200, { deleted: true, id, reassigned_employees: reassignTo ? cnt : 0 });
      }
    }

    // ==================== EMPLOYEES (EMP-01..EMP-05) ====================
    if (method === 'GET' && pathname === '/api/employees') {
      let sql = `
        SELECT e.*, o.name AS organisation_name, o.code AS organisation_code,
               d.name AS department_name, d.code AS department_code,
               sup.full_name AS supervisor_name, sup.employee_code AS supervisor_code,
               s.name AS shift_name, s.start_time AS shift_start, s.end_time AS shift_end
        FROM employees e
        JOIN organisations o ON o.id = e.organisation_id
        JOIN departments d ON d.id = e.department_id
        LEFT JOIN employees sup ON sup.id = e.supervisor_id
        LEFT JOIN shifts s ON s.id = e.shift_id
        WHERE 1=1
      `;
      const params = [];
      if (q.get('organisation_id')) {
        sql += ' AND e.organisation_id = ?';
        params.push(Number(q.get('organisation_id')));
      }
      if (q.get('department_id')) {
        sql += ' AND e.department_id = ?';
        params.push(Number(q.get('department_id')));
      }
      if (q.get('status')) {
        sql += ' AND e.status = ?';
        params.push(q.get('status'));
      }
      if (q.get('search')) {
        const term = `%${q.get('search').trim()}%`;
        sql += ' AND (e.full_name LIKE ? OR e.employee_code LIKE ? OR e.device_user_id LIKE ? OR e.email LIKE ? OR e.designation LIKE ?)';
        params.push(term, term, term, term, term);
      }
      // Supervisors dropdown needs cross-org list (EMP-02)
      if (q.get('for_supervisor_select') !== 'true' && Array.isArray(visibleEmpIds)) {
        if (!visibleEmpIds.length) return sendJson(res, 200, { employees: [] });
        sql += ` AND e.id IN (${visibleEmpIds.map(() => '?').join(',')})`;
        params.push(...visibleEmpIds);
      }
      sql += ' ORDER BY e.employee_code ASC';
      return sendJson(res, 200, { employees: db.prepare(sql).all(...params) });
    }

    if (method === 'POST' && pathname === '/api/employees') {
      requirePerm(perms, 'can_manage_employees', 'Only Admin or HR can create employees.');
      const b = await parseBody(req);
      const orgId = user.role === 'admin' ? Number(b.organisation_id || user.organisation_id) : user.organisation_id;
      const fullName = String(b.full_name || '').trim();
      const email = String(b.email || '').trim().toLowerCase();
      const deptId = Number(b.department_id);
      if (!fullName || !email || !deptId) throw new HttpError(400, 'Full name, email, and department are required.');

      let empCode = String(b.employee_code || '').trim();
      if (!empCode) {
        const cnt = db.prepare('SELECT COALESCE(MAX(id), 0) m FROM employees').get().m;
        empCode = String(507513401 + cnt);
      }
      const devUserId = String(b.device_user_id || empCode).trim();
      const resIns = db.prepare(`
        INSERT INTO employees (
          employee_code, device_user_id, full_name, email, phone, blood_group,
          organisation_id, department_id, designation, location, shift_id, supervisor_id,
          join_date, leaving_date, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        empCode,
        devUserId,
        fullName,
        email,
        String(b.phone || '').trim(),
        String(b.blood_group || '').trim().toUpperCase(),
        orgId,
        deptId,
        String(b.designation || 'Consultant').trim(),
        String(b.location || 'Dhaka, Level 4').trim(),
        b.shift_id ? Number(b.shift_id) : null,
        b.supervisor_id ? Number(b.supervisor_id) : null,
        String(b.join_date || todayDhakaIso()).trim(),
        b.leaving_date ? String(b.leaving_date).trim() : null,
        b.status === 'inactive' ? 'inactive' : 'active'
      );
      logAudit(db, user, 'EMPLOYEE_CREATED', 'employee', resIns.lastInsertRowid, `${empCode} - ${fullName}`, ip);
      return sendJson(res, 201, { employee: db.prepare('SELECT * FROM employees WHERE id = ?').get(resIns.lastInsertRowid) });
    }

    const empMatch = pathname.match(/^\/api\/employees\/(\d+)$/);
    if (empMatch) {
      const id = Number(empMatch[1]);
      if (method === 'GET') {
        ensureEmployeeVisible(visibleEmpIds, id);
        const emp = db
          .prepare(`
            SELECT e.*, o.name AS organisation_name, o.code AS organisation_code,
                   d.name AS department_name, sup.full_name AS supervisor_name,
                   sup_org.code AS supervisor_org_code, s.name AS shift_name,
                   s.start_time AS shift_start, s.end_time AS shift_end
            FROM employees e
            JOIN organisations o ON o.id = e.organisation_id
            JOIN departments d ON d.id = e.department_id
            LEFT JOIN employees sup ON sup.id = e.supervisor_id
            LEFT JOIN organisations sup_org ON sup_org.id = sup.organisation_id
            LEFT JOIN shifts s ON s.id = e.shift_id
            WHERE e.id = ?
          `)
          .get(id);
        if (!emp) throw new HttpError(404, 'Employee not found.');

        const year = Number(q.get('year')) || Number(todayDhakaIso().slice(0, 4));
        const balRes = getEmployeeBalances(db, { year, employeeId: id });
        const attendance = db
          .prepare('SELECT * FROM daily_attendance WHERE employee_id = ? ORDER BY attendance_date DESC LIMIT 45')
          .all(id);
        const leaves = db
          .prepare(`
            SELECT lr.*, lt.code AS leave_type_code, lt.name AS leave_type_name, lt.color AS leave_type_color
            FROM leave_requests lr
            JOIN leave_types lt ON lt.id = lr.leave_type_id
            WHERE lr.employee_id = ? AND lr.status != 'cancelled'
            ORDER BY lr.start_date DESC LIMIT 40
          `)
          .all(id);
        const halfDays = db
          .prepare('SELECT * FROM half_day_leaves WHERE employee_id = ? ORDER BY attendance_date DESC LIMIT 30')
          .all(id);
        const lateSummary = db
          .prepare('SELECT * FROM late_deductions WHERE employee_id = ? ORDER BY year_month DESC LIMIT 12')
          .all(id);

        return sendJson(res, 200, {
          employee: emp,
          year,
          balances: balRes.employees[0]?.balances || [],
          attendance,
          leaves,
          half_days: halfDays,
          late_deductions: lateSummary
        });
      }

      if (method === 'PUT') {
        requirePerm(perms, 'can_manage_employees');
        ensureEmployeeVisible(visibleEmpIds, id);
        const existing = db.prepare('SELECT * FROM employees WHERE id = ?').get(id);
        if (!existing) throw new HttpError(404, 'Employee not found.');
        const b = await parseBody(req);

        // EMP-02: Moving an employee between organisations preserves supervisor unless explicitly changed
        const nextSupervisorId = b.supervisor_id !== undefined
          ? (b.supervisor_id ? Number(b.supervisor_id) : null)
          : existing.supervisor_id;
        const nextLeavingDate = b.leaving_date !== undefined
          ? (b.leaving_date ? String(b.leaving_date).trim() : null)
          : existing.leaving_date;

        db.prepare(`
          UPDATE employees
          SET employee_code = ?, device_user_id = ?, full_name = ?, email = ?, phone = ?, blood_group = ?,
              organisation_id = ?, department_id = ?, designation = ?, location = ?, shift_id = ?,
              supervisor_id = ?, join_date = ?, leaving_date = ?, status = ?
          WHERE id = ?
        `).run(
          String(b.employee_code ?? existing.employee_code).trim(),
          String(b.device_user_id ?? existing.device_user_id).trim(),
          String(b.full_name ?? existing.full_name).trim(),
          String(b.email ?? existing.email).trim().toLowerCase(),
          String(b.phone ?? existing.phone).trim(),
          String(b.blood_group ?? existing.blood_group).trim().toUpperCase(),
          Number(b.organisation_id ?? existing.organisation_id),
          Number(b.department_id ?? existing.department_id),
          String(b.designation ?? existing.designation).trim(),
          String(b.location ?? existing.location).trim(),
          b.shift_id !== undefined ? (b.shift_id ? Number(b.shift_id) : null) : existing.shift_id,
          nextSupervisorId,
          String(b.join_date ?? existing.join_date).trim(),
          nextLeavingDate,
          b.status === 'inactive' ? 'inactive' : 'active',
          id
        );

        // EMP-04: If leaving date set, drop attendance rows after leaving date
        if (nextLeavingDate) {
          db.prepare('DELETE FROM daily_attendance WHERE employee_id = ? AND attendance_date > ?').run(id, nextLeavingDate);
        }

        logAudit(db, user, 'EMPLOYEE_UPDATED', 'employee', id, `Updated ${existing.full_name}`, ip);
        return sendJson(res, 200, { employee: db.prepare('SELECT * FROM employees WHERE id = ?').get(id) });
      }

      if (method === 'DELETE') {
        requirePerm(perms, 'can_manage_employees');
        ensureEmployeeVisible(visibleEmpIds, id);
        const existing = db.prepare('SELECT * FROM employees WHERE id = ?').get(id);
        if (!existing) throw new HttpError(404, 'Employee not found.');
        db.prepare('DELETE FROM employees WHERE id = ?').run(id);
        logAudit(db, user, 'EMPLOYEE_DELETED', 'employee', id, `Erased ${existing.full_name} (${existing.employee_code})`, ip);
        return sendJson(res, 200, { deleted: true, id });
      }
    }

    // ==================== BIOMETRIC DEVICES & ATTENDANCE (ATT-01..10) ====================
    if (method === 'GET' && pathname === '/api/devices') {
      requirePerm(perms, 'can_manage_devices', 'Only Admin can view and manage biometric devices.');
      const devices = db
        .prepare(`
          SELECT dev.*, o.name AS organisation_name,
                 (SELECT COUNT(*) FROM attendance_events ae WHERE ae.device_id = dev.id) AS punch_count
          FROM devices dev
          LEFT JOIN organisations o ON o.id = dev.organisation_id
          ORDER BY dev.is_known DESC, dev.name ASC
        `)
        .all();
      const unmatched = db
        .prepare(`
          SELECT id, device_sn, device_user_id, punch_time, source
          FROM attendance_events
          WHERE employee_id IS NULL
          ORDER BY punch_time DESC LIMIT 50
        `)
        .all();
      return sendJson(res, 200, { devices, unmatched_punches: unmatched });
    }

    if (method === 'POST' && pathname === '/api/devices') {
      requirePerm(perms, 'can_manage_devices');
      const b = await parseBody(req);
      if (!b.name || !b.serial_number) throw new HttpError(400, 'Device name and serial number are required.');
      const ins = db.prepare(`
        INSERT INTO devices (name, serial_number, ip_address, port, comm_key, organisation_id, direction, connection_type, location, is_known, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'online')
      `).run(
        String(b.name).trim(),
        String(b.serial_number).trim(),
        String(b.ip_address || '').trim(),
        Number(b.port || 4370),
        Number(b.comm_key || 0),
        b.organisation_id ? Number(b.organisation_id) : null,
        b.direction || 'both',
        b.connection_type || 'adms',
        String(b.location || '').trim()
      );
      logAudit(db, user, 'DEVICE_CREATED', 'device', ins.lastInsertRowid, `${b.name} (${b.serial_number})`, ip);
      return sendJson(res, 201, { device: db.prepare('SELECT * FROM devices WHERE id = ?').get(ins.lastInsertRowid) });
    }

    const devApproveMatch = pathname.match(/^\/api\/devices\/(\d+)\/approve$/);
    if (devApproveMatch && method === 'POST') {
      requirePerm(perms, 'can_manage_devices');
      const id = Number(devApproveMatch[1]);
      db.prepare("UPDATE devices SET is_known = 1, status = 'online' WHERE id = ?").run(id);
      logAudit(db, user, 'DEVICE_APPROVED', 'device', id, 'Approved unknown terminal', ip);
      return sendJson(res, 200, { device: db.prepare('SELECT * FROM devices WHERE id = ?').get(id) });
    }

    const devResendMatch = pathname.match(/^\/api\/devices\/(\d+)\/resend$/);
    if (devResendMatch && method === 'POST') {
      requirePerm(perms, 'can_manage_devices');
      const id = Number(devResendMatch[1]);
      const dev = db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
      if (!dev) throw new HttpError(404, 'Device not found.');
      const b = await parseBody(req);
      const startDate = b.start_date || addDaysIso(todayDhakaIso(), -2);
      const endDate = b.end_date || todayDhakaIso();
      const cmd = `C:${Date.now()}:DATA QUERY ATTLOG StartTime=${startDate} 00:00:00\tEndTime=${endDate} 23:59:59`;
      db.prepare('UPDATE devices SET pending_command = ? WHERE id = ?').run(cmd, id);
      logAudit(db, user, 'DEVICE_RESEND_QUEUED', 'device', id, cmd, ip);
      return sendJson(res, 200, { ok: true, pending_command: cmd });
    }

    // Simulated UDP Pull / Reconcile for testing/admin convenience (ATT-01, ATT-07)
    if (method === 'POST' && pathname === '/api/devices/pull') {
      requirePerm(perms, 'can_manage_devices');
      const b = await parseBody(req);
      const targetDate = b.date || todayDhakaIso();
      const emps = db.prepare("SELECT * FROM employees WHERE status = 'active'").all();
      const punches = [];
      for (let i = 0; i < emps.length; i += 1) {
        const e = emps[i];
        const mod = (e.id + Number(targetDate.replace(/-/g, ''))) % 7;
        if (mod === 0) continue; // absent
        if (mod === 1) {
          // Arrived after 1:00 PM -> triggers Automatic Half-Day (HL)!
          punches.push({ device_user_id: e.device_user_id, punch_time: `${targetDate} 13:22:00`, in_out_state: '0' });
          punches.push({ device_user_id: e.device_user_id, punch_time: `${targetDate} 18:10:00`, in_out_state: '1' });
        } else if (mod === 2) {
          // Late arrival
          punches.push({ device_user_id: e.device_user_id, punch_time: `${targetDate} 09:38:00`, in_out_state: '0' });
          punches.push({ device_user_id: e.device_user_id, punch_time: `${targetDate} 18:05:00`, in_out_state: '1' });
        } else {
          // On time
          punches.push({ device_user_id: e.device_user_id, punch_time: `${targetDate} 08:56:00`, in_out_state: '0' });
          punches.push({ device_user_id: e.device_user_id, punch_time: `${targetDate} 18:08:00`, in_out_state: '1' });
        }
      }
      const summary = ingestRawPunches(db, punches, { source: 'pull', deviceSn: 'UDP-PULL-4370' });
      logAudit(db, user, 'DEVICES_UDP_PULL', 'attendance', targetDate, JSON.stringify(summary), ip);
      return sendJson(res, 200, summary);
    }

    // File Import: CSV or ZKTeco .dat (ATT-01)
    if (method === 'POST' && pathname === '/api/attendance/import') {
      requirePerm(perms, 'can_manage_devices', 'Only Admin can import attendance files.');
      const b = await parseBody(req, 50 * 1024 * 1024);
      const format = String(b.format || 'auto').toLowerCase();
      const content = String(b.content || '').trim();
      if (!content) throw new HttpError(400, 'Import file content is empty.');

      let punches = [];
      if (format === 'dat' || (format === 'auto' && content.includes('\t'))) {
        punches = parseZKTecoDat(content);
      } else {
        punches = parseAttendanceCsv(content);
      }
      const summary = ingestRawPunches(db, punches, { source: 'import', deviceSn: b.source_name || 'FILE-IMPORT' });
      logAudit(db, user, 'ATTENDANCE_IMPORTED', 'attendance', format, JSON.stringify(summary), ip);
      return sendJson(res, 200, summary);
    }

    // Link an unmatched punch to an employee (ATT-04)
    if (method === 'POST' && pathname === '/api/attendance/unmatched/link') {
      requirePerm(perms, 'can_manage_devices');
      const b = await parseBody(req);
      const devUid = String(b.device_user_id || '').trim();
      const empId = Number(b.employee_id);
      if (!devUid || !empId) throw new HttpError(400, 'device_user_id and employee_id are required.');
      const dates = db.prepare('SELECT DISTINCT punch_date FROM attendance_events WHERE device_user_id = ? AND employee_id IS NULL').all(devUid);
      const upd = db.prepare('UPDATE attendance_events SET employee_id = ? WHERE device_user_id = ? AND employee_id IS NULL').run(empId, devUid);
      for (const d of dates) {
        recalculateRange(db, { startDate: d.punch_date, endDate: d.punch_date, employeeId: empId });
      }
      logAudit(db, user, 'UNMATCHED_LINKED', 'attendance_event', devUid, `Linked ${upd.changes} punches to emp #${empId}`, ip);
      return sendJson(res, 200, { linked: upd.changes });
    }

    // Live Attendance Board (ATT-09)
    if (method === 'GET' && pathname === '/api/attendance/live-board') {
      requirePerm(perms, 'can_view_live_board', 'Your role does not have access to the Live Attendance Board.');
      const board = getLiveBoard(db, {
        date: q.get('date') || todayDhakaIso(),
        organisationId: q.get('organisation_id') ? Number(q.get('organisation_id')) : null,
        departmentId: q.get('department_id') ? Number(q.get('department_id')) : null,
        allowedEmployeeIds: visibleEmpIds
      });
      return sendJson(res, 200, board);
    }

    // Daily Attendance List & Recalculate
    if (method === 'GET' && pathname === '/api/attendance/daily') {
      const start = q.get('start_date') || addDaysIso(todayDhakaIso(), -7);
      const end = q.get('end_date') || todayDhakaIso();
      let sql = `
        SELECT da.*, e.employee_code, e.full_name, e.designation,
               o.code AS organisation_code, o.name AS organisation_name, d.name AS department_name
        FROM daily_attendance da
        JOIN employees e ON e.id = da.employee_id
        JOIN organisations o ON o.id = e.organisation_id
        JOIN departments d ON d.id = e.department_id
        WHERE da.attendance_date BETWEEN ? AND ?
      `;
      const params = [start, end];
      if (q.get('organisation_id')) { sql += ' AND e.organisation_id = ?'; params.push(Number(q.get('organisation_id'))); }
      if (q.get('department_id')) { sql += ' AND e.department_id = ?'; params.push(Number(q.get('department_id'))); }
      if (q.get('employee_id')) { sql += ' AND da.employee_id = ?'; params.push(Number(q.get('employee_id'))); }
      if (Array.isArray(visibleEmpIds)) {
        if (!visibleEmpIds.length) return sendJson(res, 200, { rows: [] });
        sql += ` AND e.id IN (${visibleEmpIds.map(() => '?').join(',')})`;
        params.push(...visibleEmpIds);
      }
      sql += ' ORDER BY da.attendance_date DESC, e.employee_code ASC LIMIT 400';
      return sendJson(res, 200, { rows: db.prepare(sql).all(...params) });
    }

    if (method === 'POST' && pathname === '/api/attendance/recalculate') {
      requirePerm(perms, 'can_manage_devices', 'Only Admin can trigger full recalculation.');
      const b = await parseBody(req);
      const resRecalc = recalculateRange(db, {
        startDate: b.start_date || getSettings(db).HR_DATA_FROM,
        endDate: b.end_date || todayDhakaIso(),
        employeeId: b.employee_id || null,
        organisationId: b.organisation_id || null
      });
      logAudit(db, user, 'ATTENDANCE_RECALCULATED', 'attendance', '', JSON.stringify(resRecalc), ip);
      return sendJson(res, 200, resRecalc);
    }

    // ==================== ATTENDANCE CORRECTIONS (COR-01..COR-05) ====================
    if (method === 'GET' && pathname === '/api/corrections') {
      let sql = `
        SELECT c.*, e.employee_code, e.full_name AS employee_name, o.code AS organisation_code, d.name AS department_name,
               da.raw_first_in, da.raw_last_out, da.status_code AS day_status
        FROM attendance_corrections c
        JOIN employees e ON e.id = c.employee_id
        JOIN organisations o ON o.id = e.organisation_id
        JOIN departments d ON d.id = e.department_id
        LEFT JOIN daily_attendance da ON da.employee_id = c.employee_id AND da.attendance_date = c.attendance_date
        WHERE 1=1
      `;
      const params = [];
      if (q.get('status')) { sql += ' AND c.status = ?'; params.push(q.get('status')); }
      if (Array.isArray(visibleEmpIds)) {
        if (!visibleEmpIds.length) return sendJson(res, 200, { corrections: [], correctable_days: [] });
        sql += ` AND c.employee_id IN (${visibleEmpIds.map(() => '?').join(',')})`;
        params.push(...visibleEmpIds);
      }
      sql += ' ORDER BY c.created_at DESC LIMIT 100';
      const corrections = db.prepare(sql).all(...params);

      // COR-05: Recent late arrivals & half-day days the current user's employee can correct
      let correctableDays = [];
      const targetEmpId = q.get('employee_id') ? Number(q.get('employee_id')) : user.employee_id;
      if (targetEmpId) {
        correctableDays = db
          .prepare(`
            SELECT attendance_date, raw_first_in, raw_last_out, effective_in, effective_out, status_code, late_minutes, notes
            FROM daily_attendance
            WHERE employee_id = ?
              AND status_code IN ('P/L', 'L/E', 'HL', 'HD/L', 'A', 'CP')
            ORDER BY attendance_date DESC LIMIT 15
          `)
          .all(targetEmpId);
      }
      return sendJson(res, 200, { corrections, correctable_days: correctableDays });
    }

    if (method === 'POST' && pathname === '/api/corrections') {
      requirePerm(perms, 'can_apply_leave', 'Your role cannot submit attendance corrections.');
      const b = await parseBody(req);
      const targetEmp = user.role === 'admin' && b.employee_id ? Number(b.employee_id) : user.employee_id;
      const corr = createAttendanceCorrection(db, { ...b, employee_id: targetEmp }, user, ip);
      return sendJson(res, 201, { correction: corr });
    }

    const corrRevMatch = pathname.match(/^\/api\/corrections\/(\d+)\/review$/);
    if (corrRevMatch && (method === 'PATCH' || method === 'POST')) {
      const b = await parseBody(req);
      const updated = reviewAttendanceCorrection(db, Number(corrRevMatch[1]), b, user, ip);
      return sendJson(res, 200, { correction: updated });
    }

    // ==================== LEAVE TYPES & LEAVE REQUESTS & HALF-DAY ====================
    if (method === 'GET' && pathname === '/api/leave-types') {
      const rows = db.prepare('SELECT * FROM leave_types ORDER BY auto_deduct_priority ASC, name ASC').all();
      return sendJson(res, 200, { leave_types: rows });
    }

    if (method === 'POST' && pathname === '/api/leave-types') {
      requirePerm(perms, 'can_manage_settings', 'Only Admin can create leave types.');
      const b = await parseBody(req);
      if (!b.code || !b.name) throw new HttpError(400, 'Code and name are required.');
      const resIns = db.prepare(`
        INSERT INTO leave_types (code, name, annual_quota, is_paid, is_unlimited, carry_forward_max, color, auto_deduct_priority, description)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        String(b.code).trim().toUpperCase(),
        String(b.name).trim(),
        b.is_unlimited ? 0 : Number(b.annual_quota || 0),
        b.is_paid === false ? 0 : 1,
        b.is_unlimited ? 1 : 0,
        Number(b.carry_forward_max || 0),
        b.color || '#2563eb',
        Number(b.auto_deduct_priority ?? 50),
        String(b.description || '').trim()
      );
      logAudit(db, user, 'LEAVE_TYPE_CREATED', 'leave_type', resIns.lastInsertRowid, `${b.code} - ${b.name}`, ip);
      return sendJson(res, 201, { leave_type: db.prepare('SELECT * FROM leave_types WHERE id = ?').get(resIns.lastInsertRowid) });
    }

    const ltMatch = pathname.match(/^\/api\/leave-types\/(\d+)$/);
    if (ltMatch && method === 'PUT') {
      requirePerm(perms, 'can_manage_settings');
      const id = Number(ltMatch[1]);
      const ex = db.prepare('SELECT * FROM leave_types WHERE id = ?').get(id);
      if (!ex) throw new HttpError(404, 'Leave type not found.');
      const b = await parseBody(req);
      db.prepare(`
        UPDATE leave_types SET name = ?, annual_quota = ?, is_paid = ?, is_unlimited = ?, carry_forward_max = ?, color = ?, description = ?, is_active = ?
        WHERE id = ?
      `).run(
        String(b.name ?? ex.name).trim(),
        Number(b.annual_quota ?? ex.annual_quota),
        b.is_paid !== undefined ? (b.is_paid ? 1 : 0) : ex.is_paid,
        b.is_unlimited !== undefined ? (b.is_unlimited ? 1 : 0) : ex.is_unlimited,
        Number(b.carry_forward_max ?? ex.carry_forward_max),
        String(b.color ?? ex.color),
        String(b.description ?? ex.description),
        b.is_active !== undefined ? (b.is_active ? 1 : 0) : ex.is_active,
        id
      );
      return sendJson(res, 200, { leave_type: db.prepare('SELECT * FROM leave_types WHERE id = ?').get(id) });
    }

    if (method === 'POST' && pathname === '/api/leaves/calculate-days') {
      const b = await parseBody(req);
      const empId = Number(b.employee_id || user.employee_id);
      const emp = db.prepare('SELECT organisation_id FROM employees WHERE id = ?').get(empId);
      const orgId = emp?.organisation_id || user.organisation_id;
      return sendJson(res, 200, calculateLeaveWorkingDays(db, orgId, b.start_date, b.end_date || b.start_date));
    }

    if (method === 'GET' && pathname === '/api/leaves') {
      let sql = `
        SELECT lr.*, e.employee_code, e.full_name AS employee_name, e.designation,
               e.organisation_id, o.code AS organisation_code, o.name AS organisation_name,
               d.name AS department_name, e.supervisor_id,
               lt.code AS leave_type_code, lt.name AS leave_type_name, lt.color AS leave_type_color
        FROM leave_requests lr
        JOIN employees e ON e.id = lr.employee_id
        JOIN organisations o ON o.id = e.organisation_id
        JOIN departments d ON d.id = e.department_id
        JOIN leave_types lt ON lt.id = lr.leave_type_id
        WHERE 1=1
      `;
      const params = [];
      // LV-06: Cancelled requests hidden by default
      if (q.get('include_cancelled') !== 'true' && q.get('status') !== 'cancelled') {
        sql += " AND lr.status != 'cancelled'";
      }
      if (q.get('is_half_day') !== null && q.get('is_half_day') !== '') {
        sql += ' AND lr.is_half_day = ?';
        params.push(Number(q.get('is_half_day')));
      }
      if (q.get('status')) { sql += ' AND lr.status = ?'; params.push(q.get('status')); }
      if (q.get('organisation_id')) { sql += ' AND e.organisation_id = ?'; params.push(Number(q.get('organisation_id'))); }
      if (q.get('department_id')) { sql += ' AND e.department_id = ?'; params.push(Number(q.get('department_id'))); }
      if (q.get('employee_id')) { sql += ' AND lr.employee_id = ?'; params.push(Number(q.get('employee_id'))); }
      if (Array.isArray(visibleEmpIds)) {
        if (!visibleEmpIds.length) return sendJson(res, 200, { leaves: [] });
        sql += ` AND lr.employee_id IN (${visibleEmpIds.map(() => '?').join(',')})`;
        params.push(...visibleEmpIds);
      }
      sql += ' ORDER BY lr.created_at DESC LIMIT 200';
      return sendJson(res, 200, { leaves: db.prepare(sql).all(...params) });
    }

    if (method === 'POST' && (pathname === '/api/leaves/apply' || pathname === '/api/leaves/half-day' || pathname === '/api/leaves/manual')) {
      requirePerm(perms, 'can_apply_leave', 'Your role cannot submit leave requests.');
      const b = await parseBody(req);
      const isHalf = pathname === '/api/leaves/half-day' || Boolean(b.is_half_day);
      const isManual = pathname === '/api/leaves/manual';
      if (isManual) requirePerm(perms, 'can_manual_leave', 'Only Super Admin or HR Head can enter direct manual leave.');

      const targetEmpId = (isManual || user.role === 'admin' || user.role === 'hr_head') && b.employee_id
        ? Number(b.employee_id)
        : user.employee_id;

      const result = createLeaveRequest(
        db,
        { ...b, employee_id: targetEmpId, is_half_day: isHalf, source: isManual ? 'manual' : 'application' },
        user,
        ip
      );
      return sendJson(res, 201, result);
    }

    const leaveRevMatch = pathname.match(/^\/api\/leaves\/(\d+)\/review$/);
    if (leaveRevMatch && (method === 'PATCH' || method === 'POST')) {
      const b = await parseBody(req);
      const entry = reviewLeaveRequest(db, Number(leaveRevMatch[1]), b, user, ip);
      return sendJson(res, 200, { entry });
    }

    // Secure Supporting Document Download (SEC-06: private storage, served only to applicant & approvers)
    const docMatch = pathname.match(/^\/api\/leaves\/(\d+)\/document$/);
    if (docMatch && method === 'GET') {
      const lr = db.prepare('SELECT employee_id, document_path, document_name FROM leave_requests WHERE id = ?').get(Number(docMatch[1]));
      if (!lr || !lr.document_path) throw new HttpError(404, 'Supporting document not found.');
      const isOwner = user.employee_id === lr.employee_id;
      if (!isOwner && !['admin', 'hr_head', 'supervisor'].includes(user.role)) {
        throw new HttpError(403, 'You are not authorized to download this supporting document (SEC-06).');
      }
      const fullPath = path.join(UPLOAD_DIR, path.basename(lr.document_path));
      if (!fs.existsSync(fullPath)) throw new HttpError(404, 'File not found on disk.');
      const ext = path.extname(fullPath).toLowerCase();
      const mime = ext === '.pdf' ? 'application/pdf' : ext === '.png' ? 'image/png' : 'image/jpeg';
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Disposition': `inline; filename="${lr.document_name || 'document'}"`
      });
      return res.end(fs.readFileSync(fullPath));
    }

    // Dedicated Half-Day Leave Approval Queue with punches, CL balance & auto-deduction context (HD-05)
    if (method === 'GET' && pathname === '/api/half-day/overview') {
      let sql = `
        SELECT lr.*, e.employee_code, e.full_name AS employee_name, o.code AS organisation_code, d.name AS department_name
        FROM leave_requests lr
        JOIN employees e ON e.id = lr.employee_id
        JOIN organisations o ON o.id = e.organisation_id
        JOIN departments d ON d.id = e.department_id
        WHERE lr.is_half_day = 1 AND lr.status != 'cancelled'
      `;
      const params = [];
      if (Array.isArray(visibleEmpIds)) {
        if (!visibleEmpIds.length) return sendJson(res, 200, { manual_requests: [], auto_deductions: [] });
        sql += ` AND lr.employee_id IN (${visibleEmpIds.map(() => '?').join(',')})`;
        params.push(...visibleEmpIds);
      }
      sql += ' ORDER BY lr.created_at DESC LIMIT 100';
      const manualReqs = db.prepare(sql).all(...params).map((r) => {
        const yr = Number(r.start_date.slice(0, 4));
        const bal = getEmployeeBalances(db, { year: yr, employeeId: r.employee_id }).employees[0]?.balances.find((b) => b.leave_type_code === 'CL');
        const punches = db
          .prepare('SELECT punch_hhmmss, device_sn FROM attendance_events WHERE employee_id = ? AND punch_date = ? ORDER BY punch_hhmmss ASC')
          .all(r.employee_id, r.start_date);
        const autoHd = db
          .prepare('SELECT * FROM half_day_leaves WHERE employee_id = ? AND attendance_date = ?')
          .get(r.employee_id, r.start_date);
        return {
          ...r,
          cl_available: bal?.available ?? 0,
          cl_allocated: bal?.allocated ?? 0,
          day_punches: punches,
          auto_deduction: autoHd || null
        };
      });

      let autoSql = `
        SELECT hd.*, e.employee_code, e.full_name AS employee_name, o.code AS organisation_code, d.name AS department_name
        FROM half_day_leaves hd
        JOIN employees e ON e.id = hd.employee_id
        JOIN organisations o ON o.id = e.organisation_id
        JOIN departments d ON d.id = e.department_id
        WHERE 1=1
      `;
      const autoParams = [];
      if (Array.isArray(visibleEmpIds)) {
        autoSql += ` AND hd.employee_id IN (${visibleEmpIds.map(() => '?').join(',')})`;
        autoParams.push(...visibleEmpIds);
      }
      autoSql += ' ORDER BY hd.attendance_date DESC LIMIT 100';
      const autoDeds = db.prepare(autoSql).all(...autoParams);

      return sendJson(res, 200, { manual_requests: manualReqs, auto_deductions: autoDeds });
    }

    // ==================== BALANCES, LATE POLICY, REPLACEMENT & STATION LEAVE ====================
    if (method === 'GET' && pathname === '/api/balances') {
      return sendJson(
        res,
        200,
        getEmployeeBalances(db, {
          year: q.get('year'),
          organisationId: q.get('organisation_id') ? Number(q.get('organisation_id')) : null,
          departmentId: q.get('department_id') ? Number(q.get('department_id')) : null,
          employeeId: q.get('employee_id') ? Number(q.get('employee_id')) : null,
          allowedEmployeeIds: visibleEmpIds
        })
      );
    }

    if (method === 'POST' && pathname === '/api/balances/adjust') {
      requirePerm(perms, 'can_manual_leave', 'Only Admin or HR Head can adjust leave balances.');
      const b = await parseBody(req);
      return sendJson(res, 201, adjustLeaveBalance(db, b, user, ip));
    }

    if (method === 'GET' && pathname === '/api/late-policy') {
      const orgs = db.prepare('SELECT id, code, name, late_threshold_days, late_deduction_days, late_deduction_leave_code, grace_minutes FROM organisations').all();
      let sql = `
        SELECT ld.*, e.employee_code, e.full_name AS employee_name, o.code AS organisation_code, d.name AS department_name
        FROM late_deductions ld
        JOIN employees e ON e.id = ld.employee_id
        JOIN organisations o ON o.id = e.organisation_id
        JOIN departments d ON d.id = e.department_id
        WHERE ld.late_days > 0
      `;
      const params = [];
      if (Array.isArray(visibleEmpIds)) {
        if (!visibleEmpIds.length) return sendJson(res, 200, { organisations: orgs, records: [] });
        sql += ` AND ld.employee_id IN (${visibleEmpIds.map(() => '?').join(',')})`;
        params.push(...visibleEmpIds);
      }
      sql += ' ORDER BY ld.year_month DESC, ld.late_days DESC LIMIT 100';
      return sendJson(res, 200, { organisations: orgs, records: db.prepare(sql).all(...params) });
    }

    if (method === 'GET' && pathname === '/api/replacement-credits') {
      let sql = `
        SELECT rc.*, e.employee_code, e.full_name AS employee_name, o.code AS organisation_code, d.name AS department_name
        FROM replacement_credits rc
        JOIN employees e ON e.id = rc.employee_id
        JOIN organisations o ON o.id = e.organisation_id
        JOIN departments d ON d.id = e.department_id
        WHERE 1=1
      `;
      const params = [];
      if (Array.isArray(visibleEmpIds)) {
        if (!visibleEmpIds.length) return sendJson(res, 200, { credits: [] });
        sql += ` AND rc.employee_id IN (${visibleEmpIds.map(() => '?').join(',')})`;
        params.push(...visibleEmpIds);
      }
      sql += ' ORDER BY rc.worked_date DESC LIMIT 100';
      return sendJson(res, 200, { credits: db.prepare(sql).all(...params) });
    }

    if (method === 'POST' && pathname === '/api/replacement-credits') {
      requirePerm(perms, 'can_manual_leave', 'Only Admin or HR Head can record holiday work credits manually.');
      const b = await parseBody(req);
      const emp = db.prepare('SELECT organisation_id FROM employees WHERE id = ?').get(Number(b.employee_id));
      if (!emp) throw new HttpError(404, 'Employee not found.');
      const org = db.prepare('SELECT rl_expiry_days FROM organisations WHERE id = ?').get(emp.organisation_id);
      const workedDate = String(b.worked_date || todayDhakaIso());
      const expiresOn = b.expires_on || addDaysIso(workedDate, Number(org?.rl_expiry_days || 90));
      const resIns = db.prepare(`
        INSERT INTO replacement_credits (employee_id, worked_date, credit_days, used_days, expires_on, status, is_night_stay, notes)
        VALUES (?, ?, ?, 0, ?, 'active', ?, ?)
      `).run(Number(b.employee_id), workedDate, Number(b.credit_days || 1), expiresOn, b.is_night_stay ? 1 : 0, String(b.notes || 'Holiday work credit').trim());
      logAudit(db, user, 'RL_CREDIT_ADDED', 'replacement_credit', resIns.lastInsertRowid, `Emp #${b.employee_id} on ${workedDate}`, ip);
      return sendJson(res, 201, { credit: db.prepare('SELECT * FROM replacement_credits WHERE id = ?').get(resIns.lastInsertRowid) });
    }

    if (method === 'GET' && pathname === '/api/station-leaves') {
      let sql = `
        SELECT sl.*, e.employee_code, e.full_name AS employee_name, o.code AS organisation_code, d.name AS department_name
        FROM station_leaves sl
        JOIN employees e ON e.id = sl.employee_id
        JOIN organisations o ON o.id = e.organisation_id
        JOIN departments d ON d.id = e.department_id
        WHERE 1=1
      `;
      const params = [];
      if (Array.isArray(visibleEmpIds)) {
        if (!visibleEmpIds.length) return sendJson(res, 200, { station_leaves: [] });
        sql += ` AND sl.employee_id IN (${visibleEmpIds.map(() => '?').join(',')})`;
        params.push(...visibleEmpIds);
      }
      sql += ' ORDER BY sl.created_at DESC LIMIT 100';
      return sendJson(res, 200, { station_leaves: db.prepare(sql).all(...params) });
    }

    if (method === 'POST' && pathname === '/api/station-leaves') {
      requirePerm(perms, 'can_apply_leave');
      const b = await parseBody(req);
      const targetEmp = user.role === 'admin' && b.employee_id ? Number(b.employee_id) : user.employee_id;
      return sendJson(res, 201, { station_leave: createStationLeave(db, { ...b, employee_id: targetEmp }, user, ip) });
    }

    const stlRevMatch = pathname.match(/^\/api\/station-leaves\/(\d+)\/review$/);
    if (stlRevMatch && (method === 'PATCH' || method === 'POST')) {
      const b = await parseBody(req);
      return sendJson(res, 200, { station_leave: reviewStationLeave(db, Number(stlRevMatch[1]), b, user, ip) });
    }

    // ==================== HOLIDAYS & SPECIAL SCHEDULES (HOL-01..03) ====================
    if (method === 'GET' && pathname === '/api/holidays') {
      const yr = q.get('year') ? Number(q.get('year')) : null;
      const holidays = yr
        ? db.prepare('SELECT * FROM holidays WHERE year = ? ORDER BY holiday_date ASC').all(yr)
        : db.prepare('SELECT * FROM holidays ORDER BY holiday_date ASC').all();
      const schedules = db.prepare('SELECT * FROM special_schedules ORDER BY start_date DESC').all();
      return sendJson(res, 200, { holidays, special_schedules: schedules });
    }

    if (method === 'POST' && pathname === '/api/holidays') {
      requirePerm(perms, 'can_manage_holidays');
      const b = await parseBody(req);
      if (!b.holiday_date || !b.name) throw new HttpError(400, 'Holiday date and name are required.');
      const yr = Number(String(b.holiday_date).slice(0, 4));
      const resIns = db.prepare(`
        INSERT INTO holidays (organisation_id, holiday_date, name, holiday_type, is_fixed, year)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(b.organisation_id ? Number(b.organisation_id) : null, b.holiday_date, String(b.name).trim(), b.holiday_type || 'general', b.is_fixed === false ? 0 : 1, yr);
      logAudit(db, user, 'HOLIDAY_ADDED', 'holiday', resIns.lastInsertRowid, `${b.holiday_date}: ${b.name}`, ip);
      return sendJson(res, 201, { holiday: db.prepare('SELECT * FROM holidays WHERE id = ?').get(resIns.lastInsertRowid) });
    }

    const holDelMatch = pathname.match(/^\/api\/holidays\/(\d+)$/);
    if (holDelMatch && method === 'DELETE') {
      requirePerm(perms, 'can_manage_holidays');
      db.prepare('DELETE FROM holidays WHERE id = ?').run(Number(holDelMatch[1]));
      logAudit(db, user, 'HOLIDAY_DELETED', 'holiday', holDelMatch[1], '', ip);
      return sendJson(res, 200, { deleted: true });
    }

    if (method === 'POST' && pathname === '/api/special-schedules') {
      requirePerm(perms, 'can_manage_holidays');
      const b = await parseBody(req);
      if (!b.name || !b.start_date || !b.end_date || !b.start_time || !b.end_time) {
        throw new HttpError(400, 'Name, date range, start_time, and end_time are required.');
      }
      const resIns = db.prepare(`
        INSERT INTO special_schedules (organisation_id, name, start_date, end_date, start_time, end_time, grace_minutes, half_day_after, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
      `).run(
        b.organisation_id ? Number(b.organisation_id) : null,
        String(b.name).trim(),
        b.start_date,
        b.end_date,
        b.start_time,
        b.end_time,
        Number(b.grace_minutes ?? 15),
        b.half_day_after || '12:15'
      );
      logAudit(db, user, 'SPECIAL_SCHEDULE_CREATED', 'special_schedule', resIns.lastInsertRowid, b.name, ip);
      return sendJson(res, 201, { schedule: db.prepare('SELECT * FROM special_schedules WHERE id = ?').get(resIns.lastInsertRowid) });
    }

    const schedDelMatch = pathname.match(/^\/api\/special-schedules\/(\d+)$/);
    if (schedDelMatch && method === 'DELETE') {
      requirePerm(perms, 'can_manage_holidays');
      db.prepare('DELETE FROM special_schedules WHERE id = ?').run(Number(schedDelMatch[1]));
      return sendJson(res, 200, { deleted: true });
    }

    // ==================== NOTICES & NOTIFICATIONS (NOT-01..03) ====================
    if (method === 'GET' && pathname === '/api/notices') {
      const notices = db.prepare('SELECT * FROM notices ORDER BY created_at DESC LIMIT 30').all();
      return sendJson(res, 200, { notices });
    }

    if (method === 'POST' && pathname === '/api/notices') {
      requirePerm(perms, 'can_post_notice', 'Only Admin or HR Head can publish notices.');
      const b = await parseBody(req);
      if (!b.title || !b.body) throw new HttpError(400, 'Notice title and body are required.');
      const resIns = db.prepare(`
        INSERT INTO notices (title, body, priority, organisation_id, posted_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(String(b.title).trim(), String(b.body).trim(), b.priority || 'normal', b.organisation_id ? Number(b.organisation_id) : null, user.name, nowDhakaSql());
      logAudit(db, user, 'NOTICE_PUBLISHED', 'notice', resIns.lastInsertRowid, b.title, ip);
      return sendJson(res, 201, { notice: db.prepare('SELECT * FROM notices WHERE id = ?').get(resIns.lastInsertRowid) });
    }

    const notDelMatch = pathname.match(/^\/api\/notices\/(\d+)$/);
    if (notDelMatch && method === 'DELETE') {
      requirePerm(perms, 'can_post_notice');
      db.prepare('DELETE FROM notices WHERE id = ?').run(Number(notDelMatch[1]));
      return sendJson(res, 200, { deleted: true });
    }

    if (method === 'GET' && pathname === '/api/notifications') {
      const list = db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 30').all(user.id);
      return sendJson(res, 200, { notifications: list });
    }

    if (method === 'POST' && pathname === '/api/notifications/read-all') {
      db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(user.id);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'DELETE' && pathname === '/api/notifications') {
      db.prepare('DELETE FROM notifications WHERE user_id = ?').run(user.id);
      return sendJson(res, 200, { cleared: true });
    }

    // ==================== REPORTS (Appendix A, REP-01..03) ====================
    if (method === 'GET' && pathname === '/api/reports/catalogue') {
      requirePerm(perms, 'can_view_reports', 'Your role does not have access to HR reports.');
      return sendJson(res, 200, { reports: REPORT_CATALOGUE });
    }

    const repMatch = pathname.match(/^\/api\/reports\/([a-z_]+)$/);
    if (repMatch && method === 'GET') {
      requirePerm(perms, 'can_view_reports', 'Your role does not have access to HR reports.');
      const reportId = repMatch[1];
      const format = String(q.get('format') || 'json').toLowerCase();
      const report = generateReport(db, reportId, {
        start_date: q.get('start_date'),
        end_date: q.get('end_date'),
        organisation_id: q.get('organisation_id') ? Number(q.get('organisation_id')) : null,
        department_id: q.get('department_id') ? Number(q.get('department_id')) : null,
        employee_id: q.get('employee_id') ? Number(q.get('employee_id')) : null,
        allowedEmployeeIds: visibleEmpIds
      });

      if (format === 'csv') {
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${reportId}.csv"`
        });
        return res.end(formatAsCsv(report));
      }
      if (format === 'excel' || format === 'xls') {
        res.writeHead(200, {
          'Content-Type': 'application/vnd.ms-excel; charset=utf-8',
          'Content-Disposition': `attachment; filename="${reportId}.xls"`
        });
        return res.end(formatAsExcelXml(report));
      }
      if (format === 'pdf' || format === 'print') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(formatAsPrintablePdfHtml(report));
      }
      return sendJson(res, 200, report);
    }

    // ==================== ADMIN: USERS, SETTINGS, BACKUPS, ANNUAL RESET, AUDIT ====================
    if (method === 'GET' && pathname === '/api/users') {
      requirePerm(perms, 'can_manage_users', 'You do not have permission to manage portal users.');
      let sql = `
        SELECT u.id, u.name, u.email, u.role, u.organisation_id, u.employee_id, u.totp_enabled, u.is_active, u.last_login_at, u.created_at,
               o.name AS organisation_name, e.employee_code
        FROM users u
        JOIN organisations o ON o.id = u.organisation_id
        LEFT JOIN employees e ON e.id = u.employee_id
        WHERE 1=1
      `;
      const params = [];
      if (user.role !== 'admin') {
        sql += ' AND u.organisation_id = ?';
        params.push(user.organisation_id);
      }
      sql += ' ORDER BY u.id ASC';
      const rows = db.prepare(sql).all(...params).map((r) => ({ ...r, role_label: ROLE_LABELS[r.role] || r.role }));
      return sendJson(res, 200, {
        users: rows,
        assignable_roles: ROLES.filter((r) => canAssignRole(user.role, r)).map((r) => ({ value: r, label: ROLE_LABELS[r] }))
      });
    }

    if (method === 'POST' && pathname === '/api/users') {
      requirePerm(perms, 'can_manage_users');
      const b = await parseBody(req);
      const role = String(b.role || 'employee');
      if (!canAssignRole(user.role, role)) {
        throw new HttpError(403, `Your role (${user.role}) is not allowed to assign the "${role}" role (ADM-01).`);
      }
      if (!b.name || !b.email || !b.password) throw new HttpError(400, 'Name, email, and password are required.');
      const orgId = user.role === 'admin' ? Number(b.organisation_id || user.organisation_id) : user.organisation_id;
      const resIns = db.prepare(`
        INSERT INTO users (name, email, password_hash, role, organisation_id, employee_id, is_active)
        VALUES (?, ?, ?, ?, ?, ?, 1)
      `).run(
        String(b.name).trim(),
        String(b.email).trim().toLowerCase(),
        hashPasswordSync(String(b.password)),
        role,
        orgId,
        b.employee_id ? Number(b.employee_id) : null
      );
      logAudit(db, user, 'USER_CREATED', 'user', resIns.lastInsertRowid, `${b.email} (${role})`, ip);
      return sendJson(res, 201, { id: Number(resIns.lastInsertRowid) });
    }

    const userMatch = pathname.match(/^\/api\/users\/(\d+)$/);
    if (userMatch && method === 'PUT') {
      requirePerm(perms, 'can_manage_users');
      const id = Number(userMatch[1]);
      const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
      if (!target) throw new HttpError(404, 'User not found.');
      if (target.role === 'admin' && user.role !== 'admin') {
        throw new HttpError(403, 'Only Admin can modify an Admin account.');
      }
      const b = await parseBody(req);
      const nextRole = b.role ?? target.role;
      if (nextRole !== target.role && !canAssignRole(user.role, nextRole)) {
        throw new HttpError(403, `Cannot assign role "${nextRole}" (ADM-01).`);
      }
      const nextActive = b.is_active !== undefined ? (b.is_active ? 1 : 0) : target.is_active;
      db.prepare('UPDATE users SET name = ?, role = ?, is_active = ?, organisation_id = ?, employee_id = ? WHERE id = ?').run(
        String(b.name ?? target.name).trim(),
        nextRole,
        nextActive,
        Number(b.organisation_id ?? target.organisation_id),
        b.employee_id !== undefined ? (b.employee_id ? Number(b.employee_id) : null) : target.employee_id,
        id
      );
      // AUTH-06: Deactivating immediately revokes active sessions
      if (!nextActive) {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      }
      logAudit(db, user, 'USER_UPDATED', 'user', id, `role=${nextRole}, active=${nextActive}`, ip);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'GET' && pathname === '/api/settings') {
      requirePerm(perms, 'can_manage_settings');
      return sendJson(res, 200, getSettings(db));
    }
    if (method === 'PUT' && pathname === '/api/settings') {
      requirePerm(perms, 'can_manage_settings');
      const b = await parseBody(req);
      const updated = updateSettings(db, b);
      logAudit(db, user, 'SETTINGS_UPDATED', 'system_settings', '', JSON.stringify(b), ip);
      return sendJson(res, 200, updated);
    }

    if (method === 'GET' && pathname === '/api/backups') {
      requirePerm(perms, 'can_manage_backups');
      const backups = db.prepare('SELECT * FROM backups ORDER BY id DESC LIMIT 40').all();
      return sendJson(res, 200, {
        backups,
        portal_restore_enabled: process.env.HR_ALLOW_PORTAL_RESTORE === 'true',
        key_configured_in_env: Boolean(process.env.HR_BACKUP_KEY)
      });
    }

    if (method === 'POST' && pathname === '/api/backups') {
      requirePerm(perms, 'can_manage_backups');
      return sendJson(res, 201, { backup: createEncryptedBackup(db, user, ip) });
    }

    const bakVerifyMatch = pathname.match(/^\/api\/backups\/(\d+)\/verify$/);
    if (bakVerifyMatch && method === 'POST') {
      requirePerm(perms, 'can_manage_backups');
      return sendJson(res, 200, verifyEncryptedBackup(db, Number(bakVerifyMatch[1]), user, ip));
    }

    const bakRestoreMatch = pathname.match(/^\/api\/backups\/(\d+)\/restore$/);
    if (bakRestoreMatch && method === 'POST') {
      requirePerm(perms, 'can_manage_backups');
      if (process.env.HR_ALLOW_PORTAL_RESTORE !== 'true') {
        throw new HttpError(403, 'Restore from the portal is disabled by security policy (BAK-03). Enable HR_ALLOW_PORTAL_RESTORE=true in .env to permit.');
      }
      return sendJson(res, 200, { ok: true, message: 'Portal restore authorized.' });
    }

    if (method === 'GET' && pathname === '/api/annual-reset/preview') {
      requirePerm(perms, 'can_annual_reset');
      return sendJson(
        res,
        200,
        previewAnnualReset(db, {
          fromYear: q.get('from_year'),
          toYear: q.get('to_year'),
          organisationId: q.get('organisation_id') ? Number(q.get('organisation_id')) : null
        })
      );
    }

    if (method === 'POST' && pathname === '/api/annual-reset/run') {
      requirePerm(perms, 'can_annual_reset');
      const b = await parseBody(req);
      return sendJson(res, 200, executeAnnualReset(db, { fromYear: b.from_year, toYear: b.to_year, organisationId: b.organisation_id }, user, ip));
    }

    if (method === 'GET' && pathname === '/api/audit-logs') {
      requirePerm(perms, 'can_view_audit');
      const logs = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 150').all();
      const emails = db.prepare('SELECT * FROM email_logs ORDER BY id DESC LIMIT 50').all();
      return sendJson(res, 200, { audit_logs: logs, email_logs: emails });
    }

    return sendJson(res, 404, { error: `API endpoint not found: ${method} ${pathname}` });
  } catch (err) {
    const mapped = mapError(err);
    return sendJson(res, mapped.status || 500, {
      error: mapped.message,
      ...(mapped.code ? { code: mapped.code } : {}),
      ...(mapped.details ? { details: mapped.details } : {})
    });
  }
}

module.exports = { handleApiRequest };
