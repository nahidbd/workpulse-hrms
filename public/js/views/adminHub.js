window.LMS = window.LMS || {};
window.LMS.views = window.LMS.views || {};

// 1. USERS & ROLES MANAGEMENT (ADM-01, AUTH-06)
window.LMS.views.users = async function (container, app) {
  const { users, assignable_roles } = await LMS.api.getUsers();
  const { organisations } = await LMS.api.getOrganisations();

  container.innerHTML = `
    <div class="toolbar">
      <div>
        <h3 style="margin:0;font-size:15px;">Portal Users &amp; Roles (${users.length})</h3>
        <div class="emp-meta">Role hierarchy enforced (ADM-01): each role may only assign roles below it · Inactive users are signed out immediately (AUTH-06)</div>
      </div>
      <div class="toolbar-actions">
        <button class="btn btn-primary btn-sm" id="addUserBtn">+ Create User Account</button>
      </div>
    </div>

    <div class="card">
      <div class="table-wrap">
        <table>
          <thead><tr><th>User</th><th>Role</th><th>Organisation</th><th>Linked Employee</th><th>2FA</th><th>Last Sign-In</th><th>Status</th><th style="text-align:right;">Action</th></tr></thead>
          <tbody>
            ${users.map((u) => `
              <tr>
                <td><div class="emp-name">${LMS.esc(u.name)}</div><div class="emp-meta">${LMS.esc(u.email)}</div></td>
                <td><span class="badge badge-application">${LMS.esc(u.role_label)}</span></td>
                <td>${LMS.esc(u.organisation_name)}</td>
                <td>${LMS.esc(u.employee_code || '—')}</td>
                <td>${u.totp_enabled ? '<span class="badge badge-approved">TOTP On</span>' : '<span class="emp-meta">Off</span>'}</td>
                <td class="emp-meta">${LMS.esc(u.last_login_at || 'Never')}</td>
                <td>${u.is_active ? '<span class="badge badge-active">Active</span>' : '<span class="badge badge-inactive">Deactivated</span>'}</td>
                <td style="text-align:right;">
                  ${u.id !== app.state.user.id && (app.state.user.role === 'admin' || u.role !== 'admin') ? `
                    <button class="btn btn-secondary btn-xs" data-toggle-user="${u.id}" data-next="${u.is_active ? 0 : 1}">${u.is_active ? 'Deactivate' : 'Activate'}</button>
                  ` : '<span class="emp-meta">—</span>'}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelector('#addUserBtn').addEventListener('click', () => {
    app.openModal('Create Portal User Account', `
      <form id="newUserForm">
        <div class="form-grid">
          <div class="form-group"><label>Full Name *</label><input type="text" id="nuName" required /></div>
          <div class="form-group"><label>Work Email *</label><input type="email" id="nuEmail" required /></div>
          <div class="form-group"><label>Temporary Password *</label><input type="password" id="nuPass" required minlength="8" placeholder="Min 8 chars" /></div>
          <div class="form-group"><label>Role (Hierarchy Enforced) *</label><select id="nuRole">${assignable_roles.map((r) => `<option value="${r.value}">${LMS.esc(r.label)}</option>`).join('')}</select></div>
          <div class="form-group"><label>Organisation</label><select id="nuOrg" ${app.state.user.role !== 'admin' ? 'disabled' : ''}>${organisations.map((o) => `<option value="${o.id}" ${o.id === app.state.user.organisation_id ? 'selected' : ''}>${LMS.esc(o.name)}</option>`).join('')}</select></div>
          <div class="form-group"><label>Link Employee Record</label><select id="nuEmp"><option value="">None</option>${app.state.employees.map((e) => `<option value="${e.id}">${LMS.esc(e.full_name)} (${LMS.esc(e.employee_code)})</option>`).join('')}</select></div>
        </div>
        <div class="form-actions"><button type="button" class="btn btn-secondary" data-close-modal>Cancel</button><button type="submit" class="btn btn-primary">Create User</button></div>
      </form>
    `);
    document.getElementById('newUserForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        await LMS.api.createUser({
          name: document.getElementById('nuName').value.trim(),
          email: document.getElementById('nuEmail').value.trim(),
          password: document.getElementById('nuPass').value,
          role: document.getElementById('nuRole').value,
          organisation_id: Number(document.getElementById('nuOrg').value),
          employee_id: document.getElementById('nuEmp').value ? Number(document.getElementById('nuEmp').value) : null
        });
        app.toast('User account created.', 'success');
        app.closeModal();
        app.renderCurrentView();
      } catch (err) { app.toast(err.message, 'error'); }
    });
  });

  container.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-toggle-user]');
    if (!btn) return;
    try {
      await LMS.api.updateUser(Number(btn.dataset.toggleUser), { is_active: btn.dataset.next === '1' });
      app.toast('User status updated.', 'success');
      app.renderCurrentView();
    } catch (err) { app.toast(err.message, 'error'); }
  });
};

