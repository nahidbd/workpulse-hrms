window.LMS = window.LMS || {};
window.LMS.views = window.LMS.views || {};

// 1. LIVE ATTENDANCE BOARD (ATT-09)
window.LMS.views.liveBoard = async function (container, app) {
  let selectedDate = LMS.todayIso();
  let stateFilter = '';
  let search = '';

  container.innerHTML = `
    <div class="toolbar">
      <div class="toolbar-filters">
        <input type="date" id="lbDate" value="${selectedDate}" />
        <select id="lbState">
          <option value="">All Live States</option>
          <option value="in_office">In Office</option>
          <option value="checked_out">Checked Out</option>
          <option value="on_leave">On Leave</option>
          <option value="station_leave">Station Leave (OD)</option>
          <option value="absent">Absent</option>
          <option value="off_day">Weekend / Holiday</option>
        </select>
        <input type="search" id="lbSearch" placeholder="Filter by employee name or ID..." />
      </div>
      <div class="toolbar-actions">
        <button class="btn btn-secondary btn-sm" id="lbRefreshBtn">Refresh Board</button>
      </div>
    </div>
    <div id="lbKpis" class="kpi-grid"></div>
    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title" id="lbTitle">Live Attendance Board</h3>
          <p class="card-subtitle">Real-time presence across Consultants Limited &amp; IPAG Advisory</p>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Employee</th>
              <th>Org / Dept</th>
              <th>Live Status</th>
              <th>Day Code</th>
              <th>First In</th>
              <th>Last Out</th>
              <th>Late / Worked</th>
            </tr>
          </thead>
          <tbody id="lbBody"><tr><td colspan="7" class="loading-state">Loading live board...</td></tr></tbody>
        </table>
      </div>
    </div>
  `;

  let rowsCache = [];
  async function loadBoard() {
    const data = await LMS.api.getLiveBoard({
      date: selectedDate,
      organisation_id: app.state.orgId
    });
    rowsCache = data.rows;
    const c = data.counts;
    container.querySelector('#lbTitle').textContent = `Live Attendance Board — ${LMS.fmtDate(data.date)}`;
    container.querySelector('#lbKpis').innerHTML = `
      <div class="kpi-card"><div class="kpi-label">In Office</div><div class="kpi-value" style="color:var(--success);">${c.in_office}</div></div>
      <div class="kpi-card"><div class="kpi-label">Checked Out</div><div class="kpi-value" style="color:var(--primary);">${c.checked_out}</div></div>
      <div class="kpi-card"><div class="kpi-label">On Leave</div><div class="kpi-value">${c.on_leave}</div></div>
      <div class="kpi-card"><div class="kpi-label">Station Leave (OD)</div><div class="kpi-value" style="color:var(--purple);">${c.station_leave}</div></div>
      <div class="kpi-card"><div class="kpi-label">Absent / Off</div><div class="kpi-value" style="color:var(--danger);">${c.absent} <span style="font-size:13px;color:var(--text-muted);">(${c.off_day} off)</span></div></div>
    `;
    renderRows();
  }

  function renderRows() {
    const q = search.trim().toLowerCase();
    const list = rowsCache.filter((r) => {
      if (stateFilter && r.live_state !== stateFilter) return false;
      if (q && !`${r.full_name} ${r.employee_code} ${r.department_name}`.toLowerCase().includes(q)) return false;
      return true;
    });
    const tbody = container.querySelector('#lbBody');
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="empty-state">No employees match this filter.</td></tr>';
      return;
    }
    tbody.innerHTML = list.map((r) => `
      <tr>
        <td><div class="emp-name">${LMS.esc(r.full_name)}</div><div class="emp-meta">${LMS.esc(r.employee_code)} · ${LMS.esc(r.designation)}</div></td>
        <td><span class="dept-code-pill">${LMS.esc(r.organisation_code)}</span> ${LMS.esc(r.department_name)}</td>
        <td>${LMS.badgeStatus(r.live_state)}</td>
        <td>${LMS.badgeCode(r.status_code)}</td>
        <td>${LMS.fmtTime(r.effective_in)}</td>
        <td>${LMS.fmtTime(r.effective_out)}</td>
        <td>${r.late_minutes > 0 ? `<span style="color:var(--warning);font-weight:600;">+${r.late_minutes}m late</span>` : (r.worked_minutes > 0 ? `${(r.worked_minutes / 60).toFixed(1)}h` : '—')}</td>
      </tr>
    `).join('');
  }

  container.querySelector('#lbDate').addEventListener('change', (e) => { selectedDate = e.target.value; loadBoard(); });
  container.querySelector('#lbState').addEventListener('change', (e) => { stateFilter = e.target.value; renderRows(); });
  container.querySelector('#lbSearch').addEventListener('input', (e) => { search = e.target.value; renderRows(); });
  container.querySelector('#lbRefreshBtn').addEventListener('click', loadBoard);

  await loadBoard();
};

