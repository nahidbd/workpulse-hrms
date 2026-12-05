(function (LMS) {
  const VIEWS = [
    { id: 'dashboard', group: 'Overview', label: 'Dashboard', icon: '📊', title: 'Dashboard', sub: 'Executive KPIs, Notice Board & Department Summary', check: () => true, render: () => LMS.views.dashboard },
    { id: 'live-board', group: 'Overview', label: 'Live Attendance Board', icon: '🟢', title: 'Live Attendance Board', sub: 'Real-time presence across both organisations', check: (p) => p.can_view_live_board, render: () => LMS.views.liveBoard },

    { id: 'daily-attendance', group: 'Attendance & Biometrics', label: 'Daily Attendance', icon: '🕒', title: 'Daily Attendance', sub: 'Appendix C Day Codes, Late/Early & Worked Hours', check: (p) => p.can_apply_leave, render: () => LMS.views.dailyAttendance },
    { id: 'corrections', group: 'Attendance & Biometrics', label: 'Attendance Corrections', icon: '✏️', title: 'Attendance Corrections', sub: 'Manual Punch & Official Duty Late Requests (Super Admin Approval)', check: (p) => p.can_apply_leave, render: () => LMS.views.corrections },
    { id: 'devices', group: 'Attendance & Biometrics', label: 'Biometric Devices & Import', icon: '📡', title: 'ZKTeco Terminals & Import', sub: 'Cloud Push (/iclock), UDP 4370 Pull, Resend & .dat/CSV Import', check: (p) => p.can_manage_devices, render: () => LMS.views.devices },

    { id: 'leaves', group: 'Leave & Official Duty', label: 'Leave Requests & Approvals', icon: '📋', title: 'Leave Requests & Approvals', sub: 'Supervisor Recommendation → Super Admin Final Approval', check: (p) => p.can_apply_leave, render: () => LMS.views.leaves },
    { id: 'half-day', group: 'Leave & Official Duty', label: 'Half-Day Leave (Auto & Manual)', icon: '🌓', title: 'Half-Day Leave Management', sub: 'Automatic 1:00 PM CL Deductions & Manual First/Second Half Requests', check: (p) => p.can_apply_leave, render: () => LMS.views.halfDay },
    { id: 'station-leave', group: 'Leave & Official Duty', label: 'Station Leave (Official Duty)', icon: '✈️', title: 'Station Leave / Official Duty', sub: 'Official work away from office — counts as work, not leave', check: (p) => p.can_apply_leave, render: () => LMS.views.stationLeave },
    { id: 'balances', group: 'Leave & Official Duty', label: 'Leave Balances & Late Policy', icon: '📈', title: 'Leave Balances & Late Policy', sub: 'Live Balances (BR-10) & Monthly Late Deductions', check: (p) => p.can_apply_leave, render: () => LMS.views.balances },
    { id: 'replacement', group: 'Leave & Official Duty', label: 'Holiday Work & Replacement', icon: '🔄', title: 'Holiday Work & Replacement Leave', sub: 'Weekend/Holiday work credits & expiry tracking', check: (p) => p.can_apply_leave, render: () => LMS.views.replacement },

    { id: 'employees', group: 'Organisation & Reports', label: 'Employees', icon: '👥', title: 'Employee Directory', sub: 'Multi-org staff, cross-org supervisors, blood groups & profiles', check: (p) => p.can_view_employees, render: () => LMS.views.employees },
    { id: 'departments', group: 'Organisation & Reports', label: 'Organisations & Departments', icon: '🏢', title: 'Organisations & Departments', sub: 'Shifts, weekends, leave quotas, late policy & departments', check: (p) => p.can_manage_employees, render: () => LMS.views.departments },
    { id: 'holidays', group: 'Organisation & Reports', label: 'Holidays & Ramadan Schedules', icon: '🗓️', title: 'Holidays & Special Schedules', sub: '2027 Bangladesh Govt Holiday Calendar & Ramadan Hours', check: () => true, render: () => LMS.views.holidays },
    { id: 'reports', group: 'Organisation & Reports', label: 'HR Reports (Appendix A)', icon: '📑', title: 'HR Reports Catalogue', sub: 'Auto-applying filters · Export CSV, Excel (.xls) & Classic HRIS PDF', check: (p) => p.can_view_reports, render: () => LMS.views.reports },

    { id: 'users', group: 'Administration', label: 'Users & Roles', icon: '🔐', title: 'Users & Role Management', sub: '8 SRS Roles with Hierarchy Enforcement (Appendix B)', check: (p) => p.can_manage_users, render: () => LMS.views.users },
    { id: 'annual-reset', group: 'Administration', label: 'Annual Leave Reset', icon: '🔁', title: 'Annual Leave Year Reset', sub: 'Preview & execute year-end carry-forward and new entitlements', check: (p) => p.can_annual_reset, render: () => LMS.views.annualReset },
    { id: 'backups', group: 'Administration', label: 'Backups & Settings', icon: '💾', title: 'Encrypted Backups & Settings', sub: 'AES-256-GCM Backups, Restore Test, HR_DATA_FROM & Leave Types', check: (p) => p.can_manage_backups, render: () => LMS.views.backups },
    { id: 'audit', group: 'Administration', label: 'Audit & Email Log', icon: '🛡️', title: 'Audit Trail & Outgoing Emails', sub: 'Immutable security audit log & SMTP mail log', check: (p) => p.can_view_audit, render: () => LMS.views.audit },
    { id: 'account', group: 'Administration', label: 'Account & 2FA Security', icon: '🔑', title: 'Account & Two-Factor Auth', sub: 'TOTP Authenticator App Setup (AUTH-02)', check: () => true, render: () => LMS.views.account }
  ];

  const app = {
    state: {
      user: null,
      permissions: {},
      view: 'dashboard',
      orgId: '',
      organisations: [],
      employees: [],
      leaveTypes: []
    },

    toast(message, type = 'info') {
      const container = document.getElementById('toastContainer');
      const el = document.createElement('div');
      el.className = `toast ${type}`;
      el.textContent = message;
      container.appendChild(el);
      setTimeout(() => {
        el.style.opacity = '0';
        el.style.transition = 'opacity 0.25s ease';
        setTimeout(() => el.remove(), 260);
      }, 3600);
    },

    openModal(title, html) {
      document.getElementById('modalTitle').textContent = title;
      document.getElementById('modalBody').innerHTML = html;
      document.getElementById('modalBackdrop').classList.add('open');
    },
    closeModal() {
      document.getElementById('modalBackdrop').classList.remove('open');
    },
    openDrawer(title, html) {
      document.getElementById('drawerTitle').textContent = title;
      document.getElementById('drawerBody').innerHTML = html;
      document.getElementById('drawerBackdrop').classList.add('open');
    },
    closeDrawer() {
      document.getElementById('drawerBackdrop').classList.remove('open');
    },

    getAllowedViews() {
      return VIEWS.filter((v) => v.check(this.state.permissions));
    },

    renderSidebar() {
      const nav = document.getElementById('sidebarNav');
      const allowed = this.getAllowedViews();
      const groups = [...new Set(allowed.map((v) => v.group))];
      nav.innerHTML = groups.map((g) => `
        <div class="nav-group-label">${LMS.esc(g)}</div>
        ${allowed.filter((v) => v.group === g).map((v) => `
          <button class="nav-item ${this.state.view === v.id ? 'active' : ''}" data-view="${v.id}">
            <span>${v.icon}</span>
            <span>${LMS.esc(v.label)}</span>
          </button>
        `).join('')}
      `).join('');
    },

    async refreshReferenceData() {
      const [orgRes, empRes, ltRes] = await Promise.all([
        LMS.api.getOrganisations().catch(() => ({ organisations: [] })),
        LMS.api.getEmployees({}).catch(() => ({ employees: [] })),
        LMS.api.getLeaveTypes().catch(() => ({ leave_types: [] }))
      ]);
      this.state.organisations = orgRes.organisations || [];
      this.state.employees = empRes.employees || [];
      this.state.leaveTypes = ltRes.leave_types || [];

      const orgSel = document.getElementById('globalOrgFilter');
      if (this.state.user?.role === 'admin') {
        orgSel.style.display = '';
        orgSel.innerHTML = '<option value="">All Organisations</option>' +
          this.state.organisations.map((o) => `<option value="${o.id}">${LMS.esc(o.name)} (${LMS.esc(o.code)})</option>`).join('');
        orgSel.value = this.state.orgId;
      } else {
        orgSel.style.display = 'none';
      }
    },

    async refreshNotifications() {
      try {
        const { notifications } = await LMS.api.getNotifications();
        const unread = notifications.filter((n) => !n.is_read).length;
        const badge = document.getElementById('notifBadge');
        if (unread > 0) {
          badge.textContent = String(unread);
          badge.style.display = '';
        } else {
          badge.style.display = 'none';
        }
        const list = document.getElementById('notifList');
        if (!notifications.length) {
          list.innerHTML = '<div class="empty-state" style="padding:20px;">No notifications.</div>';
        } else {
          list.innerHTML = notifications.map((n) => `
            <div class="notif-item ${n.is_read ? '' : 'unread'}" data-notif-link="${LMS.esc(n.link_view || 'dashboard')}">
              <div style="font-weight:600;font-size:12.5px;">${LMS.esc(n.title)}</div>
              <div class="emp-meta" style="margin-top:2px;">${LMS.esc(n.message)}</div>
              <div class="emp-meta" style="margin-top:3px;font-size:10.5px;">${LMS.esc(n.created_at)}</div>
            </div>
          `).join('');
        }
      } catch { /* ignore */ }
    },

    async navigate(viewId) {
      const allowed = this.getAllowedViews();
      const target = allowed.find((v) => v.id === viewId) || allowed[0];
      this.state.view = target.id;
      document.getElementById('pageTitle').textContent = target.title;
      document.getElementById('pageSubtitle').textContent = target.sub;
      this.renderSidebar();
      document.getElementById('sidebar').classList.remove('open');
      await this.renderCurrentView();
      this.refreshNotifications();
    },

    async renderCurrentView() {
      const main = document.getElementById('mainContent');
      main.innerHTML = '<div class="loading-state">Loading...</div>';
      const target = VIEWS.find((v) => v.id === this.state.view) || VIEWS[0];
      try {
        await target.render()(main, this);
      } catch (err) {
        main.innerHTML = `<div class="card card-body"><div class="info-banner danger"><span>${LMS.esc(err.message)}</span></div></div>`;
        this.toast(err.message, 'error');
      }
    },

    openCmdPalette() {
      const bd = document.getElementById('cmdBackdrop');
      bd.classList.add('open');
      const inp = document.getElementById('cmdInput');
      inp.value = '';
      inp.focus();
      this.renderCmdResults('');
    },

    closeCmdPalette() {
      document.getElementById('cmdBackdrop').classList.remove('open');
    },

    renderCmdResults(query) {
      const q = query.trim().toLowerCase();
      const pages = this.getAllowedViews().filter((v) => !q || `${v.label} ${v.title} ${v.group}`.toLowerCase().includes(q));
      const emps = q ? this.state.employees.filter((e) => `${e.full_name} ${e.employee_code} ${e.designation}`.toLowerCase().includes(q)).slice(0, 6) : [];

      const box = document.getElementById('cmdResults');
      box.innerHTML = `
        ${pages.map((v) => `<button class="cmd-item" data-cmd-view="${v.id}"><span>${v.icon} ${LMS.esc(v.label)}</span><span class="emp-meta">${LMS.esc(v.group)}</span></button>`).join('')}
        ${emps.length ? `<div class="nav-group-label" style="padding:8px 12px 4px;">Employees</div>${emps.map((e) => `<button class="cmd-item" data-cmd-emp="${e.id}"><span>👤 ${LMS.esc(e.full_name)} (${LMS.esc(e.employee_code)})</span><span class="emp-meta">${LMS.esc(e.organisation_code)} · ${LMS.esc(e.department_name)}</span></button>`).join('')}` : ''}
        ${!pages.length && !emps.length ? '<div class="empty-state" style="padding:20px;">No matching pages or employees.</div>' : ''}
      `;
    },

    async showLogin() {
      document.getElementById('appShell').style.display = 'none';
      document.getElementById('loginScreen').style.display = 'flex';
      document.getElementById('loginTotpGroup').style.display = 'none';
      document.getElementById('loginErrorBox').style.display = 'none';
      try {
        const { accounts } = await LMS.api.demoAccounts();
        const grid = document.getElementById('demoAccountsGrid');
        grid.innerHTML = accounts.map((a) => `
          <button type="button" class="demo-role-btn" data-demo-email="${LMS.esc(a.email)}">
            <strong>${LMS.esc(a.role_label)}</strong>
            <span>${LMS.esc(a.name)}</span>
          </button>
        `).join('');
      } catch { /* ignore */ }
    },

    async enterApp(authData) {
      this.state.user = authData.user;
      this.state.permissions = authData.permissions;
      LMS.setCsrfToken(authData.csrf_token);

      document.getElementById('loginScreen').style.display = 'none';
      document.getElementById('appShell').style.display = 'flex';
      document.getElementById('userAvatar').textContent = LMS.initials(authData.user.name);
      document.getElementById('userNameDisplay').textContent = authData.user.name;
      document.getElementById('userRoleDisplay').textContent = `${authData.user.role_label} · ${authData.user.organisation_code}`;

      await this.refreshReferenceData();
      await this.navigate('dashboard');
    },

    async init() {
      if (localStorage.getItem('hrms_theme') === 'dark') {
        document.documentElement.setAttribute('data-theme', 'dark');
      }

      // Login form
      document.getElementById('loginForm').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const errBox = document.getElementById('loginErrorBox');
        errBox.style.display = 'none';
        try {
          const res = await LMS.api.login({
            email: document.getElementById('loginEmail').value.trim(),
            password: document.getElementById('loginPassword').value,
            totp_code: document.getElementById('loginTotp').value.trim()
          });
          if (res.requires_2fa) {
            document.getElementById('loginTotpGroup').style.display = '';
            document.getElementById('loginTotp').focus();
            this.toast('Enter your 6-digit 2FA authenticator code.', 'info');
            return;
          }
          await this.enterApp(res);
          this.toast(`Welcome back, ${res.user.name}!`, 'success');
        } catch (err) {
          errBox.textContent = err.message;
          errBox.style.display = 'flex';
        }
      });

      document.getElementById('demoAccountsGrid').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-demo-email]');
        if (!btn) return;
        document.getElementById('loginEmail').value = btn.dataset.demoEmail;
        document.getElementById('loginPassword').value = 'Password@123';
        document.getElementById('loginForm').requestSubmit();
      });

      // Sidebar & profile click
      document.getElementById('sidebarNav').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-view]');
        if (btn) this.navigate(btn.dataset.view);
      });
      document.getElementById('userProfileChip').addEventListener('click', () => this.navigate('account'));
      document.getElementById('logoutBtn').addEventListener('click', async () => {
        await LMS.api.logout().catch(() => {});
        this.state.user = null;
        LMS.setCsrfToken('');
        this.showLogin();
      });

      // Global Org Filter
      document.getElementById('globalOrgFilter').addEventListener('change', (e) => {
        this.state.orgId = e.target.value;
        this.renderCurrentView();
      });

      // Theme Toggle
      document.getElementById('themeToggleBtn').addEventListener('click', () => {
        const dark = document.documentElement.getAttribute('data-theme') === 'dark';
        if (dark) { document.documentElement.removeAttribute('data-theme'); localStorage.setItem('hrms_theme', 'light'); }
        else { document.documentElement.setAttribute('data-theme', 'dark'); localStorage.setItem('hrms_theme', 'dark'); }
      });

      // Mobile sidebar
      document.getElementById('openSidebarBtn').addEventListener('click', () => document.getElementById('sidebar').classList.add('open'));
      document.getElementById('closeSidebarBtn').addEventListener('click', () => document.getElementById('sidebar').classList.remove('open'));

      // Notifications popover
      const pop = document.getElementById('notifPopover');
      document.getElementById('notifBellBtn').addEventListener('click', (e) => {
        e.stopPropagation();
        pop.classList.toggle('open');
        if (pop.classList.contains('open')) this.refreshNotifications();
      });
      document.addEventListener('click', (e) => {
        if (!e.target.closest('.notif-wrap')) pop.classList.remove('open');
      });
      document.getElementById('markReadBtn').addEventListener('click', async () => {
        await LMS.api.markNotificationsRead();
        this.refreshNotifications();
      });
      document.getElementById('clearNotifBtn').addEventListener('click', async () => {
        await LMS.api.clearNotifications();
        this.refreshNotifications();
      });
      document.getElementById('notifList').addEventListener('click', (e) => {
        const item = e.target.closest('[data-notif-link]');
        if (!item) return;
        pop.classList.remove('open');
        this.navigate(item.dataset.notifLink);
      });

      // Ctrl+K / Cmd+K Quick Search (Section 5.1)
      document.getElementById('cmdPaletteBtn').addEventListener('click', () => this.openCmdPalette());
      document.getElementById('cmdInput').addEventListener('input', (e) => this.renderCmdResults(e.target.value));
      document.getElementById('cmdBackdrop').addEventListener('click', (e) => {
        if (e.target.id === 'cmdBackdrop') this.closeCmdPalette();
      });
      document.getElementById('cmdResults').addEventListener('click', (e) => {
        const vBtn = e.target.closest('[data-cmd-view]');
        if (vBtn) { this.closeCmdPalette(); this.navigate(vBtn.dataset.cmdView); return; }
        const eBtn = e.target.closest('[data-cmd-emp]');
        if (eBtn) { this.closeCmdPalette(); this.navigate('employees'); }
      });

      document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
          if (this.state.user) { e.preventDefault(); this.openCmdPalette(); }
        }
        if (e.key === 'Escape') {
          this.closeModal();
          this.closeDrawer();
          this.closeCmdPalette();
        }
      });

      // Modal & Drawer closers
      document.getElementById('modalCloseBtn').addEventListener('click', () => this.closeModal());
      document.getElementById('modalBackdrop').addEventListener('click', (e) => {
        if (e.target.id === 'modalBackdrop' || e.target.closest('[data-close-modal]')) this.closeModal();
      });
      document.getElementById('drawerCloseBtn').addEventListener('click', () => this.closeDrawer());
      document.getElementById('drawerBackdrop').addEventListener('click', (e) => {
        if (e.target.id === 'drawerBackdrop') this.closeDrawer();
      });

      // Boot: Check active session
      try {
        const me = await LMS.api.me();
        if (me.authenticated) return await this.enterApp(me);
      } catch { /* not signed in */ }
      await this.showLogin();
    }
  };

  LMS.app = app;
  document.addEventListener('DOMContentLoaded', () => app.init());
})(window.LMS);