// 2. ANNUAL LEAVE RESET (ANN-01)
window.LMS.views.annualReset = async function (container, app) {
  const curYear = Number(LMS.todayIso().slice(0, 4));
  const data = await LMS.api.previewAnnualReset({ from_year: curYear, to_year: curYear + 1, organisation_id: app.state.orgId });

  container.innerHTML = `
    <div class="info-banner ${data.already_closed ? 'warning' : ''} mb-20">
      <div>
        <strong>Annual Leave Reset Preview: Close ${data.from_year} &rarr; Open ${data.to_year}</strong>
        <div class="emp-meta">
          ${data.already_closed
            ? `Year ${data.from_year} was already closed on ${LMS.esc(data.closed_info.closed_at)} by ${LMS.esc(data.closed_info.closed_by)}.`
            : `Calculates unused balances for ${data.employee_count} active employee(s), caps carry-forward by organisation policy, and posts opening entitlements for ${data.to_year}.`}
        </div>
      </div>
      ${!data.already_closed ? `<button class="btn btn-primary btn-sm" id="runAnnualResetBtn">Execute ${data.from_year} &rarr; ${data.to_year} Reset</button>` : '<span class="badge badge-approved">Closed</span>'}
    </div>

    <div class="card">
      <div class="table-wrap">
        <table>
          <thead><tr><th>Employee</th><th>Organisation / Dept</th><th>${data.from_year} CL Unused</th><th>CL Carry-Forward</th><th>${data.to_year} CL Opening</th><th>${data.from_year} SL Unused</th><th>${data.to_year} SL Opening</th></tr></thead>
          <tbody>
            ${data.rows.map((r) => `
              <tr>
                <td><div class="emp-name">${LMS.esc(r.full_name)}</div><div class="emp-meta">${LMS.esc(r.employee_code)}</div></td>
                <td>${LMS.esc(r.organisation_name)} · ${LMS.esc(r.department_name)}</td>
                <td>${r.cl_unused}d</td>
                <td><strong>+${r.cl_carry_forward}d</strong></td>
                <td><span class="badge badge-approved">${r.cl_new_entitlement}d</span></td>
                <td>${r.sl_unused}d</td>
                <td><span class="badge badge-application">${r.sl_new_entitlement}d</span></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  const runBtn = container.querySelector('#runAnnualResetBtn');
  if (runBtn) {
    runBtn.addEventListener('click', async () => {
      if (!confirm(`Close leave year ${data.from_year} and open ${data.to_year} entitlements? This action is logged in the audit trail.`)) return;
      try {
        await LMS.api.runAnnualReset({ from_year: data.from_year, to_year: data.to_year, organisation_id: app.state.orgId || null });
        app.toast(`Annual leave reset (${data.from_year} → ${data.to_year}) completed!`, 'success');
        app.renderCurrentView();
      } catch (err) { app.toast(err.message, 'error'); }
    });
  }
};

