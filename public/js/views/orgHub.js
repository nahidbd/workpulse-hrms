window.LMS = window.LMS || {};
window.LMS.views = window.LMS.views || {};

// 1. EMPLOYEES (EMP-01..EMP-05: Cross-org supervisors, live search + Search btn, blood group, leavers, profile drawer)
window.LMS.views.employees = async function (container, app) {
  let search = '';
  let statusFilter = '';
  const canManage = app.state.permissions.can_manage_employees;

  container.innerHTML = `
    <div class="toolbar">
      <div class="toolbar-filters">
        <input type="search" id="empLiveSearch" placeholder="Live search by name or 5075134xx ID..." style="min-width:250px;" />
        <button class="btn btn-secondary btn-sm" id="empSearchBtn">Search</button>
        <select id="empStatusSel">
          <option value="">All Statuses</option>
          <option value="active">Active</option>
          <option value="inactive">Inactive / Leavers</option>
        </select>
      </div>
      <div class="toolbar-actions">
        ${canManage ? '<button class="btn btn-primary btn-sm" id="addEmpBtn">+ Add Employee</button>' : ''}
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title" id="empHeading">Employees</h3>
          <p class="card-subtitle">Shared supervisor structure across Consultants Limited &amp; IPAG Advisory · Click any row for profile, attendance &amp; half-day history</p>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Employee &amp; ID</th>
              <th>Organisation / Dept</th>
              <th>Supervisor</th>
              <th>Blood</th>
              <th>Joined / Left</th>
              <th>Status</th>
              <th style="text-align:right;">Actions</th>
            </tr>
          </thead>
          <tbody id="empBody"><tr><td colspan="7" class="loading-state">Loading employees...</td></tr></tbody>
        </table>
      </div>
    </div>
  `;

  let listCache = [];
  async function loadEmps() {
    const { employees } = await LMS.api.getEmployees({
      organisation_id: app.state.orgId,
      status: statusFilter,
      search
    });
    listCache = employees;
    container.querySelector('#empHeading').textContent = `Employees (${employees.length})`;
    const tbody = container.querySelector('#empBody');
    if (!employees.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="empty-state">No employees found.</td></tr>';
      return;
    }
    tbody.innerHTML = employees.map((e) => `
      <tr>
        <td>
          <div class="emp-cell" style="cursor:pointer;" data-open-profile="${e.id}">
            <div class="avatar">${LMS.esc(LMS.initials(e.full_name))}</div>
            <div>
              <div class="emp-name">${LMS.esc(e.full_name)}</div>
              <div class="emp-meta"><code style="font-family:var(--mono);">${LMS.esc(e.employee_code)}</code> · ${LMS.esc(e.designation)}</div>
            </div>
          </div>
        </td>
        <td><span class="dept-code-pill">${LMS.esc(e.organisation_code)}</span> ${LMS.esc(e.department_name)}<div class="emp-meta">${LMS.esc(e.location)}</div></td>
        <td>${LMS.esc(e.supervisor_name || '—')}</td>
        <td>${e.blood_group ? `<span class="blood-badge">${LMS.esc(e.blood_group)}</span>` : '—'}</td>
        <td class="emp-meta">${LMS.fmtDate(e.join_date)}${e.leaving_date ? `<div style="color:var(--danger);">Left: ${LMS.fmtDate(e.leaving_date)}</div>` : ''}</td>
        <td>${LMS.badgeStatus(e.status)}</td>
        <td style="text-align:right;white-space:nowrap;">
          <button class="btn btn-secondary btn-xs" data-open-profile="${e.id}">Profile</button>
          ${canManage ? `
            <button class="btn btn-secondary btn-xs" data-edit-emp="${e.id}">Edit</button>
            <button class="btn btn-ghost-danger btn-xs" data-del-emp="${e.id}">Erase</button>
          ` : ''}
        </td>
      </tr>
    `).join('');
  }

  let debounce;
  container.querySelector('#empLiveSearch').addEventListener('input', (e) => {
    search = e.target.value;
    clearTimeout(debounce);
    debounce = setTimeout(loadEmps, 160);
  });
  container.querySelector('#empSearchBtn').addEventListener('click', () => {
    search = container.querySelector('#empLiveSearch').value;
    loadEmps();
  });
  container.querySelector('#empStatusSel').addEventListener('change', (e) => {
    statusFilter = e.target.value;
    loadEmps();
  });

  async function openEmpModal(emp) {
    const isEdit = Boolean(emp);
    const [orgRes, deptRes, supRes] = await Promise.all([
      LMS.api.getOrganisations(),
      LMS.api.getDepartments({}),
      LMS.api.getEmployees({ for_supervisor_select: 'true' })
    ]);
    const bloodGroups = ['', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

    app.openModal(isEdit ? `Edit Employee — ${emp.full_name}` : 'Add New Employee', `
      <form id="empModalForm">
        <div class="form-grid">
          <div class="form-group"><label>Employee ID (5075134xx)</label><input type="text" id="efCode" placeholder="Auto-generated if blank" value="${LMS.esc(emp?.employee_code || '')}" /></div>
          <div class="form-group"><label>Device User ID</label><input type="text" id="efDevId" placeholder="Matches Employee ID" value="${LMS.esc(emp?.device_user_id || '')}" /></div>
          <div class="form-group"><label>Full Name *</label><input type="text" id="efName" required value="${LMS.esc(emp?.full_name || '')}" /></div>
          <div class="form-group"><label>Email *</label><input type="email" id="efEmail" required value="${LMS.esc(emp?.email || '')}" /></div>
          <div class="form-group"><label>Phone</label><input type="text" id="efPhone" value="${LMS.esc(emp?.phone || '')}" /></div>
          <div class="form-group"><label>Blood Group</label><select id="efBlood">${bloodGroups.map((bg) => `<option value="${bg}" ${emp?.blood_group === bg ? 'selected' : ''}>${bg || 'Unspecified'}</option>`).join('')}</select></div>
          <div class="form-group">
            <label>Organisation *</label>
            <select id="efOrg" ${app.state.user.role !== 'admin' ? 'disabled' : ''}>
              ${orgRes.organisations.map((o) => `<option value="${o.id}" ${(emp?.organisation_id || app.state.user.organisation_id) === o.id ? 'selected' : ''}>${LMS.esc(o.name)} (${LMS.esc(o.code)})</option>`).join('')}
            </select>
          </div>
          <div class="form-group">
            <label>Department *</label>
            <select id="efDept" required>
              ${deptRes.departments.map((d) => `<option value="${d.id}" ${emp?.department_id === d.id ? 'selected' : ''}>${LMS.esc(d.name)} — ${LMS.esc(d.organisation_code)}</option>`).join('')}
            </select>
          </div>
          <div class="form-group"><label>Designation *</label><input type="text" id="efDesig" required value="${LMS.esc(emp?.designation || 'Consultant')}" /></div>
          <div class="form-group"><label>Office Location</label><input type="text" id="efLoc" value="${LMS.esc(emp?.location || 'Dhaka, Level 4')}" /></div>
          <div class="form-group">
            <label>Supervisor (Either Organisation — EMP-02)</label>
            <select id="efSup">
              <option value="">None</option>
              ${supRes.employees.filter((x) => !emp || x.id !== emp.id).map((s) => `<option value="${s.id}" ${emp?.supervisor_id === s.id ? 'selected' : ''}>${LMS.esc(s.full_name)} (${LMS.esc(s.organisation_code)})</option>`).join('')}
            </select>
          </div>
          <div class="form-group">
            <label>Shift</label>
            <select id="efShift">
              <option value="">Organisation Default</option>
              ${orgRes.shifts.map((sh) => `<option value="${sh.id}" ${emp?.shift_id === sh.id ? 'selected' : ''}>${LMS.esc(sh.name)}</option>`).join('')}
            </select>
          </div>
          <div class="form-group"><label>Joining Date *</label><input type="date" id="efJoin" required value="${LMS.esc(emp?.join_date || LMS.todayIso())}" /></div>
          <div class="form-group"><label>Leaving Date (drops out of attendance after)</label><input type="date" id="efLeave" value="${LMS.esc(emp?.leaving_date || '')}" /></div>
          <div class="form-group">
            <label>Status</label>
            <select id="efStatus"><option value="active" ${emp?.status !== 'inactive' ? 'selected' : ''}>Active</option><option value="inactive" ${emp?.status === 'inactive' ? 'selected' : ''}>Inactive</option></select>
          </div>
        </div>
        <div class="form-actions"><button type="button" class="btn btn-secondary" data-close-modal>Cancel</button><button type="submit" class="btn btn-primary">${isEdit ? 'Save Changes' : 'Create Employee'}</button></div>
      </form>
    `);

    document.getElementById('empModalForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const payload = {
        employee_code: document.getElementById('efCode').value.trim(),
        device_user_id: document.getElementById('efDevId').value.trim(),
        full_name: document.getElementById('efName').value.trim(),
        email: document.getElementById('efEmail').value.trim(),
        phone: document.getElementById('efPhone').value.trim(),
        blood_group: document.getElementById('efBlood').value,
        organisation_id: Number(document.getElementById('efOrg').value),
        department_id: Number(document.getElementById('efDept').value),
        designation: document.getElementById('efDesig').value.trim(),
        location: document.getElementById('efLoc').value.trim(),
        supervisor_id: document.getElementById('efSup').value ? Number(document.getElementById('efSup').value) : null,
        shift_id: document.getElementById('efShift').value ? Number(document.getElementById('efShift').value) : null,
        join_date: document.getElementById('efJoin').value,
        leaving_date: document.getElementById('efLeave').value || null,
        status: document.getElementById('efStatus').value
      };
      try {
        if (isEdit) await LMS.api.updateEmployee(emp.id, payload);
        else await LMS.api.createEmployee(payload);
        app.toast(isEdit ? 'Employee updated.' : 'Employee created.', 'success');
        app.closeModal();
        await app.refreshReferenceData();
        loadEmps();
      } catch (err) { app.toast(err.message, 'error'); }
    });
  }

  async function openProfileDrawer(empId) {
    app.openDrawer('Employee Profile', '<div class="loading-state">Loading profile...</div>');
    try {
      const data = await LMS.api.getEmployeeDetail(empId, {});
      const e = data.employee;
      document.getElementById('drawerTitle').textContent = `${e.full_name} (${e.employee_code})`;
      document.getElementById('drawerBody').innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:flex-start;padding-bottom:14px;border-bottom:1px solid var(--border);margin-bottom:16px;">
          <div>
            <div style="font-weight:700;font-size:16px;">${LMS.esc(e.full_name)} ${e.blood_group ? `<span class="blood-badge">${LMS.esc(e.blood_group)}</span>` : ''}</div>
            <div class="emp-meta">${LMS.esc(e.designation)} · ${LMS.esc(e.organisation_name)} · ${LMS.esc(e.department_name)}</div>
            <div class="emp-meta">Supervisor: ${LMS.esc(e.supervisor_name ? `${e.supervisor_name} (${e.supervisor_org_code || ''})` : 'None')} · Device ID: ${LMS.esc(e.device_user_id)}</div>
            <div class="emp-meta">Joined: ${LMS.fmtDate(e.join_date)}${e.leaving_date ? ` · Left: ${LMS.fmtDate(e.leaving_date)}` : ''}</div>
          </div>
          <a href="/api/reports/daily_attendance?employee_id=${e.id}&format=pdf" target="_blank" class="btn btn-secondary btn-xs">Print PDF</a>
        </div>

        <h4 style="margin:0 0 8px;font-size:12.5px;text-transform:uppercase;color:var(--text-muted);">Leave Balances (${data.year})</h4>
        <div class="grid-2 mb-16">
          ${data.balances.map((b) => `
            <div style="border:1px solid var(--border);border-radius:8px;padding:10px;">
              ${LMS.badgeLeaveType(b.leave_type_name, b.leave_type_code, b.color)}
              <div style="font-size:18px;font-weight:800;margin-top:4px;">${b.is_unlimited ? `${b.used}d LWP` : `${b.available}d <span class="emp-meta">/ ${b.allocated}d</span>`}</div>
              <div class="emp-meta">Approved: ${b.approved_leave}d · Auto HL: ${b.auto_half_days}d · Late: ${b.late_deduction}d</div>
            </div>
          `).join('')}
        </div>

        <h4 style="margin:0 0 8px;font-size:12.5px;text-transform:uppercase;color:var(--text-muted);">Half-Day Deduction History (${data.half_days.length})</h4>
        ${data.half_days.length === 0 ? '<p class="emp-meta mb-16">No automatic half-day entries.</p>' : `
          <div class="table-wrap mb-16" style="border:1px solid var(--border);border-radius:8px;">
            <table><thead><tr><th>Date</th><th>Punch</th><th>State</th><th>Notes</th></tr></thead>
            <tbody>${data.half_days.map((h) => `<tr><td>${LMS.fmtDate(h.attendance_date)}</td><td>${LMS.fmtTime(h.trigger_punch_time)}</td><td>${LMS.badgeStatus(h.status)}</td><td class="emp-meta">${LMS.esc(h.notes)}</td></tr>`).join('')}</tbody></table>
          </div>
        `}

        <h4 style="margin:0 0 8px;font-size:12.5px;text-transform:uppercase;color:var(--text-muted);">Recent Daily Attendance (${data.attendance.length})</h4>
        <div class="table-wrap" style="border:1px solid var(--border);border-radius:8px;">
          <table><thead><tr><th>Date</th><th>In / Out</th><th>Code</th><th>Late</th></tr></thead>
          <tbody>${data.attendance.slice(0, 15).map((a) => `<tr><td>${LMS.fmtDate(a.attendance_date)}</td><td>${LMS.fmtTime(a.effective_in)} / ${LMS.fmtTime(a.effective_out)}</td><td>${LMS.badgeCode(a.status_code)}</td><td>${a.late_minutes ? `${a.late_minutes}m` : '—'}</td></tr>`).join('')}</tbody></table>
        </div>
      `;
    } catch (err) { app.toast(err.message, 'error'); app.closeDrawer(); }
  }

  const addBtn = container.querySelector('#addEmpBtn');
  if (addBtn) addBtn.addEventListener('click', () => openEmpModal(null));

  container.addEventListener('click', async (e) => {
    const prof = e.target.closest('[data-open-profile]');
    if (prof) return openProfileDrawer(Number(prof.dataset.openProfile));
    const ed = e.target.closest('[data-edit-emp]');
    if (ed) {
      const emp = listCache.find((x) => x.id === Number(ed.dataset.editEmp));
      if (emp) openEmpModal(emp);
      return;
    }
    const del = e.target.closest('[data-del-emp]');
    if (del) {
      if (!confirm('Permanently erase this employee and all linked records?')) return;
      try {
        await LMS.api.deleteEmployee(Number(del.dataset.delEmp));
        app.toast('Employee erased.', 'success');
        await app.refreshReferenceData();
        loadEmps();
      } catch (err) { app.toast(err.message, 'error'); }
    }
  });

  await loadEmps();
};

// 2. ORGANISATIONS & DEPARTMENTS & POLICY SETTINGS
window.LMS.views.departments = async function (container, app) {
  const [{ organisations }, { departments }] = await Promise.all([
    LMS.api.getOrganisations(),
    LMS.api.getDepartments({ organisation_id: app.state.orgId })
  ]);
  const isAdmin = app.state.permissions.can_manage_org_structure;

  container.innerHTML = `
    <div class="card mb-20">
      <div class="card-header">
        <div>
          <h3 class="card-title">Organisations &amp; Attendance / Leave Policies</h3>
          <p class="card-subtitle">Two organisations served on one portal · Weekends (Fri, Sat), shift hours, grace minutes, leave quotas &amp; late policy</p>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Organisation</th><th>Weekends</th><th>Shift &amp; Grace</th><th>CL / SL Quota</th><th>RL Expiry</th><th>Late Deduction Rule</th>${isAdmin ? '<th style="text-align:right;">Edit</th>' : ''}</tr></thead>
          <tbody>
            ${organisations.map((o) => `
              <tr>
                <td><span class="dept-code-pill">${LMS.esc(o.code)}</span> <strong>${LMS.esc(o.name)}</strong></td>
                <td>${LMS.esc(o.weekends === '5,6' ? 'Fri, Sat' : o.weekends)}</td>
                <td>${LMS.fmtTime(o.shift_start)} – ${LMS.fmtTime(o.shift_end)} (+${o.grace_minutes}m)</td>
                <td>CL: <strong>${o.cl_quota}d</strong> (CF ${o.cl_carry_forward_max}d) · SL: <strong>${o.sl_quota}d</strong></td>
                <td>${o.rl_expiry_days} days</td>
                <td>${o.late_threshold_days} lates &rarr; -${o.late_deduction_days}d ${LMS.esc(o.late_deduction_leave_code)}</td>
                ${isAdmin ? `<td style="text-align:right;"><button class="btn btn-secondary btn-xs" data-edit-org="${o.id}">Configure</button></td>` : ''}
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="toolbar">
      <div><h3 style="margin:0;font-size:15px;">Departments (${departments.length})</h3></div>
      <div class="toolbar-actions"><button class="btn btn-primary btn-sm" id="addDeptBtn">+ Add Department</button></div>
    </div>

    <div class="card">
      <div class="table-wrap">
        <table>
          <thead><tr><th>Organisation</th><th>Code</th><th>Department Name</th><th>Head</th><th>Active Staff</th><th style="text-align:right;">Actions</th></tr></thead>
          <tbody>
            ${departments.map((d) => `
              <tr>
                <td><span class="dept-code-pill">${LMS.esc(d.organisation_code)}</span> ${LMS.esc(d.organisation_name)}</td>
                <td><strong>${LMS.esc(d.code)}</strong></td>
                <td><div class="emp-name">${LMS.esc(d.name)}</div><div class="emp-meta">${LMS.esc(d.description)}</div></td>
                <td>${LMS.esc(d.head_name || '—')}</td>
                <td><strong>${d.active_employees}</strong> / ${d.total_employees}</td>
                <td style="text-align:right;white-space:nowrap;">
                  <button class="btn btn-secondary btn-xs" data-edit-dept="${d.id}">Edit</button>
                  <button class="btn btn-ghost-danger btn-xs" data-del-dept="${d.id}">Delete</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  const openDeptModal = (dept) => {
    app.openModal(dept ? `Edit Department — ${dept.name}` : 'Add Department', `
      <form id="deptModalForm">
        <div class="form-grid">
          <div class="form-group full"><label>Organisation *</label><select id="dfOrg">${organisations.map((o) => `<option value="${o.id}" ${(dept?.organisation_id || app.state.user.organisation_id) === o.id ? 'selected' : ''}>${LMS.esc(o.name)}</option>`).join('')}</select></div>
          <div class="form-group"><label>Code *</label><input type="text" id="dfCode" required value="${LMS.esc(dept?.code || '')}" /></div>
          <div class="form-group"><label>Name *</label><input type="text" id="dfName" required value="${LMS.esc(dept?.name || '')}" /></div>
          <div class="form-group full"><label>Department Head</label><input type="text" id="dfHead" value="${LMS.esc(dept?.head_name || '')}" /></div>
          <div class="form-group full"><label>Description</label><textarea id="dfDesc" rows="2">${LMS.esc(dept?.description || '')}</textarea></div>
        </div>
        <div class="form-actions"><button type="button" class="btn btn-secondary" data-close-modal>Cancel</button><button type="submit" class="btn btn-primary">Save</button></div>
      </form>
    `);
    document.getElementById('deptModalForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const payload = {
        organisation_id: Number(document.getElementById('dfOrg').value),
        code: document.getElementById('dfCode').value.trim(),
        name: document.getElementById('dfName').value.trim(),
        head_name: document.getElementById('dfHead').value.trim(),
        description: document.getElementById('dfDesc').value.trim()
      };
      try {
        if (dept) await LMS.api.updateDepartment(dept.id, payload);
        else await LMS.api.createDepartment(payload);
        app.toast('Department saved.', 'success');
        app.closeModal();
        app.renderCurrentView();
      } catch (err) { app.toast(err.message, 'error'); }
    });
  };

  container.querySelector('#addDeptBtn').addEventListener('click', () => openDeptModal(null));
  container.addEventListener('click', async (e) => {
    const orgBtn = e.target.closest('[data-edit-org]');
    if (orgBtn) {
      const o = organisations.find((x) => x.id === Number(orgBtn.dataset.editOrg));
      if (!o) return;
      app.openModal(`Configure Organisation Policy — ${o.name}`, `
        <form id="orgPolForm">
          <div class="form-grid">
            <div class="form-group"><label>Shift Start</label><input type="time" id="opStart" value="${LMS.esc(o.shift_start)}" /></div>
            <div class="form-group"><label>Shift End</label><input type="time" id="opEnd" value="${LMS.esc(o.shift_end)}" /></div>
            <div class="form-group"><label>Grace Minutes</label><input type="number" id="opGrace" value="${o.grace_minutes}" /></div>
            <div class="form-group"><label>Weekends (0=Sun..6=Sat)</label><input type="text" id="opWk" value="${LMS.esc(o.weekends)}" /></div>
            <div class="form-group"><label>CL Annual Quota</label><input type="number" id="opCl" value="${o.cl_quota}" /></div>
            <div class="form-group"><label>SL Annual Quota</label><input type="number" id="opSl" value="${o.sl_quota}" /></div>
            <div class="form-group"><label>CL Max Carry Forward</label><input type="number" id="opClCf" value="${o.cl_carry_forward_max}" /></div>
            <div class="form-group"><label>RL Credit Expiry (days)</label><input type="number" id="opRlExp" value="${o.rl_expiry_days}" /></div>
            <div class="form-group"><label>Late Policy Threshold (days/mo)</label><input type="number" id="opLateTh" value="${o.late_threshold_days}" /></div>
            <div class="form-group"><label>Late Deduction (days)</label><input type="number" step="0.5" id="opLateDed" value="${o.late_deduction_days}" /></div>
          </div>
          <div class="form-actions"><button type="button" class="btn btn-secondary" data-close-modal>Cancel</button><button type="submit" class="btn btn-primary">Save Policy</button></div>
        </form>
      `);
      document.getElementById('orgPolForm').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        try {
          await LMS.api.updateOrganisation(o.id, {
            shift_start: document.getElementById('opStart').value,
            shift_end: document.getElementById('opEnd').value,
            grace_minutes: Number(document.getElementById('opGrace').value),
            weekends: document.getElementById('opWk').value,
            cl_quota: Number(document.getElementById('opCl').value),
            sl_quota: Number(document.getElementById('opSl').value),
            cl_carry_forward_max: Number(document.getElementById('opClCf').value),
            rl_expiry_days: Number(document.getElementById('opRlExp').value),
            late_threshold_days: Number(document.getElementById('opLateTh').value),
            late_deduction_days: Number(document.getElementById('opLateDed').value)
          });
          app.toast('Organisation policy updated.', 'success');
          app.closeModal();
          app.renderCurrentView();
        } catch (err) { app.toast(err.message, 'error'); }
      });
      return;
    }

    const edDept = e.target.closest('[data-edit-dept]');
    if (edDept) {
      const d = departments.find((x) => x.id === Number(edDept.dataset.editDept));
      if (d) openDeptModal(d);
      return;
    }
    const delDept = e.target.closest('[data-del-dept]');
    if (delDept) {
      const d = departments.find((x) => x.id === Number(delDept.dataset.delDept));
      if (!d) return;
      if (d.total_employees > 0) {
        const target = departments.find((x) => x.id !== d.id);
        if (!target) return app.toast('Create another department first to reassign employees.', 'warning');
        if (!confirm(`"${d.name}" has ${d.total_employees} employee(s). Reassign them to "${target.name}" and delete "${d.name}"?`)) return;
        await LMS.api.deleteDepartment(d.id, { reassign_to: target.id });
      } else {
        if (!confirm(`Delete department "${d.name}"?`)) return;
        await LMS.api.deleteDepartment(d.id, {});
      }
      app.toast('Department deleted.', 'success');
      app.renderCurrentView();
    }
  });
};

