import {
  parseIsoDate,
  formatDisplayDate,
  timeToMinutes,
  formatTime12h,
  shiftMidpointHHMM,
  eachDateBetween,
  addDaysIso,
  todayDhakaIso,
  nowDhakaSql
} from './time.js';

export class HttpError extends Error {
  constructor(status, message, code = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function dbAll(db, sql, params = []) {
  const res = await db.prepare(sql).bind(...params).all();
  return res.results || [];
}

export async function dbFirst(db, sql, params = []) {
  return (await db.prepare(sql).bind(...params).first()) || null;
}

export async function dbRun(db, sql, params = []) {
  return db.prepare(sql).bind(...params).run();
}

export async function getSettings(db, env = {}) {
  const rows = await dbAll(db, 'SELECT key, value FROM system_settings');
  const map = {};
  for (const r of rows) map[r.key] = r.value;
  return {
    HR_DATA_FROM: map.HR_DATA_FROM || env.HR_DATA_FROM || '2026-11-01',
    HR_HALF_DAY_AFTER: map.HR_HALF_DAY_AFTER || env.HR_HALF_DAY_AFTER || '13:00',
    portal_title: map.portal_title || 'HR Portal — Consultants Limited',
    daily_email_time: map.daily_email_time || '09:30',
    backup_retention_days: Number(map.backup_retention_days || 30),
    smtp_sender: map.smtp_sender || 'hrms@egenconsultants.com',
    portal_restore_enabled: env.HR_ALLOW_PORTAL_RESTORE === 'true'
  };
}

export function getOrgWeekends(org) {
  return String(org?.weekends || '5,6')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => !Number.isNaN(n) && n >= 0 && n <= 6);
}

export function isWeekendDate(org, dateStr) {
  const dt = parseIsoDate(dateStr);
  return dt ? getOrgWeekends(org).includes(dt.getUTCDay()) : false;
}

export async function getHolidayOnDate(db, orgId, dateStr) {
  return dbFirst(
    db,
    `SELECT * FROM holidays WHERE holiday_date = ? AND holiday_type != 'optional' AND (organisation_id IS NULL OR organisation_id = ?) LIMIT 1`,
    [dateStr, orgId]
  );
}

export async function getEffectiveShiftForDate(db, emp, org, dateStr, settings) {
  const special = await dbFirst(
    db,
    `SELECT * FROM special_schedules WHERE is_active = 1 AND start_date <= ? AND end_date >= ? AND (organisation_id IS NULL OR organisation_id = ?) ORDER BY organisation_id DESC LIMIT 1`,
    [dateStr, dateStr, emp.organisation_id]
  );
  if (special) {
    return {
      name: special.name,
      start_time: special.start_time,
      end_time: special.end_time,
      grace_minutes: Number(special.grace_minutes ?? 15),
      midpoint: shiftMidpointHHMM(special.start_time, special.end_time),
      half_day_after: special.half_day_after || settings.HR_HALF_DAY_AFTER
    };
  }
  const shift = emp.shift_id ? await dbFirst(db, 'SELECT * FROM shifts WHERE id = ?', [emp.shift_id]) : null;
  const startTime = shift?.start_time || org?.shift_start || '09:00';
  const endTime = shift?.end_time || org?.shift_end || '18:00';
  return {
    name: shift?.name || 'Standard Shift',
    start_time: startTime,
    end_time: endTime,
    grace_minutes: Number(shift?.grace_minutes ?? org?.grace_minutes ?? 15),
    midpoint: shiftMidpointHHMM(startTime, endTime),
    half_day_after: settings.HR_HALF_DAY_AFTER || '13:00'
  };
}

export function isPlausiblePunchTime(punchTimeStr, dataStartDate) {
  const m = String(punchTimeStr || '').trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/);
  if (!m) return { ok: false };
  const datePart = m[1];
  const hhmm = m[2];
  const ss = m[3] || '00';
  if (!parseIsoDate(datePart)) return { ok: false };
  const [hh, mm] = hhmm.split(':').map(Number);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || Number(ss) > 59) return { ok: false };
  if (datePart < dataStartDate) return { ok: false };
  if (datePart > addDaysIso(todayDhakaIso(), 2)) return { ok: false };
  return { ok: true, punch_date: datePart, punch_hhmmss: `${hhmm}:${ss}`, punch_time: `${datePart} ${hhmm}:${ss}` };
}

