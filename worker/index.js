import {
  randomHex,
  sha256Hex,
  hashPassword,
  verifyPassword,
  encryptText,
  decryptText,
  generateBase32Secret,
  verifyTotpCode
} from './crypto.js';
import { todayDhakaIso, addDaysIso, nowDhakaSql } from './time.js';
import {
  HttpError,
  dbAll,
  dbFirst,
  dbRun,
  getSettings,
  getEffectiveShiftForDate,
  recalculateRange,
  ingestRawPunches,
  parseZKTecoDat,
  parseAttendanceCsv,
  calculateLeaveWorkingDays,
  getEmployeeBalances,
  getLiveBoard,
  REPORT_CATALOGUE,
  generateReport,
  formatAsCsv,
  formatAsExcelXml,
  formatAsPrintablePdfHtml
} from './engine.js';

const ROLES = ['admin', 'hr_head', 'hr_employee', 'supervisor', 'employee', 'receptionist', 'leave_notifier', 'viewer'];
const ROLE_LABELS = {
  admin: 'Admin (Super Admin)',
  hr_head: 'HR Head',
  hr_employee: 'HR Employee',
  supervisor: 'Supervisor',
  employee: 'Employee',
  receptionist: 'Receptionist',
  leave_notifier: 'Leave Notifier',
  viewer: 'Viewer'
};

function getPermissions(role) {
  return {
    is_admin: role === 'admin',
    can_manage_org_structure: role === 'admin',
    can_manage_devices: role === 'admin',
    can_manage_backups: role === 'admin',
    can_manage_settings: role === 'admin',
    can_manage_holidays: ['admin', 'hr_head'].includes(role),
    can_approve_final: role === 'admin',
    can_recommend_leave: ['admin', 'supervisor'].includes(role),
    can_manage_employees: ['admin', 'hr_head', 'hr_employee'].includes(role),
    can_view_employees: ['admin', 'hr_head', 'hr_employee', 'supervisor', 'employee'].includes(role),
    can_manage_users: ['admin', 'hr_head', 'hr_employee'].includes(role),
    can_view_reports: ['admin', 'hr_head', 'hr_employee', 'supervisor', 'employee'].includes(role),
    can_view_live_board: ['admin', 'hr_head', 'hr_employee', 'supervisor', 'receptionist'].includes(role),
    can_apply_leave: ['admin', 'hr_head', 'hr_employee', 'supervisor', 'employee'].includes(role),
    can_manual_leave: ['admin', 'hr_head'].includes(role),
    can_post_notice: ['admin', 'hr_head'].includes(role),
    can_view_audit: ['admin', 'hr_head'].includes(role),
    can_annual_reset: role === 'admin'
  };
}

function canAssignRole(actorRole, targetRole) {
  if (!ROLES.includes(targetRole)) return false;
  if (actorRole === 'admin') return true;
  if (actorRole === 'hr_head') return targetRole !== 'admin';
  if (actorRole === 'hr_employee') return ['employee', 'supervisor', 'viewer'].includes(targetRole);
  return false;
}

function secHeaders(extra = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    ...extra
  };
}

function jsonRes(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: secHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders })
  });
}

function textRes(text, status = 200, contentType = 'text/plain; charset=utf-8', extraHeaders = {}) {
  return new Response(text, { status, headers: secHeaders({ 'Content-Type': contentType, ...extraHeaders }) });
}

