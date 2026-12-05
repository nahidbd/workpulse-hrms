window.LMS = window.LMS || {};
window.LMS.views = window.LMS.views || {};

window.LMS.views.dashboard = async function (container, app) {
  const data = await LMS.api.getDashboard({ organisation_id: app.state.orgId });
  const k = data.kpis;
  const perms = app.state.permissions;

  container.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-top"><span class="kpi-label">In Office Today</span><span>🏢</span></div>
        <div class="kpi-value" style="color:var(--success);">${k.in_office_today + k.checked_out_today}</div>
        <div class="kpi-meta">${k.in_office_today} currently in · ${k.checked_out_today} out · ${LMS.fmtDate(data.today)}</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-top"><span class="kpi-label">On Leave / Duty</span><span>📅</span></div>
        <div class="kpi-value" style="color:var(--primary);">${k.on_leave_today + k.station_leave_today}</div>
        <div class="kpi-meta">${k.on_leave_today} leave · ${k.station_leave_today} station leave (OD) · ${k.absent_today} absent</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-top"><span class="kpi-label">Pending Approvals</span><span>⏳</span></div>
        <div class="kpi-value" style="color:var(--warning);">${k.pending_leaves + k.pending_half_days + k.pending_corrections + k.pending_station_leaves}</div>
        <div class="kpi-meta">${k.pending_leaves} leave · ${k.pending_half_days} half-day · ${k.pending_corrections} corr · ${k.pending_station_leaves} StL</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-top"><span class="kpi-label">ZKTeco Terminals</span><span>📡</span></div>
        <div class="kpi-value">${k.devices_online} / ${k.devices_total}</div>
        <div class="kpi-meta">${k.unmatched_punches} unmatched punch(es) · Data from ${LMS.fmtDate(data.data_start_date)}</div>
      </div>
    </div>

    <div class="grid-asym mb-20">
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Notice Board</h3>
            <p class="card-subtitle">Official HR circulars, holiday calendars, and policy updates</p>
          </div>
          ${perms.can_post_notice ? '<button class="btn btn-primary btn-xs" id="postNoticeBtn">+ Publish Notice</button>' : ''}
        </div>
        <div class="card-body" style="display:flex;flex-direction:column;gap:10px;">
          ${data.notices.length === 0 ? '<div class="empty-state">No active notices.</div>' : data.notices.map((n) => `
            <div class="notice-card ${LMS.esc(n.priority)}">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
                <strong style="font-size:13.5px;">${LMS.esc(n.title)}</strong>
                <div style="display:flex;gap:6px;align-items:center;">
                  <span class="emp-meta">${LMS.fmtDate(n.created_at)}</span>
                  ${perms.can_post_notice ? `<button class="btn btn-ghost-danger btn-xs" data-del-notice="${n.id}">×</button>` : ''}
                </div>
              </div>
              <p style="margin:5px 0 4px;font-size:12.5px;color:var(--text-secondary);">${LMS.esc(n.body)}</p>
              <div class="emp-meta">Posted by ${LMS.esc(n.posted_by)}</div>
            </div>
          `).join('')}
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Quick Actions &amp; Approval Queues</h3>
            <p class="card-subtitle">Role: ${LMS.esc(app.state.user.role_label)} · ${LMS.esc(app.state.user.organisation_name)}</p>
          </div>
        </div>
        <div class="card-body" style="display:flex;flex-direction:column;gap:10px;">
          ${perms.can_apply_leave ? `
            <button class="btn btn-primary" data-jump="leaves">Apply / Review Leave Requests (${k.pending_leaves} pending)</button>
            <button class="btn btn-secondary" data-jump="half-day">Half-Day Leave &amp; Auto Deductions (${k.pending_half_days} pending)</button>
            <button class="btn btn-secondary" data-jump="corrections">Attendance Corrections (${k.pending_corrections} pending)</button>
            <button class="btn btn-secondary" data-jump="station-leave">Station Leave / Official Duty (${k.pending_station_leaves} pending)</button>
          ` : ''}
          ${perms.can_view_live_board ? '<button class="btn btn-secondary" data-jump="live-board">Open Live Attendance Board &rarr;</button>' : ''}
          ${perms.can_view_reports ? '<button class="btn btn-secondary" data-jump="reports">Open HR Reports Catalogue (Excel / PDF) &rarr;</button>' : ''}
          ${perms.can_manage_devices ? '<button class="btn btn-secondary" data-jump="devices">Manage ZKTeco Biometric Devices &rarr;</button>' : ''}
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">Organisation &amp; Department Summary</h3>
          <p class="card-subtitle">Headcount and approved leave activity since ${LMS.fmtDate(data.data_start_date)}</p>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Organisation</th>
              <th>Department</th>
              <th>Active Staff</th>
              <th>Approved Leave Days</th>
              <th>Pending Requests</th>
            </tr>
          </thead>
          <tbody>
            ${data.department_summary.map((d) => `
              <tr>
                <td><span class="dept-code-pill">${LMS.esc(d.org_code)}</span> ${LMS.esc(d.org_name)}</td>
                <td><strong>${LMS.esc(d.name)}</strong> <span class="emp-meta">(${LMS.esc(d.code)})</span></td>
                <td>${d.active_employees}</td>
                <td><strong>${Number(d.approved_leave_days).toFixed(1).replace(/\.0$/, '')}d</strong></td>
                <td>${d.pending_leaves > 0 ? `<span class="badge badge-pending">${d.pending_leaves} pending</span>` : '0'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelectorAll('[data-jump]').forEach((el) => {
    el.addEventListener('click', () => app.navigate(el.dataset.jump));
  });

  const postBtn = container.querySelector('#postNoticeBtn');
  if (postBtn) {
    postBtn.addEventListener('click', () => {
      app.openModal(
        'Publish Notice to Dashboard',
        `
          <form id="noticeForm">
            <div class="form-group mb-16">
              <label for="notTitle">Notice Title *</label>
              <input type="text" id="notTitle" required placeholder="e.g., Ramadan Office Hours Schedule" />
            </div>
            <div class="form-group mb-16">
              <label for="notPriority">Priority</label>
              <select id="notPriority">
                <option value="normal">Normal</option>
                <option value="important">Important</option>
                <option value="urgent">Urgent</option>
              </select>
            </div>
            <div class="form-group mb-16">
              <label for="notBody">Message *</label>
              <textarea id="notBody" rows="4" required></textarea>
            </div>
            <div class="form-actions">
              <button type="button" class="btn btn-secondary" data-close-modal>Cancel</button>
              <button type="submit" class="btn btn-primary">Publish</button>
            </div>
          </form>
        `
      );
      document.getElementById('noticeForm').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        try {
          await LMS.api.createNotice({
            title: document.getElementById('notTitle').value.trim(),
            priority: document.getElementById('notPriority').value,
            body: document.getElementById('notBody').value.trim()
          });
          app.toast('Notice published.', 'success');
          app.closeModal();
          app.renderCurrentView();
        } catch (err) {
          app.toast(err.message, 'error');
        }
      });
    });
  }

  container.querySelectorAll('[data-del-notice]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Remove this notice?')) return;
      try {
        await LMS.api.deleteNotice(Number(btn.dataset.delNotice));
        app.toast('Notice removed.', 'success');
        app.renderCurrentView();
      } catch (err) {
        app.toast(err.message, 'error');
      }
    });
  });
};