export async function recalculateEmployeeDate(db, emp, org, dateStr, settings) {
  if (dateStr < settings.HR_DATA_FROM) return null;
  if (emp.leaving_date && dateStr > emp.leaving_date) {
    await dbRun(db, 'DELETE FROM daily_attendance WHERE employee_id = ? AND attendance_date = ?', [emp.id, dateStr]);
    return null;
  }
  if (emp.join_date && dateStr < emp.join_date) return null;

  const [shift, punches, approvedCorr, pendingWrongCorr, holiday, stationLeave, approvedFullLeave, approvedHalves, pendingHalf] = await Promise.all([
    getEffectiveShiftForDate(db, emp, org, dateStr, settings),
    dbAll(db, 'SELECT punch_hhmmss FROM attendance_events WHERE employee_id = ? AND punch_date = ? ORDER BY punch_hhmmss ASC', [emp.id, dateStr]),
    dbFirst(db, `SELECT * FROM attendance_corrections WHERE employee_id = ? AND attendance_date = ? AND status = 'approved' ORDER BY id DESC LIMIT 1`, [emp.id, dateStr]),
    dbFirst(db, `SELECT * FROM attendance_corrections WHERE employee_id = ? AND attendance_date = ? AND status = 'pending' AND correction_type = 'wrong_missing_punch' ORDER BY id DESC LIMIT 1`, [emp.id, dateStr]),
    getHolidayOnDate(db, emp.organisation_id, dateStr),
    dbFirst(db, `SELECT * FROM station_leaves WHERE employee_id = ? AND status = 'approved' AND start_date <= ? AND end_date >= ? LIMIT 1`, [emp.id, dateStr, dateStr]),
    dbFirst(db, `SELECT lr.*, lt.code AS leave_code FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.employee_id = ? AND lr.status = 'approved' AND lr.is_half_day = 0 AND lr.start_date <= ? AND lr.end_date >= ? LIMIT 1`, [emp.id, dateStr, dateStr]),
    dbAll(db, `SELECT lr.*, lt.code AS leave_code FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.employee_id = ? AND lr.status = 'approved' AND lr.is_half_day = 1 AND lr.start_date = ?`, [emp.id, dateStr]),
    dbFirst(db, `SELECT * FROM leave_requests WHERE employee_id = ? AND status IN ('pending','recommended') AND is_half_day = 1 AND start_date = ? LIMIT 1`, [emp.id, dateStr])
  ]);

  const shiftStartMin = timeToMinutes(shift.start_time);
  const shiftEndMin = timeToMinutes(shift.end_time);
  const shiftMidMin = timeToMinutes(shift.midpoint);
  const halfDayAfterMin = timeToMinutes(shift.half_day_after);

  const rawFirstIn = punches.length > 0 ? punches[0].punch_hhmmss : null;
  const rawLastOut = punches.length > 1 ? punches[punches.length - 1].punch_hhmmss : (punches.length === 1 ? punches[0].punch_hhmmss : null);

  let effectiveIn = rawFirstIn;
  let effectiveOut = punches.length > 1 ? rawLastOut : null;
  let odCreditMinutes = 0;
  const correctionId = approvedCorr?.id || pendingWrongCorr?.id || null;

  if (approvedCorr) {
    if (approvedCorr.requested_in) effectiveIn = approvedCorr.requested_in;
    if (approvedCorr.requested_out) effectiveOut = approvedCorr.requested_out;
    if (approvedCorr.correction_type === 'official_duty_late') odCreditMinutes = Number(approvedCorr.od_minutes || 0);
  }

  const weekend = isWeekendDate(org, dateStr);
  const isNonWorking = weekend || Boolean(holiday);
  const hasFirstHalf = approvedHalves.find((h) => h.half_day_session === 'first_half');
  const hasSecondHalf = approvedHalves.find((h) => h.half_day_session === 'second_half');

  const inMin = timeToMinutes(effectiveIn);
  const outMin = timeToMinutes(effectiveOut);
  const workedMinutes = inMin !== null && outMin !== null && outMin > inMin ? outMin - inMin : 0;

  let statusCode = 'A';
  let lateMinutes = 0;
  let earlyLeaveMinutes = 0;
  let isLate = 0;
  let isEarlyLeave = 0;
  let isHolidayWork = 0;
  let halfDayState = null;
  const leaveRequestId = approvedFullLeave?.id || hasFirstHalf?.id || hasSecondHalf?.id || null;
  const stationLeaveId = stationLeave?.id || null;
  let notes = '';
  const now = nowDhakaSql();

  const upsertAutoHd = async (st, covId = null, corId = null, noteTxt = '') => {
    await dbRun(
      db,
      `INSERT INTO half_day_leaves (employee_id, attendance_date, trigger_punch_time, deduction_days, status, covered_by_leave_id, correction_id, notes, updated_at)
       VALUES (?, ?, ?, 0.5, ?, ?, ?, ?, ?)
       ON CONFLICT(employee_id, attendance_date) DO UPDATE SET
         trigger_punch_time = excluded.trigger_punch_time,
         status = excluded.status,
         covered_by_leave_id = excluded.covered_by_leave_id,
         correction_id = excluded.correction_id,
         notes = excluded.notes,
         updated_at = excluded.updated_at`,
      [emp.id, dateStr, effectiveIn || rawFirstIn, st, covId, corId, noteTxt, now]
    );
  };

  if (isNonWorking) {
    if (effectiveIn) {
      statusCode = 'HW';
      isHolidayWork = 1;
      notes = holiday ? `Holiday work on ${holiday.name}` : 'Weekend work';
      const exp = addDaysIso(dateStr, Number(org?.rl_expiry_days || 90));
      await dbRun(
        db,
        `INSERT OR IGNORE INTO replacement_credits (employee_id, worked_date, credit_days, used_days, expires_on, status, is_night_stay, notes)
         VALUES (?, ?, 1.0, 0, ?, 'active', 0, ?)`,
        [emp.id, dateStr, exp, notes]
      );
    } else if (stationLeave) {
      statusCode = stationLeave.is_night_stay ? 'NL' : 'StL';
      notes = `Official Duty: ${stationLeave.destination}`;
    } else {
      statusCode = holiday ? 'H' : 'W';
      notes = holiday ? holiday.name : 'Weekend';
    }
  } else if (stationLeave) {
    statusCode = stationLeave.is_night_stay ? 'NL' : 'StL';
    notes = `Official Duty: ${stationLeave.destination}`;
    const exHd = await dbFirst(db, 'SELECT id FROM half_day_leaves WHERE employee_id = ? AND attendance_date = ?', [emp.id, dateStr]);
    if (exHd) await upsertAutoHd('cancelled', null, null, 'Covered by Station Leave');
  } else if (approvedFullLeave) {
    statusCode = approvedFullLeave.leave_code;
    notes = `Approved ${approvedFullLeave.leave_code}`;
    const exHd = await dbFirst(db, 'SELECT id FROM half_day_leaves WHERE employee_id = ? AND attendance_date = ?', [emp.id, dateStr]);
    if (exHd) await upsertAutoHd('covered', approvedFullLeave.id, null, `Covered by approved ${approvedFullLeave.leave_code}`);
  } else if (hasFirstHalf && hasSecondHalf) {
    statusCode = 'CL';
    halfDayState = 'both_halves';
    notes = 'Approved First + Second Half (1.0d CL)';
    const exHd = await dbFirst(db, 'SELECT id FROM half_day_leaves WHERE employee_id = ? AND attendance_date = ?', [emp.id, dateStr]);
    if (exHd) await upsertAutoHd('covered', hasFirstHalf.id, null, 'Covered by both halves');
  } else if (hasFirstHalf) {
    statusCode = 'HL1';
    halfDayState = 'manual_first_half';
    const exHd = await dbFirst(db, 'SELECT id FROM half_day_leaves WHERE employee_id = ? AND attendance_date = ?', [emp.id, dateStr]);
    if (exHd) await upsertAutoHd('covered', hasFirstHalf.id, null, 'Covered by approved First Half (BR-07)');
    if (inMin !== null && inMin > shiftMidMin + shift.grace_minutes) {
      lateMinutes = inMin - shiftMidMin;
      isLate = 1;
    }
    if (outMin !== null && outMin < shiftEndMin) {
      earlyLeaveMinutes = shiftEndMin - outMin;
      isEarlyLeave = 1;
    }
    notes = 'Manual First Half CL approved';
  } else if (hasSecondHalf) {
    statusCode = 'HL2';
    halfDayState = 'manual_second_half';
    if (inMin !== null) {
      if (inMin > shiftStartMin + shift.grace_minutes) {
        lateMinutes = Math.max(0, inMin - shiftStartMin - odCreditMinutes);
        isLate = lateMinutes > 0 ? 1 : 0;
      }
      if (inMin > halfDayAfterMin) {
        await upsertAutoHd('deducted', null, null, 'Late morning after 1:00 PM not covered by Second Half');
      }
    }
    if (outMin !== null && outMin < shiftMidMin) {
      earlyLeaveMinutes = shiftMidMin - outMin;
      isEarlyLeave = 1;
    }
    notes = 'Manual Second Half CL approved';
  } else if (inMin !== null) {
    if (inMin > halfDayAfterMin) {
      if (pendingWrongCorr) {
        await upsertAutoHd('correction_pending', null, pendingWrongCorr.id, 'Temporarily restored while correction pending');
        statusCode = 'CP';
        halfDayState = 'correction_pending';
        notes = 'Correction pending — auto half-day restored';
      } else {
        await upsertAutoHd('deducted', null, null, `First check-in at ${effectiveIn} after ${shift.half_day_after}`);
        statusCode = pendingHalf ? 'HLP' : 'HL';
        halfDayState = 'auto_deducted';
        lateMinutes = Math.max(0, inMin - shiftStartMin - odCreditMinutes);
        isLate = 1;
        notes = `Auto half-day (0.5d CL): first punch after ${shift.half_day_after}`;
      }
    } else {
      const prevHd = await dbFirst(db, 'SELECT id, status FROM half_day_leaves WHERE employee_id = ? AND attendance_date = ?', [emp.id, dateStr]);
      if (prevHd && ['deducted', 'correction_pending'].includes(prevHd.status)) {
        await upsertAutoHd('restored', null, approvedCorr?.id || null, 'Restored after correction');
      }
      const adjIn = inMin - odCreditMinutes;
      if (adjIn > shiftStartMin + shift.grace_minutes) {
        lateMinutes = adjIn - shiftStartMin;
        isLate = 1;
      }
      if (outMin !== null && outMin < shiftEndMin) {
        earlyLeaveMinutes = shiftEndMin - outMin;
        isEarlyLeave = 1;
      }
      if (pendingWrongCorr) statusCode = 'CP';
      else if (pendingHalf) statusCode = 'HLP';
      else if (workedMinutes > 0 && workedMinutes < 270 && outMin !== null) statusCode = isLate ? 'HD/L' : 'HD';
      else if (isLate && isEarlyLeave) statusCode = 'L/E';
      else if (isLate) statusCode = 'P/L';
      else if (isEarlyLeave) statusCode = 'E';
      else statusCode = 'P';
    }
  } else {
    if (pendingWrongCorr) { statusCode = 'CP'; notes = 'Missing punch correction pending'; }
    else if (pendingHalf) statusCode = 'HLP';
    else { statusCode = 'A'; notes = 'Absent / LWP'; }
  }

  await dbRun(
    db,
    `INSERT INTO daily_attendance (
      employee_id, attendance_date, raw_first_in, raw_last_out, effective_in, effective_out,
      shift_start, shift_end, shift_midpoint, status_code, late_minutes, early_leave_minutes,
      worked_minutes, od_credit_minutes, is_late, is_early_leave, is_holiday_work,
      half_day_state, correction_id, leave_request_id, station_leave_id, notes, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(employee_id, attendance_date) DO UPDATE SET
      raw_first_in = excluded.raw_first_in,
      raw_last_out = excluded.raw_last_out,
      effective_in = excluded.effective_in,
      effective_out = excluded.effective_out,
      shift_start = excluded.shift_start,
      shift_end = excluded.shift_end,
      shift_midpoint = excluded.shift_midpoint,
      status_code = excluded.status_code,
      late_minutes = excluded.late_minutes,
      early_leave_minutes = excluded.early_leave_minutes,
      worked_minutes = excluded.worked_minutes,
      od_credit_minutes = excluded.od_credit_minutes,
      is_late = excluded.is_late,
      is_early_leave = excluded.is_early_leave,
      is_holiday_work = excluded.is_holiday_work,
      half_day_state = excluded.half_day_state,
      correction_id = excluded.correction_id,
      leave_request_id = excluded.leave_request_id,
      station_leave_id = excluded.station_leave_id,
      notes = excluded.notes,
      updated_at = excluded.updated_at`,
    [
      emp.id, dateStr, rawFirstIn, rawLastOut, effectiveIn, effectiveOut,
      shift.start_time, shift.end_time, shift.midpoint, statusCode, lateMinutes, earlyLeaveMinutes,
      workedMinutes, odCreditMinutes, isLate, isEarlyLeave, isHolidayWork,
      halfDayState, correctionId, leaveRequestId, stationLeaveId, notes, now
    ]
  );

  return { employee_id: emp.id, attendance_date: dateStr, status_code: statusCode };
}