// 2. DAILY ATTENDANCE LOG (Appendix C Codes)
window.LMS.views.dailyAttendance = async function (container, app) {
  const today = LMS.todayIso();
  const weekAgo = new Date(Date.now() + 6 * 3600 * 1000 - 7 * 86400000).toISOString().slice(0, 10);

  container.innerHTML = `
    <div class="toolbar">
      <div class="toolbar-filters">
        <input type="date" id="daStart" value="${weekAgo < '2026-11-01' ? '2026-11-01' : weekAgo}" />
        <span>to</span>
        <input type="date" id="daEnd" value="${today}" />
        <select id="daEmpFilter"><option value="">All Visible Employees</option></select>
      </div>
      <div class="toolbar-actions">
        ${app.state.permissions.can_manage_devices ? '<button class="btn btn-primary btn-sm" id="daRecalcBtn">Recalculate Range</button>' : ''}
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">Daily Attendance Records</h3>
          <p class="card-subtitle">Status codes per Appendix C (P, P/L, E, L/E, HL, HL1, HL2, StL, HW, A, W, H, CP) · Raw punches remain immutable</p>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Employee</th>
              <th>Shift</th>
              <th>Raw In / Out</th>
              <th>Effective In / Out</th>
              <th>Status</th>
              <th>Late / Early</th>
              <th>Worked</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody id="daBody"><tr><td colspan="9" class="loading-state">Loading daily attendance...</td></tr></tbody>
        </table>
      </div>
    </div>
  `;

  const empSel = container.querySelector('#daEmpFilter');
  empSel.innerHTML = '<option value="">All Visible Employees</option>' +
    app.state.employees.map((e) => `<option value="${e.id}">${LMS.esc(e.full_name)} (${LMS.esc(e.employee_code)})</option>`).join('');

  async function loadDaily() {
    const { rows } = await LMS.api.getDailyAttendance({
      start_date: container.querySelector('#daStart').value,
      end_date: container.querySelector('#daEnd').value,
      organisation_id: app.state.orgId,
      employee_id: empSel.value
    });
    const tbody = container.querySelector('#daBody');
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="9" class="empty-state">No attendance records in this range.</td></tr>';
      return;
    }
    tbody.innerHTML = rows.map((r) => `
      <tr>
        <td style="white-space:nowrap;font-weight:600;">${LMS.fmtDate(r.attendance_date)}</td>
        <td><div class="emp-name">${LMS.esc(r.full_name)}</div><div class="emp-meta">${LMS.esc(r.employee_code)} · ${LMS.esc(r.organisation_code)}</div></td>
        <td class="emp-meta">${LMS.fmtTime(r.shift_start)}–${LMS.fmtTime(r.shift_end)}</td>
        <td class="emp-meta">${LMS.fmtTime(r.raw_first_in)} / ${LMS.fmtTime(r.raw_last_out)}</td>
        <td><strong>${LMS.fmtTime(r.effective_in)}</strong> / <strong>${LMS.fmtTime(r.effective_out)}</strong></td>
        <td>${LMS.badgeCode(r.status_code)}</td>
        <td>
          ${r.late_minutes > 0 ? `<span style="color:var(--warning);font-weight:600;">Late ${r.late_minutes}m</span>` : ''}
          ${r.early_leave_minutes > 0 ? `<div style="color:var(--danger);font-size:11.5px;">Early ${r.early_leave_minutes}m</div>` : ''}
          ${!r.late_minutes && !r.early_leave_minutes ? '—' : ''}
        </td>
        <td>${r.worked_minutes > 0 ? `${(r.worked_minutes / 60).toFixed(2)}h` : '—'}${r.od_credit_minutes > 0 ? `<div class="emp-meta">+${r.od_credit_minutes}m OD</div>` : ''}</td>
        <td class="emp-meta">${LMS.esc(r.notes || '')}</td>
      </tr>
    `).join('');
  }

  ['#daStart', '#daEnd', '#daEmpFilter'].forEach((s) => container.querySelector(s).addEventListener('change', loadDaily));
  const recalcBtn = container.querySelector('#daRecalcBtn');
  if (recalcBtn) {
    recalcBtn.addEventListener('click', async () => {
      try {
        const res = await LMS.api.recalculateAttendance({
          start_date: container.querySelector('#daStart').value,
          end_date: container.querySelector('#daEnd').value,
          organisation_id: app.state.orgId || null
        });
        app.toast(`Recalculated ${res.recalculated} daily attendance record(s).`, 'success');
        await loadDaily();
      } catch (err) {
        app.toast(err.message, 'error');
      }
    });
  }

  await loadDaily();
};

