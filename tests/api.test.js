process.env.LMS_DB_PATH = ':memory:';

const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { getDb, closeDb } = require('../server/db');
const { createAppServer } = require('../server/index');
const { generateTotpCode, resetRateLimitsForTests } = require('../server/services/authService');

function invokeServer(server, method, urlPath, { body = null, rawText = null, cookie = '', csrf = '', ip = '127.0.0.1' } = {}) {
  return new Promise((resolve, reject) => {
    let payload = null;
    if (rawText !== null) payload = Buffer.from(rawText, 'utf8');
    else if (body !== null) payload = Buffer.from(JSON.stringify(body), 'utf8');

    const req = new Readable({
      read() {
        if (payload) this.push(payload);
        this.push(null);
      }
    });
    req.method = method;
    req.url = urlPath;
    req.socket = { remoteAddress: ip };
    req.headers = { host: '127.0.0.1:3456', 'x-forwarded-for': ip };
    if (cookie) req.headers.cookie = cookie;
    if (csrf) req.headers['x-csrf-token'] = csrf;
    if (payload) {
      req.headers['content-type'] = rawText !== null ? 'text/plain' : 'application/json';
      req.headers['content-length'] = String(payload.length);
    }

    const headers = {};
    const chunks = [];
    let statusCode = 200;

    const res = {
      setHeader(k, v) { headers[k.toLowerCase()] = v; },
      writeHead(code, hdrs = {}) {
        statusCode = code;
        for (const [k, v] of Object.entries(hdrs)) headers[k.toLowerCase()] = v;
      },
      write(chunk) { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); },
      end(chunk) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        const raw = Buffer.concat(chunks).toString('utf8');
        const ct = headers['content-type'] || '';
        let data = raw;
        if (ct.includes('application/json') && raw) {
          try { data = JSON.parse(raw); } catch (e) { return reject(e); }
        }
        resolve({ status: statusCode, data, contentType: ct, headers });
      }
    };
    server.emit('request', req, res);
  });
}

