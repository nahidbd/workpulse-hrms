const {
  parseIsoDate,
  timeToMinutes,
  shiftMidpointHHMM,
  eachDateBetween,
  addDaysIso,
  todayDhakaIso,
  nowDhakaSql
} = require('../utils/time');
const { HttpError } = require('./authService');

function getSettings(db) {
  const rows = db.prepare('SELECT key, value FROM system_settings').all();
  const map = {};
  for (const r of rows) map[r.key] = r.value;
  return {
    HR_DATA_FROM: map.HR_DATA_FROM || '2026-11-01',
    HR_HALF_DAY_AFTER: map.HR_HALF_DAY_AFTER || '13:00',
    portal_title: map.portal_title || 'HR Portal — Consultants Limited',
    daily_email_time: map.daily_email_time || '09:30',
    backup_retention_days: Number(map.backup_retention_days || 30),
    smtp_sender: map.smtp_sender || 'hrms@egenconsultants.com',
    portal_restore_enabled: process.env.HR_ALLOW_PORTAL_RESTORE === 'true'
  };
}

function updateSettings(db, updates) {
  const allowed = new Set([
    'HR_DATA_FROM',
    'HR_HALF_DAY_AFTER',
    'portal_title',
    'daily_email_time',
    'backup_retention_days',
    'smtp_sender'
  ]);
  const stmt = db.prepare(`
    INSERT INTO system_settings (key, value, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
  `);
  for (const [k, v] of Object.entries(updates || {})) {
    if (!allowed.has(k)) continue;
    stmt.run(k, String(v ?? '').trim());
  }
  return getSettings(db);
}

function getOrgWeekends(org) {
  return String(org?.weekends || '5,6')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => !Number.isNaN(n) && n >= 0 && n <= 6);
}

function isWeekendDate(org, dateStr) {
  const dt = parseIsoDate(dateStr);
  if (!dt) return false;
  return getOrgWeekends(org).includes(dt.getUTCDay());
}

function getHolidayOnDate(db, orgId, dateStr) {
  // BR-16: Optional (religious) holidays are NOT counted as office holidays; taken as leave
  return db
    .prepare(`
      SELECT * FROM holidays
      WHERE holiday_date = ?
        AND holiday_type != 'optional'
        AND (organisation_id IS NULL OR organisation_id = ?)
      LIMIT 1
    `)
    .get(dateStr, orgId);
}

function getEffectiveShiftForDate(db, emp, org, dateStr, settings) {
  // Check special schedule override first (HOL-02, e.g. Ramadan hours)
  const special = db
    .prepare(`
      SELECT * FROM special_schedules
      WHERE is_active = 1
        AND start_date <= ? AND end_date >= ?
        AND (organisation_id IS NULL OR organisation_id = ?)
      ORDER BY organisation_id DESC
      LIMIT 1
    `)
    .get(dateStr, dateStr, emp.organisation_id);

  if (special) {
    return {
      name: special.name,
      start_time: special.start_time,
      end_time: special.end_time,
      grace_minutes: Number(special.grace_minutes ?? 15),
      midpoint: shiftMidpointHHMM(special.start_time, special.end_time),
      half_day_after: special.half_day_after || settings.HR_HALF_DAY_AFTER,
      is_special: true
    };
  }

  let shift = null;
  if (emp.shift_id) {
    shift = db.prepare('SELECT * FROM shifts WHERE id = ?').get(emp.shift_id);
  }
  const startTime = shift?.start_time || org?.shift_start || '09:00';
  const endTime = shift?.end_time || org?.shift_end || '18:00';
  const grace = Number(shift?.grace_minutes ?? org?.grace_minutes ?? 15);

  return {
    name: shift?.name || 'Standard Shift',
    start_time: startTime,
    end_time: endTime,
    grace_minutes: grace,
    midpoint: shiftMidpointHHMM(startTime, endTime),
    half_day_after: settings.HR_HALF_DAY_AFTER || '13:00',
    is_special: false
  };
}