// 3. ATTENDANCE CORRECTIONS (COR-01..COR-05, BR-15)
window.LMS.views.corrections = async function (container, app) {
  const { corrections, correctable_days } = await LMS.api.getCorrections({});
  const isAdmin = app.state.permissions.can_approve_final;

  container.innerHTML = `
    <div class="grid-asym mb-20">
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Request Attendance Correction (Manual Punch)</h3>
            <p class="card-subtitle">Goes directly to Super Admin · Pending "Wrong / Missing Punch" restores auto half-day until reviewed (COR-04)</p>
          </div>
        </div>
        <div class="card-body">
          <form id="corrForm">
            <div class="form-grid">
              <div class="form-group">
                <label for="corDate">Attendance Date *</label>
                <input type="date" id="corDate" required value="${LMS.todayIso()}" />
              </div>
              <div class="form-group">
                <label for="corType">Correction Type *</label>
                <select id="corType" required>
                  <option value="wrong_missing_punch">Wrong / Missing Punch</option>
                  <option value="official_duty_late">Official Duty Late Arrival</option>
                </select>
              </div>
              <div class="form-group">
                <label for="corIn">Effective Check-In Time</label>
                <input type="time" id="corIn" value="09:00" />
              </div>
              <div class="form-group">
                <label for="corOut">Effective Check-Out Time</label>
                <input type="time" id="corOut" value="18:00" />
              </div>
              <div class="form-group" id="corOdGroup" style="display:none;">
                <label for="corOdMin">Official Duty Credit (minutes)</label>
                <input type="number" id="corOdMin" min="0" value="30" />
              </div>
              <div class="form-group full">
                <label for="corReason">Reason / Details *</label>
                <textarea id="corReason" rows="2" required placeholder="Explain missed punch or client/official duty visit..."></textarea>
              </div>
            </div>
            <div class="form-actions">
              <button type="submit" class="btn btn-primary">Submit Correction Request</button>
            </div>
          </form>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Your Recent Late &amp; Half-Day Days (COR-05)</h3>
            <p class="card-subtitle">Click a day to pre-fill the correction form</p>
          </div>
        </div>
        <div class="card-body" style="padding:12px;">
          ${correctable_days.length === 0 ? '<div class="empty-state">No recent late or half-day dates requiring correction.</div>' : `
            <div style="display:flex;flex-direction:column;gap:8px;">
              ${correctable_days.map((d) => `
                <button type="button" class="demo-role-btn" data-pick-date="${d.attendance_date}">
                  <div style="display:flex;justify-content:space-between;align-items:center;">
                    <strong>${LMS.fmtDate(d.attendance_date)}</strong>
                    ${LMS.badgeCode(d.status_code)}
                  </div>
                  <span>In: ${LMS.fmtTime(d.effective_in)} · Out: ${LMS.fmtTime(d.effective_out)} · ${LMS.esc(d.notes || '')}</span>
                </button>
              `).join('')}
            </div>
          `}
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">Attendance Correction Requests (${corrections.length})</h3>
          <p class="card-subtitle">Only Super Admin approves or rejects; employee and supervisor are notified (COR-02)</p>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Employee</th>
              <th>Date</th>
              <th>Type</th>
              <th>Requested Times</th>
              <th>Reason</th>
              <th>Status</th>
              <th style="text-align:right;">Super Admin Decision</th>
            </tr>
          </thead>
          <tbody>
            ${corrections.length === 0 ? '<tr><td colspan="7" class="empty-state">No correction requests found.</td></tr>' : corrections.map((c) => `
              <tr>
                <td><div class="emp-name">${LMS.esc(c.employee_name)}</div><div class="emp-meta">${LMS.esc(c.employee_code)} · ${LMS.esc(c.department_name)}</div></td>
                <td style="white-space:nowrap;"><strong>${LMS.fmtDate(c.attendance_date)}</strong><div>${LMS.badgeCode(c.day_status || '—')}</div></td>
                <td>${c.correction_type === 'official_duty_late' ? '<span class="badge badge-application">Official Duty Late</span>' : '<span class="badge badge-manual">Wrong / Missing Punch</span>'}</td>
                <td>${LMS.fmtTime(c.requested_in)} &rarr; ${LMS.fmtTime(c.requested_out)}${c.od_minutes ? `<div class="emp-meta">+${c.od_minutes}m OD credit</div>` : ''}</td>
                <td style="max-width:240px;">${LMS.esc(c.reason)}${c.review_remarks ? `<div class="emp-meta"><strong>${LMS.esc(c.reviewed_by)}:</strong> ${LMS.esc(c.review_remarks)}</div>` : ''}</td>
                <td>${LMS.badgeStatus(c.status)}</td>
                <td style="text-align:right;white-space:nowrap;">
                  ${isAdmin && c.status === 'pending' ? `
                    <button class="btn btn-ghost-success btn-xs" data-rev-cor="${c.id}" data-act="approve">Approve</button>
                    <button class="btn btn-ghost-danger btn-xs" data-rev-cor="${c.id}" data-act="reject">Reject</button>
                  ` : '<span class="emp-meta">—</span>'}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelector('#corType').addEventListener('change', (e) => {
    container.querySelector('#corOdGroup').style.display = e.target.value === 'official_duty_late' ? '' : 'none';
  });

  container.querySelectorAll('[data-pick-date]').forEach((b) => {
    b.addEventListener('click', () => {
      container.querySelector('#corDate').value = b.dataset.pickDate;
      app.toast(`Pre-filled ${LMS.fmtDate(b.dataset.pickDate)}.`, 'info');
    });
  });

  container.querySelector('#corrForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await LMS.api.createCorrection({
        attendance_date: document.getElementById('corDate').value,
        correction_type: document.getElementById('corType').value,
        requested_in: document.getElementById('corIn').value || null,
        requested_out: document.getElementById('corOut').value || null,
        od_minutes: Number(document.getElementById('corOdMin').value || 0),
        reason: document.getElementById('corReason').value.trim()
      });
      app.toast('Correction request submitted to Super Admin.', 'success');
      app.renderCurrentView();
    } catch (err) {
      app.toast(err.message, 'error');
    }
  });

  container.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-rev-cor]');
    if (!btn) return;
    const act = btn.dataset.act;
    const remarks = prompt(`Remarks for ${act}ing this correction:`, act === 'approve' ? 'Verified and approved' : 'Unable to verify') ?? '';
    try {
      await LMS.api.reviewCorrection(Number(btn.dataset.revCor), { action: act, remarks });
      app.toast(`Correction ${act}d and day recalculated.`, 'success');
      app.renderCurrentView();
    } catch (err) {
      app.toast(err.message, 'error');
    }
  });
};

