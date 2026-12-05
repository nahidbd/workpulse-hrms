const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  parseIsoDate,
  eachDateBetween,
  todayDhakaIso,
  nowDhakaSql
} = require('../utils/time');
const {
  HttpError,
  notifyUsers,
  queueEmail,
  getSuperAdminUsers,
  getLeaveNotifierUsers,
  logAudit
} = require('./authService');
const {
  getSettings,
  isWeekendDate,
  getHolidayOnDate,
  getEffectiveShiftForDate,
  recalculateRange,
  syncReplacementExpiry
} = require('./attendanceEngine');

const UPLOAD_DIR = path.join(__dirname, '..', '..', 'storage', 'uploads');

function calculateLeaveWorkingDays(db, organisationId, startDate, endDate) {
  const s = parseIsoDate(startDate);
  const e = parseIsoDate(endDate);
  if (!s || !e) throw new HttpError(400, 'Valid start_date and end_date (YYYY-MM-DD) are required.');
  if (e < s) throw new HttpError(400, 'End date cannot be earlier than start date.');

  const org = db.prepare('SELECT * FROM organisations WHERE id = ?').get(organisationId);
  if (!org) throw new HttpError(404, 'Organisation not found.');

  const dates = eachDateBetween(startDate, endDate);
  const workingDates = [];
  const excludedDates = [];

  for (const d of dates) {
    if (isWeekendDate(org, d)) {
      excludedDates.push({ date: d, reason: 'Weekend' });
      continue;
    }
    const hol = getHolidayOnDate(db, organisationId, d);
    if (hol) {
      excludedDates.push({ date: d, reason: `Holiday: ${hol.name}` });
      continue;
    }
    workingDates.push(d);
  }

  return {
    total_days: workingDates.length,
    working_dates: workingDates,
    excluded_dates: excludedDates
  };
}