function isPlausiblePunchTime(punchTimeStr, dataStartDate) {
  const m = String(punchTimeStr || '').trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/);
  if (!m) return { ok: false, reason: 'Invalid punch timestamp format' };
  const datePart = m[1];
  const hhmm = m[2];
  const ss = m[3] || '00';
  const dt = parseIsoDate(datePart);
  if (!dt) return { ok: false, reason: 'Invalid calendar date' };

  const [hh, mm] = hhmm.split(':').map(Number);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || Number(ss) > 59) {
    return { ok: false, reason: 'Implausible clock time' };
  }

  // ATT-03 & BR-01: Ignore punches before HR_DATA_FROM (2026-11-01)
  if (datePart < dataStartDate) {
    return { ok: false, reason: `Before data start date (${dataStartDate})` };
  }

  // Flag implausible future dates (> 2 days ahead of Asia/Dhaka today)
  const maxAllowed = addDaysIso(todayDhakaIso(), 2);
  if (datePart > maxAllowed) {
    return { ok: false, reason: `Implausible future date (${datePart})` };
  }

  return { ok: true, punch_date: datePart, punch_hhmmss: `${hhmm}:${ss}`, punch_time: `${datePart} ${hhmm}:${ss}` };
}

function recalculateEmployeeDate(db, emp, org, dateStr, settings) {
  // BR-01: Do not calculate before data start date
  if (dateStr < settings.HR_DATA_FROM) return null;

  // EMP-04: Leavers drop out of attendance after their leaving date; earlier records kept
  if (emp.leaving_date && dateStr > emp.leaving_date) {
    db.prepare('DELETE FROM daily_attendance WHERE employee_id = ? AND attendance_date = ?').run(emp.id, dateStr);
    return null;
  }
  // Do not count before joining date
  if (emp.join_date && dateStr < emp.join_date) {
    return null;
  }

  const shift = getEffectiveShiftForDate(db, emp, org, dateStr, settings);
  const shiftStartMin = timeToMinutes(shift.start_time);
  const shiftEndMin = timeToMinutes(shift.end_time);
  const shiftMidMin = timeToMinutes(shift.midpoint);
  const halfDayAfterMin = timeToMinutes(shift.half_day_after);

  // Raw punches for this employee and date (ATT-05: first punch = in, last = out)
  const punches = db
    .prepare(`
      SELECT punch_hhmmss FROM attendance_events
      WHERE employee_id = ? AND punch_date = ?
      ORDER BY punch_hhmmss ASC
    `)
    .all(emp.id, dateStr);

  const rawFirstIn = punches.length > 0 ? punches[0].punch_hhmmss : null;
  const rawLastOut = punches.length > 1 ? punches[punches.length - 1].punch_hhmmss : (punches.length === 1 ? punches[0].punch_hhmmss : null);

  // Check approved or pending attendance corrections (COR-03, COR-04, BR-15)
  const approvedCorr = db
    .prepare(`
      SELECT * FROM attendance_corrections
      WHERE employee_id = ? AND attendance_date = ? AND status = 'approved'
      ORDER BY id DESC LIMIT 1
    `)
    .get(emp.id, dateStr);

  const pendingWrongPunchCorr = db
    .prepare(`
      SELECT * FROM attendance_corrections
      WHERE employee_id = ? AND attendance_date = ?
        AND status = 'pending' AND correction_type = 'wrong_missing_punch'
      ORDER BY id DESC LIMIT 1
    `)
    .get(emp.id, dateStr);

  let effectiveIn = rawFirstIn;
  let effectiveOut = punches.length > 1 ? rawLastOut : null;
  let odCreditMinutes = 0;
  let correctionId = approvedCorr?.id || pendingWrongPunchCorr?.id || null;

  if (approvedCorr) {
    if (approvedCorr.requested_in) effectiveIn = approvedCorr.requested_in;
    if (approvedCorr.requested_out) effectiveOut = approvedCorr.requested_out;
    if (approvedCorr.correction_type === 'official_duty_late') {
      odCreditMinutes = Number(approvedCorr.od_minutes || 0);
    }
  }

  const weekend = isWeekendDate(org, dateStr);
  const holiday = getHolidayOnDate(db, emp.organisation_id, dateStr);
  const isNonWorkingDay = weekend || Boolean(holiday);

  // Approved Station Leave / Official Duty (STL-01, BR-13)
  const stationLeave = db
    .prepare(`
      SELECT * FROM station_leaves
      WHERE employee_id = ? AND status = 'approved'
        AND start_date <= ? AND end_date >= ?
      LIMIT 1
    `)
    .get(emp.id, dateStr, dateStr);

  // Leave requests covering this date (full-day & manual half-day)
  const approvedFullLeave = db
    .prepare(`
      SELECT lr.*, lt.code AS leave_code
      FROM leave_requests lr
      JOIN leave_types lt ON lt.id = lr.leave_type_id
      WHERE lr.employee_id = ? AND lr.status = 'approved'
        AND lr.is_half_day = 0
        AND lr.start_date <= ? AND lr.end_date >= ?
      LIMIT 1
    `)
    .get(emp.id, dateStr, dateStr);

  const approvedHalves = db
    .prepare(`
      SELECT lr.*, lt.code AS leave_code
      FROM leave_requests lr
      JOIN leave_types lt ON lt.id = lr.leave_type_id
      WHERE lr.employee_id = ? AND lr.status = 'approved'
        AND lr.is_half_day = 1 AND lr.start_date = ?
    `)
    .all(emp.id, dateStr);

  const pendingHalf = db
    .prepare(`
      SELECT lr.*
      FROM leave_requests lr
      WHERE lr.employee_id = ? AND lr.status IN ('pending', 'recommended')
        AND lr.is_half_day = 1 AND lr.start_date = ?
      LIMIT 1
    `)
    .get(emp.id, dateStr);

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
  let leaveRequestId = approvedFullLeave?.id || hasFirstHalf?.id || hasSecondHalf?.id || null;
  let stationLeaveId = stationLeave?.id || null;
  let notes = '';

  const upsertAutoHalfDay = (statusVal, coveredById = null, corrId = null, noteText = '') => {
    db.prepare(`
      INSERT INTO half_day_leaves (
        employee_id, attendance_date, trigger_punch_time, deduction_days, status, covered_by_leave_id, correction_id, notes, updated_at
      ) VALUES (?, ?, ?, 0.5, ?, ?, ?, ?, ?)
      ON CONFLICT(employee_id, attendance_date) DO UPDATE SET
        trigger_punch_time = excluded.trigger_punch_time,
        status = excluded.status,
        covered_by_leave_id = excluded.covered_by_leave_id,
        correction_id = excluded.correction_id,
        notes = excluded.notes,
        updated_at = excluded.updated_at
    `).run(emp.id, dateStr, effectiveIn || rawFirstIn, statusVal, coveredById, corrId, noteText, nowDhakaSql());
  };

  // Evaluate Day Status (Appendix C & Section 4 Business Rules)
  if (isNonWorkingDay) {
    if (effectiveIn) {
      // RL-01 & BR-12: Work on a weekend or holiday = Holiday Work (HW) -> earns Replacement Leave Credit!
      statusCode = 'HW';
      isHolidayWork = 1;
      notes = holiday ? `Holiday work on ${holiday.name}` : 'Weekend work';

      const expiryDate = addDaysIso(dateStr, Number(org?.rl_expiry_days || 90));
      db.prepare(`
        INSERT OR IGNORE INTO replacement_credits (employee_id, worked_date, credit_days, used_days, expires_on, status, is_night_stay, notes)
        VALUES (?, ?, 1.0, 0, ?, 'active', 0, ?)
      `).run(emp.id, dateStr, expiryDate, notes);
    } else if (stationLeave) {
      statusCode = stationLeave.is_night_stay ? 'NL' : 'StL';
      notes = `Station Leave: ${stationLeave.destination}`;
    } else {
      statusCode = holiday ? 'H' : 'W';
      notes = holiday ? holiday.name : 'Weekend';
    }
  } else if (stationLeave) {
    // STL-01 / BR-13: Official Duty counts as work, never leave
    statusCode = stationLeave.is_night_stay ? 'NL' : 'StL';
    notes = `Official Duty: ${stationLeave.destination}`;
    // Cover any earlier auto half-day
    const existingHd = db.prepare('SELECT id FROM half_day_leaves WHERE employee_id = ? AND attendance_date = ?').get(emp.id, dateStr);
    if (existingHd) upsertAutoHalfDay('cancelled', null, null, 'Covered by approved Station Leave');
  } else if (approvedFullLeave) {
    statusCode = ['CL', 'SL', 'RL'].includes(approvedFullLeave.leave_code) ? approvedFullLeave.leave_code : approvedFullLeave.leave_code;
    notes = `Approved ${approvedFullLeave.leave_code}`;
    // BR-07: Full-day leave replaces any auto half-day deduction
    const existingHd = db.prepare('SELECT id FROM half_day_leaves WHERE employee_id = ? AND attendance_date = ?').get(emp.id, dateStr);
    if (existingHd) upsertAutoHalfDay('covered', approvedFullLeave.id, null, `Covered by approved full-day ${approvedFullLeave.leave_code}`);
  } else if (hasFirstHalf && hasSecondHalf) {
    // BR-08: Two approved halves of one date = one full day of leave
    statusCode = 'CL';
    halfDayState = 'both_halves';
    notes = 'Approved First Half + Second Half (1.0 day CL)';
    const existingHd = db.prepare('SELECT id FROM half_day_leaves WHERE employee_id = ? AND attendance_date = ?').get(emp.id, dateStr);
    if (existingHd) upsertAutoHalfDay('covered', hasFirstHalf.id, null, 'Covered by both approved halves');
  } else if (hasFirstHalf) {
    // HD-06 & HD-07: First Half approved covers auto half-day; late only after shift midpoint + grace
    statusCode = 'HL1';
    halfDayState = 'manual_first_half';
    const existingHd = db.prepare('SELECT id FROM half_day_leaves WHERE employee_id = ? AND attendance_date = ?').get(emp.id, dateStr);
    if (existingHd) {
      upsertAutoHalfDay('covered', hasFirstHalf.id, null, 'Covered by approved First Half leave (BR-07)');
    }
    if (inMin !== null) {
      const lateBoundary = shiftMidMin + shift.grace_minutes;
      if (inMin > lateBoundary) {
        lateMinutes = inMin - shiftMidMin;
        isLate = 1;
      }
    }
    if (outMin !== null && outMin < shiftEndMin) {
      earlyLeaveMinutes = shiftEndMin - outMin;
      isEarlyLeave = 1;
    }
    notes = 'Manual First Half CL approved';
  } else if (hasSecondHalf) {
    // HD-06 & HD-07: Second Half does NOT cover late morning; early leave only before midpoint
    statusCode = 'HL2';
    halfDayState = 'manual_second_half';
    if (inMin !== null) {
      const lateBoundary = shiftStartMin + shift.grace_minutes;
      if (inMin > lateBoundary) {
        lateMinutes = Math.max(0, inMin - shiftStartMin - odCreditMinutes);
        isLate = lateMinutes > 0 ? 1 : 0;
      }
      if (inMin > halfDayAfterMin) {
        // Still triggers auto half-day if first punch after 1 PM since Second Half doesn't cover late morning (HD-06)
        upsertAutoHalfDay('deducted', null, null, 'Late arrival after 1:00 PM not covered by Second Half leave');
      }
    }
    if (outMin !== null && outMin < shiftMidMin) {
      earlyLeaveMinutes = shiftMidMin - outMin;
      isEarlyLeave = 1;
    }
    notes = 'Manual Second Half CL approved';
  } else if (inMin !== null) {
    // Working day with check-in punch
    // Check automatic half-day rule (HD-01 / BR-05): first check-in after HR_HALF_DAY_AFTER (1:00 PM)
    const triggeredAutoHalf = inMin > halfDayAfterMin;

    if (triggeredAutoHalf) {
      if (pendingWrongPunchCorr) {
        // COR-04 & BR-15: Pending wrong/missing punch correction restores auto half-day until reviewed
        upsertAutoHalfDay('correction_pending', null, pendingWrongPunchCorr.id, 'Restored temporarily while correction is pending');
        statusCode = 'CP';
        halfDayState = 'correction_pending';
        notes = 'Correction pending — auto half-day temporarily restored';
      } else {
        upsertAutoHalfDay('deducted', null, null, `First check-in at ${effectiveIn} after ${shift.half_day_after}`);
        statusCode = pendingHalf ? 'HLP' : 'HL';
        halfDayState = 'auto_deducted';
        lateMinutes = Math.max(0, inMin - shiftStartMin - odCreditMinutes);
        isLate = 1;
        notes = `Auto half-day (0.5d CL): first punch after ${shift.half_day_after}`;
      }
    } else {
      // If previously auto-deducted (e.g., before correction approved), mark restored!
      const prevAuto = db.prepare('SELECT id, status FROM half_day_leaves WHERE employee_id = ? AND attendance_date = ?').get(emp.id, dateStr);
      if (prevAuto && ['deducted', 'correction_pending'].includes(prevAuto.status)) {
        upsertAutoHalfDay('restored', null, approvedCorr?.id || null, 'Restored after correction / earlier punch');
      }

      // Compute late & early leave
      const effectiveInAdjusted = inMin - odCreditMinutes;
      if (effectiveInAdjusted > shiftStartMin + shift.grace_minutes) {
        lateMinutes = effectiveInAdjusted - shiftStartMin;
        isLate = 1;
      }
      if (outMin !== null && outMin < shiftEndMin) {
        earlyLeaveMinutes = shiftEndMin - outMin;
        isEarlyLeave = 1;
      }

      if (pendingWrongPunchCorr) {
        statusCode = 'CP';
      } else if (pendingHalf) {
        statusCode = 'HLP';
      } else if (workedMinutes > 0 && workedMinutes < 270 && outMin !== null) {
        statusCode = isLate ? 'HD/L' : 'HD';
      } else if (isLate && isEarlyLeave) {
        statusCode = 'L/E';
      } else if (isLate) {
        statusCode = 'P/L';
      } else if (isEarlyLeave) {
        statusCode = 'E';
      } else {
        statusCode = 'P';
      }
    }
  } else {
    // No punch on a working day
    if (pendingWrongPunchCorr) {
      statusCode = 'CP';
      notes = 'Missing punch correction pending';
    } else if (pendingHalf) {
      statusCode = 'HLP';
    } else {
      statusCode = 'A';
      notes = 'Absent / LWP';
    }
  }

  db.prepare(`
    INSERT INTO daily_attendance (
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
      updated_at = excluded.updated_at
  `).run(
    emp.id,
    dateStr,
    rawFirstIn,
    rawLastOut,
    effectiveIn,
    effectiveOut,
    shift.start_time,
    shift.end_time,
    shift.midpoint,
    statusCode,
    lateMinutes,
    earlyLeaveMinutes,
    workedMinutes,
    odCreditMinutes,
    isLate,
    isEarlyLeave,
    isHolidayWork,
    halfDayState,
    correctionId,
    leaveRequestId,
    stationLeaveId,
    notes,
    nowDhakaSql()
  );

  return { employee_id: emp.id, attendance_date: dateStr, status_code: statusCode };
}

