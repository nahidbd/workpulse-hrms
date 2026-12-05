const crypto = require('node:crypto');
const { hashPasswordSync } = require('../db');
const { nowDhakaSql } = require('../utils/time');

class HttpError extends Error {
  constructor(status, message, code = null, details = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const ROLES = [
  'admin',
  'hr_head',
  'hr_employee',
  'supervisor',
  'employee',
  'receptionist',
  'leave_notifier',
  'viewer'
];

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

// In-memory rate limiters (AUTH-03: 10/min per email+IP, 120/min per IP; ATT ADMS: 1200/min per SN)
const loginEmailIpHits = new Map();
const loginIpHits = new Map();
const deviceSnHits = new Map();

function checkRateLimit(map, key, maxPerMinute) {
  const now = Date.now();
  const windowMs = 60 * 1000;
  const list = (map.get(key) || []).filter((ts) => now - ts < windowMs);
  if (list.length >= maxPerMinute) {
    map.set(key, list);
    return false;
  }
  list.push(now);
  map.set(key, list);
  return true;
}

function checkLoginRateLimit(email, ip) {
  const okIp = checkRateLimit(loginIpHits, `ip:${ip}`, 120);
  if (!okIp) {
    throw new HttpError(429, 'Too many sign-in attempts from this IP (max 120/min). Please wait a minute.', 'RATE_LIMITED');
  }
  const okEmail = checkRateLimit(loginEmailIpHits, `${String(email || '').toLowerCase()}|${ip}`, 10);
  if (!okEmail) {
    throw new HttpError(429, 'Too many sign-in attempts for this account (max 10/min). Please wait a minute.', 'RATE_LIMITED');
  }
}

function checkDeviceRateLimit(sn) {
  return checkRateLimit(deviceSnHits, `sn:${sn || 'unknown'}`, 1200);
}

function resetRateLimitsForTests() {
  loginEmailIpHits.clear();
  loginIpHits.clear();
  deviceSnHits.clear();
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.startsWith('scrypt:')) return false;
  const [, salt, hex] = storedHash.split(':');
  const derived = crypto.scryptSync(String(password || ''), salt, 64);
  const expected = Buffer.from(hex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

// Symmetric encryption using HR_BACKUP_KEY (never exposed in UI per SEC-05)
function getAppKey() {
  const secret = process.env.HR_BACKUP_KEY || 'hrms-local-dev-key-change-in-env-32b';
  return crypto.createHash('sha256').update(secret).digest();
}

function encryptText(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getAppKey(), iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

function decryptText(payload) {
  if (!payload || !payload.includes(':')) return null;
  const [ivHex, tagHex, encHex] = payload.split(':');
  const decipher = crypto.createDecipheriv('aes-256-gcm', getAppKey(), Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const dec = Buffer.concat([decipher.update(Buffer.from(encHex, 'hex')), decipher.final()]);
  return dec.toString('utf8');
}

// RFC 6238 TOTP (AUTH-02)
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function generateBase32Secret(byteLen = 20) {
  const bytes = crypto.randomBytes(byteLen);
  let bits = 0;
  let value = 0;
  let output = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32ToBuffer(str) {
  const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function generateTotpCode(secretBase32, counterOffset = 0, nowMs = Date.now()) {
  const counter = Math.floor(nowMs / 1000 / 30) + counterOffset;
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const key = base32ToBuffer(secretBase32);
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1000000).padStart(6, '0');
}

function verifyTotpCode(secretBase32, token) {
  const clean = String(token || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  for (const offset of [-1, 0, 1]) {
    if (generateTotpCode(secretBase32, offset) === clean) return true;
  }
  return false;
}

// Session & Cookie Helpers
function parseCookies(req) {
  const header = req.headers?.cookie || '';
  const map = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = decodeURIComponent(part.slice(idx + 1).trim());
    map[k] = v;
  }
  return map;
}

function createSession(db, user, ip = '127.0.0.1', ua = '') {
  const token = crypto.randomBytes(32).toString('hex');
  const csrfToken = crypto.randomBytes(24).toString('hex');
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  db.prepare(`
    INSERT INTO sessions (token, user_id, csrf_token, ip_address, user_agent, expires_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(token, user.id, csrfToken, String(ip || ''), String(ua || '').slice(0, 200), expiresAt);

  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowDhakaSql(), user.id);
  return { token, csrfToken, expiresAt };
}

function getSessionFromRequest(db, req) {
  const cookies = parseCookies(req);
  const authHeader = req.headers?.authorization || '';
  const token =
    cookies.hrms_session ||
    (authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null);

  if (!token) return null;

  const row = db
    .prepare(`
      SELECT s.token, s.csrf_token, s.expires_at,
             u.id, u.name, u.email, u.role, u.organisation_id, u.employee_id,
             u.totp_enabled, u.is_active,
             o.name AS organisation_name, o.code AS organisation_code,
             e.employee_code, e.department_id
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      JOIN organisations o ON o.id = u.organisation_id
      LEFT JOIN employees e ON e.id = u.employee_id
      WHERE s.token = ?
    `)
    .get(token);

  if (!row) return null;

  // AUTH-06: Inactive users shall be signed out and blocked
  if (!row.is_active) {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id);
    return null;
  }

  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }

  return {
    token: row.token,
    csrf_token: row.csrf_token,
    user: {
      id: row.id,
      name: row.name,
      email: row.email,
      role: row.role,
      role_label: ROLE_LABELS[row.role] || row.role,
      organisation_id: row.organisation_id,
      organisation_name: row.organisation_name,
      organisation_code: row.organisation_code,
      employee_id: row.employee_id,
      employee_code: row.employee_code,
      department_id: row.department_id,
      totp_enabled: Boolean(row.totp_enabled),
      is_active: Boolean(row.is_active)
    }
  };
}

function destroySession(db, token) {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

// RBAC Permission Matrix (Appendix B & ADM-01)
function canAssignRole(actorRole, targetRole) {
  if (!ROLES.includes(targetRole)) return false;
  if (actorRole === 'admin') return true;
  if (actorRole === 'hr_head') return targetRole !== 'admin';
  if (actorRole === 'hr_employee') return ['employee', 'supervisor', 'viewer'].includes(targetRole);
  return false;
}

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

// Returns null if unrestricted (admin), or an array of visible employee IDs
function getVisibleEmployeeIds(db, user) {
  if (!user) return [];
  if (user.role === 'admin') return null;

  if (user.role === 'hr_head' || user.role === 'hr_employee') {
    const rows = db.prepare('SELECT id FROM employees WHERE organisation_id = ?').all(user.organisation_id);
    return rows.map((r) => r.id);
  }

  if (user.role === 'supervisor') {
    if (!user.employee_id) return [];
    // Team across EITHER organisation + self (EMP-02)
    const rows = db
      .prepare('SELECT id FROM employees WHERE supervisor_id = ? OR id = ?')
      .all(user.employee_id, user.employee_id);
    return rows.map((r) => r.id);
  }

  if (user.role === 'employee') {
    return user.employee_id ? [user.employee_id] : [];
  }

  if (user.role === 'receptionist') {
    const rows = db.prepare('SELECT id FROM employees WHERE status = \'active\'').all();
    return rows.map((r) => r.id);
  }

  return user.employee_id ? [user.employee_id] : [];
}

function logAudit(db, actor, action, entityType, entityId = '', details = '', ip = '127.0.0.1') {
  db.prepare(`
    INSERT INTO audit_logs (actor_user_id, actor_name, actor_role, action, entity_type, entity_id, details, ip_address, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    actor?.id || null,
    actor?.name || 'System',
    actor?.role || 'system',
    action,
    entityType,
    String(entityId ?? ''),
    String(details ?? ''),
    String(ip || '127.0.0.1'),
    nowDhakaSql()
  );
}

function notifyUsers(db, userIds, title, message, linkView = 'dashboard') {
  const uniqueIds = [...new Set((userIds || []).filter(Boolean))];
  if (!uniqueIds.length) return;
  const stmt = db.prepare(`
    INSERT INTO notifications (user_id, title, message, link_view, is_read, created_at)
    VALUES (?, ?, ?, ?, 0, ?)
  `);
  const now = nowDhakaSql();
  for (const uid of uniqueIds) {
    stmt.run(uid, title, message, linkView, now);
  }
}

function queueEmail(db, toEmail, subject, body) {
  if (!toEmail) return;
  db.prepare(`
    INSERT INTO email_logs (to_email, subject, body, status, created_at)
    VALUES (?, ?, ?, 'logged', ?)
  `).run(toEmail, subject, body, nowDhakaSql());
}

function getSuperAdminUsers(db) {
  return db.prepare("SELECT id, name, email FROM users WHERE role = 'admin' AND is_active = 1").all();
}

function getLeaveNotifierUsers(db) {
  return db.prepare("SELECT id, name, email FROM users WHERE role IN ('admin', 'leave_notifier') AND is_active = 1").all();
}

module.exports = {
  HttpError,
  ROLES,
  ROLE_LABELS,
  hashPasswordSync,
  verifyPassword,
  encryptText,
  decryptText,
  generateBase32Secret,
  generateTotpCode,
  verifyTotpCode,
  checkLoginRateLimit,
  checkDeviceRateLimit,
  resetRateLimitsForTests,
  parseCookies,
  createSession,
  getSessionFromRequest,
  destroySession,
  canAssignRole,
  getPermissions,
  getVisibleEmployeeIds,
  logAudit,
  notifyUsers,
  queueEmail,
  getSuperAdminUsers,
  getLeaveNotifierUsers
};