// Compute live balances per BR-09, BR-10, RL-03, LATE-01
function getEmployeeBalances(db, { year, employeeId = null, organisationId = null, departmentId = null, allowedEmployeeIds = null } = {}) {
  const settings = getSettings(db);
  const targetYear = Number(year) || Number(todayDhakaIso().slice(0, 4));
  const yearStart = `${targetYear}-01-01` < settings.HR_DATA_FROM ? settings.HR_DATA_FROM : `${targetYear}-01-01`;
  const yearEnd = `${targetYear}-12-31`;

  syncReplacementExpiry(db);

  let empSql = `
    SELECT e.id, e.employee_code, e.full_name, e.email, e.designation, e.status, e.blood_group,
           e.organisation_id, o.name AS organisation_name, o.code AS organisation_code,
           o.cl_quota, o.sl_quota,
           e.department_id, d.name AS department_name, d.code AS department_code
    FROM employees e
    JOIN organisations o ON o.id = e.organisation_id
    JOIN departments d ON d.id = e.department_id
    WHERE 1=1
  `;
  const params = [];
  if (employeeId) {
    empSql += ' AND e.id = ?';
    params.push(Number(employeeId));
  }
  if (organisationId) {
    empSql += ' AND e.organisation_id = ?';
    params.push(Number(organisationId));
  }
  if (departmentId) {
    empSql += ' AND e.department_id = ?';
    params.push(Number(departmentId));
  }
  if (Array.isArray(allowedEmployeeIds)) {
    if (!allowedEmployeeIds.length) {
      return { year: targetYear, leave_types: [], employees: [] };
    }
    empSql += ` AND e.id IN (${allowedEmployeeIds.map(() => '?').join(',')})`;
    params.push(...allowedEmployeeIds);
  }
  empSql += ' ORDER BY o.name ASC, d.name ASC, e.full_name ASC';
  const employees = db.prepare(empSql).all(...params);

  const leaveTypes = db
    .prepare('SELECT * FROM leave_types WHERE is_active = 1 ORDER BY auto_deduct_priority ASC, name ASC')
    .all();

  const adjRows = db
    .prepare(`
      SELECT employee_id, leave_type_id, SUM(adjustment_days) AS adj_total
      FROM leave_balance_adjustments
      WHERE year = ?
      GROUP BY employee_id, leave_type_id
    `)
    .all(targetYear);
  const adjMap = new Map(adjRows.map((r) => [`${r.employee_id}:${r.leave_type_id}`, Number(r.adj_total || 0)]));

  const reqRows = db
    .prepare(`
      SELECT employee_id, leave_type_id, status, SUM(total_days) AS days_sum
      FROM leave_requests
      WHERE start_date >= ? AND start_date <= ?
        AND status IN ('pending', 'recommended', 'approved')
      GROUP BY employee_id, leave_type_id, status
    `)
    .all(yearStart, yearEnd);
  const approvedMap = new Map();
  const pendingMap = new Map();
  for (const r of reqRows) {
    const k = `${r.employee_id}:${r.leave_type_id}`;
    if (r.status === 'approved') approvedMap.set(k, (approvedMap.get(k) || 0) + Number(r.days_sum || 0));
    else pendingMap.set(k, (pendingMap.get(k) || 0) + Number(r.days_sum || 0));
  }

  // Automatic half-day CL deductions (only status='deducted' deducts from balance; covered/restored/correction_pending do NOT!)
  const autoHdRows = db
    .prepare(`
      SELECT employee_id, SUM(deduction_days) AS hd_sum
      FROM half_day_leaves
      WHERE attendance_date >= ? AND attendance_date <= ?
        AND status = 'deducted'
      GROUP BY employee_id
    `)
    .all(yearStart, yearEnd);
  const autoHdMap = new Map(autoHdRows.map((r) => [r.employee_id, Number(r.hd_sum || 0)]));

  // Late policy monthly deductions
  const lateDedRows = db
    .prepare(`
      SELECT employee_id, leave_type_code, SUM(deduction_days) AS ded_sum
      FROM late_deductions
      WHERE substr(year_month, 1, 4) = ?
      GROUP BY employee_id, leave_type_code
    `)
    .all(String(targetYear));
  const lateDedMap = new Map(lateDedRows.map((r) => [`${r.employee_id}:${r.leave_type_code}`, Number(r.ded_sum || 0)]));

  // Active Replacement Leave credits (RL-03)
  const rlRows = db
    .prepare(`
      SELECT employee_id, SUM(credit_days) AS earned_sum
      FROM replacement_credits
      WHERE status IN ('active', 'used')
        AND worked_date >= ?
      GROUP BY employee_id
    `)
    .all(settings.HR_DATA_FROM);
  const rlEarnedMap = new Map(rlRows.map((r) => [r.employee_id, Number(r.earned_sum || 0)]));

  const empBalances = employees.map((emp) => {
    const balances = leaveTypes.map((lt) => {
      const k = `${emp.id}:${lt.id}`;
      let baseQuota = Number(lt.annual_quota || 0);
      if (lt.code === 'CL') baseQuota = Number(emp.cl_quota ?? lt.annual_quota);
      if (lt.code === 'SL') baseQuota = Number(emp.sl_quota ?? lt.annual_quota);
      if (lt.code === 'RL') baseQuota = rlEarnedMap.get(emp.id) || 0;

      const adjustment = adjMap.get(k) || 0;
      const approvedLeave = Number((approvedMap.get(k) || 0).toFixed(2));
      const pendingLeave = Number((pendingMap.get(k) || 0).toFixed(2));
      const autoHalfDays = lt.code === 'CL' ? Number((autoHdMap.get(emp.id) || 0).toFixed(2)) : 0;
      const lateDeduction = Number((lateDedMap.get(`${emp.id}:${lt.code}`) || 0).toFixed(2));

      const totalUsed = Number((approvedLeave + autoHalfDays + lateDeduction).toFixed(2));
      const allocated = lt.is_unlimited ? null : Number((baseQuota + adjustment).toFixed(2));
      const available = lt.is_unlimited
        ? null
        : Number((allocated - totalUsed - pendingLeave).toFixed(2));

      return {
        leave_type_id: lt.id,
        leave_type_code: lt.code,
        leave_type_name: lt.name,
        color: lt.color,
        is_paid: Boolean(lt.is_paid),
        is_unlimited: Boolean(lt.is_unlimited),
        base_quota: baseQuota,
        adjustment,
        allocated,
        approved_leave: approvedLeave,
        auto_half_days: autoHalfDays,
        late_deduction: lateDeduction,
        used: totalUsed,
        pending: pendingLeave,
        available
      };
    });

    return {
      ...emp,
      year: targetYear,
      balances
    };
  });

  return { year: targetYear, leave_types: leaveTypes, employees: empBalances };
}

function getSingleBalance(db, employeeId, leaveTypeId, year) {
  const res = getEmployeeBalances(db, { year, employeeId });
  if (!res.employees.length) throw new HttpError(404, 'Employee not found.');
  const b = res.employees[0].balances.find((x) => x.leave_type_id === Number(leaveTypeId));
  if (!b) throw new HttpError(404, 'Leave type not found.');
  return b;
}