export async function syncMonthlyLateDeductions(db, emp, org, yearMonth) {
  const threshold = Math.max(1, Number(org?.late_threshold_days || 3));
  const perUnit = Number(org?.late_deduction_days || 1);
  const leaveCode = org?.late_deduction_leave_code || 'CL';
  const row = await dbFirst(
    db,
    `SELECT COUNT(*) AS cnt FROM daily_attendance WHERE employee_id = ? AND substr(attendance_date, 1, 7) = ? AND is_late = 1 AND status_code NOT IN ('HL', 'CP')`,
    [emp.id, yearMonth]
  );
  const cnt = Number(row?.cnt || 0);
  const ded = Number((Math.floor(cnt / threshold) * perUnit).toFixed(2));
  await dbRun(
    db,
    `INSERT INTO late_deductions (employee_id, year_month, late_days, threshold, deduction_days, leave_type_code, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(employee_id, year_month) DO UPDATE SET
       late_days = excluded.late_days, threshold = excluded.threshold,
       deduction_days = excluded.deduction_days, leave_type_code = excluded.leave_type_code, updated_at = excluded.updated_at`,
    [emp.id, yearMonth, cnt, threshold, ded, leaveCode, nowDhakaSql()]
  );
}

export async function recalculateRange(db, { startDate, endDate, employeeId = null, organisationId = null } = {}, env = {}) {
  const settings = await getSettings(db, env);
  const effStart = startDate && startDate >= settings.HR_DATA_FROM ? startDate : settings.HR_DATA_FROM;
  const effEnd = endDate || todayDhakaIso();
  if (effEnd < effStart) return { recalculated: 0 };

  let sql = 'SELECT * FROM employees WHERE 1=1';
  const params = [];
  if (employeeId) { sql += ' AND id = ?'; params.push(Number(employeeId)); }
  if (organisationId) { sql += ' AND organisation_id = ?'; params.push(Number(organisationId)); }

  const [emps, orgs] = await Promise.all([dbAll(db, sql, params), dbAll(db, 'SELECT * FROM organisations')]);
  const orgMap = new Map(orgs.map((o) => [o.id, o]));
  const dates = eachDateBetween(effStart, effEnd);
  const months = new Set(dates.map((d) => d.slice(0, 7)));

  let count = 0;
  for (const emp of emps) {
    const org = orgMap.get(emp.organisation_id);
    for (const d of dates) {
      const r = await recalculateEmployeeDate(db, emp, org, d, settings);
      if (r) count += 1;
    }
    for (const ym of months) {
      await syncMonthlyLateDeductions(db, emp, org, ym);
    }
  }
  await dbRun(db, `UPDATE replacement_credits SET status = 'expired' WHERE status = 'active' AND expires_on < ? AND used_days < credit_days`, [todayDhakaIso()]);
  return { recalculated: count, start_date: effStart, end_date: effEnd };
}

