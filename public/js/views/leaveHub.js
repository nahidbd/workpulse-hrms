window.LMS = window.LMS || {};
window.LMS.views = window.LMS.views || {};

// 1. LEAVE APPLICATIONS, SUPERVISOR RECOMMENDATION & SUPER ADMIN APPROVAL (LV-01..08, BR-11)
window.LMS.views.leaves = async function (container, app) {
  let statusFilter = '';
  let includeCancelled = false;
  const perms = app.state.permissions;
  const user = app.state.user;

  container.innerHTML = `
    <div class="tabs" id="lvTabs">
      <button class="tab-btn active" data-st="">Active &amp; Approved</button>
      <button class="tab-btn" data-st="pending">Pending Supervisor</button>
      <button class="tab-btn" data-st="recommended">Recommended (For Admin)</button>
      <button class="tab-btn" data-st="approved">Approved</button>
      <button class="tab-btn" data-st="rejected">Rejected</button>
    </div>

    <div class="toolbar">
      <div class="toolbar-filters">
        <label class="checkbox-row">
          <input type="checkbox" id="lvShowCancelled" />
          <span>Show cancelled requests (hidden by default per LV-06)</span>
        </label>
      </div>
      <div class="toolbar-actions">
        ${perms.can_manual_leave ? '<button class="btn btn-secondary btn-sm" id="lvManualBtn">+ Direct Manual Entry</button>' : ''}
        ${perms.can_apply_leave ? '<button class="btn btn-primary btn-sm" id="lvApplyBtn">+ Apply for Leave</button>' : ''}
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title" id="lvTitle">Leave Requests</h3>
          <p class="card-subtitle">Flow: Employee applies &rarr; Supervisor recommends (balance unchanged) &rarr; Super Admin final approval (balance deducted &amp; days recalculated)</p>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Employee</th>
              <th>Leave Type</th>
              <th>Dates &amp; Days</th>
              <th>Reason &amp; Trail</th>
              <th>Status</th>
              <th style="text-align:right;">Actions</th>
            </tr>
          </thead>
          <tbody id="lvBody"><tr><td colspan="6" class="loading-state">Loading leave requests...</td></tr></tbody>
        </table>
      </div>
    </div>
  `;

  async function loadLeaves() {
    const { leaves } = await LMS.api.getLeaves({
      is_half_day: 0,
      status: statusFilter,
      organisation_id: app.state.orgId,
      include_cancelled: includeCancelled ? 'true' : ''
    });
    container.querySelector('#lvTitle').textContent = `Leave Requests (${leaves.length})`;
    const tbody = container.querySelector('#lvBody');
    if (!leaves.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty-state">No leave requests match this view.</td></tr>';
      return;
    }

    tbody.innerHTML = leaves.map((l) => {
      const canRec = (user.role === 'admin' || (user.role === 'supervisor' && l.supervisor_id === user.employee_id)) && l.status === 'pending';
      const canFinal = user.role === 'admin' && ['pending', 'recommended'].includes(l.status);
      const canCancel = (user.employee_id === l.employee_id && ['pending', 'recommended'].includes(l.status)) || (user.role === 'admin' && ['pending', 'recommended', 'approved'].includes(l.status));

      return `
        <tr>
          <td>
            <div class="emp-name">${LMS.esc(l.employee_name)}</div>
            <div class="emp-meta">${LMS.esc(l.employee_code)} · ${LMS.esc(l.organisation_code)} · ${LMS.esc(l.department_name)}</div>
          </td>
          <td>${LMS.badgeLeaveType(l.leave_type_name, l.leave_type_code, l.leave_type_color)}<div class="emp-meta">${l.source === 'manual' ? 'Manual HR Entry' : 'Application'}</div></td>
          <td>
            <div style="font-weight:600;">${LMS.fmtDate(l.start_date)}${l.end_date !== l.start_date ? ` &rarr; ${LMS.fmtDate(l.end_date)}` : ''}</div>
            <div class="emp-meta">${l.total_days} working day(s)</div>
          </td>
          <td style="max-width:260px;">
            <div>${LMS.esc(l.reason || '—')}</div>
            ${l.recommended_by ? `<div class="emp-meta"><strong>Rec by ${LMS.esc(l.recommended_by)}:</strong> ${LMS.esc(l.recommendation_remarks || 'Recommended')}</div>` : ''}
            ${l.reviewed_by ? `<div class="emp-meta"><strong>Decision by ${LMS.esc(l.reviewed_by)}:</strong> ${LMS.esc(l.review_remarks || l.status)}</div>` : ''}
          </td>
          <td>${LMS.badgeStatus(l.status)}</td>
          <td style="text-align:right;white-space:nowrap;">
            ${canRec ? `<button class="btn btn-secondary btn-xs" data-lv-act="recommend" data-lv-id="${l.id}">Recommend</button>` : ''}
            ${canFinal ? `
              <button class="btn btn-ghost-success btn-xs" data-lv-act="approve" data-lv-id="${l.id}">Approve</button>
              <button class="btn btn-ghost-danger btn-xs" data-lv-act="reject" data-lv-id="${l.id}">Reject</button>
            ` : ''}
            ${canCancel ? `<button class="btn btn-secondary btn-xs" data-lv-act="cancel" data-lv-id="${l.id}">Cancel</button>` : ''}
          </td>
        </tr>
      `;
    }).join('');
  }

  container.querySelector('#lvTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab-btn');
    if (!btn) return;
    container.querySelectorAll('#lvTabs .tab-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    statusFilter = btn.dataset.st;
    loadLeaves();
  });

  container.querySelector('#lvShowCancelled').addEventListener('change', (e) => {
    includeCancelled = e.target.checked;
    loadLeaves();
  });

  const openLeaveModal = (isManual) => {
    const activeTypes = app.state.leaveTypes.filter((t) => t.is_active);
    const showEmpPicker = isManual || ['admin', 'hr_head'].includes(user.role);
    const today = LMS.todayIso();

    app.openModal(isManual ? 'Direct Manual Leave Entry' : 'Apply for Leave', `
      <form id="lvModalForm">
        <div class="form-grid">
          ${showEmpPicker ? `
            <div class="form-group full">
              <label for="lvEmp">Employee *</label>
              <select id="lvEmp" required>
                ${app.state.employees.filter((e) => e.status === 'active').map((e) => `<option value="${e.id}" ${e.id === user.employee_id ? 'selected' : ''}>${LMS.esc(e.full_name)} (${LMS.esc(e.employee_code)}) — ${LMS.esc(e.organisation_code)}</option>`).join('')}
              </select>
            </div>
          ` : ''}
          <div class="form-group">
            <label for="lvType">Leave Type *</label>
            <select id="lvType" required>
              ${activeTypes.map((lt) => `<option value="${lt.id}">${LMS.esc(lt.name)} (${LMS.esc(lt.code)})</option>`).join('')}
            </select>
          </div>
          ${isManual && user.role === 'admin' ? `
            <div class="form-group">
              <label for="lvStatus">Status</label>
              <select id="lvStatus"><option value="approved">Approved Immediately</option><option value="pending">Pending</option></select>
            </div>
          ` : '<div class="form-group"><label>Weekends &amp; Holidays</label><div class="form-hint" style="padding-top:8px;">Automatically excluded (LV-02)</div></div>'}
          <div class="form-group"><label for="lvStart">Start Date *</label><input type="date" id="lvStart" required value="${today}" /></div>
          <div class="form-group"><label for="lvEnd">End Date *</label><input type="date" id="lvEnd" required value="${today}" /></div>
          <div class="form-group full" id="lvCalcBox"></div>
          <div class="form-group full"><label for="lvReason">Reason *</label><textarea id="lvReason" rows="3" required placeholder="Explain reason for leave..."></textarea></div>
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-secondary" data-close-modal>Cancel</button>
          <button type="submit" class="btn btn-primary">${isManual ? 'Save Manual Entry' : 'Submit Leave Application'}</button>
        </div>
      </form>
    `);

    const calcPreview = async () => {
      const empId = showEmpPicker ? Number(document.getElementById('lvEmp').value) : user.employee_id;
      const start = document.getElementById('lvStart').value;
      const end = document.getElementById('lvEnd').value || start;
      const box = document.getElementById('lvCalcBox');
      try {
        const res = await LMS.api.calculateDays({ employee_id: empId, start_date: start, end_date: end });
        box.innerHTML = `<div class="info-banner"><span><strong>${res.total_days} working day(s)</strong> counted${res.excluded_dates.length ? ` · Excluded: ${res.excluded_dates.map((x) => `${x.date} (${x.reason})`).join(', ')}` : ''}</span></div>`;
      } catch (err) {
        box.innerHTML = `<div class="info-banner danger"><span>${LMS.esc(err.message)}</span></div>`;
      }
    };
    ['#lvStart', '#lvEnd', '#lvEmp'].forEach((s) => { const el = document.querySelector(s); if (el) el.addEventListener('change', calcPreview); });
    calcPreview();

    document.getElementById('lvModalForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const payload = {
        employee_id: showEmpPicker ? Number(document.getElementById('lvEmp').value) : user.employee_id,
        leave_type_id: Number(document.getElementById('lvType').value),
        start_date: document.getElementById('lvStart').value,
        end_date: document.getElementById('lvEnd').value,
        reason: document.getElementById('lvReason').value.trim(),
        status: document.getElementById('lvStatus')?.value
      };
      try {
        if (isManual) await LMS.api.manualLeave(payload);
        else await LMS.api.applyLeave(payload);
        app.toast(isManual ? 'Manual leave recorded.' : 'Leave application submitted.', 'success');
        app.closeModal();
        loadLeaves();
      } catch (err) {
        app.toast(err.message, 'error');
      }
    });
  };

  const applyBtn = container.querySelector('#lvApplyBtn');
  if (applyBtn) applyBtn.addEventListener('click', () => openLeaveModal(false));
  const manBtn = container.querySelector('#lvManualBtn');
  if (manBtn) manBtn.addEventListener('click', () => openLeaveModal(true));

  container.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-lv-act]');
    if (!btn) return;
    const act = btn.dataset.lvAct;
    const remarks = prompt(`Enter remarks for "${act}":`, '') ?? '';
    try {
      await LMS.api.reviewLeave(Number(btn.dataset.lvId), { action: act, remarks });
      app.toast(`Leave request ${act}ed.`, 'success');
      loadLeaves();
    } catch (err) {
      app.toast(err.message, 'error');
    }
  });

  await loadLeaves();
};

