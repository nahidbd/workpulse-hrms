const {
  formatDisplayDate,
  formatTime12h,
  eachDateBetween,
  todayDhakaIso,
  nowDhakaSql
} = require('../utils/time');
const { recalculateRange } = require('./attendanceEngine');

const REPORT_CATALOGUE = [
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

function applyEmpScope(sql, params, { organisationId, departmentId, employeeId, allowedEmployeeIds }, alias = 'e') {
  let out = sql;
  if (organisationId) {
    out += ` AND ${alias}.organisation_id = ?`;
    params.push(Number(organisationId));
  }
  if (departmentId) {
    out += ` AND ${alias}.department_id = ?`;
    params.push(Number(departmentId));
  }
  if (employeeId) {
    out += ` AND ${alias}.id = ?`;
    params.push(Number(employeeId));
  }
  if (Array.isArray(allowedEmployeeIds)) {
    if (!allowedEmployeeIds.length) {
      out += ' AND 1=0';
    } else {
      out += ` AND ${alias}.id IN (${allowedEmployeeIds.map(() => '?').join(',')})`;
      params.push(...allowedEmployeeIds);
    }
  }
  return out;
}

function generateReport(db, reportId, filters = {}) {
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

  if (['daily_attendance', 'status_matrix', 'late_early', 'late_in_times', 'duty_hours', 'lwp_absent'].includes(reportId)) {
    recalculateRange(db, {
      startDate,
      endDate,
      employeeId: filters.employee_id || null,
      organisationId: filters.organisation_id || null
    });
  }

  if (reportId === 'daily_attendance') {
    let sql = `
      SELECT da.attendance_date, e.employee_code, e.full_name, o.code AS org_code, d.name AS dept_name,
             da.effective_in, da.effective_out, da.status_code, da.late_minutes, da.early_leave_minutes,
             da.worked_minutes, da.notes
      FROM daily_attendance da
      JOIN employees e ON e.id = da.employee_id
      JOIN organisations o ON o.id = e.organisation_id
      JOIN departments d ON d.id = e.department_id
      WHERE da.attendance_date BETWEEN ? AND ?
    `;
    const params = [startDate, endDate];
    sql = applyEmpScope(sql, params, filters);
    sql += ' ORDER BY da.attendance_date DESC, o.code ASC, e.employee_code ASC';
    const rows = db.prepare(sql).all(...params).map((r) => [
      formatDisplayDate(r.attendance_date),
      r.employee_code,
      r.full_name,
      r.org_code,
      r.dept_name,
      formatTime12h(r.effective_in),
      formatTime12h(r.effective_out),
      r.status_code,
      r.late_minutes > 0 ? `${r.late_minutes}m` : '—',
      r.early_leave_minutes > 0 ? `${r.early_leave_minutes}m` : '—',
      r.worked_minutes > 0 ? `${(r.worked_minutes / 60).toFixed(2)}h` : '—',
      r.notes || ''
    ]);
    return {
      title: 'Daily Attendance Report',
      meta,
      columns: ['Date', 'Emp ID', 'Name', 'Org', 'Department', 'In', 'Out', 'Code', 'Late', 'Early', 'Worked', 'Remarks'],
      rows
    };
  }

  if (reportId === 'status_matrix' || reportId === 'late_in_times') {
    const dates = eachDateBetween(startDate, endDate).slice(0, 31);
    let empSql = `
      SELECT e.id, e.employee_code, e.full_name, o.code AS org_code, d.name AS dept_name
      FROM employees e
      JOIN organisations o ON o.id = e.organisation_id
      JOIN departments d ON d.id = e.department_id
      WHERE 1=1
    `;
    const empParams = [];
    empSql = applyEmpScope(empSql, empParams, filters);
    empSql += ' ORDER BY o.code ASC, e.employee_code ASC';
    const emps = db.prepare(empSql).all(...empParams);

    const attRows = db
      .prepare('SELECT employee_id, attendance_date, status_code, effective_in, is_late FROM daily_attendance WHERE attendance_date BETWEEN ? AND ?')
      .all(startDate, endDate);
    const map = new Map(attRows.map((r) => [`${r.employee_id}|${r.attendance_date}`, r]));

    const columns = ['Emp ID', 'Employee Name', 'Org', ...dates.map((d) => d.slice(8, 10))];
    if (reportId === 'status_matrix') columns.push('P', 'Late', 'Leave', 'A');
    else columns.push('Late Days');

    const rows = emps.map((emp) => {
      const cells = [emp.employee_code, emp.full_name, emp.org_code];
      let pCnt = 0;
      let lateCnt = 0;
      let lvCnt = 0;
      let aCnt = 0;
      for (const d of dates) {
        const rec = map.get(`${emp.id}|${d}`);
        if (reportId === 'status_matrix') {
          const code = rec?.status_code || '—';
          cells.push(code);
          if (['P', 'P/L', 'E', 'L/E', 'HD', 'HD/L', 'StL', 'HW'].includes(code)) pCnt += 1;
          if (rec?.is_late) lateCnt += 1;
          if (['CL', 'SL', 'RL', 'HL', 'HL1', 'HL2'].includes(code)) lvCnt += 1;
          if (code === 'A') aCnt += 1;
        } else {
          if (rec?.is_late && rec.effective_in) {
            cells.push(formatTime12h(rec.effective_in));
            lateCnt += 1;
          } else {
            cells.push('—');
          }
        }
      }
      if (reportId === 'status_matrix') cells.push(pCnt, lateCnt, lvCnt, aCnt);
      else cells.push(lateCnt);
      return cells;
    });

    return {
      title: reportId === 'status_matrix' ? 'Monthly Status Matrix (Appendix C Codes)' : 'Late In Times (Monthly Grid)',
      meta,
      columns,
      rows
    };
  }

  if (reportId === 'late_early') {
    let sql = `
      SELECT da.attendance_date, e.employee_code, e.full_name, o.code AS org_code, d.name AS dept_name,
             da.effective_in, da.effective_out, da.status_code, da.late_minutes, da.early_leave_minutes
      FROM daily_attendance da
      JOIN employees e ON e.id = da.employee_id
      JOIN organisations o ON o.id = e.organisation_id
      JOIN departments d ON d.id = e.department_id
      WHERE da.attendance_date BETWEEN ? AND ?
        AND (da.is_late = 1 OR da.is_early_leave = 1)
    `;
    const params = [startDate, endDate];
    sql = applyEmpScope(sql, params, filters);
    sql += ' ORDER BY da.attendance_date DESC, e.employee_code ASC';
    const rows = db.prepare(sql).all(...params).map((r) => [
      formatDisplayDate(r.attendance_date),
      r.employee_code,
      r.full_name,
      r.org_code,
      r.dept_name,
      formatTime12h(r.effective_in),
      formatTime12h(r.effective_out),
      r.status_code,
      `${r.late_minutes} min`,
      `${r.early_leave_minutes} min`
    ]);
    return {
      title: 'Late In & Early Leave Report',
      meta,
      columns: ['Date', 'Emp ID', 'Employee', 'Org', 'Department', 'In Time', 'Out Time', 'Status', 'Late By', 'Early By'],
      rows
    };
  }

  if (reportId === 'duty_hours') {
    let sql = `
      SELECT da.attendance_date, e.employee_code, e.full_name, d.name AS dept_name,
             da.raw_first_in, da.raw_last_out, da.effective_in, da.effective_out,
             da.worked_minutes, da.od_credit_minutes, da.status_code
      FROM daily_attendance da
      JOIN employees e ON e.id = da.employee_id
      JOIN departments d ON d.id = e.department_id
      WHERE da.attendance_date BETWEEN ? AND ?
        AND (da.effective_in IS NOT NULL OR da.raw_first_in IS NOT NULL)
    `;
    const params = [startDate, endDate];
    sql = applyEmpScope(sql, params, filters);
    sql += ' ORDER BY da.attendance_date DESC, e.employee_code ASC';
    const rows = db.prepare(sql).all(...params).map((r) => [
      formatDisplayDate(r.attendance_date),
      r.employee_code,
      r.full_name,
      r.dept_name,
      formatTime12h(r.raw_first_in),
      formatTime12h(r.raw_last_out),
      formatTime12h(r.effective_in),
      formatTime12h(r.effective_out),
      `${(r.worked_minutes / 60).toFixed(2)} hrs`,
      r.od_credit_minutes > 0 ? `+${r.od_credit_minutes} min` : '—',
      r.status_code
    ]);
    return {
      title: 'Duty Hour Details (with Manual/Corrected Punch Times)',
      meta,
      columns: ['Date', 'Emp ID', 'Employee', 'Department', 'Raw In', 'Raw Out', 'Effective In', 'Effective Out', 'Duty Hours', 'OD Credit', 'Code'],
      rows
    };
  }

  if (reportId === 'lwp_absent') {
    let sql = `
      SELECT da.attendance_date, e.employee_code, e.full_name, o.code AS org_code, d.name AS dept_name,
             da.status_code, da.notes
      FROM daily_attendance da
      JOIN employees e ON e.id = da.employee_id
      JOIN organisations o ON o.id = e.organisation_id
      JOIN departments d ON d.id = e.department_id
      WHERE da.attendance_date BETWEEN ? AND ?
        AND da.status_code = 'A'
    `;
    const params = [startDate, endDate];
    sql = applyEmpScope(sql, params, filters);
    sql += ' ORDER BY da.attendance_date DESC, e.employee_code ASC';
    const rows = db.prepare(sql).all(...params).map((r) => [
      formatDisplayDate(r.attendance_date),
      r.employee_code,
      r.full_name,
      r.org_code,
      r.dept_name,
      'A (LWP)',
      r.notes || 'Unexplained absence'
    ]);
    return {
      title: 'LWP / Absent Report',
      meta,
      columns: ['Date', 'Emp ID', 'Employee', 'Org', 'Department', 'Status', 'Notes'],
      rows
    };
  }

  if (reportId === 'leave_status') {
    let sql = `
      SELECT lr.start_date, lr.end_date, e.employee_code, e.full_name, o.code AS org_code, d.name AS dept_name,
             lt.code AS leave_code, lt.name AS leave_name, lr.is_half_day, lr.half_day_session,
             lr.session_start, lr.session_end, lr.total_days, lr.status, lr.recommended_by, lr.reviewed_by, lr.reason
      FROM leave_requests lr
      JOIN employees e ON e.id = lr.employee_id
      JOIN organisations o ON o.id = e.organisation_id
      JOIN departments d ON d.id = e.department_id
      JOIN leave_types lt ON lt.id = lr.leave_type_id
      WHERE lr.start_date BETWEEN ? AND ? AND lr.status != 'cancelled'
    `;
    const params = [startDate, endDate];
    sql = applyEmpScope(sql, params, filters);
    sql += ' ORDER BY lr.start_date DESC';
    const rows = db.prepare(sql).all(...params).map((r) => [
      r.employee_code,
      r.full_name,
      r.org_code,
      r.dept_name,
      `${r.leave_name} (${r.leave_code})`,
      r.is_half_day
        ? `${r.half_day_session === 'first_half' ? '1st Half' : '2nd Half'} (${formatTime12h(r.session_start)}–${formatTime12h(r.session_end)})`
        : 'Full Day',
      `${formatDisplayDate(r.start_date)}${r.end_date !== r.start_date ? ` → ${formatDisplayDate(r.end_date)}` : ''}`,
      `${r.total_days}d`,
      r.status.toUpperCase(),
      r.reviewed_by || r.recommended_by || '—',
      r.reason
    ]);
    return {
      title: 'Leave Status Report (All Types & Half-Day Sessions)',
      meta,
      columns: ['Emp ID', 'Employee', 'Org', 'Department', 'Type', 'Session', 'Dates', 'Days', 'Status', 'Approver', 'Reason'],
      rows
    };
  }

  if (reportId === 'replacement_summary') {
    let sql = `
      SELECT rc.worked_date, e.employee_code, e.full_name, o.code AS org_code, d.name AS dept_name,
             rc.credit_days, rc.used_days, rc.expires_on, rc.status, rc.is_night_stay, rc.notes
      FROM replacement_credits rc
      JOIN employees e ON e.id = rc.employee_id
      JOIN organisations o ON o.id = e.organisation_id
      JOIN departments d ON d.id = e.department_id
      WHERE 1=1
    `;
    const params = [];
    sql = applyEmpScope(sql, params, filters);
    sql += ' ORDER BY rc.worked_date DESC';
    const rows = db.prepare(sql).all(...params).map((r) => [
      formatDisplayDate(r.worked_date),
      r.employee_code,
      r.full_name,
      r.org_code,
      r.dept_name,
      `${r.credit_days}d`,
      `${r.used_days}d`,
      `${(r.credit_days - r.used_days).toFixed(1)}d`,
      formatDisplayDate(r.expires_on),
      r.is_night_stay ? 'Yes' : 'No',
      r.status.toUpperCase(),
      r.notes
    ]);
    return {
      title: 'Holiday Work / Night Stay & Replacement Leave Credits',
      meta,
      columns: ['Worked Date', 'Emp ID', 'Employee', 'Org', 'Department', 'Earned', 'Used', 'Balance', 'Expires On', 'Night Stay', 'Status', 'Notes'],
      rows
    };
  }

  if (reportId === 'blood_group') {
    let sql = `
      SELECT e.employee_code, e.full_name, e.blood_group, o.name AS org_name, d.name AS dept_name,
             e.designation, e.phone, e.email
      FROM employees e
      JOIN organisations o ON o.id = e.organisation_id
      JOIN departments d ON d.id = e.department_id
      WHERE e.status = 'active'
    `;
    const params = [];
    sql = applyEmpScope(sql, params, filters);
    sql += ' ORDER BY e.blood_group ASC, e.full_name ASC';
    const rows = db.prepare(sql).all(...params).map((r) => [
      r.employee_code,
      r.full_name,
      r.blood_group || 'N/A',
      r.org_name,
      r.dept_name,
      r.designation,
      r.phone || '—',
      r.email
    ]);
    return {
      title: 'Employee Blood Group Directory',
      meta,
      columns: ['Emp ID', 'Employee Name', 'Blood Group', 'Organisation', 'Department', 'Designation', 'Phone', 'Email'],
      rows
    };
  }

  if (reportId === 'holiday_calendar') {
    const yr = Number(startDate.slice(0, 4)) || 2027;
    const rows = db
      .prepare('SELECT holiday_date, name, holiday_type, is_fixed FROM holidays WHERE year = ? ORDER BY holiday_date ASC')
      .all(yr)
      .map((r) => [
        formatDisplayDate(r.holiday_date),
        r.name,
        r.holiday_type.charAt(0).toUpperCase() + r.holiday_type.slice(1),
        r.is_fixed ? 'Fixed Date' : 'Moon / Variable'
      ]);
    return {
      title: `Official Holiday Calendar (${yr})`,
      meta,
      columns: ['Date', 'Holiday Name', 'Category', 'Date Rule'],
      rows
    };
  }

  // joining_leavers
  let sql = `
    SELECT e.employee_code, e.full_name, o.code AS org_code, d.name AS dept_name,
           e.designation, e.join_date, e.leaving_date, e.status
    FROM employees e
    JOIN organisations o ON o.id = e.organisation_id
    JOIN departments d ON d.id = e.department_id
    WHERE 1=1
  `;
  const params = [];
  sql = applyEmpScope(sql, params, filters);
  sql += ' ORDER BY e.join_date DESC';
  const rows = db.prepare(sql).all(...params).map((r) => [
    r.employee_code,
    r.full_name,
    r.org_code,
    r.dept_name,
    r.designation,
    formatDisplayDate(r.join_date),
    r.leaving_date ? formatDisplayDate(r.leaving_date) : '—',
    r.status === 'active' ? 'Active' : 'Left / Inactive'
  ]);
  return {
    title: 'Employee Joining & Leavers Register',
    meta,
    columns: ['Emp ID', 'Employee Name', 'Org', 'Department', 'Designation', 'Joining Date', 'Leaving Date', 'Status'],
    rows
  };
}

function csvEscape(v) {
  const s = String(v ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n')) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function xmlEscape(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatAsCsv(report) {
  const lines = [report.columns.map(csvEscape).join(',')];
  for (const r of report.rows) {
    lines.push(r.map(csvEscape).join(','));
  }
  return lines.join('\n');
}

function formatAsExcelXml(report) {
  const headerCells = report.columns
    .map((c) => `<Cell ss:StyleID="hdr"><Data ss:Type="String">${xmlEscape(c)}</Data></Cell>`)
    .join('');
  const bodyRows = report.rows
    .map(
      (r) =>
        `<Row>${r.map((val) => `<Cell><Data ss:Type="String">${xmlEscape(val)}</Data></Cell>`).join('')}</Row>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="title"><Font ss:Bold="1" ss:Size="14"/></Style>
  <Style ss:ID="hdr"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#1E3A8A" ss:Pattern="Solid"/></Style>
 </Styles>
 <Worksheet ss:Name="HRMS Report">
  <Table>
   <Row><Cell ss:StyleID="title"><Data ss:Type="String">${xmlEscape(report.meta.company)} — ${xmlEscape(report.title)}</Data></Cell></Row>
   <Row><Cell><Data ss:Type="String">Period: ${xmlEscape(report.meta.start_date)} to ${xmlEscape(report.meta.end_date)} | Generated: ${xmlEscape(report.meta.generated_at)}</Data></Cell></Row>
   <Row/>
   <Row>${headerCells}</Row>
   ${bodyRows}
  </Table>
 </Worksheet>
</Workbook>`;
}

function formatAsPrintablePdfHtml(report) {
  const esc = xmlEscape;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>${esc(report.title)} — ${esc(report.meta.company)}</title>
<style>
  @page { size: A4 landscape; margin: 14mm 12mm 16mm; @bottom-right { content: "Page " counter(page) " of " counter(pages); font-size: 9pt; color: #475569; } }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; color: #0f172a; margin: 0; padding: 18px; font-size: 11px; }
  .hdr { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #1e3a8a; padding-bottom: 10px; margin-bottom: 14px; }
  .logo-box { display: flex; align-items: center; gap: 10px; }
  .mark { width: 34px; height: 34px; border-radius: 8px; background: #1e3a8a; color: #fff; font-weight: 800; display: flex; align-items: center; justify-content: center; font-size: 13px; }
  h1 { margin: 0; font-size: 16px; color: #1e3a8a; }
  .sub { font-size: 11px; color: #475569; margin-top: 2px; }
  .meta { text-align: right; font-size: 10.5px; color: #334155; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th { background: #1e3a8a; color: #fff; padding: 6px 8px; text-align: left; font-size: 10px; text-transform: uppercase; }
  td { border-bottom: 1px solid #cbd5e1; padding: 5px 8px; }
  tr:nth-child(even) td { background: #f8fafc; }
  .no-print { margin-bottom: 12px; display: flex; gap: 8px; }
  .btn { padding: 6px 12px; background: #2563eb; color: #fff; border: none; border-radius: 6px; cursor: pointer; font-weight: 600; }
  .footer { margin-top: 16px; display: flex; justify-content: space-between; font-size: 10px; color: #64748b; border-top: 1px solid #cbd5e1; padding-top: 8px; }
  @media print { .no-print { display: none; } body { padding: 0; } }
</style>
</head>
<body>
  <div class="no-print">
    <button class="btn" onclick="window.print()">Print / Save as PDF</button>
    <button class="btn" style="background:#475569" onclick="window.close()">Close</button>
  </div>
  <div class="hdr">
    <div class="logo-box">
      <div class="mark">HR</div>
      <div>
        <h1>${esc(report.meta.company)}</h1>
        <div class="sub"><strong>${esc(report.title)}</strong></div>
      </div>
    </div>
    <div class="meta">
      <div><strong>Report Period:</strong> ${esc(formatDisplayDate(report.meta.start_date))} — ${esc(formatDisplayDate(report.meta.end_date))}</div>
      <div><strong>Generated:</strong> ${esc(report.meta.generated_at)}</div>
      <div><strong>Records:</strong> ${report.rows.length}</div>
    </div>
  </div>
  <table>
    <thead><tr>${report.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
    <tbody>
      ${report.rows.length === 0 ? `<tr><td colspan="${report.columns.length}" style="text-align:center;padding:18px;color:#64748b;">No records for the selected filters.</td></tr>` : report.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}
    </tbody>
  </table>
  <div class="footer">
    <span>HR Portal (HRMS) — Confidential Internal Report</span>
    <span>All times in Asia/Dhaka (UTC+6)</span>
  </div>
</body>
</html>`;
}

module.exports = {
  REPORT_CATALOGUE,
  generateReport,
  formatAsCsv,
  formatAsExcelXml,
  formatAsPrintablePdfHtml
};