function checkLeaveOverlap(db, employeeId, startDate, endDate, isHalfDay = false, halfDaySession = null) {
  const conflicts = db
    .prepare(`
      SELECT id, start_date, end_date, is_half_day, half_day_session, status
      FROM leave_requests
      WHERE employee_id = ?
        AND status IN ('pending', 'recommended', 'approved')
        AND start_date <= ?
        AND end_date >= ?
    `)
    .all(Number(employeeId), endDate, startDate);

  return conflicts.filter((c) => {
    // Allow first_half + second_half on the same single date (BR-08)
    if (
      isHalfDay &&
      c.is_half_day &&
      startDate === endDate &&
      c.start_date === startDate &&
      c.half_day_session !== halfDaySession
    ) {
      return false;
    }
    return true;
  });
}

function getLeaveRequestById(db, id) {
  return db
    .prepare(`
      SELECT lr.*,
             e.employee_code, e.full_name AS employee_name, e.email AS employee_email,
             e.designation, e.organisation_id, e.department_id, e.supervisor_id,
             o.name AS organisation_name, o.code AS organisation_code,
             d.name AS department_name,
             sup.full_name AS supervisor_name,
             lt.code AS leave_type_code, lt.name AS leave_type_name, lt.color AS leave_type_color
      FROM leave_requests lr
      JOIN employees e ON e.id = lr.employee_id
      JOIN organisations o ON o.id = e.organisation_id
      JOIN departments d ON d.id = e.department_id
      LEFT JOIN employees sup ON sup.id = e.supervisor_id
      JOIN leave_types lt ON lt.id = lr.leave_type_id
      WHERE lr.id = ?
    `)
    .get(Number(id));
}

function saveBase64Upload(fileObj) {
  if (!fileObj || !fileObj.data_base64 || !fileObj.name) return null;
  const allowedExt = new Set(['.pdf', '.jpg', '.jpeg', '.png']);
  const ext = path.extname(String(fileObj.name)).toLowerCase();
  if (!allowedExt.has(ext)) {
    throw new HttpError(400, 'Supporting document must be PDF, JPG, or PNG (HD-02 / SEC-06).');
  }
  const cleanB64 = String(fileObj.data_base64).replace(/^data:[^;]+;base64,/, '');
  const buf = Buffer.from(cleanB64, 'base64');
  if (buf.length > 5 * 1024 * 1024) {
    throw new HttpError(400, 'Supporting document exceeds 5 MB limit (HD-02 / SEC-06).');
  }
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const storedName = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, storedName), buf);
  return { storedPath: storedName, originalName: path.basename(fileObj.name) };
}