function syncMonthlyLateDeductions(db, employeeId, yearMonth) {
  const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(employeeId);
  if (!emp) return null;
  const org = db.prepare('SELECT * FROM organisations WHERE id = ?').get(emp.organisation_id);
  const threshold = Math.max(1, Number(org?.late_threshold_days || 3));
  const perUnitDeduction = Number(org?.late_deduction_days || 1);
  const leaveCode = org?.late_deduction_leave_code || 'CL';

  // Count late days (P/L, L/E, HD/L) in this YYYY-MM (exclude HL which already deducts 0.5d)
  const cnt = db
    .prepare(`
      SELECT COUNT(*) AS cnt FROM daily_attendance
      WHERE employee_id = ?
        AND substr(attendance_date, 1, 7) = ?
        AND is_late = 1
        AND status_code NOT IN ('HL', 'CP')
    `)
    .get(employeeId, yearMonth).cnt;

  const units = Math.floor(cnt / threshold);
  const deductionDays = Number((units * perUnitDeduction).toFixed(2));

  db.prepare(`
    INSERT INTO late_deductions (employee_id, year_month, late_days, threshold, deduction_days, leave_type_code, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(employee_id, year_month) DO UPDATE SET
      late_days = excluded.late_days,
      threshold = excluded.threshold,
      deduction_days = excluded.deduction_days,
      leave_type_code = excluded.leave_type_code,
      updated_at = excluded.updated_at
  `).run(employeeId, yearMonth, cnt, threshold, deductionDays, leaveCode, nowDhakaSql());

  return { employee_id: employeeId, year_month: yearMonth, late_days: cnt, deduction_days: deductionDays };
}