// 2. HALF-DAY LEAVE (AUTO & MANUAL — HD-01..HD-07, BR-05..BR-08)
window.LMS.views.halfDay = async function (container, app) {
  const { manual_requests, auto_deductions } = await LMS.api.getHalfDayOverview();
  const isAdmin = app.state.permissions.can_approve_final;
  const canApply = app.state.permissions.can_apply_leave;

  container.innerHTML = `
    <div class="toolbar">
      <div>
        <h3 style="margin:0;font-size:15px;">Half-Day Leave Management (0.5d Casual Leave)</h3>
        <div class="emp-meta">Automatic: check-in after 1:00 PM deducts 0.5d CL (HL) · Manual: First/Second Half follows shift midpoint (9:00–6:00 &rarr; 1:30 PM)</div>
      </div>
      <div class="toolbar-actions">
        ${canApply ? '<button class="btn btn-primary btn-sm" id="applyHalfDayBtn">+ Apply Manual Half-Day (0.5d CL)</button>' : ''}
      </div>
    </div>

    <div class="card mb-20">
      <div class="card-header">
        <div>
          <h3 class="card-title">Half-Day Leave Approval Queue (${manual_requests.length})</h3>
          <p class="card-subtitle">Shows session times, CL balance, that day's punches, and any automatic deduction (HD-05)</p>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Employee</th>
              <th>Date &amp; Session</th>
              <th>CL Balance</th>
              <th>Day Punches &amp; Auto HL</th>
              <th>Reason &amp; Doc</th>
              <th>Status</th>
              <th style="text-align:right;">Super Admin</th>
            </tr>
          </thead>
          <tbody>
            ${manual_requests.length === 0 ? '<tr><td colspan="7" class="empty-state">No manual half-day leave requests found.</td></tr>' : manual_requests.map((r) => `
              <tr>
                <td><div class="emp-name">${LMS.esc(r.employee_name)}</div><div class="emp-meta">${LMS.esc(r.employee_code)} · ${LMS.esc(r.department_name)}</div></td>
                <td>
                  <strong>${LMS.fmtDate(r.start_date)}</strong>
                  <div class="emp-meta">${r.half_day_session === 'first_half' ? 'First Half (HL1)' : 'Second Half (HL2)'} · ${LMS.fmtTime(r.session_start)} – ${LMS.fmtTime(r.session_end)}</div>
                </td>
                <td><strong>${r.cl_available}d</strong> <span class="emp-meta">/ ${r.cl_allocated}d CL</span></td>
                <td>
                  ${r.day_punches.length ? r.day_punches.map((p) => LMS.fmtTime(p.punch_hhmmss)).join(', ') : '<span class="emp-meta">No punches yet</span>'}
                  ${r.auto_deduction ? `<div>${LMS.badgeStatus(r.auto_deduction.status)} <span class="emp-meta">Auto HL</span></div>` : ''}
                </td>
                <td>
                  <div>${LMS.esc(r.reason || '—')}</div>
                  ${r.document_path ? `<a href="/api/leaves/${r.id}/document" target="_blank" style="font-size:11.5px;color:var(--primary);font-weight:600;">📎 ${LMS.esc(r.document_name || 'Attachment')}</a>` : ''}
                </td>
                <td>${LMS.badgeStatus(r.status)}</td>
                <td style="text-align:right;white-space:nowrap;">
                  ${isAdmin && ['pending', 'recommended'].includes(r.status) ? `
                    <button class="btn btn-ghost-success btn-xs" data-hd-act="approve" data-hd-id="${r.id}">Approve</button>
                    <button class="btn btn-ghost-danger btn-xs" data-hd-act="reject" data-hd-id="${r.id}">Reject</button>
                  ` : '<span class="emp-meta">—</span>'}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">Automatic Half-Day Deductions (${auto_deductions.length})</h3>
          <p class="card-subtitle">Triggered by first punch after 1:00 PM · Covered by approved First Half or Full-Day leave (BR-07); temporarily restored while Wrong Punch correction is pending (BR-15)</p>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Employee</th><th>Date</th><th>First Punch</th><th>Deduction</th><th>State</th><th>Notes</th></tr></thead>
          <tbody>
            ${auto_deductions.length === 0 ? '<tr><td colspan="6" class="empty-state">No automatic half-day deductions recorded.</td></tr>' : auto_deductions.map((a) => `
              <tr>
                <td><div class="emp-name">${LMS.esc(a.employee_name)}</div><div class="emp-meta">${LMS.esc(a.employee_code)} · ${LMS.esc(a.department_name)}</div></td>
                <td><strong>${LMS.fmtDate(a.attendance_date)}</strong></td>
                <td>${LMS.fmtTime(a.trigger_punch_time)}</td>
                <td><strong>${a.status === 'deducted' ? '0.5d CL' : '0d'}</strong></td>
                <td>${LMS.badgeStatus(a.status)}</td>
                <td class="emp-meta">${LMS.esc(a.notes)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  const applyBtn = container.querySelector('#applyHalfDayBtn');
  if (applyBtn) {
    applyBtn.addEventListener('click', () => {
      app.openModal('Apply Manual Half-Day Leave (0.5d CL)', `
        <form id="hdForm">
          <div class="form-grid">
            <div class="form-group"><label for="hdDate">Working Date *</label><input type="date" id="hdDate" required value="${LMS.todayIso()}" /></div>
            <div class="form-group">
              <label for="hdSession">Session *</label>
              <select id="hdSession">
                <option value="first_half">First Half (covers late morning — HL1)</option>
                <option value="second_half">Second Half (early departure — HL2)</option>
              </select>
            </div>
            <div class="form-group full"><label for="hdReason">Reason *</label><textarea id="hdReason" rows="2" required></textarea></div>
            <div class="form-group full">
              <label for="hdDoc">Supporting Document (Optional · PDF / JPG / PNG, max 5 MB)</label>
              <input type="file" id="hdDoc" accept=".pdf,.jpg,.jpeg,.png" />
            </div>
          </div>
          <div class="form-actions"><button type="button" class="btn btn-secondary" data-close-modal>Cancel</button><button type="submit" class="btn btn-primary">Submit Half-Day Request</button></div>
        </form>
      `);

      document.getElementById('hdForm').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const file = document.getElementById('hdDoc').files?.[0];
        let docPayload = null;
        if (file) {
          if (file.size > 5 * 1024 * 1024) return app.toast('File exceeds 5 MB limit.', 'error');
          docPayload = await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve({ name: file.name, data_base64: reader.result });
            reader.readAsDataURL(file);
          });
        }
        try {
          await LMS.api.applyHalfDay({
            start_date: document.getElementById('hdDate').value,
            half_day_session: document.getElementById('hdSession').value,
            reason: document.getElementById('hdReason').value.trim(),
            document: docPayload
          });
          app.toast('Half-day leave request submitted to Super Admin.', 'success');
          app.closeModal();
          app.renderCurrentView();
        } catch (err) {
          app.toast(err.message, 'error');
        }
      });
    });
  }

  container.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-hd-act]');
    if (!btn) return;
    const act = btn.dataset.hdAct;
    const remarks = prompt(`Remarks for ${act}ing half-day leave:`, '') ?? '';
    try {
      await LMS.api.reviewLeave(Number(btn.dataset.hdId), { action: act, remarks });
      app.toast(`Half-day leave ${act}d and day recalculated.`, 'success');
      app.renderCurrentView();
    } catch (err) {
      app.toast(err.message, 'error');
    }
  });
};

// 3. STATION LEAVE / OFFICIAL DUTY (STL-01, BR-13)
window.LMS.views.stationLeave = async function (container, app) {
  const { station_leaves } = await LMS.api.getStationLeaves();
  const isAdmin = app.state.permissions.can_approve_final;

  container.innerHTML = `
    <div class="toolbar">
      <div>
        <h3 style="margin:0;font-size:15px;">Station Leave / Official Duty (${station_leaves.length})</h3>
        <div class="emp-meta">Work away from office — once approved by Super Admin, counts as work (StL / NL), never deducted from leave balance (BR-13)</div>
      </div>
      <div class="toolbar-actions">
        ${app.state.permissions.can_apply_leave ? '<button class="btn btn-primary btn-sm" id="addStlBtn">+ Request Station Leave</button>' : ''}
      </div>
    </div>

    <div class="card">
      <div class="table-wrap">
        <table>
          <thead><tr><th>Employee</th><th>Dates</th><th>Destination &amp; Purpose</th><th>Night Stay</th><th>Status</th><th style="text-align:right;">Super Admin</th></tr></thead>
          <tbody>
            ${station_leaves.length === 0 ? '<tr><td colspan="6" class="empty-state">No station leave requests found.</td></tr>' : station_leaves.map((s) => `
              <tr>
                <td><div class="emp-name">${LMS.esc(s.employee_name)}</div><div class="emp-meta">${LMS.esc(s.employee_code)} · ${LMS.esc(s.organisation_code)}</div></td>
                <td style="white-space:nowrap;"><strong>${LMS.fmtDate(s.start_date)}</strong>${s.end_date !== s.start_date ? ` &rarr; ${LMS.fmtDate(s.end_date)}` : ''}</td>
                <td><div class="emp-name">${LMS.esc(s.destination)}</div><div class="emp-meta">${LMS.esc(s.purpose)}</div></td>
                <td>${s.is_night_stay ? '<span class="badge badge-manual">Yes (NL)</span>' : 'No (StL)'}</td>
                <td>${LMS.badgeStatus(s.status)}</td>
                <td style="text-align:right;white-space:nowrap;">
                  ${isAdmin && s.status === 'pending' ? `
                    <button class="btn btn-ghost-success btn-xs" data-stl-act="approve" data-stl-id="${s.id}">Approve</button>
                    <button class="btn btn-ghost-danger btn-xs" data-stl-act="reject" data-stl-id="${s.id}">Reject</button>
                  ` : '<span class="emp-meta">—</span>'}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  const addBtn = container.querySelector('#addStlBtn');
  if (addBtn) {
    addBtn.addEventListener('click', () => {
      app.openModal('Request Station Leave (Official Duty)', `
        <form id="stlForm">
          <div class="form-grid">
            <div class="form-group"><label>Start Date *</label><input type="date" id="stlStart" required value="${LMS.todayIso()}" /></div>
            <div class="form-group"><label>End Date *</label><input type="date" id="stlEnd" required value="${LMS.todayIso()}" /></div>
            <div class="form-group full"><label>Destination / Client Site *</label><input type="text" id="stlDest" required placeholder="e.g., Sylhet Field Office" /></div>
            <div class="form-group full"><label>Official Purpose *</label><textarea id="stlPurp" rows="2" required></textarea></div>
            <div class="form-group full"><label class="checkbox-row"><input type="checkbox" id="stlNight" /><span>Includes Night Stay (marks NL)</span></label></div>
          </div>
          <div class="form-actions"><button type="button" class="btn btn-secondary" data-close-modal>Cancel</button><button type="submit" class="btn btn-primary">Submit Request</button></div>
        </form>
      `);
      document.getElementById('stlForm').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        try {
          await LMS.api.createStationLeave({
            start_date: document.getElementById('stlStart').value,
            end_date: document.getElementById('stlEnd').value,
            destination: document.getElementById('stlDest').value.trim(),
            purpose: document.getElementById('stlPurp').value.trim(),
            is_night_stay: document.getElementById('stlNight').checked
          });
          app.toast('Station leave submitted.', 'success');
          app.closeModal();
          app.renderCurrentView();
        } catch (err) { app.toast(err.message, 'error'); }
      });
    });
  }

  container.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-stl-act]');
    if (!btn) return;
    try {
      await LMS.api.reviewStationLeave(Number(btn.dataset.stlId), { action: btn.dataset.stlAct, remarks: '' });
      app.toast(`Station leave ${btn.dataset.stlAct}d.`, 'success');
      app.renderCurrentView();
    } catch (err) { app.toast(err.message, 'error'); }
  });
};

// 4. LEAVE BALANCES & LATE ATTENDANCE POLICY (BR-10, LATE-01..03)
window.LMS.views.balances = async function (container, app) {
  const year = Number(LMS.todayIso().slice(0, 4));
  const [balData, lateData] = await Promise.all([
    LMS.api.getBalances({ year, organisation_id: app.state.orgId }),
    LMS.api.getLatePolicy()
  ]);

  container.innerHTML = `
    <div class="toolbar">
      <div>
        <h3 style="margin:0;font-size:15px;">Live Leave Balances (${balData.year})</h3>
        <div class="emp-meta">BR-10: Balance = Allowance + Carry-Forward + Adjustments &minus; Approved Leave &minus; Auto Half-Days (HL) &minus; Late Policy Deductions</div>
      </div>
      <div class="toolbar-actions">
        ${app.state.permissions.can_manual_leave ? '<button class="btn btn-primary btn-sm" id="adjBalBtn">± Adjust Balance</button>' : ''}
      </div>
    </div>

    <div class="card mb-20">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Employee</th>
              <th>Org / Dept</th>
              ${balData.leave_types.map((lt) => `<th>${LMS.esc(lt.code)}</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            ${balData.employees.map((e) => `
              <tr>
                <td><div class="emp-name">${LMS.esc(e.full_name)}</div><div class="emp-meta">${LMS.esc(e.employee_code)}</div></td>
                <td><span class="dept-code-pill">${LMS.esc(e.organisation_code)}</span> ${LMS.esc(e.department_name)}</td>
                ${e.balances.map((b) => `
                  <td class="bal-cell">
                    ${b.is_unlimited ? `<strong>${b.used}d</strong> <span class="bal-sub">LWP</span>` : `
                      <div class="bal-nums"><span style="color:${b.available <= 0 ? 'var(--danger)' : 'inherit'}">${b.available}d</span><span class="bal-sub">/ ${b.allocated}d</span></div>
                      <div class="bal-sub">Lv:${b.approved_leave}${b.auto_half_days ? ` HL:${b.auto_half_days}` : ''}${b.late_deduction ? ` Late:${b.late_deduction}` : ''}${b.pending ? ` P:${b.pending}` : ''}</div>
                    `}
                  </td>
                `).join('')}
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">Late Attendance Policy &amp; Monthly Late Deductions (LATE-01..03)</h3>
          <p class="card-subtitle">Updated automatically on every recalculation, correction, and leave approval</p>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Month</th><th>Employee</th><th>Org / Dept</th><th>Late Days</th><th>Threshold</th><th>Deduction Applied</th></tr></thead>
          <tbody>
            ${lateData.records.length === 0 ? '<tr><td colspan="6" class="empty-state">No late attendance records in the current period.</td></tr>' : lateData.records.map((r) => `
              <tr>
                <td><strong>${LMS.esc(r.year_month)}</strong></td>
                <td><div class="emp-name">${LMS.esc(r.employee_name)}</div><div class="emp-meta">${LMS.esc(r.employee_code)}</div></td>
                <td>${LMS.esc(r.organisation_code)} · ${LMS.esc(r.department_name)}</td>
                <td><span class="badge badge-pending">${r.late_days} day(s)</span></td>
                <td>Every ${r.threshold} late days</td>
                <td>${r.deduction_days > 0 ? `<span class="badge badge-rejected">-${r.deduction_days}d ${LMS.esc(r.leave_type_code)}</span>` : '<span class="emp-meta">Below threshold</span>'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  const adjBtn = container.querySelector('#adjBalBtn');
  if (adjBtn) {
    adjBtn.addEventListener('click', () => {
      app.openModal(`Adjust Leave Balance (${year})`, `
        <form id="adjForm">
          <div class="form-grid">
            <div class="form-group full"><label>Employee *</label><select id="adjEmp">${app.state.employees.map((e) => `<option value="${e.id}">${LMS.esc(e.full_name)} (${LMS.esc(e.employee_code)})</option>`).join('')}</select></div>
            <div class="form-group"><label>Leave Type *</label><select id="adjLt">${balData.leave_types.filter((t) => !t.is_unlimited).map((t) => `<option value="${t.id}">${LMS.esc(t.name)} (${LMS.esc(t.code)})</option>`).join('')}</select></div>
            <div class="form-group"><label>Days (+ or -) *</label><input type="number" step="0.5" id="adjDays" required placeholder="e.g. 2 or -1" /></div>
            <div class="form-group full"><label>Reason *</label><input type="text" id="adjReason" required placeholder="Carry-forward or HR correction" /></div>
          </div>
          <div class="form-actions"><button type="button" class="btn btn-secondary" data-close-modal>Cancel</button><button type="submit" class="btn btn-primary">Apply</button></div>
        </form>
      `);
      document.getElementById('adjForm').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        try {
          await LMS.api.adjustBalance({
            employee_id: Number(document.getElementById('adjEmp').value),
            leave_type_id: Number(document.getElementById('adjLt').value),
            year,
            adjustment_days: Number(document.getElementById('adjDays').value),
            reason: document.getElementById('adjReason').value.trim()
          });
          app.toast('Balance adjusted.', 'success');
          app.closeModal();
          app.renderCurrentView();
        } catch (err) { app.toast(err.message, 'error'); }
      });
    });
  }
};

// 5. HOLIDAY WORK & REPLACEMENT LEAVE CREDITS (RL-01..04)
window.LMS.views.replacement = async function (container, app) {
  const { credits } = await LMS.api.getReplacementCredits();
  container.innerHTML = `
    <div class="toolbar">
      <div>
        <h3 style="margin:0;font-size:15px;">Holiday Work &amp; Replacement Leave Credits (${credits.length})</h3>
        <div class="emp-meta">Punching on a weekend or holiday automatically awards Replacement Leave (RL) credit with policy expiry</div>
      </div>
      <div class="toolbar-actions">
        ${app.state.permissions.can_manual_leave ? '<button class="btn btn-primary btn-sm" id="addRlBtn">+ Add Holiday Work Credit</button>' : ''}
      </div>
    </div>

    <div class="card">
      <div class="table-wrap">
        <table>
          <thead><tr><th>Worked Date</th><th>Employee</th><th>Org / Dept</th><th>Earned</th><th>Used</th><th>Expires On</th><th>Night Stay</th><th>Status</th><th>Notes</th></tr></thead>
          <tbody>
            ${credits.length === 0 ? '<tr><td colspan="9" class="empty-state">No holiday work or replacement credits found.</td></tr>' : credits.map((c) => `
              <tr>
                <td><strong>${LMS.fmtDate(c.worked_date)}</strong></td>
                <td><div class="emp-name">${LMS.esc(c.employee_name)}</div><div class="emp-meta">${LMS.esc(c.employee_code)}</div></td>
                <td>${LMS.esc(c.organisation_code)} · ${LMS.esc(c.department_name)}</td>
                <td><strong>${c.credit_days}d</strong></td>
                <td>${c.used_days}d</td>
                <td>${LMS.fmtDate(c.expires_on)}</td>
                <td>${c.is_night_stay ? '<span class="badge badge-manual">Yes</span>' : 'No'}</td>
                <td>${LMS.badgeStatus(c.status)}</td>
                <td class="emp-meta">${LMS.esc(c.notes)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  const addBtn = container.querySelector('#addRlBtn');
  if (addBtn) {
    addBtn.addEventListener('click', () => {
      app.openModal('Record Holiday Work / Replacement Credit', `
        <form id="rlForm">
          <div class="form-grid">
            <div class="form-group full"><label>Employee *</label><select id="rlEmp">${app.state.employees.filter((e) => e.status === 'active').map((e) => `<option value="${e.id}">${LMS.esc(e.full_name)} (${LMS.esc(e.employee_code)})</option>`).join('')}</select></div>
            <div class="form-group"><label>Worked Date *</label><input type="date" id="rlDate" required value="${LMS.todayIso()}" /></div>
            <div class="form-group"><label>Credit Days *</label><input type="number" step="0.5" min="0.5" id="rlDays" value="1" /></div>
            <div class="form-group full"><label class="checkbox-row"><input type="checkbox" id="rlNight" /><span>Night Stay</span></label></div>
            <div class="form-group full"><label>Notes</label><input type="text" id="rlNotes" placeholder="Weekend client delivery" /></div>
          </div>
          <div class="form-actions"><button type="button" class="btn btn-secondary" data-close-modal>Cancel</button><button type="submit" class="btn btn-primary">Save Credit</button></div>
        </form>
      `);
      document.getElementById('rlForm').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        try {
          await LMS.api.createReplacementCredit({
            employee_id: Number(document.getElementById('rlEmp').value),
            worked_date: document.getElementById('rlDate').value,
            credit_days: Number(document.getElementById('rlDays').value),
            is_night_stay: document.getElementById('rlNight').checked,
            notes: document.getElementById('rlNotes').value.trim()
          });
          app.toast('Replacement credit recorded.', 'success');
          app.closeModal();
          app.renderCurrentView();
        } catch (err) { app.toast(err.message, 'error'); }
      });
    });
  }
};