function parseCookies(req) {
  const hdr = req.headers.get('cookie') || '';
  const map = {};
  for (const part of hdr.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    map[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return map;
}

async function readJson(req) {
  const txt = await req.text();
  if (!txt.trim()) return {};
  try { return JSON.parse(txt); } catch { throw new HttpError(400, 'Invalid JSON body.'); }
}

async function getVisibleEmployeeIds(db, user) {
  if (!user) return [];
  if (user.role === 'admin') return null;
  if (user.role === 'hr_head' || user.role === 'hr_employee') {
    return (await dbAll(db, 'SELECT id FROM employees WHERE organisation_id = ?', [user.organisation_id])).map((r) => r.id);
  }
  if (user.role === 'supervisor') {
    if (!user.employee_id) return [];
    return (await dbAll(db, 'SELECT id FROM employees WHERE supervisor_id = ? OR id = ?', [user.employee_id, user.employee_id])).map((r) => r.id);
  }
  if (user.role === 'receptionist') {
    return (await dbAll(db, "SELECT id FROM employees WHERE status = 'active'")).map((r) => r.id);
  }
  return user.employee_id ? [user.employee_id] : [];
}

async function logAudit(db, actor, action, entityType, entityId = '', details = '', ip = '127.0.0.1') {
  await dbRun(
    db,
    `INSERT INTO audit_logs (actor_user_id, actor_name, actor_role, action, entity_type, entity_id, details, ip_address, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [actor?.id || null, actor?.name || 'System', actor?.role || 'system', action, entityType, String(entityId ?? ''), String(details ?? ''), ip, nowDhakaSql()]
  );
}

async function notifyUsers(db, userIds, title, message, linkView = 'dashboard') {
  const unique = [...new Set((userIds || []).filter(Boolean))];
  const now = nowDhakaSql();
  for (const uid of unique) {
    await dbRun(db, `INSERT INTO notifications (user_id, title, message, link_view, is_read, created_at) VALUES (?, ?, ?, ?, 0, ?)`, [uid, title, message, linkView, now]);
  }
}

async function queueEmail(db, toEmail, subject, body) {
  if (!toEmail) return;
  await dbRun(db, `INSERT INTO email_logs (to_email, subject, body, status, created_at) VALUES (?, ?, ?, 'logged', ?)`, [toEmail, subject, body, nowDhakaSql()]);
}

function requirePerm(perms, key, msg = 'Insufficient role permissions.') {
  if (!perms[key]) throw new HttpError(403, msg);
}

// ==================== ZKTeco ADMS /iclock HANDLER ====================
async function handleIclock(request, url, env) {
  const db = env.DB;
  const pathname = url.pathname;
  const sn = String(url.searchParams.get('SN') || url.searchParams.get('sn') || '').trim();
  const table = String(url.searchParams.get('table') || '').toUpperCase();
  const ip = request.headers.get('cf-connecting-ip') || '127.0.0.1';
  if (!sn) return textRes('ERROR: Missing SN parameter', 400);

  const now = nowDhakaSql();
  let dev = await dbFirst(db, 'SELECT * FROM devices WHERE serial_number = ?', [sn]);
  if (!dev) {
    const ins = await dbRun(
      db,
      `INSERT INTO devices (name, serial_number, ip_address, connection_type, last_contact_at, last_ip, is_known, status)
       VALUES (?, ?, '', 'adms', ?, ?, 0, 'unknown')`,
      [`Unknown Terminal (${sn})`, sn, now, ip]
    );
    dev = await dbFirst(db, 'SELECT * FROM devices WHERE id = ?', [ins.meta?.last_row_id]);
  } else {
    await dbRun(db, `UPDATE devices SET last_contact_at = ?, last_ip = ?, status = 'online' WHERE id = ?`, [now, ip, dev.id]);
  }

  if (request.method === 'GET' && pathname === '/iclock/cdata') {
    return textRes([`GET OPTION FROM: ${sn}`, 'Stamp=0', 'OpStamp=0', 'ErrorDelay=30', 'Delay=10', 'TransInterval=1', 'TransFlag=TransData AttLog', 'TimeZone=6', 'Realtime=1', 'Encrypt=0'].join('\n'));
  }
  if (request.method === 'POST' && (pathname === '/iclock/cdata' || pathname === '/iclock/querydata')) {
    const raw = await request.text();
    if (!dev.is_known) return textRes('OK:0 (Device pending admin approval)');
    if (pathname === '/iclock/cdata' && table && table !== 'ATTLOG') return textRes('OK');
    const summary = await ingestRawPunches(db, parseZKTecoDat(raw), { source: 'push', deviceSn: sn, deviceId: dev.id }, env);
    return textRes(`OK:${summary.inserted}`);
  }
  if (request.method === 'GET' && pathname === '/iclock/getrequest') {
    return textRes(dev.pending_command || 'OK');
  }
  if (request.method === 'POST' && pathname === '/iclock/devicecmd') {
    await request.text();
    await dbRun(db, 'UPDATE devices SET pending_command = NULL WHERE id = ?', [dev.id]);
    return textRes('OK');
  }
  return textRes('ERROR: Unknown /iclock endpoint', 404);
}

// ==================== API HANDLER ====================
async function handleApi(request, url, env) {
  const db = env.DB;
  const method = request.method.toUpperCase();
  const pathname = url.pathname;
  const q = url.searchParams;
  const ip = request.headers.get('cf-connecting-ip') || '127.0.0.1';
  const secretKey = env.SECRET_KEY || 'workpulse-hrms-default-secret-key';

  try {
    if (method === 'GET' && pathname === '/api/health') {
      return jsonRes({ ok: true, platform: 'cloudflare-workers-d1', timezone: 'Asia/Dhaka', timestamp: nowDhakaSql() });
    }

    if (method === 'GET' && pathname === '/api/auth/demo-accounts') {
      const rows = (await dbAll(db, 'SELECT email, name, role FROM users WHERE is_active = 1 ORDER BY id ASC')).map((r) => ({ ...r, role_label: ROLE_LABELS[r.role] || r.role }));
      return jsonRes({ accounts: rows });
    }

    if (method === 'POST' && pathname === '/api/auth/login') {
      const b = await readJson(request);
      const email = String(b.email || '').trim().toLowerCase();
      const password = String(b.password || '');
      const totpCode = String(b.totp_code || '').trim();

      const u = await dbFirst(db, 'SELECT * FROM users WHERE LOWER(email) = ?', [email]);
      if (!u || !(await verifyPassword(password, u.password_hash))) {
        throw new HttpError(401, 'Invalid email or password.');
      }
      if (!u.is_active) throw new HttpError(403, 'This account is inactive and has been blocked (AUTH-06).');

      if (u.totp_enabled) {
        if (!totpCode) return jsonRes({ requires_2fa: true, message: 'Enter your 6-digit authenticator code.' });
        const sec = await decryptText(u.totp_secret_enc, secretKey);
        if (!sec || !(await verifyTotpCode(sec, totpCode))) throw new HttpError(401, 'Invalid 2FA code.');
      }

      const token = randomHex(32);
      const csrf = randomHex(24);
      const exp = new Date(Date.now() + 86400 * 1000).toISOString();
      await dbRun(db, `INSERT INTO sessions (token, user_id, csrf_token, ip_address, user_agent, expires_at) VALUES (?, ?, ?, ?, ?, ?)`, [token, u.id, csrf, ip, (request.headers.get('user-agent') || '').slice(0, 200), exp]);
      await dbRun(db, 'UPDATE users SET last_login_at = ? WHERE id = ?', [nowDhakaSql(), u.id]);

      const full = await dbFirst(
        db,
        `SELECT u.id, u.name, u.email, u.role, u.organisation_id, u.employee_id, u.totp_enabled, u.is_active,
                o.name AS organisation_name, o.code AS organisation_code, e.employee_code, e.department_id
         FROM users u JOIN organisations o ON o.id = u.organisation_id LEFT JOIN employees e ON e.id = u.employee_id WHERE u.id = ?`,
        [u.id]
      );
      const userObj = { ...full, role_label: ROLE_LABELS[full.role] || full.role, totp_enabled: Boolean(full.totp_enabled), is_active: Boolean(full.is_active) };
      await logAudit(db, userObj, 'USER_LOGIN', 'user', u.id, `Signed in from ${ip}`, ip);

      return jsonRes(
        { user: userObj, permissions: getPermissions(userObj.role), csrf_token: csrf, token },
        200,
        { 'Set-Cookie': `hrms_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=86400` }
      );
    }

    // Resolve Session
    const cookies = parseCookies(request);
    const authHdr = request.headers.get('authorization') || '';
    const sessToken = cookies.hrms_session || (authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : null);
    let session = null;
    if (sessToken) {
      const row = await dbFirst(
        db,
        `SELECT s.token, s.csrf_token, s.expires_at,
                u.id, u.name, u.email, u.role, u.organisation_id, u.employee_id, u.totp_enabled, u.is_active,
                o.name AS organisation_name, o.code AS organisation_code, e.employee_code, e.department_id
         FROM sessions s JOIN users u ON u.id = s.user_id JOIN organisations o ON o.id = u.organisation_id LEFT JOIN employees e ON e.id = u.employee_id
         WHERE s.token = ?`,
        [sessToken]
      );
      if (row) {
        if (!row.is_active) {
          await dbRun(db, 'DELETE FROM sessions WHERE user_id = ?', [row.id]);
        } else if (new Date(row.expires_at).getTime() >= Date.now()) {
          session = {
            token: row.token,
            csrf_token: row.csrf_token,
            user: {
              id: row.id, name: row.name, email: row.email, role: row.role, role_label: ROLE_LABELS[row.role] || row.role,
              organisation_id: row.organisation_id, organisation_name: row.organisation_name, organisation_code: row.organisation_code,
              employee_id: row.employee_id, employee_code: row.employee_code, department_id: row.department_id,
              totp_enabled: Boolean(row.totp_enabled), is_active: true
            }
          };
        }
      }
    }

    if (method === 'GET' && pathname === '/api/auth/me') {
      if (!session) return jsonRes({ authenticated: false, error: 'Not signed in.' }, 401);
      const unread = (await dbFirst(db, 'SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND is_read = 0', [session.user.id]))?.c || 0;
      return jsonRes({ authenticated: true, user: session.user, permissions: getPermissions(session.user.role), csrf_token: session.csrf_token, unread_notifications: unread });
    }

    if (!session) throw new HttpError(401, 'Authentication required.');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      const hdrCsrf = request.headers.get('x-csrf-token');
      if (!hdrCsrf || hdrCsrf !== session.csrf_token) {
        throw new HttpError(419, 'Your form session expired (CSRF token mismatch). Nothing was saved — please submit again.', 'CSRF_EXPIRED');
      }
    }

    const user = session.user;
    const perms = getPermissions(user.role);
    const visibleIds = await getVisibleEmployeeIds(db, user);

    if (method === 'POST' && pathname === '/api/auth/logout') {
      await dbRun(db, 'DELETE FROM sessions WHERE token = ?', [session.token]);
      await logAudit(db, user, 'USER_LOGOUT', 'user', user.id, 'Signed out', ip);
      return jsonRes({ ok: true }, 200, { 'Set-Cookie': 'hrms_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0' });
    }

    if (method === 'POST' && pathname === '/api/auth/2fa/setup') {
      const sec = generateBase32Secret();
      await dbRun(db, 'UPDATE users SET totp_secret_enc = ?, totp_enabled = 0 WHERE id = ?', [await encryptText(sec, secretKey), user.id]);
      return jsonRes({ secret: sec, otpauth_uri: `otpauth://totp/HRMS:${encodeURIComponent(user.email)}?secret=${sec}&issuer=ConsultantsLimitedHRMS` });
    }
    if (method === 'POST' && pathname === '/api/auth/2fa/enable') {
      const b = await readJson(request);
      const row = await dbFirst(db, 'SELECT totp_secret_enc FROM users WHERE id = ?', [user.id]);
      const sec = await decryptText(row?.totp_secret_enc, secretKey);
      if (!sec || !(await verifyTotpCode(sec, b.code))) throw new HttpError(400, 'Invalid 6-digit authenticator code.');
      await dbRun(db, 'UPDATE users SET totp_enabled = 1 WHERE id = ?', [user.id]);
      await logAudit(db, user, '2FA_ENABLED', 'user', user.id, 'Enabled TOTP 2FA', ip);
      return jsonRes({ totp_enabled: true });
    }
    if (method === 'POST' && pathname === '/api/auth/2fa/disable') {
      await dbRun(db, 'UPDATE users SET totp_enabled = 0, totp_secret_enc = NULL WHERE id = ?', [user.id]);
      await logAudit(db, user, '2FA_DISABLED', 'user', user.id, 'Disabled TOTP 2FA', ip);
      return jsonRes({ totp_enabled: false });
    }

    // ==================== DASHBOARD ====================
    if (method === 'GET' && pathname === '/api/dashboard') {
      const today = todayDhakaIso();
      const settings = await getSettings(db, env);
      const orgId = q.get('organisation_id') ? Number(q.get('organisation_id')) : (user.role === 'admin' ? null : user.organisation_id);

      const [live, pLv, pHd, pCor, pStl, unm, devOn, devTot, notices, deptSummary] = await Promise.all([
        getLiveBoard(db, { date: today, organisationId: orgId, allowedEmployeeIds: visibleIds }),
        dbFirst(db, "SELECT COUNT(*) c FROM leave_requests WHERE is_half_day = 0 AND status IN ('pending','recommended')"),
        dbFirst(db, "SELECT COUNT(*) c FROM leave_requests WHERE is_half_day = 1 AND status IN ('pending','recommended')"),
        dbFirst(db, "SELECT COUNT(*) c FROM attendance_corrections WHERE status = 'pending'"),
        dbFirst(db, "SELECT COUNT(*) c FROM station_leaves WHERE status = 'pending'"),
        dbFirst(db, 'SELECT COUNT(*) c FROM attendance_events WHERE employee_id IS NULL'),
        dbFirst(db, "SELECT COUNT(*) c FROM devices WHERE is_known = 1 AND status = 'online'"),
        dbFirst(db, 'SELECT COUNT(*) c FROM devices WHERE is_known = 1'),
        dbAll(db, `SELECT * FROM notices WHERE organisation_id IS NULL OR organisation_id = ? ORDER BY CASE priority WHEN 'urgent' THEN 1 WHEN 'important' THEN 2 ELSE 3 END, created_at DESC LIMIT 6`, [user.organisation_id]),
        dbAll(db, `SELECT d.id, d.code, d.name, o.code AS org_code, o.name AS org_name, COUNT(DISTINCT CASE WHEN e.status = 'active' THEN e.id END) AS active_employees, COALESCE(SUM(CASE WHEN lr.status = 'approved' THEN lr.total_days ELSE 0 END), 0) AS approved_leave_days, COUNT(DISTINCT CASE WHEN lr.status IN ('pending','recommended') THEN lr.id END) AS pending_leaves FROM departments d JOIN organisations o ON o.id = d.organisation_id LEFT JOIN employees e ON e.department_id = d.id LEFT JOIN leave_requests lr ON lr.employee_id = e.id AND lr.start_date >= ? ${orgId ? 'WHERE d.organisation_id = ?' : ''} GROUP BY d.id ORDER BY o.name, d.name`, orgId ? [settings.HR_DATA_FROM, orgId] : [settings.HR_DATA_FROM])
      ]);

      return jsonRes({
        today,
        data_start_date: settings.HR_DATA_FROM,
        kpis: {
          active_employees: live.counts.total,
          in_office_today: live.counts.in_office,
          checked_out_today: live.counts.checked_out,
          on_leave_today: live.counts.on_leave,
          station_leave_today: live.counts.station_leave,
          absent_today: live.counts.absent,
          pending_leaves: pLv?.c || 0,
          pending_half_days: pHd?.c || 0,
          pending_corrections: pCor?.c || 0,
          pending_station_leaves: pStl?.c || 0,
          unmatched_punches: unm?.c || 0,
          devices_online: devOn?.c || 0,
          devices_total: devTot?.c || 0
        },
        notices,
        department_summary: deptSummary
      });
    }

    // ==================== ORGANISATIONS & DEPARTMENTS ====================
    if (method === 'GET' && pathname === '/api/organisations') {
      const [organisations, shifts] = await Promise.all([dbAll(db, 'SELECT * FROM organisations ORDER BY id ASC'), dbAll(db, 'SELECT * FROM shifts ORDER BY organisation_id, id')]);
      return jsonRes({ organisations, shifts });
    }
    const orgMatch = pathname.match(/^\/api\/organisations\/(\d+)$/);
    if (orgMatch && method === 'PUT') {
      requirePerm(perms, 'can_manage_org_structure');
      const id = Number(orgMatch[1]);
      const ex = await dbFirst(db, 'SELECT * FROM organisations WHERE id = ?', [id]);
      if (!ex) throw new HttpError(404, 'Organisation not found.');
      const b = await readJson(request);
      await dbRun(db, `UPDATE organisations SET name=?, weekends=?, shift_start=?, shift_end=?, grace_minutes=?, cl_quota=?, sl_quota=?, rl_expiry_days=?, late_threshold_days=?, late_deduction_days=?, late_deduction_leave_code=?, cl_carry_forward_max=?, sl_carry_forward_max=? WHERE id=?`, [
        String(b.name ?? ex.name), String(b.weekends ?? ex.weekends), String(b.shift_start ?? ex.shift_start), String(b.shift_end ?? ex.shift_end), Number(b.grace_minutes ?? ex.grace_minutes),
        Number(b.cl_quota ?? ex.cl_quota), Number(b.sl_quota ?? ex.sl_quota), Number(b.rl_expiry_days ?? ex.rl_expiry_days), Number(b.late_threshold_days ?? ex.late_threshold_days),
        Number(b.late_deduction_days ?? ex.late_deduction_days), String(b.late_deduction_leave_code ?? ex.late_deduction_leave_code), Number(b.cl_carry_forward_max ?? ex.cl_carry_forward_max), Number(b.sl_carry_forward_max ?? ex.sl_carry_forward_max), id
      ]);
      await logAudit(db, user, 'ORG_POLICY_UPDATED', 'organisation', id, ex.name, ip);
      return jsonRes({ organisation: await dbFirst(db, 'SELECT * FROM organisations WHERE id = ?', [id]) });
    }

    if (method === 'GET' && pathname === '/api/departments') {
      const orgF = q.get('organisation_id') ? Number(q.get('organisation_id')) : null;
      const rows = await dbAll(
        db,
        `SELECT d.*, o.name AS organisation_name, o.code AS organisation_code, COUNT(DISTINCT e.id) AS total_employees, COUNT(DISTINCT CASE WHEN e.status='active' THEN e.id END) AS active_employees
         FROM departments d JOIN organisations o ON o.id = d.organisation_id LEFT JOIN employees e ON e.department_id = d.id ${orgF ? 'WHERE d.organisation_id = ?' : ''} GROUP BY d.id ORDER BY o.name, d.name`,
        orgF ? [orgF] : []
      );
      return jsonRes({ departments: rows });
    }
    if (method === 'POST' && pathname === '/api/departments') {
      requirePerm(perms, 'can_manage_employees');
      const b = await readJson(request);
      if (!b.code || !b.name) throw new HttpError(400, 'Code and name required.');
      const res = await dbRun(db, `INSERT INTO departments (organisation_id, code, name, head_name, description) VALUES (?, ?, ?, ?, ?)`, [Number(b.organisation_id || user.organisation_id), String(b.code).trim().toUpperCase(), String(b.name).trim(), String(b.head_name || ''), String(b.description || '')]);
      await logAudit(db, user, 'DEPARTMENT_CREATED', 'department', res.meta?.last_row_id, b.name, ip);
      return jsonRes({ department: await dbFirst(db, 'SELECT * FROM departments WHERE id = ?', [res.meta?.last_row_id]) }, 201);
    }
    const deptM = pathname.match(/^\/api\/departments\/(\d+)$/);
    if (deptM) {
      const id = Number(deptM[1]);
      if (method === 'PUT') {
        requirePerm(perms, 'can_manage_employees');
        const ex = await dbFirst(db, 'SELECT * FROM departments WHERE id = ?', [id]);
        if (!ex) throw new HttpError(404, 'Department not found.');
        const b = await readJson(request);
        await dbRun(db, 'UPDATE departments SET organisation_id=?, code=?, name=?, head_name=?, description=? WHERE id=?', [Number(b.organisation_id ?? ex.organisation_id), String(b.code ?? ex.code).toUpperCase(), String(b.name ?? ex.name), String(b.head_name ?? ex.head_name), String(b.description ?? ex.description), id]);
        return jsonRes({ department: await dbFirst(db, 'SELECT * FROM departments WHERE id = ?', [id]) });
      }
      if (method === 'DELETE') {
        requirePerm(perms, 'can_manage_employees');
        const cnt = (await dbFirst(db, 'SELECT COUNT(*) c FROM employees WHERE department_id = ?', [id]))?.c || 0;
        const reassignTo = q.get('reassign_to') ? Number(q.get('reassign_to')) : null;
        if (cnt > 0) {
          if (reassignTo && reassignTo !== id) await dbRun(db, 'UPDATE employees SET department_id = ? WHERE department_id = ?', [reassignTo, id]);
          else throw new HttpError(409, `Department has ${cnt} employee(s). Reassign them first.`);
        }
        await dbRun(db, 'DELETE FROM departments WHERE id = ?', [id]);
        return jsonRes({ deleted: true, id });
      }
    }

    // ==================== EMPLOYEES ====================
    if (method === 'GET' && pathname === '/api/employees') {
      let sql = `SELECT e.*, o.name AS organisation_name, o.code AS organisation_code, d.name AS department_name, d.code AS department_code, sup.full_name AS supervisor_name, sup.employee_code AS supervisor_code FROM employees e JOIN organisations o ON o.id = e.organisation_id JOIN departments d ON d.id = e.department_id LEFT JOIN employees sup ON sup.id = e.supervisor_id WHERE 1=1`;
      const params = [];
      if (q.get('organisation_id')) { sql += ' AND e.organisation_id = ?'; params.push(Number(q.get('organisation_id'))); }
      if (q.get('department_id')) { sql += ' AND e.department_id = ?'; params.push(Number(q.get('department_id'))); }
      if (q.get('status')) { sql += ' AND e.status = ?'; params.push(q.get('status')); }
      if (q.get('search')) {
        const t = `%${q.get('search').trim()}%`;
        sql += ' AND (e.full_name LIKE ? OR e.employee_code LIKE ? OR e.device_user_id LIKE ? OR e.email LIKE ? OR e.designation LIKE ?)';
        params.push(t, t, t, t, t);
      }
      if (q.get('for_supervisor_select') !== 'true' && Array.isArray(visibleIds)) {
        if (!visibleIds.length) return jsonRes({ employees: [] });
        sql += ` AND e.id IN (${visibleIds.map(() => '?').join(',')})`;
        params.push(...visibleIds);
      }
      sql += ' ORDER BY e.employee_code ASC';
      return jsonRes({ employees: await dbAll(db, sql, params) });
    }
    if (method === 'POST' && pathname === '/api/employees') {
      requirePerm(perms, 'can_manage_employees');
      const b = await readJson(request);
      if (!b.full_name || !b.email || !b.department_id) throw new HttpError(400, 'Full name, email, and department required.');
      const orgId = user.role === 'admin' ? Number(b.organisation_id || user.organisation_id) : user.organisation_id;
      const maxId = (await dbFirst(db, 'SELECT COALESCE(MAX(id), 0) m FROM employees'))?.m || 0;
      const code = String(b.employee_code || (507513401 + maxId)).trim();
      const res = await dbRun(db, `INSERT INTO employees (employee_code, device_user_id, full_name, email, phone, blood_group, organisation_id, department_id, designation, location, shift_id, supervisor_id, join_date, leaving_date, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
        code, String(b.device_user_id || code).trim(), String(b.full_name).trim(), String(b.email).trim().toLowerCase(), String(b.phone || ''), String(b.blood_group || '').toUpperCase(),
        orgId, Number(b.department_id), String(b.designation || 'Consultant'), String(b.location || 'Dhaka, Level 4'), b.shift_id ? Number(b.shift_id) : null, b.supervisor_id ? Number(b.supervisor_id) : null,
        String(b.join_date || todayDhakaIso()), b.leaving_date || null, b.status === 'inactive' ? 'inactive' : 'active'
      ]);
      await logAudit(db, user, 'EMPLOYEE_CREATED', 'employee', res.meta?.last_row_id, `${code} - ${b.full_name}`, ip);
      return jsonRes({ employee: await dbFirst(db, 'SELECT * FROM employees WHERE id = ?', [res.meta?.last_row_id]) }, 201);
    }
    const empM = pathname.match(/^\/api\/employees\/(\d+)$/);
    if (empM) {
      const id = Number(empM[1]);
      if (Array.isArray(visibleIds) && !visibleIds.includes(id)) throw new HttpError(403, 'Access denied to this employee.');
      if (method === 'GET') {
        const emp = await dbFirst(db, `SELECT e.*, o.name AS organisation_name, o.code AS organisation_code, d.name AS department_name, sup.full_name AS supervisor_name, sup_org.code AS supervisor_org_code FROM employees e JOIN organisations o ON o.id = e.organisation_id JOIN departments d ON d.id = e.department_id LEFT JOIN employees sup ON sup.id = e.supervisor_id LEFT JOIN organisations sup_org ON sup_org.id = sup.organisation_id WHERE e.id = ?`, [id]);
        if (!emp) throw new HttpError(404, 'Employee not found.');
        const year = Number(q.get('year')) || Number(todayDhakaIso().slice(0, 4));
        const [balRes, attendance, leaves, half_days, late_deductions] = await Promise.all([
          getEmployeeBalances(db, { year, employeeId: id }, env),
          dbAll(db, 'SELECT * FROM daily_attendance WHERE employee_id = ? ORDER BY attendance_date DESC LIMIT 45', [id]),
          dbAll(db, `SELECT lr.*, lt.code AS leave_type_code, lt.name AS leave_type_name, lt.color AS leave_type_color FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.employee_id = ? AND lr.status != 'cancelled' ORDER BY lr.start_date DESC LIMIT 40`, [id]),
          dbAll(db, 'SELECT * FROM half_day_leaves WHERE employee_id = ? ORDER BY attendance_date DESC LIMIT 30', [id]),
          dbAll(db, 'SELECT * FROM late_deductions WHERE employee_id = ? ORDER BY year_month DESC LIMIT 12', [id])
        ]);
        return jsonRes({ employee: emp, year, balances: balRes.employees[0]?.balances || [], attendance, leaves, half_days, late_deductions });
      }
      if (method === 'PUT') {
        requirePerm(perms, 'can_manage_employees');
        const ex = await dbFirst(db, 'SELECT * FROM employees WHERE id = ?', [id]);
        if (!ex) throw new HttpError(404, 'Employee not found.');
        const b = await readJson(request);
        const nextSup = b.supervisor_id !== undefined ? (b.supervisor_id ? Number(b.supervisor_id) : null) : ex.supervisor_id;
        const nextLeave = b.leaving_date !== undefined ? (b.leaving_date || null) : ex.leaving_date;
        await dbRun(db, `UPDATE employees SET employee_code=?, device_user_id=?, full_name=?, email=?, phone=?, blood_group=?, organisation_id=?, department_id=?, designation=?, location=?, shift_id=?, supervisor_id=?, join_date=?, leaving_date=?, status=? WHERE id=?`, [
          String(b.employee_code ?? ex.employee_code), String(b.device_user_id ?? ex.device_user_id), String(b.full_name ?? ex.full_name), String(b.email ?? ex.email).toLowerCase(),
          String(b.phone ?? ex.phone), String(b.blood_group ?? ex.blood_group).toUpperCase(), Number(b.organisation_id ?? ex.organisation_id), Number(b.department_id ?? ex.department_id),
          String(b.designation ?? ex.designation), String(b.location ?? ex.location), b.shift_id !== undefined ? (b.shift_id ? Number(b.shift_id) : null) : ex.shift_id,
          nextSup, String(b.join_date ?? ex.join_date), nextLeave, b.status === 'inactive' ? 'inactive' : 'active', id
        ]);
        if (nextLeave) await dbRun(db, 'DELETE FROM daily_attendance WHERE employee_id = ? AND attendance_date > ?', [id, nextLeave]);
        await logAudit(db, user, 'EMPLOYEE_UPDATED', 'employee', id, ex.full_name, ip);
        return jsonRes({ employee: await dbFirst(db, 'SELECT * FROM employees WHERE id = ?', [id]) });
      }
      if (method === 'DELETE') {
        requirePerm(perms, 'can_manage_employees');
        await dbRun(db, 'DELETE FROM employees WHERE id = ?', [id]);
        await logAudit(db, user, 'EMPLOYEE_DELETED', 'employee', id, '', ip);
        return jsonRes({ deleted: true, id });
      }
    }

    // ==================== DEVICES & ATTENDANCE ====================
    if (method === 'GET' && pathname === '/api/devices') {
      requirePerm(perms, 'can_manage_devices');
      const [devices, unmatched_punches] = await Promise.all([
        dbAll(db, `SELECT dev.*, o.name AS organisation_name, (SELECT COUNT(*) FROM attendance_events ae WHERE ae.device_id = dev.id) AS punch_count FROM devices dev LEFT JOIN organisations o ON o.id = dev.organisation_id ORDER BY dev.is_known DESC, dev.name ASC`),
        dbAll(db, 'SELECT id, device_sn, device_user_id, punch_time, source FROM attendance_events WHERE employee_id IS NULL ORDER BY punch_time DESC LIMIT 50')
      ]);
      return jsonRes({ devices, unmatched_punches });
    }
    if (method === 'POST' && pathname === '/api/devices') {
      requirePerm(perms, 'can_manage_devices');
      const b = await readJson(request);
      if (!b.name || !b.serial_number) throw new HttpError(400, 'Name and serial_number required.');
      const r = await dbRun(db, `INSERT INTO devices (name, serial_number, ip_address, port, comm_key, organisation_id, direction, connection_type, location, is_known, status) VALUES (?,?,?,?,0,?,?,?,?,1,'online')`, [String(b.name).trim(), String(b.serial_number).trim(), String(b.ip_address || ''), Number(b.port || 4370), b.organisation_id ? Number(b.organisation_id) : null, b.direction || 'both', b.connection_type || 'adms', String(b.location || '')]);
      return jsonRes({ device: await dbFirst(db, 'SELECT * FROM devices WHERE id = ?', [r.meta?.last_row_id]) }, 201);
    }
    const devAppM = pathname.match(/^\/api\/devices\/(\d+)\/approve$/);
    if (devAppM && method === 'POST') {
      requirePerm(perms, 'can_manage_devices');
      await dbRun(db, "UPDATE devices SET is_known = 1, status = 'online' WHERE id = ?", [Number(devAppM[1])]);
      return jsonRes({ ok: true });
    }
    const devResM = pathname.match(/^\/api\/devices\/(\d+)\/resend$/);
    if (devResM && method === 'POST') {
      requirePerm(perms, 'can_manage_devices');
      const b = await readJson(request);
      const cmd = `C:${Date.now()}:DATA QUERY ATTLOG StartTime=${b.start_date || addDaysIso(todayDhakaIso(), -2)} 00:00:00\tEndTime=${b.end_date || todayDhakaIso()} 23:59:59`;
      await dbRun(db, 'UPDATE devices SET pending_command = ? WHERE id = ?', [cmd, Number(devResM[1])]);
      return jsonRes({ ok: true, pending_command: cmd });
    }
    if (method === 'POST' && pathname === '/api/devices/pull') {
      requirePerm(perms, 'can_manage_devices');
      const b = await readJson(request);
      const d = b.date || todayDhakaIso();
      const emps = await dbAll(db, "SELECT * FROM employees WHERE status = 'active'");
      const punches = [];
      for (const e of emps) {
        const mod = (e.id + Number(d.replace(/-/g, ''))) % 7;
        if (mod === 0) continue;
        if (mod === 1) { punches.push({ device_user_id: e.device_user_id, punch_time: `${d} 13:22:00`, in_out_state: '0' }, { device_user_id: e.device_user_id, punch_time: `${d} 18:10:00`, in_out_state: '1' }); }
        else if (mod === 2) { punches.push({ device_user_id: e.device_user_id, punch_time: `${d} 09:38:00`, in_out_state: '0' }, { device_user_id: e.device_user_id, punch_time: `${d} 18:05:00`, in_out_state: '1' }); }
        else { punches.push({ device_user_id: e.device_user_id, punch_time: `${d} 08:56:00`, in_out_state: '0' }, { device_user_id: e.device_user_id, punch_time: `${d} 18:08:00`, in_out_state: '1' }); }
      }
      return jsonRes(await ingestRawPunches(db, punches, { source: 'pull', deviceSn: 'UDP-PULL-4370' }, env));
    }
    if (method === 'POST' && pathname === '/api/attendance/import') {
      requirePerm(perms, 'can_manage_devices');
      const b = await readJson(request);
      const content = String(b.content || '').trim();
      if (!content) throw new HttpError(400, 'Import content is empty.');
      const punches = content.includes('\t') ? parseZKTecoDat(content) : parseAttendanceCsv(content);
      return jsonRes(await ingestRawPunches(db, punches, { source: 'import', deviceSn: 'FILE-IMPORT' }, env));
    }
    if (method === 'POST' && pathname === '/api/attendance/unmatched/link') {
      requirePerm(perms, 'can_manage_devices');
      const b = await readJson(request);
      const dates = await dbAll(db, 'SELECT DISTINCT punch_date FROM attendance_events WHERE device_user_id = ? AND employee_id IS NULL', [b.device_user_id]);
      const r = await dbRun(db, 'UPDATE attendance_events SET employee_id = ? WHERE device_user_id = ? AND employee_id IS NULL', [Number(b.employee_id), b.device_user_id]);
      for (const row of dates) await recalculateRange(db, { startDate: row.punch_date, endDate: row.punch_date, employeeId: Number(b.employee_id) }, env);
      return jsonRes({ linked: r.meta?.changes || 0 });
    }
    if (method === 'GET' && pathname === '/api/attendance/live-board') {
      requirePerm(perms, 'can_view_live_board');
      return jsonRes(await getLiveBoard(db, { date: q.get('date') || todayDhakaIso(), organisationId: q.get('organisation_id') ? Number(q.get('organisation_id')) : null, allowedEmployeeIds: visibleIds }));
    }
    if (method === 'GET' && pathname === '/api/attendance/daily') {
      const start = q.get('start_date') || addDaysIso(todayDhakaIso(), -7);
      const end = q.get('end_date') || todayDhakaIso();
      let sql = `SELECT da.*, e.employee_code, e.full_name, e.designation, o.code AS organisation_code, d.name AS department_name FROM daily_attendance da JOIN employees e ON e.id = da.employee_id JOIN organisations o ON o.id = e.organisation_id JOIN departments d ON d.id = e.department_id WHERE da.attendance_date BETWEEN ? AND ?`;
      const params = [start, end];
      if (q.get('organisation_id')) { sql += ' AND e.organisation_id = ?'; params.push(Number(q.get('organisation_id'))); }
      if (q.get('employee_id')) { sql += ' AND da.employee_id = ?'; params.push(Number(q.get('employee_id'))); }
      if (Array.isArray(visibleIds)) {
        if (!visibleIds.length) return jsonRes({ rows: [] });
        sql += ` AND e.id IN (${visibleIds.map(() => '?').join(',')})`;
        params.push(...visibleIds);
      }
      sql += ' ORDER BY da.attendance_date DESC, e.employee_code ASC LIMIT 400';
      return jsonRes({ rows: await dbAll(db, sql, params) });
    }
    if (method === 'POST' && pathname === '/api/attendance/recalculate') {
      requirePerm(perms, 'can_manage_devices');
      const b = await readJson(request);
      return jsonRes(await recalculateRange(db, { startDate: b.start_date, endDate: b.end_date, organisationId: b.organisation_id || null }, env));
    }

    // ==================== CORRECTIONS ====================
    if (method === 'GET' && pathname === '/api/corrections') {
      let sql = `SELECT c.*, e.employee_code, e.full_name AS employee_name, o.code AS organisation_code, d.name AS department_name, da.raw_first_in, da.raw_last_out, da.status_code AS day_status FROM attendance_corrections c JOIN employees e ON e.id = c.employee_id JOIN organisations o ON o.id = e.organisation_id JOIN departments d ON d.id = e.department_id LEFT JOIN daily_attendance da ON da.employee_id = c.employee_id AND da.attendance_date = c.attendance_date WHERE 1=1`;
      const params = [];
      if (Array.isArray(visibleIds)) {
        if (!visibleIds.length) return jsonRes({ corrections: [], correctable_days: [] });
        sql += ` AND c.employee_id IN (${visibleIds.map(() => '?').join(',')})`;
        params.push(...visibleIds);
      }
      sql += ' ORDER BY c.created_at DESC LIMIT 100';
      const [corrections, correctable_days] = await Promise.all([
        dbAll(db, sql, params),
        user.employee_id ? dbAll(db, `SELECT attendance_date, raw_first_in, raw_last_out, effective_in, effective_out, status_code, late_minutes, notes FROM daily_attendance WHERE employee_id = ? AND status_code IN ('P/L','L/E','HL','HD/L','A','CP') ORDER BY attendance_date DESC LIMIT 15`, [user.employee_id]) : Promise.resolve([])
      ]);
      return jsonRes({ corrections, correctable_days });
    }
    if (method === 'POST' && pathname === '/api/corrections') {
      requirePerm(perms, 'can_apply_leave');
      const b = await readJson(request);
      const empId = user.role === 'admin' && b.employee_id ? Number(b.employee_id) : user.employee_id;
      if (!empId || !b.attendance_date || !b.reason) throw new HttpError(400, 'Date and reason required.');
      const r = await dbRun(db, `INSERT INTO attendance_corrections (employee_id, attendance_date, correction_type, requested_in, requested_out, od_minutes, reason, status, created_at) VALUES (?,?,?,?,?,?,?,'pending',?)`, [empId, b.attendance_date, b.correction_type || 'wrong_missing_punch', b.requested_in || null, b.requested_out || null, Number(b.od_minutes || 0), String(b.reason).trim(), nowDhakaSql()]);
      await recalculateRange(db, { startDate: b.attendance_date, endDate: b.attendance_date, employeeId: empId }, env);
      return jsonRes({ correction: await dbFirst(db, 'SELECT * FROM attendance_corrections WHERE id = ?', [r.meta?.last_row_id]) }, 201);
    }
    const corRevM = pathname.match(/^\/api\/corrections\/(\d+)\/review$/);
    if (corRevM && (method === 'PATCH' || method === 'POST')) {
      requirePerm(perms, 'can_approve_final', 'Only Super Admin can approve or reject attendance corrections.');
      const id = Number(corRevM[1]);
      const c = await dbFirst(db, 'SELECT * FROM attendance_corrections WHERE id = ?', [id]);
      if (!c) throw new HttpError(404, 'Correction not found.');
      const b = await readJson(request);
      const next = String(b.action).toLowerCase() === 'approve' ? 'approved' : 'rejected';
      await dbRun(db, 'UPDATE attendance_corrections SET status=?, reviewed_by=?, review_remarks=?, reviewed_at=? WHERE id=?', [next, user.name, String(b.remarks || ''), nowDhakaSql(), id]);
      await recalculateRange(db, { startDate: c.attendance_date, endDate: c.attendance_date, employeeId: c.employee_id }, env);
      await logAudit(db, user, `CORRECTION_${next.toUpperCase()}`, 'attendance_correction', id, b.remarks || '', ip);
      return jsonRes({ correction: await dbFirst(db, 'SELECT * FROM attendance_corrections WHERE id = ?', [id]) });
    }

    // ==================== LEAVES, HALF-DAY & STATION LEAVE ====================
    if (method === 'GET' && pathname === '/api/leave-types') {
      return jsonRes({ leave_types: await dbAll(db, 'SELECT * FROM leave_types ORDER BY auto_deduct_priority ASC, name ASC') });
    }
    if (method === 'POST' && pathname === '/api/leave-types') {
      requirePerm(perms, 'can_manage_settings');
      const b = await readJson(request);
      const r = await dbRun(db, `INSERT INTO leave_types (code, name, annual_quota, is_paid, is_unlimited, carry_forward_max, color, description) VALUES (?,?,?,?,?,?,?,?)`, [String(b.code).toUpperCase(), String(b.name), Number(b.annual_quota || 0), b.is_paid === false ? 0 : 1, b.is_unlimited ? 1 : 0, Number(b.carry_forward_max || 0), b.color || '#2563eb', String(b.description || '')]);
      return jsonRes({ leave_type: await dbFirst(db, 'SELECT * FROM leave_types WHERE id = ?', [r.meta?.last_row_id]) }, 201);
    }
    if (method === 'POST' && pathname === '/api/leaves/calculate-days') {
      const b = await readJson(request);
      const emp = await dbFirst(db, 'SELECT organisation_id FROM employees WHERE id = ?', [Number(b.employee_id || user.employee_id)]);
      return jsonRes(await calculateLeaveWorkingDays(db, emp?.organisation_id || user.organisation_id, b.start_date, b.end_date || b.start_date));
    }
    if (method === 'GET' && pathname === '/api/leaves') {
      let sql = `SELECT lr.*, e.employee_code, e.full_name AS employee_name, e.designation, e.organisation_id, o.code AS organisation_code, d.name AS department_name, e.supervisor_id, lt.code AS leave_type_code, lt.name AS leave_type_name, lt.color AS leave_type_color FROM leave_requests lr JOIN employees e ON e.id = lr.employee_id JOIN organisations o ON o.id = e.organisation_id JOIN departments d ON d.id = e.department_id JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE 1=1`;
      const params = [];
      if (q.get('include_cancelled') !== 'true' && q.get('status') !== 'cancelled') sql += " AND lr.status != 'cancelled'";
      if (q.get('is_half_day') !== null && q.get('is_half_day') !== '') { sql += ' AND lr.is_half_day = ?'; params.push(Number(q.get('is_half_day'))); }
      if (q.get('status')) { sql += ' AND lr.status = ?'; params.push(q.get('status')); }
      if (q.get('organisation_id')) { sql += ' AND e.organisation_id = ?'; params.push(Number(q.get('organisation_id'))); }
      if (Array.isArray(visibleIds)) {
        if (!visibleIds.length) return jsonRes({ leaves: [] });
        sql += ` AND lr.employee_id IN (${visibleIds.map(() => '?').join(',')})`;
        params.push(...visibleIds);
      }
      sql += ' ORDER BY lr.created_at DESC LIMIT 200';
      return jsonRes({ leaves: await dbAll(db, sql, params) });
    }
    if (method === 'POST' && ['/api/leaves/apply', '/api/leaves/half-day', '/api/leaves/manual'].includes(pathname)) {
      requirePerm(perms, 'can_apply_leave');
      const b = await readJson(request);
      const isHalf = pathname === '/api/leaves/half-day' || Boolean(b.is_half_day);
      const isManual = pathname === '/api/leaves/manual';
      if (isManual) requirePerm(perms, 'can_manual_leave');
      const empId = (isManual || ['admin', 'hr_head'].includes(user.role)) && b.employee_id ? Number(b.employee_id) : user.employee_id;
      const emp = await dbFirst(db, 'SELECT * FROM employees WHERE id = ?', [empId]);
      if (!emp) throw new HttpError(404, 'Employee not found.');
      const org = await dbFirst(db, 'SELECT * FROM organisations WHERE id = ?', [emp.organisation_id]);
      const settings = await getSettings(db, env);
      const startDate = String(b.start_date || '').trim();
      const endDate = isHalf ? startDate : String(b.end_date || startDate).trim();
      if (startDate < settings.HR_DATA_FROM) throw new HttpError(400, `Cannot apply before ${settings.HR_DATA_FROM}.`);

      const lt = isHalf
        ? await dbFirst(db, "SELECT * FROM leave_types WHERE code = 'CL'")
        : await dbFirst(db, 'SELECT * FROM leave_types WHERE id = ?', [Number(b.leave_type_id)]);
      if (!lt) throw new HttpError(404, 'Leave type not found.');

      const calc = await calculateLeaveWorkingDays(db, emp.organisation_id, startDate, endDate);
      if (calc.total_days === 0) throw new HttpError(400, isHalf ? 'Manual half-day leave is refused on weekends and holidays (HD-04).' : 'Selected range has 0 working days.');
      const totalDays = isHalf ? 0.5 : calc.total_days;

      const overlaps = await dbAll(db, `SELECT id, is_half_day, half_day_session, start_date FROM leave_requests WHERE employee_id=? AND status IN ('pending','recommended','approved') AND start_date <= ? AND end_date >= ?`, [empId, endDate, startDate]);
      const realConflicts = overlaps.filter((c) => !(isHalf && c.is_half_day && c.start_date === startDate && c.half_day_session !== b.half_day_session));
      if (realConflicts.length) throw new HttpError(409, 'Overlapping active leave request already exists.');

      const yr = Number(startDate.slice(0, 4));
      const bal = (await getEmployeeBalances(db, { year: yr, employeeId: empId }, env)).employees[0]?.balances.find((x) => x.leave_type_id === lt.id);
      if (bal && !bal.is_unlimited && bal.available < totalDays && !(isManual && b.allow_overdraft)) {
        throw new HttpError(400, `Insufficient ${lt.name} balance. Requested: ${totalDays}d, Available: ${bal.available}d.`);
      }

      let sessStart = null, sessEnd = null;
      if (isHalf) {
        const sh = await getEffectiveShiftForDate(db, emp, org, startDate, settings);
        if (b.half_day_session === 'second_half') { sessStart = sh.midpoint; sessEnd = sh.end_time; }
        else { sessStart = sh.start_time; sessEnd = sh.midpoint; }
      }

      const initStatus = isManual && user.role === 'admin' && b.status === 'approved' ? 'approved' : 'pending';
      const now = nowDhakaSql();
      const docName = b.document?.name || null;
      const docB64 = b.document?.data_base64 || null;
      const res = await dbRun(
        db,
        `INSERT INTO leave_requests (employee_id, leave_type_id, start_date, end_date, is_half_day, half_day_session, session_start, session_end, total_days, reason, document_path, document_name, document_data_b64, source, status, applied_by, reviewed_by, review_remarks, reviewed_at, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [empId, lt.id, startDate, endDate, isHalf ? 1 : 0, isHalf ? (b.half_day_session || 'first_half') : null, sessStart, sessEnd, totalDays, String(b.reason || ''), docB64 ? 'd1-inline' : null, docName, docB64, isManual ? 'manual' : 'application', initStatus, user.name, initStatus === 'approved' ? user.name : null, initStatus === 'approved' ? 'Direct manual entry' : '', initStatus === 'approved' ? now : null, now, now]
      );
      const newId = res.meta?.last_row_id;
      if (initStatus === 'approved') await recalculateRange(db, { startDate, endDate, employeeId: empId }, env);

      const admins = await dbAll(db, "SELECT id, email FROM users WHERE role = 'admin' AND is_active = 1");
      await notifyUsers(db, admins.map((a) => a.id), `New ${isHalf ? 'Half-Day' : lt.code} Request: ${emp.full_name}`, `${emp.full_name} requested ${totalDays}d (${startDate}).`, isHalf ? 'half-day' : 'leaves');
      await logAudit(db, user, isHalf ? 'HALF_DAY_APPLIED' : 'LEAVE_APPLIED', 'leave_request', newId, `${emp.full_name} (${totalDays}d)`, ip);
      return jsonRes({ entry: await dbFirst(db, 'SELECT * FROM leave_requests WHERE id = ?', [newId]) }, 201);
    }

    const lvRevM = pathname.match(/^\/api\/leaves\/(\d+)\/review$/);
    if (lvRevM && (method === 'PATCH' || method === 'POST')) {
      const id = Number(lvRevM[1]);
      const lr = await dbFirst(db, `SELECT lr.*, e.full_name AS employee_name, e.email AS employee_email, e.supervisor_id, lt.code AS leave_type_code, lt.name AS leave_type_name FROM leave_requests lr JOIN employees e ON e.id = lr.employee_id JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.id = ?`, [id]);
      if (!lr) throw new HttpError(404, 'Leave request not found.');
      const b = await readJson(request);
      const act = String(b.action || '').toLowerCase();
      const now = nowDhakaSql();

      if (act === 'recommend') {
        if (!['admin', 'supervisor'].includes(user.role)) throw new HttpError(403, 'Only Supervisor or Admin can recommend.');
        if (user.role === 'supervisor' && lr.supervisor_id !== user.employee_id) throw new HttpError(403, 'Not in your supervised team.');
        await dbRun(db, `UPDATE leave_requests SET status='recommended', recommended_by=?, recommendation_remarks=?, recommended_at=?, updated_at=? WHERE id=?`, [user.name, String(b.remarks || ''), now, now, id]);
        await logAudit(db, user, 'LEAVE_RECOMMENDED', 'leave_request', id, b.remarks || '', ip);
      } else if (act === 'approve' || act === 'reject') {
        requirePerm(perms, 'can_approve_final', 'Only Super Admin can give final approval (BR-11).');
        const next = act === 'approve' ? 'approved' : 'rejected';
        await dbRun(db, `UPDATE leave_requests SET status=?, reviewed_by=?, review_remarks=?, reviewed_at=?, updated_at=? WHERE id=?`, [next, user.name, String(b.remarks || ''), now, now, id]);
        await recalculateRange(db, { startDate: lr.start_date, endDate: lr.end_date, employeeId: lr.employee_id }, env);
        const appUser = await dbFirst(db, 'SELECT id FROM users WHERE employee_id = ?', [lr.employee_id]);
        if (appUser) await notifyUsers(db, [appUser.id], `Leave ${next}`, `Your ${lr.leave_type_name} (${lr.start_date}) was ${next} by ${user.name}.`, lr.is_half_day ? 'half-day' : 'leaves');
        await queueEmail(db, lr.employee_email, `[HR Portal] Leave ${next}`, `Your ${lr.leave_type_name} (${lr.start_date}) was ${next}.`);
        await logAudit(db, user, `LEAVE_${next.toUpperCase()}`, 'leave_request', id, b.remarks || '', ip);
      } else if (act === 'cancel') {
        if (user.role !== 'admin' && user.employee_id !== lr.employee_id) throw new HttpError(403, 'Cannot cancel another user request.');
        await dbRun(db, `UPDATE leave_requests SET status='cancelled', reviewed_by=?, review_remarks=?, reviewed_at=?, updated_at=? WHERE id=?`, [user.name, String(b.remarks || 'Cancelled'), now, now, id]);
        await recalculateRange(db, { startDate: lr.start_date, endDate: lr.end_date, employeeId: lr.employee_id }, env);
      } else {
        throw new HttpError(400, 'Invalid review action.');
      }
      return jsonRes({ entry: await dbFirst(db, 'SELECT * FROM leave_requests WHERE id = ?', [id]) });
    }

    const docM = pathname.match(/^\/api\/leaves\/(\d+)\/document$/);
    if (docM && method === 'GET') {
      const lr = await dbFirst(db, 'SELECT employee_id, document_name, document_data_b64 FROM leave_requests WHERE id = ?', [Number(docM[1])]);
      if (!lr || !lr.document_data_b64) throw new HttpError(404, 'Document not found.');
      if (user.employee_id !== lr.employee_id && !['admin', 'hr_head', 'supervisor'].includes(user.role)) throw new HttpError(403, 'Unauthorized document access.');
      const m = lr.document_data_b64.match(/^data:([^;]+);base64,(.+)$/);
      const mime = m ? m[1] : 'application/octet-stream';
      const binStr = atob(m ? m[2] : lr.document_data_b64);
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i += 1) bytes[i] = binStr.charCodeAt(i);
      return new Response(bytes, { status: 200, headers: secHeaders({ 'Content-Type': mime, 'Content-Disposition': `inline; filename="${lr.document_name || 'doc'}"` }) });
    }

    if (method === 'GET' && pathname === '/api/half-day/overview') {
      let mSql = `SELECT lr.*, e.employee_code, e.full_name AS employee_name, o.code AS organisation_code, d.name AS department_name FROM leave_requests lr JOIN employees e ON e.id = lr.employee_id JOIN organisations o ON o.id = e.organisation_id JOIN departments d ON d.id = e.department_id WHERE lr.is_half_day = 1 AND lr.status != 'cancelled'`;
      let aSql = `SELECT hd.*, e.employee_code, e.full_name AS employee_name, o.code AS organisation_code, d.name AS department_name FROM half_day_leaves hd JOIN employees e ON e.id = hd.employee_id JOIN organisations o ON o.id = e.organisation_id JOIN departments d ON d.id = e.department_id WHERE 1=1`;
      const p1 = [], p2 = [];
      if (Array.isArray(visibleIds)) {
        if (!visibleIds.length) return jsonRes({ manual_requests: [], auto_deductions: [] });
        const ph = visibleIds.map(() => '?').join(',');
        mSql += ` AND lr.employee_id IN (${ph})`; p1.push(...visibleIds);
        aSql += ` AND hd.employee_id IN (${ph})`; p2.push(...visibleIds);
      }
      const [mReqs, autoDeds] = await Promise.all([dbAll(db, mSql + ' ORDER BY lr.created_at DESC LIMIT 80', p1), dbAll(db, aSql + ' ORDER BY hd.attendance_date DESC LIMIT 80', p2)]);
      const enriched = [];
      for (const r of mReqs) {
        const bal = (await getEmployeeBalances(db, { year: Number(r.start_date.slice(0, 4)), employeeId: r.employee_id }, env)).employees[0]?.balances.find((x) => x.leave_type_code === 'CL');
        const [punches, autoHd] = await Promise.all([
          dbAll(db, 'SELECT punch_hhmmss, device_sn FROM attendance_events WHERE employee_id = ? AND punch_date = ? ORDER BY punch_hhmmss ASC', [r.employee_id, r.start_date]),
          dbFirst(db, 'SELECT * FROM half_day_leaves WHERE employee_id = ? AND attendance_date = ?', [r.employee_id, r.start_date])
        ]);
        enriched.push({ ...r, cl_available: bal?.available ?? 0, cl_allocated: bal?.allocated ?? 0, day_punches: punches, auto_deduction: autoHd });
      }
      return jsonRes({ manual_requests: enriched, auto_deductions: autoDeds });
    }

    if (method === 'GET' && pathname === '/api/balances') {
      return jsonRes(await getEmployeeBalances(db, { year: q.get('year'), organisationId: q.get('organisation_id') ? Number(q.get('organisation_id')) : null, employeeId: q.get('employee_id') ? Number(q.get('employee_id')) : null, allowedEmployeeIds: visibleIds }, env));
    }
    if (method === 'POST' && pathname === '/api/balances/adjust') {
      requirePerm(perms, 'can_manual_leave');
      const b = await readJson(request);
      const r = await dbRun(db, `INSERT INTO leave_balance_adjustments (employee_id, leave_type_id, year, adjustment_days, reason, adjusted_by, created_at) VALUES (?,?,?,?,?,?,?)`, [Number(b.employee_id), Number(b.leave_type_id), Number(b.year || todayDhakaIso().slice(0, 4)), Number(b.adjustment_days), String(b.reason || 'Adjustment'), user.name, nowDhakaSql()]);
      await logAudit(db, user, 'BALANCE_ADJUSTED', 'leave_balance_adjustment', r.meta?.last_row_id, `${b.adjustment_days}d`, ip);
      return jsonRes({ ok: true, id: r.meta?.last_row_id }, 201);
    }
    if (method === 'GET' && pathname === '/api/late-policy') {
      const [orgs, records] = await Promise.all([
        dbAll(db, 'SELECT id, code, name, late_threshold_days, late_deduction_days, late_deduction_leave_code, grace_minutes FROM organisations'),
        dbAll(db, `SELECT ld.*, e.employee_code, e.full_name AS employee_name, o.code AS organisation_code, d.name AS department_name FROM late_deductions ld JOIN employees e ON e.id = ld.employee_id JOIN organisations o ON o.id = e.organisation_id JOIN departments d ON d.id = e.department_id WHERE ld.late_days > 0 ${Array.isArray(visibleIds) ? (visibleIds.length ? `AND ld.employee_id IN (${visibleIds.map(() => '?').join(',')})` : 'AND 1=0') : ''} ORDER BY ld.year_month DESC, ld.late_days DESC LIMIT 100`, Array.isArray(visibleIds) ? visibleIds : [])
      ]);
      return jsonRes({ organisations: orgs, records });
    }
    if (method === 'GET' && pathname === '/api/replacement-credits') {
      const credits = await dbAll(db, `SELECT rc.*, e.employee_code, e.full_name AS employee_name, o.code AS organisation_code, d.name AS department_name FROM replacement_credits rc JOIN employees e ON e.id = rc.employee_id JOIN organisations o ON o.id = e.organisation_id JOIN departments d ON d.id = e.department_id WHERE 1=1 ${Array.isArray(visibleIds) ? (visibleIds.length ? `AND rc.employee_id IN (${visibleIds.map(() => '?').join(',')})` : 'AND 1=0') : ''} ORDER BY rc.worked_date DESC LIMIT 100`, Array.isArray(visibleIds) ? visibleIds : []);
      return jsonRes({ credits });
    }
    if (method === 'POST' && pathname === '/api/replacement-credits') {
      requirePerm(perms, 'can_manual_leave');
      const b = await readJson(request);
      const wd = String(b.worked_date || todayDhakaIso());
      const r = await dbRun(db, `INSERT INTO replacement_credits (employee_id, worked_date, credit_days, used_days, expires_on, status, is_night_stay, notes) VALUES (?,?,?,0,?,'active',?,?)`, [Number(b.employee_id), wd, Number(b.credit_days || 1), b.expires_on || addDaysIso(wd, 90), b.is_night_stay ? 1 : 0, String(b.notes || '')]);
      return jsonRes({ id: r.meta?.last_row_id }, 201);
    }
    if (method === 'GET' && pathname === '/api/station-leaves') {
      const rows = await dbAll(db, `SELECT sl.*, e.employee_code, e.full_name AS employee_name, o.code AS organisation_code, d.name AS department_name FROM station_leaves sl JOIN employees e ON e.id = sl.employee_id JOIN organisations o ON o.id = e.organisation_id JOIN departments d ON d.id = e.department_id WHERE 1=1 ${Array.isArray(visibleIds) ? (visibleIds.length ? `AND sl.employee_id IN (${visibleIds.map(() => '?').join(',')})` : 'AND 1=0') : ''} ORDER BY sl.created_at DESC LIMIT 100`, Array.isArray(visibleIds) ? visibleIds : []);
      return jsonRes({ station_leaves: rows });
    }
    if (method === 'POST' && pathname === '/api/station-leaves') {
      requirePerm(perms, 'can_apply_leave');
      const b = await readJson(request);
      const empId = user.role === 'admin' && b.employee_id ? Number(b.employee_id) : user.employee_id;
      const r = await dbRun(db, `INSERT INTO station_leaves (employee_id, start_date, end_date, destination, purpose, is_night_stay, status, created_at) VALUES (?,?,?,?,?,?,'pending',?)`, [empId, b.start_date, b.end_date || b.start_date, String(b.destination), String(b.purpose), b.is_night_stay ? 1 : 0, nowDhakaSql()]);
      return jsonRes({ station_leave: await dbFirst(db, 'SELECT * FROM station_leaves WHERE id = ?', [r.meta?.last_row_id]) }, 201);
    }
    const stlRevM = pathname.match(/^\/api\/station-leaves\/(\d+)\/review$/);
    if (stlRevM && (method === 'PATCH' || method === 'POST')) {
      requirePerm(perms, 'can_approve_final');
      const id = Number(stlRevM[1]);
      const row = await dbFirst(db, 'SELECT * FROM station_leaves WHERE id = ?', [id]);
      if (!row) throw new HttpError(404, 'Not found.');
      const b = await readJson(request);
      const next = String(b.action).toLowerCase() === 'approve' ? 'approved' : 'rejected';
      await dbRun(db, 'UPDATE station_leaves SET status=?, reviewed_by=?, review_remarks=?, reviewed_at=? WHERE id=?', [next, user.name, String(b.remarks || ''), nowDhakaSql(), id]);
      if (next === 'approved') await recalculateRange(db, { startDate: row.start_date, endDate: row.end_date, employeeId: row.employee_id }, env);
      return jsonRes({ station_leave: await dbFirst(db, 'SELECT * FROM station_leaves WHERE id = ?', [id]) });
    }

    // ==================== HOLIDAYS, SCHEDULES, NOTICES, NOTIFICATIONS ====================
    if (method === 'GET' && pathname === '/api/holidays') {
      const [holidays, special_schedules] = await Promise.all([dbAll(db, 'SELECT * FROM holidays ORDER BY holiday_date ASC'), dbAll(db, 'SELECT * FROM special_schedules ORDER BY start_date DESC')]);
      return jsonRes({ holidays, special_schedules });
    }
    if (method === 'POST' && pathname === '/api/holidays') {
      requirePerm(perms, 'can_manage_holidays');
      const b = await readJson(request);
      const r = await dbRun(db, `INSERT INTO holidays (organisation_id, holiday_date, name, holiday_type, is_fixed, year) VALUES (?,?,?,?,?,?)`, [b.organisation_id || null, b.holiday_date, b.name, b.holiday_type || 'general', b.is_fixed === false ? 0 : 1, Number(String(b.holiday_date).slice(0, 4))]);
      return jsonRes({ id: r.meta?.last_row_id }, 201);
    }
    const holDelM = pathname.match(/^\/api\/holidays\/(\d+)$/);
    if (holDelM && method === 'DELETE') { requirePerm(perms, 'can_manage_holidays'); await dbRun(db, 'DELETE FROM holidays WHERE id = ?', [Number(holDelM[1])]); return jsonRes({ deleted: true }); }
    if (method === 'POST' && pathname === '/api/special-schedules') {
      requirePerm(perms, 'can_manage_holidays');
      const b = await readJson(request);
      const r = await dbRun(db, `INSERT INTO special_schedules (organisation_id, name, start_date, end_date, start_time, end_time, grace_minutes, half_day_after, is_active) VALUES (?,?,?,?,?,?,?,?,1)`, [b.organisation_id || null, b.name, b.start_date, b.end_date, b.start_time, b.end_time, Number(b.grace_minutes ?? 15), b.half_day_after || '12:15']);
      return jsonRes({ id: r.meta?.last_row_id }, 201);
    }
    const scDelM = pathname.match(/^\/api\/special-schedules\/(\d+)$/);
    if (scDelM && method === 'DELETE') { requirePerm(perms, 'can_manage_holidays'); await dbRun(db, 'DELETE FROM special_schedules WHERE id = ?', [Number(scDelM[1])]); return jsonRes({ deleted: true }); }

    if (method === 'POST' && pathname === '/api/notices') {
      requirePerm(perms, 'can_post_notice');
      const b = await readJson(request);
      const r = await dbRun(db, `INSERT INTO notices (title, body, priority, posted_by, created_at) VALUES (?,?,?,?,?)`, [String(b.title), String(b.body), b.priority || 'normal', user.name, nowDhakaSql()]);
      return jsonRes({ id: r.meta?.last_row_id }, 201);
    }
    const notDelM = pathname.match(/^\/api\/notices\/(\d+)$/);
    if (notDelM && method === 'DELETE') { requirePerm(perms, 'can_post_notice'); await dbRun(db, 'DELETE FROM notices WHERE id = ?', [Number(notDelM[1])]); return jsonRes({ deleted: true }); }

    if (method === 'GET' && pathname === '/api/notifications') {
      return jsonRes({ notifications: await dbAll(db, 'SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 30', [user.id]) });
    }
    if (method === 'POST' && pathname === '/api/notifications/read-all') {
      await dbRun(db, 'UPDATE notifications SET is_read = 1 WHERE user_id = ?', [user.id]);
      return jsonRes({ ok: true });
    }
    if (method === 'DELETE' && pathname === '/api/notifications') {
      await dbRun(db, 'DELETE FROM notifications WHERE user_id = ?', [user.id]);
      return jsonRes({ cleared: true });
    }

    // ==================== REPORTS ====================
    if (method === 'GET' && pathname === '/api/reports/catalogue') {
      requirePerm(perms, 'can_view_reports');
      return jsonRes({ reports: REPORT_CATALOGUE });
    }
    const repM = pathname.match(/^\/api\/reports\/([a-z_]+)$/);
    if (repM && method === 'GET') {
      requirePerm(perms, 'can_view_reports');
      const repId = repM[1];
      const fmt = String(q.get('format') || 'json').toLowerCase();
      const rep = await generateReport(db, repId, {
        start_date: q.get('start_date'), end_date: q.get('end_date'),
        organisation_id: q.get('organisation_id') ? Number(q.get('organisation_id')) : null,
        department_id: q.get('department_id') ? Number(q.get('department_id')) : null,
        employee_id: q.get('employee_id') ? Number(q.get('employee_id')) : null,
        allowedEmployeeIds: visibleIds
      });
      if (fmt === 'csv') return textRes(formatAsCsv(rep), 200, 'text/csv; charset=utf-8', { 'Content-Disposition': `attachment; filename="${repId}.csv"` });
      if (fmt === 'excel' || fmt === 'xls') return textRes(formatAsExcelXml(rep), 200, 'application/vnd.ms-excel; charset=utf-8', { 'Content-Disposition': `attachment; filename="${repId}.xls"` });
      if (fmt === 'pdf' || fmt === 'print') return textRes(formatAsPrintablePdfHtml(rep), 200, 'text/html; charset=utf-8');
      return jsonRes(rep);
    }

    // ==================== ADMIN: USERS, SETTINGS, BACKUPS, ANNUAL RESET, AUDIT ====================
    if (method === 'GET' && pathname === '/api/users') {
      requirePerm(perms, 'can_manage_users');
      const rows = (await dbAll(db, `SELECT u.id, u.name, u.email, u.role, u.organisation_id, u.employee_id, u.totp_enabled, u.is_active, u.last_login_at, o.name AS organisation_name, e.employee_code FROM users u JOIN organisations o ON o.id = u.organisation_id LEFT JOIN employees e ON e.id = u.employee_id ${user.role !== 'admin' ? 'WHERE u.organisation_id = ?' : ''} ORDER BY u.id ASC`, user.role !== 'admin' ? [user.organisation_id] : [])).map((r) => ({ ...r, role_label: ROLE_LABELS[r.role] || r.role }));
      return jsonRes({ users: rows, assignable_roles: ROLES.filter((r) => canAssignRole(user.role, r)).map((r) => ({ value: r, label: ROLE_LABELS[r] })) });
    }
    if (method === 'POST' && pathname === '/api/users') {
      requirePerm(perms, 'can_manage_users');
      const b = await readJson(request);
      if (!canAssignRole(user.role, b.role)) throw new HttpError(403, `Cannot assign role "${b.role}".`);
      const r = await dbRun(db, `INSERT INTO users (name, email, password_hash, role, organisation_id, employee_id, is_active) VALUES (?,?,?,?,?,?,1)`, [String(b.name).trim(), String(b.email).trim().toLowerCase(), await hashPassword(b.password), b.role, user.role === 'admin' ? Number(b.organisation_id || user.organisation_id) : user.organisation_id, b.employee_id ? Number(b.employee_id) : null]);
      await logAudit(db, user, 'USER_CREATED', 'user', r.meta?.last_row_id, `${b.email} (${b.role})`, ip);
      return jsonRes({ id: r.meta?.last_row_id }, 201);
    }
    const usrM = pathname.match(/^\/api\/users\/(\d+)$/);
    if (usrM && method === 'PUT') {
      requirePerm(perms, 'can_manage_users');
      const id = Number(usrM[1]);
      const t = await dbFirst(db, 'SELECT * FROM users WHERE id = ?', [id]);
      if (!t) throw new HttpError(404, 'User not found.');
      if (t.role === 'admin' && user.role !== 'admin') throw new HttpError(403, 'Cannot edit Admin.');
      const b = await readJson(request);
      const nextActive = b.is_active !== undefined ? (b.is_active ? 1 : 0) : t.is_active;
      await dbRun(db, 'UPDATE users SET is_active = ? WHERE id = ?', [nextActive, id]);
      if (!nextActive) await dbRun(db, 'DELETE FROM sessions WHERE user_id = ?', [id]);
      return jsonRes({ ok: true });
    }

    if (method === 'GET' && pathname === '/api/settings') { requirePerm(perms, 'can_manage_settings'); return jsonRes(await getSettings(db, env)); }
    if (method === 'PUT' && pathname === '/api/settings') {
      requirePerm(perms, 'can_manage_settings');
      const b = await readJson(request);
      for (const [k, v] of Object.entries(b)) {
        if (['HR_DATA_FROM', 'HR_HALF_DAY_AFTER', 'portal_title', 'daily_email_time', 'backup_retention_days', 'smtp_sender'].includes(k)) {
          await dbRun(db, `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`, [k, String(v)]);
        }
      }
      return jsonRes(await getSettings(db, env));
    }

    if (method === 'GET' && pathname === '/api/backups') {
      requirePerm(perms, 'can_manage_backups');
      return jsonRes({ backups: await dbAll(db, 'SELECT id, filename, size_bytes, checksum_sha256, status, verified_at, created_by, created_at FROM backups ORDER BY id DESC LIMIT 40'), portal_restore_enabled: env.HR_ALLOW_PORTAL_RESTORE === 'true' });
    }
    if (method === 'POST' && pathname === '/api/backups') {
      requirePerm(perms, 'can_manage_backups');
      const [orgs, emps, leaves, events] = await Promise.all([dbAll(db, 'SELECT * FROM organisations'), dbAll(db, 'SELECT * FROM employees'), dbAll(db, 'SELECT * FROM leave_requests'), dbAll(db, 'SELECT COUNT(*) c FROM attendance_events')]);
      const snapshot = JSON.stringify({ format: 'HRMS-D1-SNAPSHOT-V2', timestamp: nowDhakaSql(), counts: { orgs: orgs.length, emps: emps.length, leaves: leaves.length, events: events[0]?.c || 0 }, organisations: orgs, employees: emps });
      const encPayload = await encryptText(snapshot, secretKey);
      const checksum = await sha256Hex(encPayload);
      const fname = `hrms-d1-backup-${nowDhakaSql().replace(/[: ]/g, '-')}.enc`;
      const r = await dbRun(db, `INSERT INTO backups (filename, size_bytes, checksum_sha256, status, created_by, payload_enc, created_at) VALUES (?,?,?,'success',?,?,?)`, [fname, encPayload.length, checksum, user.name, encPayload, nowDhakaSql()]);
      await logAudit(db, user, 'BACKUP_CREATED', 'backup', r.meta?.last_row_id, fname, ip);
      return jsonRes({ backup: await dbFirst(db, 'SELECT id, filename, size_bytes, checksum_sha256, status, verified_at, created_by, created_at FROM backups WHERE id = ?', [r.meta?.last_row_id]) }, 201);
    }
    const bakVerM = pathname.match(/^\/api\/backups\/(\d+)\/verify$/);
    if (bakVerM && method === 'POST') {
      requirePerm(perms, 'can_manage_backups');
      const row = await dbFirst(db, 'SELECT * FROM backups WHERE id = ?', [Number(bakVerM[1])]);
      if (!row || !row.payload_enc) throw new HttpError(404, 'Backup payload not found.');
      if ((await sha256Hex(row.payload_enc)) !== row.checksum_sha256) throw new HttpError(500, 'Checksum mismatch.');
      const plain = await decryptText(row.payload_enc, secretKey);
      const parsed = JSON.parse(plain);
      if (parsed.format !== 'HRMS-D1-SNAPSHOT-V2') throw new HttpError(500, 'Invalid backup structure.');
      const now = nowDhakaSql();
      await dbRun(db, "UPDATE backups SET status = 'verified', verified_at = ? WHERE id = ?", [now, row.id]);
      await logAudit(db, user, 'BACKUP_VERIFIED', 'backup', row.id, `Verified ${row.filename}`, ip);
      return jsonRes({ verified: true, verified_at: now, decrypted_bytes: plain.length });
    }

    if (method === 'GET' && pathname === '/api/annual-reset/preview') {
      requirePerm(perms, 'can_annual_reset');
      const srcY = Number(q.get('from_year')) || Number(todayDhakaIso().slice(0, 4));
      const dstY = Number(q.get('to_year')) || srcY + 1;
      const orgId = q.get('organisation_id') ? Number(q.get('organisation_id')) : null;
      const [balRes, orgs, closing] = await Promise.all([getEmployeeBalances(db, { year: srcY, organisationId: orgId }, env), dbAll(db, 'SELECT * FROM organisations'), dbFirst(db, 'SELECT * FROM leave_year_closings WHERE year = ? LIMIT 1', [srcY])]);
      const orgMap = new Map(orgs.map((o) => [o.id, o]));
      const rows = balRes.employees.filter((e) => e.status === 'active').map((emp) => {
        const org = orgMap.get(emp.organisation_id);
        const cl = Math.max(0, Number(emp.balances.find((b) => b.leave_type_code === 'CL')?.available || 0));
        const sl = Math.max(0, Number(emp.balances.find((b) => b.leave_type_code === 'SL')?.available || 0));
        const clCf = Number(Math.min(cl, Number(org?.cl_carry_forward_max || 0)).toFixed(2));
        const slCf = Number(Math.min(sl, Number(org?.sl_carry_forward_max || 0)).toFixed(2));
        return { employee_id: emp.id, employee_code: emp.employee_code, full_name: emp.full_name, organisation_name: emp.organisation_name, department_name: emp.department_name, cl_unused: cl, cl_carry_forward: clCf, cl_new_entitlement: Number(org?.cl_quota || 10) + clCf, sl_unused: sl, sl_carry_forward: slCf, sl_new_entitlement: Number(org?.sl_quota || 14) + slCf };
      });
      return jsonRes({ from_year: srcY, to_year: dstY, already_closed: Boolean(closing), closed_info: closing, employee_count: rows.length, rows });
    }
    if (method === 'POST' && pathname === '/api/annual-reset/run') {
      requirePerm(perms, 'can_annual_reset');
      const b = await readJson(request);
      const srcY = Number(b.from_year) || Number(todayDhakaIso().slice(0, 4));
      const dstY = Number(b.to_year) || srcY + 1;
      if (await dbFirst(db, 'SELECT id FROM leave_year_closings WHERE year = ?', [srcY])) throw new HttpError(409, `Year ${srcY} already closed.`);
      const [balRes, orgs, ltCL] = await Promise.all([getEmployeeBalances(db, { year: srcY }, env), dbAll(db, 'SELECT * FROM organisations'), dbFirst(db, "SELECT id FROM leave_types WHERE code = 'CL'")]);
      const orgMap = new Map(orgs.map((o) => [o.id, o]));
      const now = nowDhakaSql();
      let carried = 0;
      for (const emp of balRes.employees.filter((e) => e.status === 'active')) {
        const org = orgMap.get(emp.organisation_id);
        const cl = Math.max(0, Number(emp.balances.find((x) => x.leave_type_code === 'CL')?.available || 0));
        const cf = Number(Math.min(cl, Number(org?.cl_carry_forward_max || 0)).toFixed(2));
        if (ltCL && cf > 0) {
          await dbRun(db, `INSERT INTO leave_balance_adjustments (employee_id, leave_type_id, year, adjustment_days, reason, adjusted_by, created_at) VALUES (?,?,?,?,?,?,?)`, [emp.id, ltCL.id, dstY, cf, `Annual reset carry-forward from ${srcY}`, user.name, now]);
          carried += 1;
        }
      }
      const summary = { from_year: srcY, to_year: dstY, carried };
      await dbRun(db, `INSERT INTO leave_year_closings (year, organisation_id, closed_at, closed_by, summary_json) VALUES (?, NULL, ?, ?, ?)`, [srcY, now, user.name, JSON.stringify(summary)]);
      await logAudit(db, user, 'ANNUAL_LEAVE_RESET', 'leave_year', srcY, JSON.stringify(summary), ip);
      return jsonRes({ ok: true, summary });
    }

    if (method === 'GET' && pathname === '/api/audit-logs') {
      requirePerm(perms, 'can_view_audit');
      const [audit_logs, email_logs] = await Promise.all([dbAll(db, 'SELECT * FROM audit_logs ORDER BY id DESC LIMIT 150'), dbAll(db, 'SELECT * FROM email_logs ORDER BY id DESC LIMIT 50')]);
      return jsonRes({ audit_logs, email_logs });
    }

    return jsonRes({ error: `API endpoint not found: ${method} ${pathname}` }, 404);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    const msg = err?.message || 'Internal server error';
    return jsonRes({ error: msg, ...(err?.code ? { code: err.code } : {}) }, status);
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/iclock/')) return handleIclock(request, url, env);
    if (url.pathname.startsWith('/api/')) return handleApi(request, url, env);
    if (env.ASSETS) {
      const assetRes = await env.ASSETS.fetch(request);
      const headers = new Headers(assetRes.headers);
      for (const [k, v] of Object.entries(secHeaders())) headers.set(k, v);
      return new Response(assetRes.body, { status: assetRes.status, statusText: assetRes.statusText, headers });
    }
    return textRes('WorkPulse HR Portal (HRMS v2.0) — Static assets not attached.', 404);
  }
};