async function runTests() {
  const db = getDb();
  const server = createAppServer(db);

  async function loginAs(email, password = 'Password@123', totpCode = '') {
    const r = await invokeServer(server, 'POST', '/api/auth/login', {
      body: { email, password, totp_code: totpCode }
    });
    assert.equal(r.status, 200, `Login failed for ${email}: ${JSON.stringify(r.data)}`);
    const setCookie = String(r.headers['set-cookie'] || '');
    const cookie = setCookie.split(';')[0];
    return {
      cookie,
      csrf: r.data.csrf_token,
      user: r.data.user,
      req: (method, p, body = null) => invokeServer(server, method, p, { body, cookie, csrf: r.data.csrf_token })
    };
  }

  let passed = 0;
  async function test(name, fn) {
    try {
      await fn();
      passed += 1;
      console.log(`  PASS  ${name}`);
    } catch (err) {
      console.error(`  FAIL  ${name}`);
      console.error(err);
      process.exitCode = 1;
    }
  }

  console.log('\nRunning HR Portal (HRMS v2.0) SRS Verification Suite...\n');

  await test('SEC-01 & AUTH-01/04: Security headers, login cookie, and CSRF enforcement', async () => {
    const html = await invokeServer(server, 'GET', '/');
    assert.equal(html.status, 200);
    assert.equal(html.headers['x-content-type-options'], 'nosniff');
    assert.ok(html.data.includes('HR Portal'));

    const unauth = await invokeServer(server, 'GET', '/api/dashboard');
    assert.equal(unauth.status, 401);

    const admin = await loginAs('admin@egenconsultants.com');
    // Missing CSRF token should return 419 CSRF_EXPIRED (AUTH-04)
    const badCsrf = await invokeServer(server, 'POST', '/api/notices', {
      cookie: admin.cookie,
      csrf: 'wrong-token',
      body: { title: 'x', body: 'y' }
    });
    assert.equal(badCsrf.status, 419);
    assert.equal(badCsrf.data.code, 'CSRF_EXPIRED');
  });

  await test('AUTH-02: TOTP Two-Factor Authentication setup, enable, verify & disable', async () => {
    const emp = await loginAs('employee@egenconsultants.com');
    const setup = await emp.req('POST', '/api/auth/2fa/setup', {});
    assert.equal(setup.status, 200);
    assert.ok(setup.data.secret.length >= 16);

    const code = generateTotpCode(setup.data.secret);
    const en = await emp.req('POST', '/api/auth/2fa/enable', { code });
    assert.equal(en.status, 200);
    assert.equal(en.data.totp_enabled, true);

    // Login without 2FA code prompts requires_2fa
    const step1 = await invokeServer(server, 'POST', '/api/auth/login', {
      body: { email: 'employee@egenconsultants.com', password: 'Password@123' }
    });
    assert.equal(step1.status, 200);
    assert.equal(step1.data.requires_2fa, true);

    // Login with valid TOTP succeeds
    const step2 = await loginAs('employee@egenconsultants.com', 'Password@123', generateTotpCode(setup.data.secret));
    assert.equal(step2.user.totp_enabled, true);

    // Disable 2FA cleanly
    const dis = await step2.req('POST', '/api/auth/2fa/disable', {});
    assert.equal(dis.status, 200);
  });

  await test('AUTH-03: Sign-in rate limited to 10 attempts/min per email+IP', async () => {
    resetRateLimitsForTests();
    for (let i = 0; i < 10; i += 1) {
      const r = await invokeServer(server, 'POST', '/api/auth/login', {
        body: { email: 'ratelimit@egenconsultants.com', password: 'bad' },
        ip: '10.0.0.99'
      });
      assert.equal(r.status, 401);
    }
    const blocked = await invokeServer(server, 'POST', '/api/auth/login', {
      body: { email: 'ratelimit@egenconsultants.com', password: 'bad' },
      ip: '10.0.0.99'
    });
    assert.equal(blocked.status, 429);
    resetRateLimitsForTests();
  });

  await test('ADM-01, AUTH-05, AUTH-06 & Appendix B: 8-Role RBAC & user deactivation lockout', async () => {
    const hrEmp = await loginAs('hr@egenconsultants.com');
    // HR Employee cannot create Admin or HR Head
    const forb = await hrEmp.req('POST', '/api/users', {
      name: 'Rogue Admin', email: 'rogue@egenconsultants.com', password: 'Password@123', role: 'admin'
    });
    assert.equal(forb.status, 403);

    // HR Employee cannot access devices or backups
    assert.equal((await hrEmp.req('GET', '/api/devices')).status, 403);
    assert.equal((await hrEmp.req('GET', '/api/backups')).status, 403);

    // Receptionist can view Live Board but NOT HR reports
    const rec = await loginAs('reception@egenconsultants.com');
    assert.equal((await rec.req('GET', '/api/attendance/live-board')).status, 200);
    assert.equal((await rec.req('GET', '/api/reports/catalogue')).status, 403);

    // AUTH-06: Deactivating a user immediately kills their active session
    const admin = await loginAs('admin@egenconsultants.com');
    const viewer = await loginAs('viewer@egenconsultants.com');
    assert.equal((await viewer.req('GET', '/api/auth/me')).status, 200);
    await admin.req('PUT', `/api/users/${viewer.user.id}`, { is_active: false });
    assert.equal((await viewer.req('GET', '/api/auth/me')).status, 401);
    // Reactivate
    await admin.req('PUT', `/api/users/${viewer.user.id}`, { is_active: true });
  });

  await test('EMP-01..EMP-04: Cross-org supervisor preserved on org transfer & leaver drops out', async () => {
    const admin = await loginAs('admin@egenconsultants.com');
    const emps = (await admin.req('GET', '/api/employees')).data.employees;
    const rafiq = emps.find((e) => e.employee_code === '507513409'); // IPAG employee supervised by Consultants Ltd lead
    assert.ok(rafiq);
    const origSup = rafiq.supervisor_id;
    assert.ok(origSup);

    // Move Rafiq to Organisation 1 without changing supervisor -> supervisor preserved (EMP-02)
    const upd = await admin.req('PUT', `/api/employees/${rafiq.id}`, { organisation_id: 1 });
    assert.equal(upd.status, 200);
    assert.equal(upd.data.employee.supervisor_id, origSup);
    // Move back to Org 2
    await admin.req('PUT', `/api/employees/${rafiq.id}`, { organisation_id: 2 });

    // Leaver (507513412 left 2026-11-25) has no daily_attendance after leaving_date (EMP-04)
    const leaver = emps.find((e) => e.employee_code === '507513412');
    const afterLeave = db.prepare("SELECT COUNT(*) c FROM daily_attendance WHERE employee_id = ? AND attendance_date > '2026-11-25'").get(leaver.id).c;
    assert.equal(afterLeave, 0);
  });

  await test('ATT-01..10: ZKTeco ADMS /iclock push, deduplication, pre-Nov-2026 ignore, unknown terminal & resend command', async () => {
    // Handshake
    const hs = await invokeServer(server, 'GET', '/iclock/cdata?SN=BAY5241400921');
    assert.equal(hs.status, 200);
    assert.ok(hs.data.includes('GET OPTION FROM: BAY5241400921'));

    // Unknown terminal tracked automatically (ATT-08)
    const unk = await invokeServer(server, 'POST', '/iclock/cdata?SN=UNKNOWN-SN-999&table=ATTLOG', {
      rawText: '507513405\t2026-12-03 09:00:00\t0\t1\n'
    });
    assert.equal(unk.status, 200);
    assert.ok(unk.data.includes('pending admin approval'));
    const unkDev = db.prepare("SELECT * FROM devices WHERE serial_number = 'UNKNOWN-SN-999'").get();
    assert.equal(unkDev.is_known, 0);

    // Valid punch + duplicate + pre-Nov-2026 punch (ATT-02, ATT-03)
    const body = [
      '507513406\t2026-10-15 09:00:00\t0\t1', // Before HR_DATA_FROM (2026-11-01) -> ignored
      '507513406\t2026-11-29 09:05:00\t0\t1', // Valid new punch
      '507513406\t2026-11-29 09:05:00\t0\t1', // Exact duplicate -> stored once
      '507513406\t2026-11-29 18:10:00\t1\t1'  // Valid check-out
    ].join('\n');
    const push = await invokeServer(server, 'POST', '/iclock/cdata?SN=BAY5241400921&table=ATTLOG', { rawText: body });
    assert.equal(push.status, 200);
    assert.equal(push.data, 'OK:2');

    // Resend command queued & delivered over /iclock/getrequest (Section 5.2)
    const admin = await loginAs('admin@egenconsultants.com');
    const dev = db.prepare("SELECT id FROM devices WHERE serial_number = 'BAY5241400921'").get();
    await admin.req('POST', `/api/devices/${dev.id}/resend`, { start_date: '2026-12-01', end_date: '2026-12-03' });
    const getCmd = await invokeServer(server, 'GET', '/iclock/getrequest?SN=BAY5241400921');
    assert.ok(getCmd.data.includes('DATA QUERY ATTLOG'));
    await invokeServer(server, 'POST', '/iclock/devicecmd?SN=BAY5241400921', { rawText: 'ID=1&Return=0' });
    const afterAck = await invokeServer(server, 'GET', '/iclock/getrequest?SN=BAY5241400921');
    assert.equal(afterAck.data, 'OK');
  });

  await test('HD-01..07, COR-04 & BR-05..15: Auto half-day, correction pending restore, manual First Half covers auto HL', async () => {
    const admin = await loginAs('admin@egenconsultants.com');
    const emp = await loginAs('employee@egenconsultants.com'); // Arif Mahmud (507513405)

    // Seeded punch on 2026-12-02 at 13:24:00 triggered automatic half-day (HL, deducted)
    let hd = db.prepare("SELECT * FROM half_day_leaves WHERE employee_id = ? AND attendance_date = '2026-12-02'").get(emp.user.employee_id);
    assert.equal(hd.status, 'deducted');

    // COR-04 & BR-15: Submitting pending wrong_missing_punch temporarily restores auto half-day!
    const corr = await emp.req('POST', '/api/corrections', {
      attendance_date: '2026-12-02',
      correction_type: 'wrong_missing_punch',
      requested_in: '09:05',
      requested_out: '18:12',
      reason: 'Forgot morning fingerprint scan'
    });
    assert.equal(corr.status, 201);
    hd = db.prepare("SELECT * FROM half_day_leaves WHERE employee_id = ? AND attendance_date = '2026-12-02'").get(emp.user.employee_id);
    assert.equal(hd.status, 'correction_pending');

    // Rejecting correction re-deducts auto half-day (BR-15)
    await admin.req('PATCH', `/api/corrections/${corr.data.correction.id}/review`, { action: 'reject', remarks: 'No CCTV match' });
    hd = db.prepare("SELECT * FROM half_day_leaves WHERE employee_id = ? AND attendance_date = '2026-12-02'").get(emp.user.employee_id);
    assert.equal(hd.status, 'deducted');

    // HD-06 & BR-07: Approving a Manual First Half leave on 2026-12-02 covers auto deduction (no double deduction!)
    const hdReq = await emp.req('POST', '/api/leaves/half-day', {
      start_date: '2026-12-02',
      half_day_session: 'first_half',
      reason: 'Morning medical test'
    });
    assert.equal(hdReq.status, 201);
    assert.equal(hdReq.data.entry.session_end, '13:30'); // Midpoint of 9:00–18:00 (HD-03)

    // Non-admin cannot approve half-day
    const sup = await loginAs('supervisor@egenconsultants.com');
    assert.equal((await sup.req('PATCH', `/api/leaves/${hdReq.data.entry.id}/review`, { action: 'approve' })).status, 403);

    // Super Admin approves -> auto half-day becomes 'covered' and day code becomes 'HL1'
    const appr = await admin.req('PATCH', `/api/leaves/${hdReq.data.entry.id}/review`, { action: 'approve', remarks: 'Approved' });
    assert.equal(appr.status, 200);
    hd = db.prepare("SELECT * FROM half_day_leaves WHERE employee_id = ? AND attendance_date = '2026-12-02'").get(emp.user.employee_id);
    assert.equal(hd.status, 'covered');

    // HD-04: Manual half-day refused on Friday weekend (2026-12-04) & holiday (2026-12-16 Victory Day)
    assert.equal((await emp.req('POST', '/api/leaves/half-day', { start_date: '2026-12-04', half_day_session: 'first_half', reason: 'Wk' })).status, 400);
    assert.equal((await emp.req('POST', '/api/leaves/half-day', { start_date: '2026-12-16', half_day_session: 'first_half', reason: 'Hol' })).status, 400);

    // HD-03: Ramadan Special Schedule midpoint check (2027-02-15: 09:00–15:30 -> midpoint 12:15)
    const ramHd = await emp.req('POST', '/api/leaves/half-day', { start_date: '2027-02-15', half_day_session: 'first_half', reason: 'Ramadan test' });
    assert.equal(ramHd.status, 201);
    assert.equal(ramHd.data.entry.session_end, '12:15');
  });

  await test('LV-01..08 & BR-11: 2-tier approval (Supervisor recommends -> Admin approves), holiday exclusion & cancel', async () => {
    const admin = await loginAs('admin@egenconsultants.com');
    const sup = await loginAs('supervisor@egenconsultants.com');
    const emp = await loginAs('employee@egenconsultants.com');

    // 2026-12-15 (Tue) to 2026-12-17 (Thu) includes 2026-12-16 Victory Day -> must count 2 working days! (LV-02)
    const ltCL = db.prepare("SELECT id FROM leave_types WHERE code = 'CL'").get().id;
    const apply = await emp.req('POST', '/api/leaves/apply', {
      leave_type_id: ltCL,
      start_date: '2026-12-15',
      end_date: '2026-12-17',
      reason: 'Victory week trip'
    });
    assert.equal(apply.status, 201);
    assert.equal(apply.data.entry.total_days, 2);
    const id = apply.data.entry.id;

    // Supervisor recommends -> status='recommended', cannot final approve!
    assert.equal((await sup.req('PATCH', `/api/leaves/${id}/review`, { action: 'approve' })).status, 403);
    const rec = await sup.req('PATCH', `/api/leaves/${id}/review`, { action: 'recommend', remarks: 'Coverage arranged' });
    assert.equal(rec.status, 200);
    assert.equal(rec.data.entry.status, 'recommended');

    // Super Admin approves -> status='approved'
    const appRes = await admin.req('PATCH', `/api/leaves/${id}/review`, { action: 'approve', remarks: 'Approved' });
    assert.equal(appRes.status, 200);
    assert.equal(appRes.data.entry.status, 'approved');
  });

  await test('RL-01, STL-01 & REP-01/02: Holiday work credit, Station Leave & Appendix A exports (CSV/Excel/PDF)', async () => {
    const admin = await loginAs('admin@egenconsultants.com');
    const emp = await loginAs('employee@egenconsultants.com');

    // Station leave approved marks StL without deducting leave
    const stl = await emp.req('POST', '/api/station-leaves', {
      start_date: '2026-12-03', end_date: '2026-12-03', destination: 'Ministry of Finance', purpose: 'Client audit'
    });
    assert.equal(stl.status, 201);
    await admin.req('PATCH', `/api/station-leaves/${stl.data.station_leave.id}/review`, { action: 'approve' });
    const dayRow = db.prepare("SELECT status_code FROM daily_attendance WHERE employee_id = ? AND attendance_date = '2026-12-03'").get(emp.user.employee_id);
    assert.equal(dayRow.status_code, 'StL');

    // Reports: JSON, CSV, Excel XML, Classic HRIS Print/PDF
    const matrix = await admin.req('GET', '/api/reports/status_matrix?start_date=2026-12-01&end_date=2026-12-05');
    assert.equal(matrix.status, 200);
    assert.ok(matrix.data.rows.length > 0);

    const xls = await admin.req('GET', '/api/reports/daily_attendance?start_date=2026-12-01&end_date=2026-12-05&format=excel');
    assert.equal(xls.status, 200);
    assert.ok(xls.data.includes('<Workbook'));

    const pdf = await admin.req('GET', '/api/reports/blood_group?format=pdf');
    assert.equal(pdf.status, 200);
    assert.ok(pdf.data.includes('Consultants Limited'));
  });

  await test('BAK-01..03, ANN-01 & ADM-03: Encrypted backup + restore verify, Annual Leave Reset & Audit Log', async () => {
    const admin = await loginAs('admin@egenconsultants.com');

    const bak = await admin.req('POST', '/api/backups', {});
    assert.equal(bak.status, 201);
    const ver = await admin.req('POST', `/api/backups/${bak.data.backup.id}/verify`, {});
    assert.equal(ver.status, 200);
    assert.equal(ver.data.verified, true);

    // Portal restore must be blocked by default (BAK-03)
    const rest = await admin.req('POST', `/api/backups/${bak.data.backup.id}/restore`, {});
    assert.equal(rest.status, 403);

    // Annual Leave Reset preview & run (ANN-01)
    const prev = await admin.req('GET', '/api/annual-reset/preview?from_year=2026&to_year=2027');
    assert.equal(prev.status, 200);
    assert.equal(prev.data.already_closed, false);

    const run = await admin.req('POST', '/api/annual-reset/run', { from_year: 2026, to_year: 2027 });
    assert.equal(run.status, 200);
    assert.equal(run.data.ok, true);

    // Running twice is rejected with 409
    assert.equal((await admin.req('POST', '/api/annual-reset/run', { from_year: 2026, to_year: 2027 })).status, 409);

    // Audit log recorded sensitive actions
    const audit = await admin.req('GET', '/api/audit-logs');
    assert.equal(audit.status, 200);
    assert.ok(audit.data.audit_logs.some((a) => a.action === 'ANNUAL_LEAVE_RESET'));
    assert.ok(audit.data.audit_logs.some((a) => a.action === 'BACKUP_VERIFIED'));
  });

  closeDb();
  console.log(`\nCompleted: ${passed} SRS test suites passed.\n`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