function syncReplacementExpiry(db) {
  const today = todayDhakaIso();
  db.prepare(`
    UPDATE replacement_credits
    SET status = 'expired'
    WHERE status = 'active' AND expires_on < ? AND used_days < credit_days
  `).run(today);
}

function recalculateRange(db, { startDate, endDate, employeeId = null, organisationId = null } = {}) {
  const settings = getSettings(db);
  const effectiveStart = startDate && startDate >= settings.HR_DATA_FROM ? startDate : settings.HR_DATA_FROM;
  const effectiveEnd = endDate || todayDhakaIso();
  if (effectiveEnd < effectiveStart) return { recalculated: 0 };

  let empSql = 'SELECT * FROM employees WHERE 1=1';
  const params = [];
  if (employeeId) {
    empSql += ' AND id = ?';
    params.push(Number(employeeId));
  }
  if (organisationId) {
    empSql += ' AND organisation_id = ?';
    params.push(Number(organisationId));
  }
  const employees = db.prepare(empSql).all(...params);
  const orgRows = db.prepare('SELECT * FROM organisations').all();
  const orgMap = new Map(orgRows.map((o) => [o.id, o]));

  const dates = eachDateBetween(effectiveStart, effectiveEnd);
  const affectedMonths = new Set(dates.map((d) => d.slice(0, 7)));

  let count = 0;
  for (const emp of employees) {
    const org = orgMap.get(emp.organisation_id);
    for (const d of dates) {
      const res = recalculateEmployeeDate(db, emp, org, d, settings);
      if (res) count += 1;
    }
    for (const ym of affectedMonths) {
      syncMonthlyLateDeductions(db, emp.id, ym);
    }
  }
  syncReplacementExpiry(db);
  return { recalculated: count, start_date: effectiveStart, end_date: effectiveEnd };
}