export function parseZKTecoDat(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out = [];
  for (const line of lines) {
    const parts = line.split(/\t+/);
    if (parts.length >= 2 && /\d{4}-\d{2}-\d{2}/.test(parts[1])) {
      out.push({ device_user_id: parts[0].trim(), punch_time: parts[1].trim(), in_out_state: parts[2]?.trim() || '0', verify_mode: parts[3]?.trim() || '1' });
    }
  }
  return out;
}

export function parseAttendanceCsv(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) throw new HttpError(400, 'CSV must have header and at least one row.');
  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const out = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].split(',').map((c) => c.trim());
    const row = {};
    headers.forEach((h, idx) => { row[h] = cols[idx] ?? ''; });
    const code = row.device_user_id || row.employee_code || row.employee_id || row.pin || '';
    if (row.punch_time || row.timestamp) {
      out.push({ device_user_id: code, punch_time: row.punch_time || row.timestamp, in_out_state: row.state || '0' });
    } else if (row.date || row.attendance_date) {
      const d = row.date || row.attendance_date;
      if (row.check_in) out.push({ device_user_id: code, punch_time: `${d} ${row.check_in.length === 5 ? `${row.check_in}:00` : row.check_in}`, in_out_state: '0' });
      if (row.check_out) out.push({ device_user_id: code, punch_time: `${d} ${row.check_out.length === 5 ? `${row.check_out}:00` : row.check_out}`, in_out_state: '1' });
    }
  }
  return out;
}

