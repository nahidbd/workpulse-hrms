window.LMS = window.LMS || {};

(function (LMS) {
  let csrfToken = '';

  LMS.setCsrfToken = (t) => { csrfToken = t || ''; };
  LMS.getCsrfToken = () => csrfToken;

  async function request(method, path, body = null) {
    const opts = {
      method,
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    };
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && csrfToken) {
      opts.headers['X-CSRF-Token'] = csrfToken;
    }
    if (body !== null) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }

    const res = await fetch(path, opts);
    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      if (res.status === 419 && data.code === 'CSRF_EXPIRED') {
        // AUTH-04: Refresh session token without wiping user form fields
        const me = await fetch('/api/auth/me', { credentials: 'same-origin' }).then((r) => r.json()).catch(() => null);
        if (me?.csrf_token) csrfToken = me.csrf_token;
      }
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.code = data.code || null;
      throw err;
    }
    return data;
  }

  function qs(params) {
    const sp = new URLSearchParams();
    Object.entries(params || {}).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
    });
    const str = sp.toString();
    return str ? `?${str}` : '';
  }

  LMS.api = {
    // Auth & 2FA
    demoAccounts: () => request('GET', '/api/auth/demo-accounts'),
    login: (data) => request('POST', '/api/auth/login', data),
    logout: () => request('POST', '/api/auth/logout', {}),
    me: () => request('GET', '/api/auth/me'),
    setup2fa: () => request('POST', '/api/auth/2fa/setup', {}),
    enable2fa: (code) => request('POST', '/api/auth/2fa/enable', { code }),
    disable2fa: () => request('POST', '/api/auth/2fa/disable', {}),

    // Dashboard
    getDashboard: (p) => request('GET', `/api/dashboard${qs(p)}`),

    // Orgs, Depts, Employees
    getOrganisations: () => request('GET', '/api/organisations'),
    updateOrganisation: (id, d) => request('PUT', `/api/organisations/${id}`, d),
    getDepartments: (p) => request('GET', `/api/departments${qs(p)}`),
    createDepartment: (d) => request('POST', '/api/departments', d),
    updateDepartment: (id, d) => request('PUT', `/api/departments/${id}`, d),
    deleteDepartment: (id, p) => request('DELETE', `/api/departments/${id}${qs(p)}`),
    getEmployees: (p) => request('GET', `/api/employees${qs(p)}`),
    getEmployeeDetail: (id, p) => request('GET', `/api/employees/${id}${qs(p)}`),
    createEmployee: (d) => request('POST', '/api/employees', d),
    updateEmployee: (id, d) => request('PUT', `/api/employees/${id}`, d),
    deleteEmployee: (id) => request('DELETE', `/api/employees/${id}`),

    // Biometric Devices & Attendance
    getDevices: () => request('GET', '/api/devices'),
    createDevice: (d) => request('POST', '/api/devices', d),
    approveDevice: (id) => request('POST', `/api/devices/${id}/approve`, {}),
    queueResend: (id, d) => request('POST', `/api/devices/${id}/resend`, d),
    udpPull: (d) => request('POST', '/api/devices/pull', d),
    importAttendance: (d) => request('POST', '/api/attendance/import', d),
    linkUnmatched: (d) => request('POST', '/api/attendance/unmatched/link', d),
    getLiveBoard: (p) => request('GET', `/api/attendance/live-board${qs(p)}`),
    getDailyAttendance: (p) => request('GET', `/api/attendance/daily${qs(p)}`),
    recalculateAttendance: (d) => request('POST', '/api/attendance/recalculate', d),

    // Corrections
    getCorrections: (p) => request('GET', `/api/corrections${qs(p)}`),
    createCorrection: (d) => request('POST', '/api/corrections', d),
    reviewCorrection: (id, d) => request('PATCH', `/api/corrections/${id}/review`, d),

    // Leaves, Half-Day, Balances, Late Policy, Replacement, Station Leave
    getLeaveTypes: () => request('GET', '/api/leave-types'),
    createLeaveType: (d) => request('POST', '/api/leave-types', d),
    updateLeaveType: (id, d) => request('PUT', `/api/leave-types/${id}`, d),
    calculateDays: (d) => request('POST', '/api/leaves/calculate-days', d),
    getLeaves: (p) => request('GET', `/api/leaves${qs(p)}`),
    applyLeave: (d) => request('POST', '/api/leaves/apply', d),
    applyHalfDay: (d) => request('POST', '/api/leaves/half-day', d),
    manualLeave: (d) => request('POST', '/api/leaves/manual', d),
    reviewLeave: (id, d) => request('PATCH', `/api/leaves/${id}/review`, d),
    getHalfDayOverview: () => request('GET', '/api/half-day/overview'),
    getBalances: (p) => request('GET', `/api/balances${qs(p)}`),
    adjustBalance: (d) => request('POST', '/api/balances/adjust', d),
    getLatePolicy: () => request('GET', '/api/late-policy'),
    getReplacementCredits: () => request('GET', '/api/replacement-credits'),
    createReplacementCredit: (d) => request('POST', '/api/replacement-credits', d),
    getStationLeaves: () => request('GET', '/api/station-leaves'),
    createStationLeave: (d) => request('POST', '/api/station-leaves', d),
    reviewStationLeave: (id, d) => request('PATCH', `/api/station-leaves/${id}/review`, d),

    // Holidays, Special Schedules, Notices, Notifications
    getHolidays: (p) => request('GET', `/api/holidays${qs(p)}`),
    createHoliday: (d) => request('POST', '/api/holidays', d),
    deleteHoliday: (id) => request('DELETE', `/api/holidays/${id}`),
    createSpecialSchedule: (d) => request('POST', '/api/special-schedules', d),
    deleteSpecialSchedule: (id) => request('DELETE', `/api/special-schedules/${id}`),
    getNotices: () => request('GET', '/api/notices'),
    createNotice: (d) => request('POST', '/api/notices', d),
    deleteNotice: (id) => request('DELETE', `/api/notices/${id}`),
    getNotifications: () => request('GET', '/api/notifications'),
    markNotificationsRead: () => request('POST', '/api/notifications/read-all', {}),
    clearNotifications: () => request('DELETE', '/api/notifications'),

    // Reports
    getReportCatalogue: () => request('GET', '/api/reports/catalogue'),
    getReport: (id, p) => request('GET', `/api/reports/${id}${qs(p)}`),

    // Admin
    getUsers: () => request('GET', '/api/users'),
    createUser: (d) => request('POST', '/api/users', d),
    updateUser: (id, d) => request('PUT', `/api/users/${id}`, d),
    getSettings: () => request('GET', '/api/settings'),
    updateSettings: (d) => request('PUT', '/api/settings', d),
    getBackups: () => request('GET', '/api/backups'),
    createBackup: () => request('POST', '/api/backups', {}),
    verifyBackup: (id) => request('POST', `/api/backups/${id}/verify`, {}),
    previewAnnualReset: (p) => request('GET', `/api/annual-reset/preview${qs(p)}`),
    runAnnualReset: (d) => request('POST', '/api/annual-reset/run', d),
    getAuditLogs: () => request('GET', '/api/audit-logs')
  };

  LMS.esc = (s) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  LMS.initials = (name) =>
    String(name || '?')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((s) => s[0]?.toUpperCase() || '')
      .join('');

  // SRS 7.4: Plain English dates "Tue, 01 Dec 2026" & 12-hour times
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  LMS.todayIso = () => {
    const d = new Date(Date.now() + 6 * 3600 * 1000);
    return d.toISOString().slice(0, 10);
  };

  LMS.fmtDate = (iso) => {
    if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return LMS.esc(iso || '—');
    const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return `${DAYS[dt.getUTCDay()]}, ${String(d).padStart(2, '0')} ${MONTHS[m - 1]} ${y}`;
  };

  LMS.fmtTime = (hhmmss) => {
    if (!hhmmss) return '—';
    const raw = String(hhmmss).trim();
    const part = raw.includes(' ') ? raw.split(' ')[1] : raw;
    const [h, m] = part.split(':').map(Number);
    if (Number.isNaN(h) || Number.isNaN(m)) return LMS.esc(raw);
    const ap = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${h12}:${String(m).padStart(2, '0')} ${ap}`;
  };

  LMS.badgeStatus = (st) => {
    const label = String(st || '').replace(/_/g, ' ');
    return `<span class="badge badge-${LMS.esc(st)}">${LMS.esc(label.charAt(0).toUpperCase() + label.slice(1))}</span>`;
  };

  LMS.badgeCode = (code) => {
    const safeCls = String(code || '').replace('/', '');
    return `<span class="code-pill code-${LMS.esc(safeCls)}">${LMS.esc(code || '—')}</span>`;
  };

  LMS.badgeLeaveType = (name, code, color) =>
    `<span class="badge" style="background:${LMS.esc(color || '#2563eb')}18;color:${LMS.esc(color || '#2563eb')};">
      <span class="badge-dot" style="background:${LMS.esc(color || '#2563eb')}"></span>
      ${LMS.esc(code ? `${name} (${code})` : name)}
    </span>`;
})(window.LMS);