// Ingest immutable raw punches from ADMS push, UDP pull, or CSV/.dat file import (ATT-01..ATT-04, ATT-10)
function ingestRawPunches(db, punches, { source = 'push', deviceSn = '', deviceId = null } = {}) {
  const settings = getSettings(db);
  const summary = {
    total: punches.length,
    inserted: 0,
    duplicates: 0,
    ignored_old_or_invalid: 0,
    unmatched: 0,
    recalculated_dates: 0,
    errors: []
  };

  const findEmp = db.prepare('SELECT id FROM employees WHERE device_user_id = ? OR employee_code = ? LIMIT 1');
  const insEvt = db.prepare(`
    INSERT OR IGNORE INTO attendance_events (
      device_id, device_sn, device_user_id, employee_id, punch_time, punch_date, punch_hhmmss,
      in_out_state, verify_mode, source, reference_key
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const affectedEmpDates = new Map();

  for (let i = 0; i < punches.length; i += 1) {
    const p = punches[i];
    const devUser = String(p.device_user_id || p.employee_code || p.pin || '').trim();
    const rawTime = String(p.punch_time || (p.date && p.time ? `${p.date} ${p.time}` : '')).trim();
    if (!devUser || !rawTime) {
      summary.ignored_old_or_invalid += 1;
      continue;
    }

    const check = isPlausiblePunchTime(rawTime, settings.HR_DATA_FROM);
    if (!check.ok) {
      summary.ignored_old_or_invalid += 1;
      continue;
    }

    const emp = findEmp.get(devUser, devUser);
    const refKey = `${devUser}|${check.punch_time}`;

    const res = insEvt.run(
      deviceId || p.device_id || null,
      deviceSn || p.device_sn || '',
      devUser,
      emp ? emp.id : null,
      check.punch_time,
      check.punch_date,
      check.punch_hhmmss,
      String(p.in_out_state ?? '0'),
      String(p.verify_mode ?? '1'),
      source,
      refKey
    );

    if (res.changes === 0) {
      summary.duplicates += 1;
    } else {
      summary.inserted += 1;
      if (!emp) {
        summary.unmatched += 1;
      } else {
        const key = `${emp.id}|${check.punch_date}`;
        affectedEmpDates.set(key, { employee_id: emp.id, date: check.punch_date });
      }
    }
  }

  // Recalculate affected employee+date pairs immediately
  const orgMap = new Map(db.prepare('SELECT * FROM organisations').all().map((o) => [o.id, o]));
  const empCache = new Map();
  const monthsToSync = new Set();

  for (const { employee_id, date } of affectedEmpDates.values()) {
    let emp = empCache.get(employee_id);
    if (!emp) {
      emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(employee_id);
      empCache.set(employee_id, emp);
    }
    if (!emp) continue;
    recalculateEmployeeDate(db, emp, orgMap.get(emp.organisation_id), date, settings);
    monthsToSync.add(`${employee_id}|${date.slice(0, 7)}`);
    summary.recalculated_dates += 1;
  }

  for (const pair of monthsToSync) {
    const [eid, ym] = pair.split('|');
    syncMonthlyLateDeductions(db, Number(eid), ym);
  }

  return summary;
}

// Parse ZKTeco ADMS / .dat tab-separated lines (PIN\tYYYY-MM-DD HH:MM:SS\tstatus\tverify)
function parseZKTecoDat(text) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const punches = [];
  for (const line of lines) {
    const parts = line.split(/\t+/);
    if (parts.length >= 2 && /\d{4}-\d{2}-\d{2}/.test(parts[1])) {
      punches.push({
        device_user_id: parts[0].trim(),
        punch_time: parts[1].trim(),
        in_out_state: parts[2]?.trim() || '0',
        verify_mode: parts[3]?.trim() || '1'
      });
    }
  }
  return punches;
}

function parseAttendanceCsv(text) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    throw new HttpError(400, 'CSV file must contain a header row and at least one punch row.');
  }
  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const punches = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].split(',').map((c) => c.trim());
    const row = {};
    headers.forEach((h, idx) => {
      row[h] = cols[idx] ?? '';
    });
    const code = row.device_user_id || row.employee_code || row.employee_id || row.pin || '';
    if (row.punch_time || row.timestamp) {
      punches.push({ device_user_id: code, punch_time: row.punch_time || row.timestamp, in_out_state: row.state || '0' });
    } else if (row.date || row.attendance_date) {
      const d = row.date || row.attendance_date;
      if (row.check_in) punches.push({ device_user_id: code, punch_time: `${d} ${row.check_in.length === 5 ? `${row.check_in}:00` : row.check_in}`, in_out_state: '0' });
      if (row.check_out) punches.push({ device_user_id: code, punch_time: `${d} ${row.check_out.length === 5 ? `${row.check_out}:00` : row.check_out}`, in_out_state: '1' });
    }
  }
  return punches;
}

function getLiveBoard(db, { date, organisationId = null, departmentId = null, allowedEmployeeIds = null } = {}) {
  const targetDate = date || todayDhakaIso();
  // Ensure daily attendance exists for targetDate
  recalculateRange(db, { startDate: targetDate, endDate: targetDate, organisationId });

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
    WHERE e.status = 'active'
      AND (e.leaving_date IS NULL OR e.leaving_date >= ?)
  `;
  const params = [targetDate, targetDate, targetDate];

  if (organisationId) {
    sql += ' AND e.organisation_id = ?';
    params.push(Number(organisationId));
  }
  if (departmentId) {
    sql += ' AND e.department_id = ?';
    params.push(Number(departmentId));
  }
  if (Array.isArray(allowedEmployeeIds)) {
    if (!allowedEmployeeIds.length) {
      return { date: targetDate, counts: { in_office: 0, checked_out: 0, on_leave: 0, station_leave: 0, absent: 0 }, rows: [] };
    }
    sql += ` AND e.id IN (${allowedEmployeeIds.map(() => '?').join(',')})`;
    params.push(...allowedEmployeeIds);
  }
  sql += ' ORDER BY o.name ASC, d.name ASC, e.full_name ASC';

  const rows = db.prepare(sql).all(...params).map((r) => {
    let liveState = 'absent';
    if (['CL', 'SL', 'RL'].includes(r.status_code)) liveState = 'on_leave';
    else if (['StL', 'NL'].includes(r.status_code)) liveState = 'station_leave';
    else if (['W', 'H'].includes(r.status_code)) liveState = 'off_day';
    else if (r.effective_in && r.effective_out && r.punch_count >= 2) liveState = 'checked_out';
    else if (r.effective_in) liveState = 'in_office';
    return { ...r, live_state: liveState };
  });

  const counts = {
    total: rows.length,
    in_office: rows.filter((r) => r.live_state === 'in_office').length,
    checked_out: rows.filter((r) => r.live_state === 'checked_out').length,
    on_leave: rows.filter((r) => r.live_state === 'on_leave').length,
    station_leave: rows.filter((r) => r.live_state === 'station_leave').length,
    absent: rows.filter((r) => r.live_state === 'absent').length,
    off_day: rows.filter((r) => r.live_state === 'off_day').length
  };

  return { date: targetDate, counts, rows };
}

module.exports = {
  getSettings,
  updateSettings,
  getOrgWeekends,
  isWeekendDate,
  getHolidayOnDate,
  getEffectiveShiftForDate,
  isPlausiblePunchTime,
  recalculateEmployeeDate,
  syncMonthlyLateDeductions,
  syncReplacementExpiry,
  recalculateRange,
  ingestRawPunches,
  parseZKTecoDat,
  parseAttendanceCsv,
  getLiveBoard
};