export async function ingestRawPunches(db, punches, { source = 'push', deviceSn = '', deviceId = null } = {}, env = {}) {
  const settings = await getSettings(db, env);
  const summary = { total: punches.length, inserted: 0, duplicates: 0, ignored_old_or_invalid: 0, unmatched: 0, recalculated_dates: 0 };
  const emps = await dbAll(db, 'SELECT * FROM employees');
  const empByCode = new Map();
  for (const e of emps) {
    empByCode.set(e.device_user_id, e);
    empByCode.set(e.employee_code, e);
  }
  const orgMap = new Map((await dbAll(db, 'SELECT * FROM organisations')).map((o) => [o.id, o]));
  const affected = new Map();

  for (const p of punches) {
    const devUser = String(p.device_user_id || p.employee_code || p.pin || '').trim();
    const rawTime = String(p.punch_time || '').trim();
    const chk = isPlausiblePunchTime(rawTime, settings.HR_DATA_FROM);
    if (!devUser || !chk.ok) {
      summary.ignored_old_or_invalid += 1;
      continue;
    }
    const emp = empByCode.get(devUser) || null;
    const refKey = `${devUser}|${chk.punch_time}`;
    const res = await dbRun(
      db,
      `INSERT OR IGNORE INTO attendance_events (device_id, device_sn, device_user_id, employee_id, punch_time, punch_date, punch_hhmmss, in_out_state, verify_mode, source, reference_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [deviceId, deviceSn, devUser, emp ? emp.id : null, chk.punch_time, chk.punch_date, chk.punch_hhmmss, String(p.in_out_state ?? '0'), String(p.verify_mode ?? '1'), source, refKey]
    );
    if (!res.meta?.changes) {
      summary.duplicates += 1;
    } else {
      summary.inserted += 1;
      if (!emp) summary.unmatched += 1;
      else affected.set(`${emp.id}|${chk.punch_date}`, { emp, date: chk.punch_date });
    }
  }

  const months = new Map();
  for (const { emp, date } of affected.values()) {
    await recalculateEmployeeDate(db, emp, orgMap.get(emp.organisation_id), date, settings);
    months.set(`${emp.id}|${date.slice(0, 7)}`, { emp, ym: date.slice(0, 7) });
    summary.recalculated_dates += 1;
  }
  for (const { emp, ym } of months.values()) {
    await syncMonthlyLateDeductions(db, emp, orgMap.get(emp.organisation_id), ym);
  }
  return summary;
}

export async function calculateLeaveWorkingDays(db, organisationId, startDate, endDate) {
  const s = parseIsoDate(startDate);
  const e = parseIsoDate(endDate);
  if (!s || !e) throw new HttpError(400, 'Valid start_date and end_date required.');
  if (e < s) throw new HttpError(400, 'End date cannot be earlier than start date.');
  const org = await dbFirst(db, 'SELECT * FROM organisations WHERE id = ?', [organisationId]);
  if (!org) throw new HttpError(404, 'Organisation not found.');

  const dates = eachDateBetween(startDate, endDate);
  const hols = await dbAll(db, `SELECT holiday_date, name FROM holidays WHERE holiday_date BETWEEN ? AND ? AND holiday_type != 'optional' AND (organisation_id IS NULL OR organisation_id = ?)`, [startDate, endDate, organisationId]);
  const holMap = new Map(hols.map((h) => [h.holiday_date, h.name]));

  const workingDates = [];
  const excludedDates = [];
  for (const d of dates) {
    if (isWeekendDate(org, d)) excludedDates.push({ date: d, reason: 'Weekend' });
    else if (holMap.has(d)) excludedDates.push({ date: d, reason: `Holiday: ${holMap.get(d)}` });
    else workingDates.push(d);
  }
  return { total_days: workingDates.length, working_dates: workingDates, excluded_dates: excludedDates };
}

export async function getEmployeeBalances(db, { year, employeeId = null, organisationId = null, departmentId = null, allowedEmployeeIds = null } = {}, env = {}) {
  const settings = await getSettings(db, env);
  const targetYear = Number(year) || Number(todayDhakaIso().slice(0, 4));
  const yearStart = `${targetYear}-01-01` < settings.HR_DATA_FROM ? settings.HR_DATA_FROM : `${targetYear}-01-01`;
  const yearEnd = `${targetYear}-12-31`;

  let empSql = `
    SELECT e.id, e.employee_code, e.full_name, e.email, e.designation, e.status, e.blood_group,
           e.organisation_id, o.name AS organisation_name, o.code AS organisation_code, o.cl_quota, o.sl_quota,
           e.department_id, d.name AS department_name, d.code AS department_code
    FROM employees e
    JOIN organisations o ON o.id = e.organisation_id
    JOIN departments d ON d.id = e.department_id
    WHERE 1=1
  `;
  const params = [];
  if (employeeId) { empSql += ' AND e.id = ?'; params.push(Number(employeeId)); }
  if (organisationId) { empSql += ' AND e.organisation_id = ?'; params.push(Number(organisationId)); }
  if (departmentId) { empSql += ' AND e.department_id = ?'; params.push(Number(departmentId)); }
  if (Array.isArray(allowedEmployeeIds)) {
    if (!allowedEmployeeIds.length) return { year: targetYear, leave_types: [], employees: [] };
    empSql += ` AND e.id IN (${allowedEmployeeIds.map(() => '?').join(',')})`;
    params.push(...allowedEmployeeIds);
  }
  empSql += ' ORDER BY o.name ASC, d.name ASC, e.full_name ASC';

  const [employees, leaveTypes, adjRows, reqRows, autoHdRows, lateRows, rlRows] = await Promise.all([
    dbAll(db, empSql, params),
    dbAll(db, 'SELECT * FROM leave_types WHERE is_active = 1 ORDER BY auto_deduct_priority ASC, name ASC'),
    dbAll(db, 'SELECT employee_id, leave_type_id, SUM(adjustment_days) AS adj_total FROM leave_balance_adjustments WHERE year = ? GROUP BY employee_id, leave_type_id', [targetYear]),
    dbAll(db, `SELECT employee_id, leave_type_id, status, SUM(total_days) AS days_sum FROM leave_requests WHERE start_date >= ? AND start_date <= ? AND status IN ('pending','recommended','approved') GROUP BY employee_id, leave_type_id, status`, [yearStart, yearEnd]),
    dbAll(db, `SELECT employee_id, SUM(deduction_days) AS hd_sum FROM half_day_leaves WHERE attendance_date >= ? AND attendance_date <= ? AND status = 'deducted' GROUP BY employee_id`, [yearStart, yearEnd]),
    dbAll(db, `SELECT employee_id, leave_type_code, SUM(deduction_days) AS ded_sum FROM late_deductions WHERE substr(year_month, 1, 4) = ? GROUP BY employee_id, leave_type_code`, [String(targetYear)]),
    dbAll(db, `SELECT employee_id, SUM(credit_days) AS earned_sum FROM replacement_credits WHERE status IN ('active','used') AND worked_date >= ? GROUP BY employee_id`, [settings.HR_DATA_FROM])
  ]);

  const adjMap = new Map(adjRows.map((r) => [`${r.employee_id}:${r.leave_type_id}`, Number(r.adj_total || 0)]));
  const appMap = new Map();
  const penMap = new Map();
  for (const r of reqRows) {
    const k = `${r.employee_id}:${r.leave_type_id}`;
    if (r.status === 'approved') appMap.set(k, (appMap.get(k) || 0) + Number(r.days_sum || 0));
    else penMap.set(k, (penMap.get(k) || 0) + Number(r.days_sum || 0));
  }
  const hdMap = new Map(autoHdRows.map((r) => [r.employee_id, Number(r.hd_sum || 0)]));
  const lateMap = new Map(lateRows.map((r) => [`${r.employee_id}:${r.leave_type_code}`, Number(r.ded_sum || 0)]));
  const rlMap = new Map(rlRows.map((r) => [r.employee_id, Number(r.earned_sum || 0)]));

  const empBalances = employees.map((emp) => ({
    ...emp,
    year: targetYear,
    balances: leaveTypes.map((lt) => {
      const k = `${emp.id}:${lt.id}`;
      let baseQuota = Number(lt.annual_quota || 0);
      if (lt.code === 'CL') baseQuota = Number(emp.cl_quota ?? lt.annual_quota);
      if (lt.code === 'SL') baseQuota = Number(emp.sl_quota ?? lt.annual_quota);
      if (lt.code === 'RL') baseQuota = rlMap.get(emp.id) || 0;
      const adjustment = adjMap.get(k) || 0;
      const approvedLeave = Number((appMap.get(k) || 0).toFixed(2));
      const pendingLeave = Number((penMap.get(k) || 0).toFixed(2));
      const autoHalfDays = lt.code === 'CL' ? Number((hdMap.get(emp.id) || 0).toFixed(2)) : 0;
      const lateDeduction = Number((lateMap.get(`${emp.id}:${lt.code}`) || 0).toFixed(2));
      const used = Number((approvedLeave + autoHalfDays + lateDeduction).toFixed(2));
      const allocated = lt.is_unlimited ? null : Number((baseQuota + adjustment).toFixed(2));
      const available = lt.is_unlimited ? null : Number((allocated - used - pendingLeave).toFixed(2));
      return {
        leave_type_id: lt.id, leave_type_code: lt.code, leave_type_name: lt.name, color: lt.color,
        is_paid: Boolean(lt.is_paid), is_unlimited: Boolean(lt.is_unlimited),
        base_quota: baseQuota, adjustment, allocated, approved_leave: approvedLeave,
        auto_half_days: autoHalfDays, late_deduction: lateDeduction, used, pending: pendingLeave, available
      };
    })
  }));

  return { year: targetYear, leave_types: leaveTypes, employees: empBalances };
}

export async function getLiveBoard(db, { date, organisationId = null, departmentId = null, allowedEmployeeIds = null } = {}) {
  const targetDate = date || todayDhakaIso();
  let sql = `
    SELECT e.id AS employee_id, e.employee_code, e.full_name, e.designation, e.blood_group, e.location,
           o.id AS organisation_id, o.name AS organisation_name, o.code AS organisation_code,
           d.id AS department_id, d.name AS department_name,
           da.effective_in, da.effective_out, da.raw_first_in, da.raw_last_out,
           da.status_code, da.late_minutes, da.worked_minutes, da.notes,
           (SELECT COUNT(*) FROM attendance_events ae WHERE ae.employee_id = e.id AND ae.punch_date = ?) AS punch_count
    FROM employees e
    JOIN organisations o ON o.id = e.organisation_id
    JOIN departments d ON d.id = e.department_id
    LEFT JOIN daily_attendance da ON da.employee_id = e.id AND da.attendance_date = ?
    WHERE e.status = 'active' AND (e.leaving_date IS NULL OR e.leaving_date >= ?)
  `;
  const params = [targetDate, targetDate, targetDate];
  if (organisationId) { sql += ' AND e.organisation_id = ?'; params.push(Number(organisationId)); }
  if (departmentId) { sql += ' AND e.department_id = ?'; params.push(Number(departmentId)); }
  if (Array.isArray(allowedEmployeeIds)) {
    if (!allowedEmployeeIds.length) {
      return { date: targetDate, counts: { total: 0, in_office: 0, checked_out: 0, on_leave: 0, station_leave: 0, absent: 0, off_day: 0 }, rows: [] };
    }
    sql += ` AND e.id IN (${allowedEmployeeIds.map(() => '?').join(',')})`;
    params.push(...allowedEmployeeIds);
  }
  sql += ' ORDER BY o.name ASC, d.name ASC, e.full_name ASC';

  const rows = (await dbAll(db, sql, params)).map((r) => {
    let liveState = 'absent';
    if (['CL', 'SL', 'RL'].includes(r.status_code)) liveState = 'on_leave';
    else if (['StL', 'NL'].includes(r.status_code)) liveState = 'station_leave';
    else if (['W', 'H'].includes(r.status_code)) liveState = 'off_day';
    else if (r.effective_in && r.effective_out && r.punch_count >= 2) liveState = 'checked_out';
    else if (r.effective_in) liveState = 'in_office';
    return { ...r, live_state: liveState };
  });

  return {
    date: targetDate,
    counts: {
      total: rows.length,
      in_office: rows.filter((r) => r.live_state === 'in_office').length,
      checked_out: rows.filter((r) => r.live_state === 'checked_out').length,
      on_leave: rows.filter((r) => r.live_state === 'on_leave').length,
      station_leave: rows.filter((r) => r.live_state === 'station_leave').length,
      absent: rows.filter((r) => r.live_state === 'absent').length,
      off_day: rows.filter((r) => r.live_state === 'off_day').length
    },
    rows
  };
}

// ==================== APPENDIX A REPORTS ====================
export const REPORT_CATALOGUE = [
  { id: 'daily_attendance', group: 'Attendance', title: 'Daily Attendance Report', formats: ['screen', 'csv', 'excel', 'pdf'] },
  { id: 'status_matrix', group: 'Attendance', title: 'Monthly Status Matrix (Day Codes)', formats: ['screen', 'csv', 'excel', 'pdf'] },
  { id: 'late_early', group: 'Attendance', title: 'Late In & Early Leave Report', formats: ['screen', 'csv', 'excel', 'pdf'] },
  { id: 'late_in_times', group: 'Attendance', title: 'Late In Times (Monthly Grid)', formats: ['screen', 'csv', 'excel', 'pdf'] },
  { id: 'duty_hours', group: 'Attendance', title: 'Duty Hour Details (with Manual Punches)', formats: ['screen', 'csv', 'excel', 'pdf'] },
  { id: 'lwp_absent', group: 'Attendance', title: 'LWP / Absent Report', formats: ['screen', 'csv', 'excel', 'pdf'] },
  { id: 'leave_status', group: 'Leave', title: 'Leave Status (CL / SL / RL & Half-Day)', formats: ['screen', 'csv', 'excel', 'pdf'] },
  { id: 'replacement_summary', group: 'Leave', title: 'Holiday Work & Replacement Leave Credits', formats: ['screen', 'csv', 'excel', 'pdf'] },
  { id: 'blood_group', group: 'Employee', title: 'Blood Group Directory', formats: ['screen', 'csv', 'excel', 'pdf'] },
  { id: 'holiday_calendar', group: 'Other', title: 'Holiday Calendar', formats: ['screen', 'csv', 'excel', 'pdf'] },
  { id: 'joining_leavers', group: 'Other', title: 'Joining & Leavers Register', formats: ['screen', 'csv', 'excel', 'pdf'] }
];

function applyScope(sql, params, f, alias = 'e') {
  let out = sql;
  if (f.organisation_id) { out += ` AND ${alias}.organisation_id = ?`; params.push(Number(f.organisation_id)); }
  if (f.department_id) { out += ` AND ${alias}.department_id = ?`; params.push(Number(f.department_id)); }
  if (f.employee_id) { out += ` AND ${alias}.id = ?`; params.push(Number(f.employee_id)); }
  if (Array.isArray(f.allowedEmployeeIds)) {
    if (!f.allowedEmployeeIds.length) out += ' AND 1=0';
    else { out += ` AND ${alias}.id IN (${f.allowedEmployeeIds.map(() => '?').join(',')})`; params.push(...f.allowedEmployeeIds); }
  }
  return out;
}

export async function generateReport(db, reportId, filters = {}) {
  const today = todayDhakaIso();
  const startDate = filters.start_date || `${today.slice(0, 7)}-01`;
  const endDate = filters.end_date || today;
  const meta = {
    report_id: reportId,
    company: 'Consultants Limited — HR Portal (HRMS)',
    start_date: startDate,
    end_date: endDate,
    generated_at: `${formatDisplayDate(today)} ${formatTime12h(nowDhakaSql())} (Asia/Dhaka)`
  };

  if (reportId === 'daily_attendance') {
    const params = [startDate, endDate];
    const sql = applyScope(`SELECT da.attendance_date, e.employee_code, e.full_name, o.code AS org_code, d.name AS dept_name, da.effective_in, da.effective_out, da.status_code, da.late_minutes, da.early_leave_minutes, da.worked_minutes, da.notes FROM daily_attendance da JOIN employees e ON e.id = da.employee_id JOIN organisations o ON o.id = e.organisation_id JOIN departments d ON d.id = e.department_id WHERE da.attendance_date BETWEEN ? AND ?`, params, filters) + ' ORDER BY da.attendance_date DESC, e.employee_code ASC';
    const rows = (await dbAll(db, sql, params)).map((r) => [formatDisplayDate(r.attendance_date), r.employee_code, r.full_name, r.org_code, r.dept_name, formatTime12h(r.effective_in), formatTime12h(r.effective_out), r.status_code, r.late_minutes > 0 ? `${r.late_minutes}m` : '—', r.early_leave_minutes > 0 ? `${r.early_leave_minutes}m` : '—', r.worked_minutes > 0 ? `${(r.worked_minutes / 60).toFixed(2)}h` : '—', r.notes || '']);
    return { title: 'Daily Attendance Report', meta, columns: ['Date', 'Emp ID', 'Name', 'Org', 'Department', 'In', 'Out', 'Code', 'Late', 'Early', 'Worked', 'Remarks'], rows };
  }

  if (reportId === 'status_matrix' || reportId === 'late_in_times') {
    const dates = eachDateBetween(startDate, endDate).slice(0, 31);
    const empParams = [];
    const empSql = applyScope('SELECT e.id, e.employee_code, e.full_name, o.code AS org_code FROM employees e JOIN organisations o ON o.id = e.organisation_id WHERE 1=1', empParams, filters) + ' ORDER BY o.code, e.employee_code';
    const [emps, attRows] = await Promise.all([
      dbAll(db, empSql, empParams),
      dbAll(db, 'SELECT employee_id, attendance_date, status_code, effective_in, is_late FROM daily_attendance WHERE attendance_date BETWEEN ? AND ?', [startDate, endDate])
    ]);
    const map = new Map(attRows.map((r) => [`${r.employee_id}|${r.attendance_date}`, r]));
    const columns = ['Emp ID', 'Employee Name', 'Org', ...dates.map((d) => d.slice(8, 10))];
    if (reportId === 'status_matrix') columns.push('P', 'Late', 'Leave', 'A'); else columns.push('Late Days');
    const rows = emps.map((emp) => {
      const cells = [emp.employee_code, emp.full_name, emp.org_code];
      let p = 0, l = 0, lv = 0, a = 0;
      for (const d of dates) {
        const rec = map.get(`${emp.id}|${d}`);
        if (reportId === 'status_matrix') {
          const code = rec?.status_code || '—';
          cells.push(code);
          if (['P', 'P/L', 'E', 'L/E', 'HD', 'HD/L', 'StL', 'HW'].includes(code)) p += 1;
          if (rec?.is_late) l += 1;
          if (['CL', 'SL', 'RL', 'HL', 'HL1', 'HL2'].includes(code)) lv += 1;
          if (code === 'A') a += 1;
        } else {
          if (rec?.is_late && rec.effective_in) { cells.push(formatTime12h(rec.effective_in)); l += 1; } else cells.push('—');
        }
      }
      if (reportId === 'status_matrix') cells.push(p, l, lv, a); else cells.push(l);
      return cells;
    });
    return { title: reportId === 'status_matrix' ? 'Monthly Status Matrix (Appendix C Codes)' : 'Late In Times (Monthly Grid)', meta, columns, rows };
  }

  if (reportId === 'late_early') {
    const params = [startDate, endDate];
    const sql = applyScope(`SELECT da.attendance_date, e.employee_code, e.full_name, o.code AS org_code, d.name AS dept_name, da.effective_in, da.effective_out, da.status_code, da.late_minutes, da.early_leave_minutes FROM daily_attendance da JOIN employees e ON e.id = da.employee_id JOIN organisations o ON o.id = e.organisation_id JOIN departments d ON d.id = e.department_id WHERE da.attendance_date BETWEEN ? AND ? AND (da.is_late = 1 OR da.is_early_leave = 1)`, params, filters) + ' ORDER BY da.attendance_date DESC';
    const rows = (await dbAll(db, sql, params)).map((r) => [formatDisplayDate(r.attendance_date), r.employee_code, r.full_name, r.org_code, r.dept_name, formatTime12h(r.effective_in), formatTime12h(r.effective_out), r.status_code, `${r.late_minutes} min`, `${r.early_leave_minutes} min`]);
    return { title: 'Late In & Early Leave Report', meta, columns: ['Date', 'Emp ID', 'Employee', 'Org', 'Department', 'In Time', 'Out Time', 'Status', 'Late By', 'Early By'], rows };
  }

  if (reportId === 'duty_hours') {
    const params = [startDate, endDate];
    const sql = applyScope(`SELECT da.attendance_date, e.employee_code, e.full_name, d.name AS dept_name, da.raw_first_in, da.raw_last_out, da.effective_in, da.effective_out, da.worked_minutes, da.od_credit_minutes, da.status_code FROM daily_attendance da JOIN employees e ON e.id = da.employee_id JOIN departments d ON d.id = e.department_id WHERE da.attendance_date BETWEEN ? AND ? AND (da.effective_in IS NOT NULL OR da.raw_first_in IS NOT NULL)`, params, filters) + ' ORDER BY da.attendance_date DESC';
    const rows = (await dbAll(db, sql, params)).map((r) => [formatDisplayDate(r.attendance_date), r.employee_code, r.full_name, r.dept_name, formatTime12h(r.raw_first_in), formatTime12h(r.raw_last_out), formatTime12h(r.effective_in), formatTime12h(r.effective_out), `${(r.worked_minutes / 60).toFixed(2)} hrs`, r.od_credit_minutes > 0 ? `+${r.od_credit_minutes}m` : '—', r.status_code]);
    return { title: 'Duty Hour Details (with Manual Punches)', meta, columns: ['Date', 'Emp ID', 'Employee', 'Department', 'Raw In', 'Raw Out', 'Effective In', 'Effective Out', 'Duty Hours', 'OD Credit', 'Code'], rows };
  }

  if (reportId === 'lwp_absent') {
    const params = [startDate, endDate];
    const sql = applyScope(`SELECT da.attendance_date, e.employee_code, e.full_name, o.code AS org_code, d.name AS dept_name, da.notes FROM daily_attendance da JOIN employees e ON e.id = da.employee_id JOIN organisations o ON o.id = e.organisation_id JOIN departments d ON d.id = e.department_id WHERE da.attendance_date BETWEEN ? AND ? AND da.status_code = 'A'`, params, filters) + ' ORDER BY da.attendance_date DESC';
    const rows = (await dbAll(db, sql, params)).map((r) => [formatDisplayDate(r.attendance_date), r.employee_code, r.full_name, r.org_code, r.dept_name, 'A (LWP)', r.notes || 'Unexplained absence']);
    return { title: 'LWP / Absent Report', meta, columns: ['Date', 'Emp ID', 'Employee', 'Org', 'Department', 'Status', 'Notes'], rows };
  }

  if (reportId === 'leave_status') {
    const params = [startDate, endDate];
    const sql = applyScope(`SELECT lr.start_date, lr.end_date, e.employee_code, e.full_name, o.code AS org_code, d.name AS dept_name, lt.code AS leave_code, lt.name AS leave_name, lr.is_half_day, lr.half_day_session, lr.session_start, lr.session_end, lr.total_days, lr.status, lr.recommended_by, lr.reviewed_by, lr.reason FROM leave_requests lr JOIN employees e ON e.id = lr.employee_id JOIN organisations o ON o.id = e.organisation_id JOIN departments d ON d.id = e.department_id JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.start_date BETWEEN ? AND ? AND lr.status != 'cancelled'`, params, filters) + ' ORDER BY lr.start_date DESC';
    const rows = (await dbAll(db, sql, params)).map((r) => [r.employee_code, r.full_name, r.org_code, r.dept_name, `${r.leave_name} (${r.leave_code})`, r.is_half_day ? `${r.half_day_session === 'first_half' ? '1st Half' : '2nd Half'} (${formatTime12h(r.session_start)}–${formatTime12h(r.session_end)})` : 'Full Day', `${formatDisplayDate(r.start_date)}${r.end_date !== r.start_date ? ` → ${formatDisplayDate(r.end_date)}` : ''}`, `${r.total_days}d`, r.status.toUpperCase(), r.reviewed_by || r.recommended_by || '—', r.reason]);
    return { title: 'Leave Status Report (All Types & Half-Day)', meta, columns: ['Emp ID', 'Employee', 'Org', 'Department', 'Type', 'Session', 'Dates', 'Days', 'Status', 'Approver', 'Reason'], rows };
  }

  if (reportId === 'replacement_summary') {
    const params = [];
    const sql = applyScope(`SELECT rc.worked_date, e.employee_code, e.full_name, o.code AS org_code, d.name AS dept_name, rc.credit_days, rc.used_days, rc.expires_on, rc.status, rc.is_night_stay, rc.notes FROM replacement_credits rc JOIN employees e ON e.id = rc.employee_id JOIN organisations o ON o.id = e.organisation_id JOIN departments d ON d.id = e.department_id WHERE 1=1`, params, filters) + ' ORDER BY rc.worked_date DESC';
    const rows = (await dbAll(db, sql, params)).map((r) => [formatDisplayDate(r.worked_date), r.employee_code, r.full_name, r.org_code, r.dept_name, `${r.credit_days}d`, `${r.used_days}d`, `${(r.credit_days - r.used_days).toFixed(1)}d`, formatDisplayDate(r.expires_on), r.is_night_stay ? 'Yes' : 'No', r.status.toUpperCase(), r.notes]);
    return { title: 'Holiday Work & Replacement Leave Credits', meta, columns: ['Worked Date', 'Emp ID', 'Employee', 'Org', 'Department', 'Earned', 'Used', 'Balance', 'Expires On', 'Night Stay', 'Status', 'Notes'], rows };
  }

  if (reportId === 'blood_group') {
    const params = [];
    const sql = applyScope(`SELECT e.employee_code, e.full_name, e.blood_group, o.name AS org_name, d.name AS dept_name, e.designation, e.phone, e.email FROM employees e JOIN organisations o ON o.id = e.organisation_id JOIN departments d ON d.id = e.department_id WHERE e.status = 'active'`, params, filters) + ' ORDER BY e.blood_group ASC, e.full_name ASC';
    const rows = (await dbAll(db, sql, params)).map((r) => [r.employee_code, r.full_name, r.blood_group || 'N/A', r.org_name, r.dept_name, r.designation, r.phone || '—', r.email]);
    return { title: 'Employee Blood Group Directory', meta, columns: ['Emp ID', 'Employee Name', 'Blood Group', 'Organisation', 'Department', 'Designation', 'Phone', 'Email'], rows };
  }

  if (reportId === 'holiday_calendar') {
    const yr = Number(startDate.slice(0, 4)) || 2027;
    const rows = (await dbAll(db, 'SELECT holiday_date, name, holiday_type, is_fixed FROM holidays WHERE year = ? ORDER BY holiday_date ASC', [yr])).map((r) => [formatDisplayDate(r.holiday_date), r.name, r.holiday_type, r.is_fixed ? 'Fixed Date' : 'Moon / Variable']);
    return { title: `Official Holiday Calendar (${yr})`, meta, columns: ['Date', 'Holiday Name', 'Category', 'Date Rule'], rows };
  }

  const params = [];
  const sql = applyScope(`SELECT e.employee_code, e.full_name, o.code AS org_code, d.name AS dept_name, e.designation, e.join_date, e.leaving_date, e.status FROM employees e JOIN organisations o ON o.id = e.organisation_id JOIN departments d ON d.id = e.department_id WHERE 1=1`, params, filters) + ' ORDER BY e.join_date DESC';
  const rows = (await dbAll(db, sql, params)).map((r) => [r.employee_code, r.full_name, r.org_code, r.dept_name, r.designation, formatDisplayDate(r.join_date), r.leaving_date ? formatDisplayDate(r.leaving_date) : '—', r.status === 'active' ? 'Active' : 'Left / Inactive']);
  return { title: 'Employee Joining & Leavers Register', meta, columns: ['Emp ID', 'Employee Name', 'Org', 'Department', 'Designation', 'Joining Date', 'Leaving Date', 'Status'], rows };
}

function csvEsc(v) { const s = String(v ?? ''); return /[,"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
function xmlEsc(v) { return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

export function formatAsCsv(rep) {
  return [rep.columns.map(csvEsc).join(','), ...rep.rows.map((r) => r.map(csvEsc).join(','))].join('\n');
}

export function formatAsExcelXml(rep) {
  const hdr = rep.columns.map((c) => `<Cell ss:StyleID="hdr"><Data ss:Type="String">${xmlEsc(c)}</Data></Cell>`).join('');
  const body = rep.rows.map((r) => `<Row>${r.map((v) => `<Cell><Data ss:Type="String">${xmlEsc(v)}</Data></Cell>`).join('')}</Row>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Styles><Style ss:ID="title"><Font ss:Bold="1" ss:Size="14"/></Style><Style ss:ID="hdr"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#1E3A8A" ss:Pattern="Solid"/></Style></Styles><Worksheet ss:Name="HRMS Report"><Table><Row><Cell ss:StyleID="title"><Data ss:Type="String">${xmlEsc(rep.meta.company)} — ${xmlEsc(rep.title)}</Data></Cell></Row><Row><Cell><Data ss:Type="String">Period: ${xmlEsc(rep.meta.start_date)} to ${xmlEsc(rep.meta.end_date)} | Generated: ${xmlEsc(rep.meta.generated_at)}</Data></Cell></Row><Row/><Row>${hdr}</Row>${body}</Table></Worksheet></Workbook>`;
}

export function formatAsPrintablePdfHtml(rep) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/><title>${xmlEsc(rep.title)}</title><style>@page{size:A4 landscape;margin:14mm 12mm 16mm;@bottom-right{content:"Page " counter(page) " of " counter(pages);font-size:9pt;color:#475569;}}body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#0f172a;margin:0;padding:18px;font-size:11px;}.hdr{display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #1e3a8a;padding-bottom:10px;margin-bottom:14px;}.mark{width:34px;height:34px;border-radius:8px;background:#1e3a8a;color:#fff;font-weight:800;display:flex;align-items:center;justify-content:center;font-size:13px;}h1{margin:0;font-size:16px;color:#1e3a8a;}table{width:100%;border-collapse:collapse;margin-top:8px;}th{background:#1e3a8a;color:#fff;padding:6px 8px;text-align:left;font-size:10px;text-transform:uppercase;}td{border-bottom:1px solid #cbd5e1;padding:5px 8px;}tr:nth-child(even) td{background:#f8fafc;}.no-print{margin-bottom:12px;display:flex;gap:8px;}.btn{padding:6px 12px;background:#2563eb;color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:600;}@media print{.no-print{display:none;}body{padding:0;}}</style></head><body><div class="no-print"><button class="btn" onclick="window.print()">Print / Save as PDF</button></div><div class="hdr"><div style="display:flex;align-items:center;gap:10px;"><div class="mark">HR</div><div><h1>${xmlEsc(rep.meta.company)}</h1><div><strong>${xmlEsc(rep.title)}</strong></div></div></div><div style="text-align:right;font-size:10.5px;"><div><strong>Period:</strong> ${xmlEsc(formatDisplayDate(rep.meta.start_date))} — ${xmlEsc(formatDisplayDate(rep.meta.end_date))}</div><div><strong>Generated:</strong> ${xmlEsc(rep.meta.generated_at)}</div><div><strong>Records:</strong> ${rep.rows.length}</div></div></div><table><thead><tr>${rep.columns.map((c) => `<th>${xmlEsc(c)}</th>`).join('')}</tr></thead><tbody>${rep.rows.length === 0 ? `<tr><td colspan="${rep.columns.length}" style="text-align:center;padding:18px;">No records found.</td></tr>` : rep.rows.map((r) => `<tr>${r.map((c) => `<td>${xmlEsc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></body></html>`;
}
