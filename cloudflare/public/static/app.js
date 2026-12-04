(() => {
  const state = {
    token: localStorage.getItem("wp_token") || null,
    user: null,
    departments: [],
    employees: [],
    leaveTypes: [],
    section: "dashboard",
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function toast(msg, type = "info") {
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = msg;
    $("#toast-container").appendChild(el);
    setTimeout(() => el.remove(), 3800);
  }

  function fmtMoney(v) {
    return "$" + Number(v || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtTime(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    return isNaN(d) ? iso : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function statusBadge(st) {
    const map = {
      present: "badge-green", active: "badge-green", approved: "badge-green", paid: "badge-green",
      late: "badge-yellow", pending: "badge-yellow", draft: "badge-yellow", half_day: "badge-yellow",
      absent: "badge-red", rejected: "badge-red", terminated: "badge-red",
      on_leave: "badge-blue", cancelled: "badge-gray",
    };
    return `<span class="badge ${map[st] || "badge-gray"}">${String(st).replace("_", " ")}</span>`;
  }

  async function api(path, opts = {}) {
    const headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    if (state.token) headers["Authorization"] = `Bearer ${state.token}`;
    const res = await fetch(path, { ...opts, headers });
    if (res.status === 204) return null;
    const isJson = (res.headers.get("content-type") || "").includes("application/json");
    const data = isJson ? await res.json() : await res.text();
    if (!res.ok) {
      const detail = typeof data === "object" && data && data.detail ? data.detail : "Request failed";
      throw new Error(Array.isArray(detail) ? detail.map((d) => d.msg).join(", ") : detail);
    }
    return data;
  }

  function openModal(title, html) {
    $("#modal-title").textContent = title;
    $("#modal-body").innerHTML = html;
    $("#modal-overlay").classList.remove("hidden");
  }

  function closeModal() {
    $("#modal-overlay").classList.add("hidden");
    $("#modal-body").innerHTML = "";
  }

  function applyRoleVisibility() {
    const role = state.user?.role || "employee";
    const isHr = role === "admin" || role === "hr";
    const isMgr = isHr || role === "manager";
    $$(".hr-only").forEach((el) => el.classList.toggle("hidden", !isHr));
    $$(".manager-only").forEach((el) => el.classList.toggle("hidden", !isMgr));
  }

  async function initSession() {
    if (!state.token) {
      $("#login-view").classList.remove("hidden");
      $("#app-shell").classList.add("hidden");
      return;
    }
    try {
      state.user = await api("/api/v1/auth/me");
      $("#login-view").classList.add("hidden");
      $("#app-shell").classList.remove("hidden");
      $("#user-badge").innerHTML = `<strong>${state.user.full_name}</strong><span>${state.user.role} · ${state.user.employee_code}</span>`;
      applyRoleVisibility();

      const now = new Date();
      $("#payroll-year").value = now.getFullYear();
      $("#payroll-month").value = now.getMonth() + 1;

      await Promise.all([loadReferenceData(), loadSection(state.section)]);
    } catch {
      localStorage.removeItem("wp_token");
      state.token = null;
      $("#login-view").classList.remove("hidden");
      $("#app-shell").classList.add("hidden");
    }
  }

  async function loadReferenceData() {
    const [depts, leaveTypes] = await Promise.all([
      api("/api/v1/departments"),
      api("/api/v1/leaves/types"),
    ]);
    state.departments = depts;
    state.leaveTypes = leaveTypes;

    const deptFilter = $("#emp-dept-filter");
    deptFilter.innerHTML = `<option value="">All Departments</option>` +
      depts.map((d) => `<option value="${d.id}">${d.name}</option>`).join("");

    if (state.user.role !== "employee") {
      state.employees = await api("/api/v1/employees");
    }
  }

  const sectionMeta = {
    dashboard: ["Dashboard", "Organization overview and daily operations"],
    attendance: ["Attendance", "Daily clock-in/out logs, shift compliance & overtime"],
    leaves: ["Leave Management", "Entitlement balances, leave applications & approvals"],
    payroll: ["Payroll & Payslips", "Monthly salary runs, deductions & printable payslips"],
    employees: ["Employees", "Employee profiles, roles & compensation structures"],
    departments: ["Departments", "Organizational units, budgets & leadership"],
  };

  async function loadSection(name) {
    state.section = name;
    $$(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.section === name));
    $$(".section").forEach((s) => s.classList.toggle("active", s.id === `section-${name}`));
    const [title, sub] = sectionMeta[name] || [name, ""];
    $("#page-title").textContent = title;
    $("#page-subtitle").textContent = sub;

    try {
      if (name === "dashboard") await renderDashboard();
      else if (name === "attendance") await renderAttendance();
      else if (name === "leaves") await renderLeaves();
      else if (name === "payroll") await renderPayroll();
      else if (name === "employees") await renderEmployees();
      else if (name === "departments") await renderDepartments();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  async function renderDashboard() {
    const data = await api("/api/v1/dashboard/summary");
    $("#dashboard-kpis").innerHTML = `
      <div class="kpi-card"><div class="kpi-label">Active Employees</div><div class="kpi-value">${data.active_employees}</div><div class="kpi-sub">${data.total_departments} active departments</div></div>
      <div class="kpi-card"><div class="kpi-label">Present Today</div><div class="kpi-value">${data.present_today}</div><div class="kpi-sub">${data.late_today} late · ${data.on_leave_today} on leave</div></div>
      <div class="kpi-card"><div class="kpi-label">Pending Leaves</div><div class="kpi-value">${data.pending_leave_requests}</div><div class="kpi-sub">Awaiting review</div></div>
      <div class="kpi-card"><div class="kpi-label">Month Net Payroll</div><div class="kpi-value">${fmtMoney(data.current_month_payroll_net)}</div><div class="kpi-sub">${data.current_month_payroll_count} payslips generated</div></div>
    `;
    $("#dashboard-dept-tbody").innerHTML = data.department_breakdown.map((d) => `
      <tr>
        <td><strong>${d.department_code}</strong></td>
        <td>${d.department_name}</td>
        <td>${d.employee_count}</td>
        <td>${d.present_today}</td>
        <td>${fmtMoney(d.monthly_base_payroll)}</td>
      </tr>
    `).join("") || `<tr><td colspan="5" class="muted">No departments found</td></tr>`;
  }

  async function renderAttendance() {
    const params = new URLSearchParams();
    if ($("#att-date-from").value) params.set("date_from", $("#att-date-from").value);
    if ($("#att-date-to").value) params.set("date_to", $("#att-date-to").value);
    if ($("#att-status-filter").value) params.set("status", $("#att-status-filter").value);
    const records = await api(`/api/v1/attendance?${params.toString()}`);
    $("#attendance-tbody").innerHTML = records.map((r) => `
      <tr>
        <td>${r.work_date}</td>
        <td><strong>${r.employee_name}</strong> <span class="muted">(${r.employee_code})</span></td>
        <td>${r.department_name || "—"}</td>
        <td>${r.work_mode}</td>
        <td>${fmtTime(r.clock_in)}</td>
        <td>${fmtTime(r.clock_out)}</td>
        <td>${r.worked_hours.toFixed(2)}h</td>
        <td>${r.late_minutes}</td>
        <td>${r.overtime_hours.toFixed(2)}h</td>
        <td>${statusBadge(r.status)}</td>
      </tr>
    `).join("") || `<tr><td colspan="10" class="muted">No attendance records match the filter</td></tr>`;
  }

  async function renderLeaves() {
    const params = new URLSearchParams();
    if ($("#leave-status-filter").value) params.set("status", $("#leave-status-filter").value);
    const [balances, requests] = await Promise.all([
      api("/api/v1/leaves/balances"),
      api(`/api/v1/leaves/requests?${params.toString()}`),
    ]);
    $("#leave-balances-grid").innerHTML = balances.map((b) => `
      <div class="kpi-card">
        <div class="kpi-label">${b.leave_type_name} (${b.is_paid ? "Paid" : "Unpaid"})</div>
        <div class="kpi-value">${b.remaining_days} <span class="muted">days left</span></div>
        <div class="kpi-sub">Allocated ${b.allocated_days} · Used ${b.used_days} · Pending ${b.pending_days}</div>
      </div>
    `).join("");

    const canReview = ["admin", "hr", "manager"].includes(state.user.role);
    $("#leaves-tbody").innerHTML = requests.map((r) => {
      let actions = "";
      if (r.status === "pending" && canReview) {
        actions += `<button class="btn btn-success btn-sm" data-leave-action="approve" data-id="${r.id}">Approve</button> `;
        actions += `<button class="btn btn-danger btn-sm" data-leave-action="reject" data-id="${r.id}">Reject</button> `;
      }
      if ((r.status === "pending" || r.status === "approved") && (r.employee_id === state.user.id || ["admin", "hr"].includes(state.user.role))) {
        actions += `<button class="btn btn-ghost btn-sm" data-leave-cancel="${r.id}">Cancel</button>`;
      }
      return `
        <tr>
          <td><strong>${r.employee_name}</strong> <span class="muted">(${r.employee_code})</span></td>
          <td>${r.leave_type_name}</td>
          <td>${r.start_date} → ${r.end_date}</td>
          <td>${r.total_days}</td>
          <td>${r.reason}</td>
          <td>${statusBadge(r.status)}</td>
          <td>${actions || "—"}</td>
        </tr>
      `;
    }).join("") || `<tr><td colspan="7" class="muted">No leave requests found</td></tr>`;
  }

  async function renderPayroll() {
    const year = Number($("#payroll-year").value);
    const month = Number($("#payroll-month").value);
    const isHr = ["admin", "hr"].includes(state.user.role);
    const records = await api(`/api/v1/payroll?year=${year}&month=${month}`);

    if (isHr) {
      const summary = await api(`/api/v1/payroll/summary?year=${year}&month=${month}`);
      $("#payroll-summary-grid").innerHTML = `
        <div class="kpi-card"><div class="kpi-label">Employees Processed</div><div class="kpi-value">${summary.employee_count}</div><div class="kpi-sub">Draft ${summary.status_breakdown.draft || 0} · Approved ${summary.status_breakdown.approved || 0} · Paid ${summary.status_breakdown.paid || 0}</div></div>
        <div class="kpi-card"><div class="kpi-label">Total Gross</div><div class="kpi-value">${fmtMoney(summary.total_gross)}</div><div class="kpi-sub">Overtime: ${fmtMoney(summary.total_overtime_pay)}</div></div>
        <div class="kpi-card"><div class="kpi-label">Total Deductions</div><div class="kpi-value">${fmtMoney(summary.total_deductions)}</div><div class="kpi-sub">Tax, PF &amp; unpaid leave</div></div>
        <div class="kpi-card"><div class="kpi-label">Total Net Disbursable</div><div class="kpi-value">${fmtMoney(summary.total_net)}</div><div class="kpi-sub">Period ${year}-${String(month).padStart(2, "0")}</div></div>
      `;
    } else {
      $("#payroll-summary-grid").innerHTML = "";
    }

    $("#payroll-tbody").innerHTML = records.map((p) => {
      let actions = `<button class="btn btn-ghost btn-sm" data-payslip-id="${p.id}">Payslip</button> `;
      if (isHr && p.status === "draft") {
        actions += `<button class="btn btn-secondary btn-sm" data-pay-approve="${p.id}">Approve</button> `;
      }
      if (isHr && p.status !== "paid") {
        actions += `<button class="btn btn-success btn-sm" data-pay-paid="${p.id}">Mark Paid</button>`;
      }
      return `
        <tr>
          <td><strong>${p.employee_name}</strong> <span class="muted">(${p.employee_code})</span></td>
          <td>${p.department_name || "—"}</td>
          <td>${p.year}-${String(p.month).padStart(2, "0")}</td>
          <td>${fmtMoney(p.gross_salary)}</td>
          <td>${fmtMoney(p.overtime_pay)}</td>
          <td>${fmtMoney(p.total_deductions)}</td>
          <td><strong>${fmtMoney(p.net_salary)}</strong></td>
          <td>${statusBadge(p.status)}</td>
          <td>${actions}</td>
        </tr>
      `;
    }).join("") || `<tr><td colspan="9" class="muted">No payroll records for this period</td></tr>`;
  }

  async function renderEmployees() {
    const params = new URLSearchParams();
    if ($("#emp-search").value.trim()) params.set("search", $("#emp-search").value.trim());
    if ($("#emp-dept-filter").value) params.set("department_id", $("#emp-dept-filter").value);
    const list = await api(`/api/v1/employees?${params.toString()}`);
    state.employees = list;
    $("#employees-tbody").innerHTML = list.map((e) => `
      <tr>
        <td><strong>${e.employee_code}</strong></td>
        <td>${e.full_name}<div class="muted">${e.email}</div></td>
        <td>${e.department_name || "—"}</td>
        <td>${e.job_title}</td>
        <td><span class="badge badge-blue">${e.role}</span></td>
        <td>${fmtMoney(e.base_salary)}</td>
        <td>${statusBadge(e.status)}</td>
      </tr>
    `).join("") || `<tr><td colspan="7" class="muted">No employees found</td></tr>`;
  }

  async function renderDepartments() {
    const list = await api("/api/v1/departments");
    state.departments = list;
    $("#departments-tbody").innerHTML = list.map((d) => `
      <tr>
        <td><strong>${d.code}</strong></td>
        <td>${d.name}<div class="muted">${d.description || ""}</div></td>
        <td>${d.manager_name || "Unassigned"}</td>
        <td>${d.employee_count}</td>
        <td>${fmtMoney(d.annual_budget)}</td>
        <td>${fmtMoney(d.monthly_payroll_estimate)}</td>
        <td>${statusBadge(d.is_active ? "active" : "terminated")}</td>
      </tr>
    `).join("") || `<tr><td colspan="7" class="muted">No departments found</td></tr>`;
  }

  async function downloadCsv(url, filename) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${state.token}` } });
    if (!res.ok) throw new Error("Export failed");
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // Event Listeners
  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const data = await api("/api/v1/auth/login", {
        method: "POST",
        body: JSON.stringify({
          email: $("#login-email").value.trim(),
          password: $("#login-password").value,
        }),
      });
      state.token = data.access_token;
      localStorage.setItem("wp_token", state.token);
      toast(`Welcome back, ${data.user.first_name}!`, "success");
      await initSession();
    } catch (err) {
      toast(err.message, "error");
    }
  });

  $$("[data-demo-email]").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("#login-email").value = btn.dataset.demoEmail;
      $("#login-password").value = btn.dataset.demoPass;
      $("#login-form").dispatchEvent(new Event("submit"));
    });
  });

  $("#logout-btn").addEventListener("click", () => {
    localStorage.removeItem("wp_token");
    state.token = null;
    state.user = null;
    initSession();
  });

  $$(".nav-item").forEach((btn) => btn.addEventListener("click", () => loadSection(btn.dataset.section)));
  $("#modal-close").addEventListener("click", closeModal);
  $("#modal-overlay").addEventListener("click", (e) => { if (e.target.id === "modal-overlay") closeModal(); });

  // Quick Clock-in / Clock-out
  $("#btn-clock-in").addEventListener("click", async () => {
    try {
      const rec = await api("/api/v1/attendance/clock-in", {
        method: "POST",
        body: JSON.stringify({ work_mode: $("#quick-work-mode").value }),
      });
      toast(`Clocked in (${rec.status}) at ${fmtTime(rec.clock_in)}`, "success");
      loadSection(state.section);
    } catch (err) {
      toast(err.message, "error");
    }
  });

  $("#btn-clock-out").addEventListener("click", async () => {
    try {
      const rec = await api("/api/v1/attendance/clock-out", {
        method: "POST",
        body: JSON.stringify({}),
      });
      toast(`Clocked out · Worked ${rec.worked_hours}h (OT ${rec.overtime_hours}h)`, "success");
      loadSection(state.section);
    } catch (err) {
      toast(err.message, "error");
    }
  });

  // Filters & exports
  $("#btn-att-filter").addEventListener("click", renderAttendance);
  $("#btn-leave-filter").addEventListener("click", renderLeaves);
  $("#btn-payroll-load").addEventListener("click", renderPayroll);
  $("#btn-emp-filter").addEventListener("click", renderEmployees);

  $("#btn-export-att").addEventListener("click", () =>
    downloadCsv("/api/v1/attendance/export", "attendance_report.csv").catch((e) => toast(e.message, "error"))
  );
  $("#btn-payroll-export").addEventListener("click", () => {
    const y = $("#payroll-year").value, m = $("#payroll-month").value;
    downloadCsv(`/api/v1/payroll/export?year=${y}&month=${m}`, `payroll_${y}_${m}.csv`).catch((e) => toast(e.message, "error"));
  });

  $("#btn-payroll-bulk").addEventListener("click", async () => {
    try {
      const year = Number($("#payroll-year").value), month = Number($("#payroll-month").value);
      const res = await api("/api/v1/payroll/bulk-generate", {
        method: "POST",
        body: JSON.stringify({ year, month, overwrite: true }),
      });
      toast(`Generated payroll for ${res.length} employee(s)`, "success");
      renderPayroll();
    } catch (err) {
      toast(err.message, "error");
    }
  });

  // Delegated actions (Leaves & Payroll)
  document.addEventListener("click", async (e) => {
    const leaveAct = e.target.closest("[data-leave-action]");
    if (leaveAct) {
      try {
        await api(`/api/v1/leaves/requests/${leaveAct.dataset.id}/review`, {
          method: "POST",
          body: JSON.stringify({ action: leaveAct.dataset.leaveAction }),
        });
        toast(`Leave request ${leaveAct.dataset.leaveAction}d`, "success");
        renderLeaves();
      } catch (err) { toast(err.message, "error"); }
      return;
    }

    const leaveCancel = e.target.closest("[data-leave-cancel]");
    if (leaveCancel) {
      try {
        await api(`/api/v1/leaves/requests/${leaveCancel.dataset.leaveCancel}/cancel`, { method: "POST" });
        toast("Leave request cancelled", "success");
        renderLeaves();
      } catch (err) { toast(err.message, "error"); }
      return;
    }

    const payApprove = e.target.closest("[data-pay-approve]");
    if (payApprove) {
      try {
        await api(`/api/v1/payroll/${payApprove.dataset.payApprove}/approve`, { method: "POST" });
        toast("Payroll approved", "success");
        renderPayroll();
      } catch (err) { toast(err.message, "error"); }
      return;
    }

    const payPaid = e.target.closest("[data-pay-paid]");
    if (payPaid) {
      try {
        await api(`/api/v1/payroll/${payPaid.dataset.payPaid}/mark-paid`, { method: "POST" });
        toast("Payroll marked as paid", "success");
        renderPayroll();
      } catch (err) { toast(err.message, "error"); }
      return;
    }

    const payslipBtn = e.target.closest("[data-payslip-id]");
    if (payslipBtn) {
      try {
        const p = await api(`/api/v1/payroll/${payslipBtn.dataset.payslipId}`);
        openModal(`Payslip — ${p.employee_name} (${p.year}-${String(p.month).padStart(2, "0")})`, `
          <div class="muted">${p.employee_code} · ${p.job_title} · ${p.department_name || "General"} · Bank: ${p.bank_account || "N/A"}</div>
          <div class="payslip-grid">
            <div class="payslip-box">
              <h4>Earnings</h4>
              <div class="payslip-row"><span>Base Salary</span><span>${fmtMoney(p.base_salary)}</span></div>
              <div class="payslip-row"><span>Allowances</span><span>${fmtMoney(p.allowances_total)}</span></div>
              <div class="payslip-row"><span>Overtime (${p.overtime_hours}h)</span><span>${fmtMoney(p.overtime_pay)}</span></div>
              <div class="payslip-row"><span>Bonus</span><span>${fmtMoney(p.bonus)}</span></div>
              <div class="payslip-row payslip-total"><span>Gross Salary</span><span>${fmtMoney(p.gross_salary)}</span></div>
            </div>
            <div class="payslip-box">
              <h4>Deductions</h4>
              <div class="payslip-row"><span>Unpaid Leave / Absence</span><span>${fmtMoney(p.unpaid_leave_deduction)}</span></div>
              <div class="payslip-row"><span>Income Tax</span><span>${fmtMoney(p.tax_deduction)}</span></div>
              <div class="payslip-row"><span>Provident Fund</span><span>${fmtMoney(p.pf_deduction)}</span></div>
              <div class="payslip-row"><span>Other</span><span>${fmtMoney(p.other_deductions)}</span></div>
              <div class="payslip-row payslip-total"><span>Total Deductions</span><span>${fmtMoney(p.total_deductions)}</span></div>
            </div>
          </div>
          <div class="payslip-box">
            <div class="payslip-row"><strong>Attendance Summary</strong><span>Working: ${p.working_days}d · Present: ${p.present_days}d · Paid Leave: ${p.paid_leave_days}d · Unpaid: ${p.unpaid_leave_days}d · Absent: ${p.absent_days}d</span></div>
            <div class="payslip-row payslip-total"><span>NET PAYABLE SALARY</span><span>${fmtMoney(p.net_salary)}</span></div>
          </div>
          <div style="margin-top:14px;display:flex;justify-content:flex-end;gap:8px;">
            <button class="btn btn-primary btn-sm" onclick="window.print()">Print Payslip</button>
          </div>
        `);
      } catch (err) { toast(err.message, "error"); }
    }
  });

  // Modals: Apply Leave, Add Employee, Add Department, Mark Attendance
  $("#btn-open-leave-modal").addEventListener("click", () => {
    const opts = state.leaveTypes.map((lt) => `<option value="${lt.id}">${lt.name} (${lt.is_paid ? "Paid" : "Unpaid"})</option>`).join("");
    openModal("Apply for Leave", `
      <form id="form-leave" class="form-grid">
        <div class="form-group full"><label>Leave Type</label><select name="leave_type_id" required>${opts}</select></div>
        <div class="form-group"><label>Start Date</label><input type="date" name="start_date" required /></div>
        <div class="form-group"><label>End Date</label><input type="date" name="end_date" required /></div>
        <div class="form-group full"><label>Reason</label><textarea name="reason" rows="3" required placeholder="Brief reason for leave"></textarea></div>
        <div class="form-group full"><button type="submit" class="btn btn-primary">Submit Leave Request</button></div>
      </form>
    `);
    $("#form-leave").addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await api("/api/v1/leaves/requests", {
          method: "POST",
          body: JSON.stringify({
            leave_type_id: Number(fd.get("leave_type_id")),
            start_date: fd.get("start_date"),
            end_date: fd.get("end_date"),
            reason: fd.get("reason"),
          }),
        });
        toast("Leave request submitted", "success");
        closeModal();
        renderLeaves();
      } catch (err) { toast(err.message, "error"); }
    });
  });

  $("#btn-open-dept-modal").addEventListener("click", () => {
    openModal("Create Department", `
      <form id="form-dept" class="form-grid">
        <div class="form-group"><label>Code</label><input name="code" required placeholder="MKT" /></div>
        <div class="form-group"><label>Name</label><input name="name" required placeholder="Marketing" /></div>
        <div class="form-group full"><label>Annual Budget ($)</label><input type="number" name="annual_budget" value="150000" min="0" step="100" /></div>
        <div class="form-group full"><label>Description</label><textarea name="description" rows="2"></textarea></div>
        <div class="form-group full"><button type="submit" class="btn btn-primary">Create Department</button></div>
      </form>
    `);
    $("#form-dept").addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await api("/api/v1/departments", {
          method: "POST",
          body: JSON.stringify({
            code: fd.get("code"),
            name: fd.get("name"),
            annual_budget: Number(fd.get("annual_budget") || 0),
            description: fd.get("description") || null,
          }),
        });
        toast("Department created", "success");
        closeModal();
        await loadReferenceData();
        renderDepartments();
      } catch (err) { toast(err.message, "error"); }
    });
  });

  $("#btn-open-emp-modal").addEventListener("click", () => {
    const deptOpts = state.departments.map((d) => `<option value="${d.id}">${d.name}</option>`).join("");
    openModal("Onboard New Employee", `
      <form id="form-emp" class="form-grid">
        <div class="form-group"><label>First Name</label><input name="first_name" required /></div>
        <div class="form-group"><label>Last Name</label><input name="last_name" required /></div>
        <div class="form-group"><label>Email</label><input type="email" name="email" required /></div>
        <div class="form-group"><label>Job Title</label><input name="job_title" required /></div>
        <div class="form-group"><label>Department</label><select name="department_id">${deptOpts}</select></div>
        <div class="form-group"><label>Role</label><select name="role"><option value="employee">Employee</option><option value="manager">Manager</option><option value="hr">HR</option><option value="admin">Admin</option></select></div>
        <div class="form-group"><label>Monthly Base Salary ($)</label><input type="number" name="base_salary" required min="1" step="50" value="6000" /></div>
        <div class="form-group"><label>Housing Allowance ($)</label><input type="number" name="housing_allowance" min="0" step="50" value="800" /></div>
        <div class="form-group"><label>Tax Rate (%)</label><input type="number" name="tax_rate" min="0" max="60" step="0.5" value="12" /></div>
        <div class="form-group"><label>PF Rate (%)</label><input type="number" name="pf_rate" min="0" max="30" step="0.5" value="5" /></div>
        <div class="form-group full"><button type="submit" class="btn btn-primary">Create Employee</button></div>
      </form>
    `);
    $("#form-emp").addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await api("/api/v1/employees", {
          method: "POST",
          body: JSON.stringify({
            first_name: fd.get("first_name"),
            last_name: fd.get("last_name"),
            email: fd.get("email"),
            job_title: fd.get("job_title"),
            department_id: fd.get("department_id") ? Number(fd.get("department_id")) : null,
            role: fd.get("role"),
            base_salary: Number(fd.get("base_salary")),
            housing_allowance: Number(fd.get("housing_allowance") || 0),
            tax_rate: Number(fd.get("tax_rate") || 10),
            pf_rate: Number(fd.get("pf_rate") || 5),
          }),
        });
        toast("Employee onboarded & leave balances initialized", "success");
        closeModal();
        renderEmployees();
      } catch (err) { toast(err.message, "error"); }
    });
  });

  $("#btn-open-mark-att").addEventListener("click", () => {
    const empOpts = state.employees.map((e) => `<option value="${e.id}">${e.employee_code} — ${e.full_name}</option>`).join("");
    const today = new Date().toISOString().slice(0, 10);
    openModal("Manual Attendance Entry", `
      <form id="form-att" class="form-grid">
        <div class="form-group full"><label>Employee</label><select name="employee_id" required>${empOpts}</select></div>
        <div class="form-group"><label>Date</label><input type="date" name="work_date" value="${today}" required /></div>
        <div class="form-group"><label>Status</label><select name="status"><option value="present">Present</option><option value="late">Late</option><option value="half_day">Half Day</option><option value="absent">Absent</option><option value="on_leave">On Leave</option></select></div>
        <div class="form-group full"><label>Notes</label><input name="notes" placeholder="HR adjustment reason" /></div>
        <div class="form-group full"><button type="submit" class="btn btn-primary">Save Attendance</button></div>
      </form>
    `);
    $("#form-att").addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await api("/api/v1/attendance/mark", {
          method: "POST",
          body: JSON.stringify({
            employee_id: Number(fd.get("employee_id")),
            work_date: fd.get("work_date"),
            status: fd.get("status"),
            notes: fd.get("notes") || null,
          }),
        });
        toast("Attendance updated", "success");
        closeModal();
        renderAttendance();
      } catch (err) { toast(err.message, "error"); }
    });
  });

  initSession();
})();