function createLeaveRequest(db, payload, actor, ip = '127.0.0.1') {
  const employeeId = Number(payload.employee_id || actor?.employee_id);
  const startDate = String(payload.start_date || '').trim();
  const isHalfDay = Boolean(payload.is_half_day);
  const endDate = isHalfDay ? startDate : String(payload.end_date || startDate).trim();
  const halfDaySession = isHalfDay ? String(payload.half_day_session || 'first_half') : null;
  const source = payload.source === 'manual' ? 'manual' : 'application';

  if (!employeeId || !startDate) {
    throw new HttpError(400, 'Employee and start_date are required.');
  }
  const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(employeeId);
  if (!emp) throw new HttpError(404, 'Employee not found.');
  const org = db.prepare('SELECT * FROM organisations WHERE id = ?').get(emp.organisation_id);
  const settings = getSettings(db);

  if (startDate < settings.HR_DATA_FROM) {
    throw new HttpError(400, `Leave cannot be applied before the data start date (${settings.HR_DATA_FROM}).`);
  }

  let leaveType;
  if (isHalfDay) {
    // HD-02: Manual half-day leave deducts 0.5 day CL
    leaveType = db.prepare("SELECT * FROM leave_types WHERE code = 'CL'").get();
    if (!leaveType) throw new HttpError(400, 'Casual Leave (CL) type is required for half-day leave.');
    if (!['first_half', 'second_half'].includes(halfDaySession)) {
      throw new HttpError(400, 'Half-day session must be first_half or second_half.');
    }
  } else {
    leaveType = db.prepare('SELECT * FROM leave_types WHERE id = ?').get(Number(payload.leave_type_id));
    if (!leaveType) throw new HttpError(404, 'Leave type not found.');
  }

  // Validate working days (LV-02, HD-04)
  const dayCalc = calculateLeaveWorkingDays(db, emp.organisation_id, startDate, endDate);
  if (dayCalc.total_days === 0) {
    throw new HttpError(
      400,
      isHalfDay
        ? 'Manual half-day leave is refused on weekends and holidays (HD-04).'
        : 'Selected date range contains 0 working days (only weekends/holidays).'
    );
  }

  const totalDays = isHalfDay ? 0.5 : dayCalc.total_days;

  // Overlap check (LV-05, HD-04)
  const overlaps = checkLeaveOverlap(db, employeeId, startDate, endDate, isHalfDay, halfDaySession);
  if (overlaps.length > 0) {
    throw new HttpError(
      409,
      isHalfDay
        ? 'Refused: a full-day leave or the same half-day session already exists on this date (HD-04).'
        : `Overlapping active leave request exists (${overlaps[0].start_date} to ${overlaps[0].end_date}).`
    );
  }

  // Session times for half-day follow employee shift including Ramadan schedule (HD-03)
  let sessionStart = null;
  let sessionEnd = null;
  if (isHalfDay) {
    const shift = getEffectiveShiftForDate(db, emp, org, startDate, settings);
    if (halfDaySession === 'first_half') {
      sessionStart = shift.start_time;
      sessionEnd = shift.midpoint;
    } else {
      sessionStart = shift.midpoint;
      sessionEnd = shift.end_time;
    }
  }

  // Balance check on apply (LV-04)
  const year = Number(startDate.slice(0, 4));
  const balance = getSingleBalance(db, employeeId, leaveType.id, year);
  const allowOverdraft = source === 'manual' && Boolean(payload.allow_overdraft);
  if (!balance.is_unlimited && !allowOverdraft && balance.available < totalDays) {
    throw new HttpError(
      400,
      `Insufficient ${leaveType.name} (${leaveType.code}) balance. Requested: ${totalDays}d, Available: ${balance.available}d.`
    );
  }

  const uploaded = payload.document ? saveBase64Upload(payload.document) : null;

  // Manual HR/Admin entry can be immediately approved by Super Admin
  const initialStatus = source === 'manual' && actor?.role === 'admin' && payload.status === 'approved' ? 'approved' : 'pending';
  const now = nowDhakaSql();

  db.exec('BEGIN');
  let newId;
  try {
    const res = db.prepare(`
      INSERT INTO leave_requests (
        employee_id, leave_type_id, start_date, end_date, is_half_day, half_day_session,
        session_start, session_end, total_days, reason, document_path, document_name,
        source, status, applied_by, reviewed_by, review_remarks, reviewed_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      employeeId,
      leaveType.id,
      startDate,
      endDate,
      isHalfDay ? 1 : 0,
      halfDaySession,
      sessionStart,
      sessionEnd,
      totalDays,
      String(payload.reason || '').trim(),
      uploaded?.storedPath || null,
      uploaded?.originalName || null,
      source,
      initialStatus,
      actor?.name || emp.full_name,
      initialStatus === 'approved' ? actor?.name : null,
      initialStatus === 'approved' ? 'Direct manual entry by Super Admin' : '',
      initialStatus === 'approved' ? now : null,
      now,
      now
    );
    newId = Number(res.lastInsertRowid);

    if (initialStatus === 'approved' && leaveType.code === 'RL') {
      consumeReplacementCredits(db, employeeId, totalDays);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  if (initialStatus === 'approved') {
    recalculateRange(db, { startDate, endDate, employeeId });
  }

  // Notifications & Emails (NOT-02, NOT-03)
  const admins = getSuperAdminUsers(db);
  const notifiers = getLeaveNotifierUsers(db);
  const supUser = emp.supervisor_id
    ? db.prepare('SELECT id, email FROM users WHERE employee_id = ? AND is_active = 1').get(emp.supervisor_id)
    : null;

  const targetLink = isHalfDay ? 'half-day' : 'leaves';
  const title = isHalfDay
    ? `New Half-Day Request: ${emp.full_name}`
    : `New ${leaveType.code} Request: ${emp.full_name}`;
  const msg = `${emp.full_name} requested ${totalDays}d ${leaveType.name} (${startDate}${endDate !== startDate ? ` to ${endDate}` : ''}).`;

  notifyUsers(
    db,
    [...admins.map((a) => a.id), ...notifiers.map((n) => n.id), supUser?.id],
    title,
    msg,
    targetLink
  );
  for (const a of admins) {
    queueEmail(db, a.email, `[HR Portal] ${title}`, msg);
  }
  if (supUser?.email && !isHalfDay) {
    queueEmail(db, supUser.email, `[HR Portal] Action Required — Recommend Leave: ${emp.full_name}`, msg);
  }

  logAudit(db, actor, isHalfDay ? 'HALF_DAY_APPLIED' : 'LEAVE_APPLIED', 'leave_request', newId, msg, ip);

  return {
    entry: getLeaveRequestById(db, newId),
    balance: getSingleBalance(db, employeeId, leaveType.id, year)
  };
}

function consumeReplacementCredits(db, employeeId, daysNeeded) {
  let remaining = Number(daysNeeded);
  const credits = db
    .prepare(`
      SELECT * FROM replacement_credits
      WHERE employee_id = ? AND status = 'active' AND (credit_days - used_days) > 0
      ORDER BY expires_on ASC, worked_date ASC
    `)
    .all(employeeId);

  for (const c of credits) {
    if (remaining <= 0) break;
    const avail = Number((c.credit_days - c.used_days).toFixed(2));
    const take = Math.min(avail, remaining);
    const newUsed = Number((c.used_days + take).toFixed(2));
    const newStatus = newUsed >= c.credit_days ? 'used' : 'active';
    db.prepare('UPDATE replacement_credits SET used_days = ?, status = ? WHERE id = ?').run(newUsed, newStatus, c.id);
    remaining = Number((remaining - take).toFixed(2));
  }
}

// 2-Tier Leave Review: Supervisor Recommends (LV-03), Super Admin Final Approves/Rejects (BR-11), Employee Cancels (LV-06)
function reviewLeaveRequest(db, id, { action, remarks = '' }, actor, ip = '127.0.0.1') {
  const reqRow = getLeaveRequestById(db, id);
  if (!reqRow) throw new HttpError(404, 'Leave request not found.');

  const act = String(action || '').toLowerCase();
  const now = nowDhakaSql();

  if (act === 'recommend') {
    if (reqRow.is_half_day) {
      throw new HttpError(400, 'Half-day leave requests go directly to Super Admin for approval.');
    }
    if (!['admin', 'supervisor'].includes(actor.role)) {
      throw new HttpError(403, 'Only a Supervisor or Super Admin can recommend leave.');
    }
    if (actor.role === 'supervisor' && reqRow.supervisor_id !== actor.employee_id) {
      throw new HttpError(403, 'You can only recommend leave for employees in your own team.');
    }
    if (reqRow.status !== 'pending') {
      throw new HttpError(400, `Only pending requests can be recommended (current: ${reqRow.status}).`);
    }

    db.prepare(`
      UPDATE leave_requests
      SET status = 'recommended', recommended_by = ?, recommendation_remarks = ?, recommended_at = ?, updated_at = ?
      WHERE id = ?
    `).run(actor.name, String(remarks || '').trim(), now, now, reqRow.id);

    const admins = getSuperAdminUsers(db);
    notifyUsers(
      db,
      admins.map((a) => a.id),
      `Leave Recommended by ${actor.name}`,
      `${reqRow.employee_name} (${reqRow.leave_type_code}, ${reqRow.total_days}d) is ready for Super Admin final approval.`,
      'leaves'
    );
    logAudit(db, actor, 'LEAVE_RECOMMENDED', 'leave_request', reqRow.id, remarks, ip);
    return getLeaveRequestById(db, reqRow.id);
  }

  if (act === 'approve' || act === 'reject') {
    // BR-11 & Appendix B: ONLY Super Admin gives final approval/rejection!
    if (actor.role !== 'admin') {
      throw new HttpError(403, 'Only a Super Admin can give final approval or rejection (BR-11).');
    }
    if (!['pending', 'recommended'].includes(reqRow.status)) {
      throw new HttpError(400, `Request is already "${reqRow.status}".`);
    }

    const nextStatus = act === 'approve' ? 'approved' : 'rejected';

    // LV-04 & REL-03: Check balance again at approval inside a transaction!
    db.exec('BEGIN');
    try {
      if (nextStatus === 'approved') {
        const year = Number(reqRow.start_date.slice(0, 4));
        const bal = getSingleBalance(db, reqRow.employee_id, reqRow.leave_type_id, year);
        // Note: reqRow itself is currently counted in bal.pending, so available + reqRow.total_days is the true headroom
        const effectiveAvail = bal.is_unlimited ? Infinity : Number((bal.available + reqRow.total_days).toFixed(2));
        if (!bal.is_unlimited && effectiveAvail < reqRow.total_days) {
          throw new HttpError(
            400,
            `Insufficient ${reqRow.leave_type_name} balance at approval time. Available: ${effectiveAvail}d, Needed: ${reqRow.total_days}d.`
          );
        }
        if (reqRow.leave_type_code === 'RL') {
          consumeReplacementCredits(db, reqRow.employee_id, reqRow.total_days);
        }
      }

      db.prepare(`
        UPDATE leave_requests
        SET status = ?, reviewed_by = ?, review_remarks = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ?
      `).run(nextStatus, actor.name, String(remarks || '').trim(), now, now, reqRow.id);

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    // LV-08: Recalculate affected dates immediately on approval!
    recalculateRange(db, {
      startDate: reqRow.start_date,
      endDate: reqRow.end_date,
      employeeId: reqRow.employee_id
    });

    // LV-07: Notify applicant (in-app bell + email)
    const applicantUser = db.prepare('SELECT id, email FROM users WHERE employee_id = ?').get(reqRow.employee_id);
    const verb = nextStatus === 'approved' ? 'Approved' : 'Rejected';
    const msg = `Your ${reqRow.is_half_day ? 'Half-Day ' : ''}${reqRow.leave_type_name} (${reqRow.start_date}${reqRow.end_date !== reqRow.start_date ? ` to ${reqRow.end_date}` : ''}, ${reqRow.total_days}d) was ${verb.toLowerCase()} by ${actor.name}.${remarks ? ` Remarks: ${remarks}` : ''}`;

    if (applicantUser) {
      notifyUsers(db, [applicantUser.id], `Leave ${verb}`, msg, reqRow.is_half_day ? 'half-day' : 'leaves');
    }
    queueEmail(db, reqRow.employee_email, `[HR Portal] Leave ${verb} — ${reqRow.leave_type_code}`, msg);

    logAudit(db, actor, `LEAVE_${nextStatus.toUpperCase()}`, 'leave_request', reqRow.id, `${reqRow.employee_name}: ${remarks}`, ip);
    return getLeaveRequestById(db, reqRow.id);
  }

  if (act === 'cancel') {
    const isSelf = actor.employee_id === reqRow.employee_id;
    if (actor.role !== 'admin' && !isSelf) {
      throw new HttpError(403, 'You can only cancel your own pending leave requests.');
    }
    if (actor.role !== 'admin' && !['pending', 'recommended'].includes(reqRow.status)) {
      throw new HttpError(400, 'Employees may only cancel pending requests (LV-06).');
    }
    if (!['pending', 'recommended', 'approved'].includes(reqRow.status)) {
      throw new HttpError(400, `Cannot cancel a "${reqRow.status}" leave request.`);
    }

    db.prepare(`
      UPDATE leave_requests
      SET status = 'cancelled', reviewed_by = ?, review_remarks = ?, reviewed_at = ?, updated_at = ?
      WHERE id = ?
    `).run(actor.name, String(remarks || 'Cancelled').trim(), now, now, reqRow.id);

    recalculateRange(db, {
      startDate: reqRow.start_date,
      endDate: reqRow.end_date,
      employeeId: reqRow.employee_id
    });

    logAudit(db, actor, 'LEAVE_CANCELLED', 'leave_request', reqRow.id, remarks, ip);
    return getLeaveRequestById(db, reqRow.id);
  }

  throw new HttpError(400, 'Invalid action. Use recommend, approve, reject, or cancel.');
}

// ==================== ATTENDANCE CORRECTIONS (COR-01..COR-05) ====================
function createAttendanceCorrection(db, payload, actor, ip = '127.0.0.1') {
  const employeeId = Number(payload.employee_id || actor?.employee_id);
  const attendanceDate = String(payload.attendance_date || '').trim();
  const correctionType = String(payload.correction_type || '').trim();
  const reason = String(payload.reason || '').trim();

  if (!employeeId || !attendanceDate || !reason) {
    throw new HttpError(400, 'Employee, attendance date, and reason are required.');
  }
  if (!['official_duty_late', 'wrong_missing_punch'].includes(correctionType)) {
    throw new HttpError(400, 'Correction type must be official_duty_late or wrong_missing_punch.');
  }
  const settings = getSettings(db);
  if (attendanceDate < settings.HR_DATA_FROM) {
    throw new HttpError(400, `Cannot request correction before ${settings.HR_DATA_FROM}.`);
  }

  const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(employeeId);
  if (!emp) throw new HttpError(404, 'Employee not found.');

  const res = db.prepare(`
    INSERT INTO attendance_corrections (
      employee_id, attendance_date, correction_type, requested_in, requested_out, od_minutes, reason, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)
  `).run(
    employeeId,
    attendanceDate,
    correctionType,
    payload.requested_in || null,
    payload.requested_out || null,
    Number(payload.od_minutes || 0),
    reason,
    nowDhakaSql()
  );
  const newId = Number(res.lastInsertRowid);

  // COR-04 & BR-15: Pending wrong_missing_punch temporarily restores auto half-day!
  recalculateRange(db, { startDate: attendanceDate, endDate: attendanceDate, employeeId });

  const admins = getSuperAdminUsers(db);
  notifyUsers(
    db,
    admins.map((a) => a.id),
    `Attendance Correction Request: ${emp.full_name}`,
    `${emp.full_name} requested ${correctionType.replace(/_/g, ' ')} on ${attendanceDate}.`,
    'corrections'
  );
  logAudit(db, actor, 'CORRECTION_REQUESTED', 'attendance_correction', newId, `${attendanceDate}: ${reason}`, ip);

  return db.prepare('SELECT * FROM attendance_corrections WHERE id = ?').get(newId);
}

function reviewAttendanceCorrection(db, id, { action, remarks = '' }, actor, ip = '127.0.0.1') {
  if (actor.role !== 'admin') {
    throw new HttpError(403, 'Only a Super Admin can approve or reject attendance corrections (COR-02).');
  }
  const corr = db.prepare('SELECT * FROM attendance_corrections WHERE id = ?').get(Number(id));
  if (!corr) throw new HttpError(404, 'Attendance correction not found.');
  if (corr.status !== 'pending') {
    throw new HttpError(400, `Correction is already "${corr.status}".`);
  }

  const act = String(action || '').toLowerCase();
  if (!['approve', 'reject'].includes(act)) {
    throw new HttpError(400, 'Action must be approve or reject.');
  }
  const nextStatus = act === 'approve' ? 'approved' : 'rejected';

  db.prepare(`
    UPDATE attendance_corrections
    SET status = ?, reviewed_by = ?, review_remarks = ?, reviewed_at = ?
    WHERE id = ?
  `).run(nextStatus, actor.name, String(remarks || '').trim(), nowDhakaSql(), corr.id);

  // COR-03 & BR-15: Recalculate date immediately (restores or re-deducts auto half-day & updates monthly late count)
  recalculateRange(db, {
    startDate: corr.attendance_date,
    endDate: corr.attendance_date,
    employeeId: corr.employee_id
  });

  // COR-02: Notify employee AND supervisor
  const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(corr.employee_id);
  const empUser = db.prepare('SELECT id, email FROM users WHERE employee_id = ?').get(corr.employee_id);
  const supUser = emp?.supervisor_id
    ? db.prepare('SELECT id, email FROM users WHERE employee_id = ?').get(emp.supervisor_id)
    : null;
  const msg = `Attendance correction for ${emp?.full_name} on ${corr.attendance_date} was ${nextStatus} by ${actor.name}.${remarks ? ` Remarks: ${remarks}` : ''}`;

  notifyUsers(db, [empUser?.id, supUser?.id], `Attendance Correction ${nextStatus}`, msg, 'corrections');
  if (emp?.email) queueEmail(db, emp.email, `[HR Portal] Correction ${nextStatus}`, msg);
  logAudit(db, actor, `CORRECTION_${nextStatus.toUpperCase()}`, 'attendance_correction', corr.id, msg, ip);

  return db.prepare('SELECT * FROM attendance_corrections WHERE id = ?').get(corr.id);
}

// ==================== STATION LEAVE / OFFICIAL DUTY (STL-01, BR-13) ====================
function createStationLeave(db, payload, actor, ip = '127.0.0.1') {
  const employeeId = Number(payload.employee_id || actor?.employee_id);
  const startDate = String(payload.start_date || '').trim();
  const endDate = String(payload.end_date || startDate).trim();
  const destination = String(payload.destination || '').trim();
  const purpose = String(payload.purpose || '').trim();

  if (!employeeId || !startDate || !destination || !purpose) {
    throw new HttpError(400, 'Employee, dates, destination, and purpose are required for Station Leave.');
  }
  if (endDate < startDate) throw new HttpError(400, 'End date cannot be earlier than start date.');

  const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(employeeId);
  if (!emp) throw new HttpError(404, 'Employee not found.');

  const res = db.prepare(`
    INSERT INTO station_leaves (employee_id, start_date, end_date, destination, purpose, is_night_stay, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
  `).run(employeeId, startDate, endDate, destination, purpose, payload.is_night_stay ? 1 : 0, nowDhakaSql());

  const newId = Number(res.lastInsertRowid);
  const admins = getSuperAdminUsers(db);
  notifyUsers(
    db,
    admins.map((a) => a.id),
    `Station Leave Request: ${emp.full_name}`,
    `${emp.full_name} requested Official Duty to ${destination} (${startDate} to ${endDate}).`,
    'station-leave'
  );
  logAudit(db, actor, 'STATION_LEAVE_REQUESTED', 'station_leave', newId, `${destination}: ${purpose}`, ip);
  return db.prepare('SELECT * FROM station_leaves WHERE id = ?').get(newId);
}

function reviewStationLeave(db, id, { action, remarks = '' }, actor, ip = '127.0.0.1') {
  if (actor.role !== 'admin') {
    throw new HttpError(403, 'Only a Super Admin can approve or reject station leave.');
  }
  const row = db.prepare('SELECT * FROM station_leaves WHERE id = ?').get(Number(id));
  if (!row) throw new HttpError(404, 'Station leave not found.');
  if (row.status !== 'pending') throw new HttpError(400, `Station leave is already "${row.status}".`);

  const nextStatus = String(action).toLowerCase() === 'approve' ? 'approved' : 'rejected';
  db.prepare(`
    UPDATE station_leaves
    SET status = ?, reviewed_by = ?, review_remarks = ?, reviewed_at = ?
    WHERE id = ?
  `).run(nextStatus, actor.name, String(remarks || '').trim(), nowDhakaSql(), row.id);

  if (nextStatus === 'approved') {
    recalculateRange(db, { startDate: row.start_date, endDate: row.end_date, employeeId: row.employee_id });
  }

  const empUser = db.prepare('SELECT id, email FROM users WHERE employee_id = ?').get(row.employee_id);
  const msg = `Station leave to ${row.destination} (${row.start_date} to ${row.end_date}) was ${nextStatus} by ${actor.name}.`;
  if (empUser) notifyUsers(db, [empUser.id], `Station Leave ${nextStatus}`, msg, 'station-leave');
  logAudit(db, actor, `STATION_LEAVE_${nextStatus.toUpperCase()}`, 'station_leave', row.id, msg, ip);

  return db.prepare('SELECT * FROM station_leaves WHERE id = ?').get(row.id);
}

function adjustLeaveBalance(db, payload, actor, ip = '127.0.0.1') {
  const employeeId = Number(payload.employee_id);
  const leaveTypeId = Number(payload.leave_type_id);
  const year = Number(payload.year) || Number(todayDhakaIso().slice(0, 4));
  const adjustmentDays = Number(payload.adjustment_days);

  if (!employeeId || !leaveTypeId || Number.isNaN(adjustmentDays) || adjustmentDays === 0) {
    throw new HttpError(400, 'Employee, leave type, and non-zero adjustment_days are required.');
  }
  const res = db.prepare(`
    INSERT INTO leave_balance_adjustments (employee_id, leave_type_id, year, adjustment_days, reason, adjusted_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(employeeId, leaveTypeId, year, adjustmentDays, String(payload.reason || 'HR adjustment').trim(), actor.name, nowDhakaSql());

  logAudit(db, actor, 'BALANCE_ADJUSTED', 'leave_balance_adjustment', res.lastInsertRowid, `Emp #${employeeId}: ${adjustmentDays}d`, ip);
  return { id: Number(res.lastInsertRowid), balance: getSingleBalance(db, employeeId, leaveTypeId, year) };
}

module.exports = {
  UPLOAD_DIR,
  calculateLeaveWorkingDays,
  getEmployeeBalances,
  getSingleBalance,
  checkLeaveOverlap,
  getLeaveRequestById,
  createLeaveRequest,
  reviewLeaveRequest,
  createAttendanceCorrection,
  reviewAttendanceCorrection,
  createStationLeave,
  reviewStationLeave,
  adjustLeaveBalance
};
