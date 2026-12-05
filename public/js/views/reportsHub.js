window.LMS = window.LMS || {};
window.LMS.views = window.LMS.views || {};

// APPENDIX A: HR REPORTS CATALOGUE (REP-01, REP-02: auto-applying filters, Excel, CSV, Classic HRIS PDF)
window.LMS.views.reports = async function (container, app) {
  const { reports } = await LMS.api.getReportCatalogue();
  const { departments } = await LMS.api.getDepartments({});
  const today = LMS.todayIso();
  const monthStart = `${today.slice(0, 7)}-01`;

  container.innerHTML = `
    <div class="card mb-20">
      <div class="card-header">
        <div>
          <h3 class="card-title">Report Parameters (Auto-Apply on Filter Change — REP-01)</h3>
          <p class="card-subtitle">Classic HRIS layout exports in Excel (.xls), CSV, and Printable PDF with Page X of Y</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <a id="repCsvLink" href="#" class="btn btn-secondary btn-xs">Export CSV</a>
          <a id="repExcelLink" href="#" class="btn btn-secondary btn-xs">Export Excel (.xls)</a>
          <a id="repPdfLink" href="#" target="_blank" class="btn btn-primary btn-xs">Classic HRIS PDF</a>
        </div>
      </div>
      <div class="card-body">
        <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(180px,1fr));">
          <div class="form-group">
            <label for="repType">Report (Appendix A)</label>
            <select id="repType">
              ${reports.map((r) => `<option value="${LMS.esc(r.id)}">[${LMS.esc(r.group)}] ${LMS.esc(r.title)}</option>`).join('')}
            </select>
          </div>
          <div class="form-group"><label for="repStart">Start Date</label><input type="date" id="repStart" value="${monthStart < '2026-11-01' ? '2026-11-01' : monthStart}" /></div>
          <div class="form-group"><label for="repEnd">End Date</label><input type="date" id="repEnd" value="${today}" /></div>
          <div class="form-group">
            <label for="repDept">Department</label>
            <select id="repDept">
              <option value="">All Departments</option>
              ${departments.map((d) => `<option value="${d.id}">${LMS.esc(d.name)} (${LMS.esc(d.organisation_code)})</option>`).join('')}
            </select>
          </div>
          <div class="form-group">
            <label for="repEmp">Employee</label>
            <select id="repEmp">
              <option value="">All Visible Employees</option>
              ${app.state.employees.map((e) => `<option value="${e.id}">${LMS.esc(e.full_name)} (${LMS.esc(e.employee_code)})</option>`).join('')}
            </select>
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title" id="repOutTitle">Report Preview</h3>
          <p class="card-subtitle" id="repOutMeta">Loading...</p>
        </div>
      </div>
      <div class="table-wrap" id="repTableWrap">
        <div class="loading-state">Generating report...</div>
      </div>
    </div>
  `;

  async function loadReport() {
    const repId = container.querySelector('#repType').value;
    const params = {
      start_date: container.querySelector('#repStart').value,
      end_date: container.querySelector('#repEnd').value,
      organisation_id: app.state.orgId,
      department_id: container.querySelector('#repDept').value,
      employee_id: container.querySelector('#repEmp').value
    };
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();
    container.querySelector('#repCsvLink').href = `/api/reports/${repId}?${qs}&format=csv`;
    container.querySelector('#repExcelLink').href = `/api/reports/${repId}?${qs}&format=excel`;
    container.querySelector('#repPdfLink').href = `/api/reports/${repId}?${qs}&format=pdf`;

    const wrap = container.querySelector('#repTableWrap');
    wrap.innerHTML = '<div class="loading-state">Generating report...</div>';
    try {
      const data = await LMS.api.getReport(repId, params);
      container.querySelector('#repOutTitle').textContent = `${data.title} (${data.rows.length} rows)`;
      container.querySelector('#repOutMeta').textContent = `${data.meta.company} · Period: ${LMS.fmtDate(data.meta.start_date)} to ${LMS.fmtDate(data.meta.end_date)} · Generated: ${data.meta.generated_at}`;

      if (!data.rows.length) {
        wrap.innerHTML = '<div class="empty-state">No records matched the selected report filters.</div>';
        return;
      }

      wrap.innerHTML = `
        <table>
          <thead><tr>${data.columns.map((c) => `<th>${LMS.esc(c)}</th>`).join('')}</tr></thead>
          <tbody>
            ${data.rows.map((row) => `
              <tr>
                ${row.map((val, idx) => {
                  const col = data.columns[idx] || '';
                  if (col === 'Blood Group' && val !== 'N/A') return `<td><span class="blood-badge">${LMS.esc(val)}</span></td>`;
                  if (col === 'Code' || (repId === 'status_matrix' && idx >= 3 && idx < data.columns.length - 4 && val !== '—')) {
                    return `<td>${LMS.badgeCode(val)}</td>`;
                  }
                  return `<td>${LMS.esc(val)}</td>`;
                }).join('')}
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    } catch (err) {
      wrap.innerHTML = `<div class="card-body"><div class="info-banner danger"><span>${LMS.esc(err.message)}</span></div></div>`;
    }
  }

  // REP-01: Apply immediately as soon as any filter changes
  ['#repType', '#repStart', '#repEnd', '#repDept', '#repEmp'].forEach((s) => {
    container.querySelector(s).addEventListener('change', loadReport);
  });

  await loadReport();
};