// 4. BIOMETRIC DEVICES, ZKTeco ADMS /iclock, UDP PULL & FILE IMPORT (ATT-01..08)
window.LMS.views.devices = async function (container, app) {
  const { devices, unmatched_punches } = await LMS.api.getDevices();
  const today = LMS.todayIso();

  container.innerHTML = `
    <div class="toolbar">
      <div>
        <h3 style="margin:0;font-size:15px;">ZKTeco Biometric Terminals (${devices.length})</h3>
        <div class="emp-meta">Cloud Server Push (<code>/iclock/cdata</code>) · UDP Port 4370 Pull · ZKTeco <code>.dat</code> &amp; CSV Import</div>
      </div>
      <div class="toolbar-actions">
        <button class="btn btn-secondary btn-sm" id="runUdpPullBtn">Run UDP 4370 Pull (${LMS.fmtDate(today)})</button>
        <button class="btn btn-primary btn-sm" id="addDeviceBtn">+ Register Terminal</button>
      </div>
    </div>

    <div class="card mb-20">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Terminal</th>
              <th>Serial Number</th>
              <th>Connection / IP</th>
              <th>Scope</th>
              <th>Last Contact</th>
              <th>Punches</th>
              <th>Status</th>
              <th style="text-align:right;">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${devices.map((d) => `
              <tr>
                <td><div class="emp-name">${LMS.esc(d.name)}</div><div class="emp-meta">${LMS.esc(d.location || d.direction)}</div></td>
                <td><code style="font-family:var(--mono);font-size:12px;">${LMS.esc(d.serial_number)}</code></td>
                <td>${LMS.esc(d.connection_type.toUpperCase())}<div class="emp-meta">${LMS.esc(d.ip_address ? `${d.ip_address}:${d.port}` : 'Push only (no IP)')}</div></td>
                <td>${LMS.esc(d.organisation_name || 'Shared (Both Orgs)')}</td>
                <td class="emp-meta">${LMS.esc(d.last_contact_at || 'Never')}${d.last_ip ? `<div>IP: ${LMS.esc(d.last_ip)}</div>` : ''}</td>
                <td><strong>${d.punch_count}</strong></td>
                <td>${d.is_known ? LMS.badgeStatus(d.status) : '<span class="badge badge-rejected">Unknown Terminal</span>'}${d.pending_command ? '<div class="emp-meta" style="color:var(--primary);">Resend queued</div>' : ''}</td>
                <td style="text-align:right;white-space:nowrap;">
                  ${!d.is_known ? `<button class="btn btn-ghost-success btn-xs" data-approve-dev="${d.id}">Approve</button>` : ''}
                  <button class="btn btn-secondary btn-xs" data-resend-dev="${d.id}">Queue Resend (2d)</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="grid-2 mb-20">
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">File Import (ZKTeco <code>.dat</code> / CSV)</h3>
            <p class="card-subtitle">Upload USB attlog backup or CSV; duplicates ignored via reference key (ATT-02)</p>
          </div>
          <button class="btn btn-secondary btn-xs" id="sampleDatBtn">Load Sample .dat</button>
        </div>
        <div class="card-body">
          <input type="file" id="impFile" accept=".dat,.txt,.csv" class="mb-16" />
          <textarea id="impContent" rows="5" style="width:100%;font-family:var(--mono);font-size:12px;" placeholder="507513405&#9;2026-12-03 09:05:12&#9;0&#9;1"></textarea>
          <div class="mt-12">
            <button class="btn btn-primary btn-sm" id="runImportBtn">Import Punches &amp; Recalculate</button>
          </div>
          <div id="impResult" class="mt-12"></div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">ADMS Cloud Push Endpoint (<code>/iclock</code>)</h3>
            <p class="card-subtitle">Plain HTTP port 80 push protocol · Rate limit 1,200 req/min per SN</p>
          </div>
        </div>
        <div class="card-body">
          <pre class="code-block">POST ${LMS.esc(window.location.origin)}/iclock/cdata?SN=BAY5241400921&amp;table=ATTLOG
Content-Type: text/plain

507513405	${today} 09:02:14	0	1
507513406	${today} 13:18:00	0	1</pre>
          <p class="form-hint mt-12">Also serves <code>GET /iclock/cdata</code>, <code>GET /iclock/getrequest</code>, <code>POST /iclock/devicecmd</code>, and <code>POST /iclock/querydata</code>. Punches before <code>HR_DATA_FROM</code> (1 Nov 2026) are automatically ignored.</p>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">Unmatched Biometric Punches (${unmatched_punches.length})</h3>
          <p class="card-subtitle">Punches whose device user ID did not match any portal employee (ATT-04)</p>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Device User ID</th><th>Terminal SN</th><th>Punch Time</th><th>Source</th><th>Link to Employee</th></tr></thead>
          <tbody>
            ${unmatched_punches.length === 0 ? '<tr><td colspan="5" class="empty-state">All punches are matched to employees!</td></tr>' : unmatched_punches.map((u) => `
              <tr>
                <td><strong style="font-family:var(--mono);">${LMS.esc(u.device_user_id)}</strong></td>
                <td>${LMS.esc(u.device_sn)}</td>
                <td>${LMS.esc(u.punch_time)}</td>
                <td>${LMS.badgeStatus(u.source)}</td>
                <td>
                  <div style="display:flex;gap:6px;">
                    <select class="select-compact" data-link-sel="${LMS.esc(u.device_user_id)}">
                      ${app.state.employees.map((e) => `<option value="${e.id}">${LMS.esc(e.full_name)} (${LMS.esc(e.employee_code)})</option>`).join('')}
                    </select>
                    <button class="btn btn-primary btn-xs" data-link-uid="${LMS.esc(u.device_user_id)}">Link</button>
                  </div>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelector('#runUdpPullBtn').addEventListener('click', async () => {
    try {
      const res = await LMS.api.udpPull({ date: today });
      app.toast(`UDP pull complete: ${res.inserted} new punch(es), ${res.duplicates} duplicate(s) skipped.`, 'success');
      app.renderCurrentView();
    } catch (err) {
      app.toast(err.message, 'error');
    }
  });

  container.querySelector('#sampleDatBtn').addEventListener('click', () => {
    container.querySelector('#impContent').value = [
      `507513405\t${today} 08:58:10\t0\t1`,
      `507513405\t${today} 18:04:22\t1\t1`,
      `507513406\t${today} 13:20:05\t0\t1`,
      `507513406\t${today} 18:10:00\t1\t1`
    ].join('\n');
  });

  container.querySelector('#impFile').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => { container.querySelector('#impContent').value = String(reader.result || ''); };
    reader.readAsText(f);
  });

  container.querySelector('#runImportBtn').addEventListener('click', async () => {
    try {
      const res = await LMS.api.importAttendance({ content: container.querySelector('#impContent').value });
      container.querySelector('#impResult').innerHTML = `<div class="info-banner">Inserted <strong>${res.inserted}</strong> · Duplicates skipped: <strong>${res.duplicates}</strong> · Ignored old/invalid: <strong>${res.ignored_old_or_invalid}</strong> · Unmatched: <strong>${res.unmatched}</strong></div>`;
      app.toast(`Imported ${res.inserted} punch(es).`, 'success');
    } catch (err) {
      app.toast(err.message, 'error');
    }
  });

  container.querySelector('#addDeviceBtn').addEventListener('click', () => {
    app.openModal('Register ZKTeco Terminal', `
      <form id="devForm">
        <div class="form-grid">
          <div class="form-group"><label>Terminal Name *</label><input type="text" id="devName" required placeholder="e.g., Branch Office IN" /></div>
          <div class="form-group"><label>Serial Number *</label><input type="text" id="devSn" required placeholder="e.g., BAY5241401100" /></div>
          <div class="form-group"><label>IP Address (blank for Push-only)</label><input type="text" id="devIp" placeholder="192.168.10.205" /></div>
          <div class="form-group"><label>Connection</label><select id="devConn"><option value="adms">ADMS Push Only</option><option value="both">ADMS Push + UDP Pull</option><option value="udp">UDP Pull Only</option></select></div>
          <div class="form-group full"><label>Location</label><input type="text" id="devLoc" placeholder="Dhaka, Level 4" /></div>
        </div>
        <div class="form-actions"><button type="button" class="btn btn-secondary" data-close-modal>Cancel</button><button type="submit" class="btn btn-primary">Register</button></div>
      </form>
    `);
    document.getElementById('devForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        await LMS.api.createDevice({
          name: document.getElementById('devName').value,
          serial_number: document.getElementById('devSn').value,
          ip_address: document.getElementById('devIp').value,
          connection_type: document.getElementById('devConn').value,
          location: document.getElementById('devLoc').value
        });
        app.toast('Terminal registered.', 'success');
        app.closeModal();
        app.renderCurrentView();
      } catch (err) { app.toast(err.message, 'error'); }
    });
  });

  container.addEventListener('click', async (e) => {
    const appBtn = e.target.closest('[data-approve-dev]');
    if (appBtn) {
      await LMS.api.approveDevice(Number(appBtn.dataset.approveDev));
      app.toast('Terminal approved.', 'success');
      return app.renderCurrentView();
    }
    const resBtn = e.target.closest('[data-resend-dev]');
    if (resBtn) {
      const r = await LMS.api.queueResend(Number(resBtn.dataset.resendDev), {});
      app.toast(`Queued resend command: ${r.pending_command.slice(0, 48)}...`, 'success');
      return app.renderCurrentView();
    }
    const lnkBtn = e.target.closest('[data-link-uid]');
    if (lnkBtn) {
      const uid = lnkBtn.dataset.linkUid;
      const sel = container.querySelector(`[data-link-sel="${uid}"]`);
      const r = await LMS.api.linkUnmatched({ device_user_id: uid, employee_id: Number(sel.value) });
      app.toast(`Linked ${r.linked} punch(es) and recalculated attendance.`, 'success');
      app.renderCurrentView();
    }
  });
};