// 3. HOLIDAYS (2027 GOVT LIST) & RAMADAN SPECIAL SCHEDULES (HOL-01..03)
window.LMS.views.holidays = async function (container, app) {
  const { holidays, special_schedules } = await LMS.api.getHolidays({});
  const canEdit = app.state.permissions.can_manage_holidays;

  container.innerHTML = `
    <div class="card mb-20">
      <div class="card-header">
        <div>
          <h3 class="card-title">Special Schedules (e.g., Ramadan Office Hours — HOL-02)</h3>
          <p class="card-subtitle">Overrides regular shift hours &amp; half-day midpoint during the configured date range</p>
        </div>
        ${canEdit ? '<button class="btn btn-primary btn-xs" id="addSchedBtn">+ Add Special Schedule</button>' : ''}
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Schedule Name</th><th>Date Range</th><th>Hours</th><th>Grace</th><th>Auto Half-Day After</th>${canEdit ? '<th style="text-align:right;">Action</th>' : ''}</tr></thead>
          <tbody>
            ${special_schedules.map((s) => `
              <tr>
                <td><strong>${LMS.esc(s.name)}</strong></td>
                <td>${LMS.fmtDate(s.start_date)} &rarr; ${LMS.fmtDate(s.end_date)}</td>
                <td>${LMS.fmtTime(s.start_time)} – ${LMS.fmtTime(s.end_time)}</td>
                <td>${s.grace_minutes} min</td>
                <td>${LMS.fmtTime(s.half_day_after)}</td>
                ${canEdit ? `<td style="text-align:right;"><button class="btn btn-ghost-danger btn-xs" data-del-sched="${s.id}">Delete</button></td>` : ''}
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">Official Holiday Calendar (${holidays.length} loaded · incl. 2027 Bangladesh Govt Notice)</h3>
          <p class="card-subtitle">General &amp; Executive holidays are excluded from leave day counts (LV-02); Optional religious holidays are taken as leave (BR-16)</p>
        </div>
        ${canEdit ? '<button class="btn btn-primary btn-xs" id="addHolBtn">+ Add Holiday</button>' : ''}
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Holiday Name</th><th>Type</th><th>Rule</th>${canEdit ? '<th style="text-align:right;">Action</th>' : ''}</tr></thead>
          <tbody>
            ${holidays.map((h) => `
              <tr>
                <td style="white-space:nowrap;font-weight:600;">${LMS.fmtDate(h.holiday_date)}</td>
                <td>${LMS.esc(h.name)}</td>
                <td><span class="badge ${h.holiday_type === 'general' ? 'badge-approved' : h.holiday_type === 'executive' ? 'badge-application' : 'badge-pending'}">${LMS.esc(h.holiday_type)}</span></td>
                <td class="emp-meta">${h.is_fixed ? 'Fixed Date' : 'Moon / Variable'}</td>
                ${canEdit ? `<td style="text-align:right;"><button class="btn btn-ghost-danger btn-xs" data-del-hol="${h.id}">Delete</button></td>` : ''}
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  if (canEdit) {
    container.querySelector('#addHolBtn').addEventListener('click', () => {
      app.openModal('Add Holiday', `
        <form id="holForm">
          <div class="form-grid">
            <div class="form-group"><label>Date *</label><input type="date" id="hDate" required /></div>
            <div class="form-group"><label>Type</label><select id="hType"><option value="general">General</option><option value="executive">Executive</option><option value="optional">Optional (Taken as Leave)</option></select></div>
            <div class="form-group full"><label>Holiday Name *</label><input type="text" id="hName" required /></div>
          </div>
          <div class="form-actions"><button type="button" class="btn btn-secondary" data-close-modal>Cancel</button><button type="submit" class="btn btn-primary">Add Holiday</button></div>
        </form>
      `);
      document.getElementById('holForm').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        try {
          await LMS.api.createHoliday({ holiday_date: document.getElementById('hDate').value, name: document.getElementById('hName').value, holiday_type: document.getElementById('hType').value });
          app.toast('Holiday added.', 'success');
          app.closeModal();
          app.renderCurrentView();
        } catch (err) { app.toast(err.message, 'error'); }
      });
    });

    container.querySelector('#addSchedBtn').addEventListener('click', () => {
      app.openModal('Add Special Schedule', `
        <form id="schedForm">
          <div class="form-grid">
            <div class="form-group full"><label>Schedule Name *</label><input type="text" id="scName" required placeholder="e.g., Ramadan Office Hours" /></div>
            <div class="form-group"><label>Start Date *</label><input type="date" id="scS" required /></div>
            <div class="form-group"><label>End Date *</label><input type="date" id="scE" required /></div>
            <div class="form-group"><label>Shift Start *</label><input type="time" id="scIn" value="09:00" /></div>
            <div class="form-group"><label>Shift End *</label><input type="time" id="scOut" value="15:30" /></div>
            <div class="form-group"><label>Auto Half-Day After</label><input type="time" id="scHd" value="12:15" /></div>
            <div class="form-group"><label>Grace Minutes</label><input type="number" id="scGr" value="15" /></div>
          </div>
          <div class="form-actions"><button type="button" class="btn btn-secondary" data-close-modal>Cancel</button><button type="submit" class="btn btn-primary">Save Schedule</button></div>
        </form>
      `);
      document.getElementById('schedForm').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        try {
          await LMS.api.createSpecialSchedule({
            name: document.getElementById('scName').value,
            start_date: document.getElementById('scS').value,
            end_date: document.getElementById('scE').value,
            start_time: document.getElementById('scIn').value,
            end_time: document.getElementById('scOut').value,
            half_day_after: document.getElementById('scHd').value,
            grace_minutes: Number(document.getElementById('scGr').value)
          });
          app.toast('Special schedule saved.', 'success');
          app.closeModal();
          app.renderCurrentView();
        } catch (err) { app.toast(err.message, 'error'); }
      });
    });

    container.addEventListener('click', async (e) => {
      const dh = e.target.closest('[data-del-hol]');
      if (dh) { await LMS.api.deleteHoliday(Number(dh.dataset.delHol)); app.toast('Holiday removed.', 'success'); app.renderCurrentView(); return; }
      const ds = e.target.closest('[data-del-sched]');
      if (ds) { await LMS.api.deleteSpecialSchedule(Number(ds.dataset.delSched)); app.toast('Schedule removed.', 'success'); app.renderCurrentView(); }
    });
  }
};