// 3. ENCRYPTED BACKUPS, SETTINGS & LEAVE TYPES (BAK-01..03, SEC-05)
window.LMS.views.backups = async function (container, app) {
  const [bakData, settings, ltRes] = await Promise.all([
    LMS.api.getBackups(),
    LMS.api.getSettings(),
    LMS.api.getLeaveTypes()
  ]);

  container.innerHTML = `
    <div class="grid-2 mb-20">
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">System Settings (SRS Section 4 &amp; 7.5)</h3>
            <p class="card-subtitle">Secrets (SMTP password, HR_BACKUP_KEY) stay strictly in server .env (SEC-05)</p>
          </div>
        </div>
        <div class="card-body">
          <form id="sysSettingsForm">
            <div class="form-grid">
              <div class="form-group"><label>Data Start Date (HR_DATA_FROM)</label><input type="date" id="ssDataFrom" value="${LMS.esc(settings.HR_DATA_FROM)}" /></div>
              <div class="form-group"><label>Auto Half-Day After (HR_HALF_DAY_AFTER)</label><input type="time" id="ssHdAfter" value="${LMS.esc(settings.HR_HALF_DAY_AFTER)}" /></div>
              <div class="form-group"><label>Daily Attendance Email Time</label><input type="time" id="ssMailTime" value="${LMS.esc(settings.daily_email_time)}" /></div>
              <div class="form-group"><label>Backup Retention (Days)</label><input type="number" id="ssRet" value="${settings.backup_retention_days}" /></div>
              <div class="form-group full"><label>Outgoing SMTP Sender Address</label><input type="email" id="ssSender" value="${LMS.esc(settings.smtp_sender)}" /></div>
            </div>
            <div class="form-actions"><button type="submit" class="btn btn-primary btn-sm">Save Settings</button></div>
          </form>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Leave Types (${ltRes.leave_types.length})</h3>
            <p class="card-subtitle">CL, SL, RL, LWP &amp; custom types</p>
          </div>
          <button class="btn btn-primary btn-xs" id="addLtBtn">+ Add Type</button>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Type</th><th>Quota</th><th>Paid</th><th>Carry Fwd</th></tr></thead>
            <tbody>
              ${ltRes.leave_types.map((lt) => `
                <tr>
                  <td>${LMS.badgeLeaveType(lt.name, lt.code, lt.color)}</td>
                  <td>${lt.is_unlimited ? 'Unlimited' : `${lt.annual_quota}d`}</td>
                  <td>${lt.is_paid ? 'Paid' : 'Unpaid'}</td>
                  <td>${lt.carry_forward_max}d</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">Encrypted SQLite Backups (AES-256-GCM · BAK-01..03)</h3>
          <p class="card-subtitle">Portal Restore: <strong>${bakData.portal_restore_enabled ? 'Enabled via .env' : 'Disabled by default (set HR_ALLOW_PORTAL_RESTORE=true in .env)'}</strong> · 30-day retention</p>
        </div>
        <button class="btn btn-primary btn-sm" id="runBackupBtn">+ Create Encrypted Backup Now</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Filename</th><th>Size</th><th>SHA-256 Checksum</th><th>Status</th><th>Created</th><th>Verified</th><th style="text-align:right;">Action</th></tr></thead>
          <tbody>
            ${bakData.backups.length === 0 ? '<tr><td colspan="7" class="empty-state">No backups created yet. Click "+ Create Encrypted Backup Now".</td></tr>' : bakData.backups.map((b) => `
              <tr>
                <td><code style="font-family:var(--mono);font-size:11.5px;">${LMS.esc(b.filename)}</code></td>
                <td>${(b.size_bytes / 1024).toFixed(1)} KB</td>
                <td><code style="font-family:var(--mono);font-size:11px;">${LMS.esc(b.checksum_sha256.slice(0, 18))}...</code></td>
                <td>${LMS.badgeStatus(b.status === 'verified' ? 'approved' : b.status === 'success' ? 'synced' : 'rejected')}</td>
                <td class="emp-meta">${LMS.esc(b.created_at)}</td>
                <td class="emp-meta">${LMS.esc(b.verified_at || 'Not tested')}</td>
                <td style="text-align:right;">
                  <button class="btn btn-secondary btn-xs" data-verify-bak="${b.id}">Run Restore Test</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelector('#sysSettingsForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await LMS.api.updateSettings({
        HR_DATA_FROM: document.getElementById('ssDataFrom').value,
        HR_HALF_DAY_AFTER: document.getElementById('ssHdAfter').value,
        daily_email_time: document.getElementById('ssMailTime').value,
        backup_retention_days: document.getElementById('ssRet').value,
        smtp_sender: document.getElementById('ssSender').value
      });
      app.toast('System settings saved.', 'success');
    } catch (err) { app.toast(err.message, 'error'); }
  });

  container.querySelector('#addLtBtn').addEventListener('click', () => {
    app.openModal('Add Custom Leave Type', `
      <form id="newLtForm">
        <div class="form-grid">
          <div class="form-group"><label>Code *</label><input type="text" id="nltCode" required maxlength="8" placeholder="e.g., ML" /></div>
          <div class="form-group"><label>Name *</label><input type="text" id="nltName" required placeholder="e.g., Maternity Leave" /></div>
          <div class="form-group"><label>Annual Quota</label><input type="number" id="nltQ" value="10" /></div>
          <div class="form-group"><label>Color</label><input type="color" id="nltC" value="#7c3aed" style="height:38px;width:100%;" /></div>
        </div>
        <div class="form-actions"><button type="button" class="btn btn-secondary" data-close-modal>Cancel</button><button type="submit" class="btn btn-primary">Create</button></div>
      </form>
    `);
    document.getElementById('newLtForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        await LMS.api.createLeaveType({ code: document.getElementById('nltCode').value, name: document.getElementById('nltName').value, annual_quota: Number(document.getElementById('nltQ').value), color: document.getElementById('nltC').value });
        app.toast('Leave type added.', 'success');
        app.closeModal();
        await app.refreshReferenceData();
        app.renderCurrentView();
      } catch (err) { app.toast(err.message, 'error'); }
    });
  });

  container.querySelector('#runBackupBtn').addEventListener('click', async () => {
    try {
      await LMS.api.createBackup();
      app.toast('Encrypted AES-256-GCM backup created.', 'success');
      app.renderCurrentView();
    } catch (err) { app.toast(err.message, 'error'); }
  });

  container.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-verify-bak]');
    if (!btn) return;
    try {
      const r = await LMS.api.verifyBackup(Number(btn.dataset.verifyBak));
      app.toast(`Restore verification PASSED (${r.decrypted_bytes} bytes decrypted & verified).`, 'success');
      app.renderCurrentView();
    } catch (err) { app.toast(err.message, 'error'); }
  });
};

// 4. AUDIT LOG & OUTGOING EMAIL LOG (ADM-03, SEC-07, NOT-03)
window.LMS.views.audit = async function (container) {
  const { audit_logs, email_logs } = await LMS.api.getAuditLogs();

  container.innerHTML = `
    <div class="card mb-20">
      <div class="card-header">
        <div>
          <h3 class="card-title">Security &amp; Operations Audit Log (${audit_logs.length})</h3>
          <p class="card-subtitle">Permanent record of approvals, imports, deletions, backups, logins &amp; policy changes (ADM-03)</p>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Timestamp (Dhaka)</th><th>Actor &amp; Role</th><th>Action</th><th>Entity</th><th>Details</th><th>IP</th></tr></thead>
          <tbody>
            ${audit_logs.map((a) => `
              <tr>
                <td class="emp-meta" style="white-space:nowrap;">${LMS.esc(a.created_at)}</td>
                <td><div class="emp-name">${LMS.esc(a.actor_name)}</div><div class="emp-meta">${LMS.esc(a.actor_role)}</div></td>
                <td><span class="dept-code-pill">${LMS.esc(a.action)}</span></td>
                <td>${LMS.esc(a.entity_type)} ${a.entity_id ? `#${LMS.esc(a.entity_id)}` : ''}</td>
                <td style="max-width:300px;font-size:12px;">${LMS.esc(a.details)}</td>
                <td class="emp-meta">${LMS.esc(a.ip_address)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">Outgoing Email Log (${email_logs.length})</h3>
          <p class="card-subtitle">Approver alerts, leave decisions, daily 9:30 AM reports &amp; backup failure notifications (NOT-03)</p>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Sent At</th><th>Recipient</th><th>Subject</th><th>Preview</th><th>Status</th></tr></thead>
          <tbody>
            ${email_logs.length === 0 ? '<tr><td colspan="5" class="empty-state">No outgoing emails logged yet.</td></tr>' : email_logs.map((m) => `
              <tr>
                <td class="emp-meta" style="white-space:nowrap;">${LMS.esc(m.created_at)}</td>
                <td><strong>${LMS.esc(m.to_email)}</strong></td>
                <td>${LMS.esc(m.subject)}</td>
                <td class="emp-meta" style="max-width:300px;">${LMS.esc(m.body)}</td>
                <td><span class="badge badge-approved">${LMS.esc(m.status)}</span></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
};

// 5. ACCOUNT SECURITY & TWO-FACTOR AUTHENTICATION (AUTH-02)
window.LMS.views.account = async function (container, app) {
  const u = app.state.user;
  container.innerHTML = `
    <div class="grid-2">
      <div class="card">
        <div class="card-header"><h3 class="card-title">My Account Profile</h3></div>
        <div class="card-body">
          <p><strong>Name:</strong> ${LMS.esc(u.name)}</p>
          <p><strong>Email:</strong> ${LMS.esc(u.email)}</p>
          <p><strong>Role:</strong> <span class="badge badge-application">${LMS.esc(u.role_label)}</span></p>
          <p><strong>Organisation:</strong> ${LMS.esc(u.organisation_name)}</p>
          <p><strong>Employee ID:</strong> ${LMS.esc(u.employee_code || 'Not linked')}</p>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Two-Factor Authentication (TOTP — AUTH-02)</h3>
            <p class="card-subtitle">Compatible with Google Authenticator, Authy &amp; 1Password</p>
          </div>
          ${u.totp_enabled ? '<span class="badge badge-approved">Enabled</span>' : '<span class="badge badge-cancelled">Not Enabled</span>'}
        </div>
        <div class="card-body" id="twoFaBox">
          ${u.totp_enabled ? `
            <p class="emp-meta">Your account is protected by TOTP 2FA. You will be asked for a 6-digit code at sign-in.</p>
            <button class="btn btn-danger btn-sm" id="disable2faBtn">Disable 2FA</button>
          ` : `
            <p class="emp-meta">Protect your HR Portal account with a 6-digit authenticator app code.</p>
            <button class="btn btn-primary btn-sm" id="setup2faBtn">Set Up Authenticator App (2FA)</button>
            <div id="twoFaSetupArea" class="mt-16" style="display:none;"></div>
          `}
        </div>
      </div>
    </div>
  `;

  const disableBtn = container.querySelector('#disable2faBtn');
  if (disableBtn) {
    disableBtn.addEventListener('click', async () => {
      if (!confirm('Disable two-factor authentication?')) return;
      await LMS.api.disable2fa();
      app.state.user.totp_enabled = false;
      app.toast('2FA disabled.', 'success');
      app.renderCurrentView();
    });
  }

  const setupBtn = container.querySelector('#setup2faBtn');
  if (setupBtn) {
    setupBtn.addEventListener('click', async () => {
      const res = await LMS.api.setup2fa();
      const area = container.querySelector('#twoFaSetupArea');
      area.style.display = '';
      area.innerHTML = `
        <div class="info-banner mb-16">
          <div>
            <strong>Secret Key (Base32):</strong> <code style="font-family:var(--mono);">${LMS.esc(res.secret)}</code>
            <div class="emp-meta" style="word-break:break-all;margin-top:4px;">URI: ${LMS.esc(res.otpauth_uri)}</div>
          </div>
        </div>
        <form id="verify2faForm" style="display:flex;gap:8px;align-items:center;">
          <input type="text" id="totpVerifyCode" maxlength="6" required placeholder="Enter 6-digit code" style="width:180px;" />
          <button type="submit" class="btn btn-success btn-sm">Verify &amp; Enable 2FA</button>
        </form>
      `;
      document.getElementById('verify2faForm').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        try {
          await LMS.api.enable2fa(document.getElementById('totpVerifyCode').value.trim());
          app.state.user.totp_enabled = true;
          app.toast('Two-Factor Authentication enabled!', 'success');
          app.renderCurrentView();
        } catch (err) { app.toast(err.message, 'error'); }
      });
    });
  }
};
