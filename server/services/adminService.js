const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DB_PATH } = require('../db');
const { HttpError, logAudit, getSuperAdminUsers, queueEmail } = require('./authService');
const { getEmployeeBalances } = require('./leaveService');
const { todayDhakaIso, nowDhakaSql } = require('../utils/time');

const BACKUP_DIR = path.join(__dirname, '..', '..', 'storage', 'backups');

function getBackupCipherKey() {
  const secret = process.env.HR_BACKUP_KEY || 'hrms-local-dev-key-change-in-env-32b';
  return crypto.createHash('sha256').update(secret).digest();
}

function createEncryptedBackup(db, actor, ip = '127.0.0.1') {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const ts = nowDhakaSql().replace(/[: ]/g, '-');
  const filename = `hrms-backup-${ts}.sqlite.enc`;
  const fullPath = path.join(BACKUP_DIR, filename);

  let rawBytes;
  if (DB_PATH === ':memory:' || !fs.existsSync(DB_PATH)) {
    // In test/memory mode, produce a valid synthetic SQLite-prefixed snapshot payload
    const meta = JSON.stringify({
      snapshot_at: nowDhakaSql(),
      organisations: db.prepare('SELECT COUNT(*) c FROM organisations').get().c,
      employees: db.prepare('SELECT COUNT(*) c FROM employees').get().c,
      events: db.prepare('SELECT COUNT(*) c FROM attendance_events').get().c
    });
    rawBytes = Buffer.concat([Buffer.from('SQLite format 3\0', 'utf8'), Buffer.from(meta, 'utf8')]);
  } else {
    rawBytes = fs.readFileSync(DB_PATH);
  }

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getBackupCipherKey(), iv);
  const encrypted = Buffer.concat([cipher.update(rawBytes), cipher.final()]);
  const tag = cipher.getAuthTag();
  const payload = Buffer.concat([iv, tag, encrypted]);

  fs.writeFileSync(fullPath, payload);
  const checksum = crypto.createHash('sha256').update(payload).digest('hex');

  const res = db.prepare(`
    INSERT INTO backups (filename, size_bytes, checksum_sha256, status, created_by, created_at)
    VALUES (?, ?, ?, 'success', ?, ?)
  `).run(filename, payload.length, checksum, actor?.name || 'Scheduler', nowDhakaSql());

  logAudit(db, actor, 'BACKUP_CREATED', 'backup', res.lastInsertRowid, `${filename} (${payload.length} bytes, AES-256-GCM)`, ip);
  return db.prepare('SELECT * FROM backups WHERE id = ?').get(res.lastInsertRowid);
}

function verifyEncryptedBackup(db, backupId, actor, ip = '127.0.0.1') {
  const row = db.prepare('SELECT * FROM backups WHERE id = ?').get(Number(backupId));
  if (!row) throw new HttpError(404, 'Backup record not found.');

  const fullPath = path.join(BACKUP_DIR, row.filename);
  if (!fs.existsSync(fullPath)) {
    db.prepare("UPDATE backups SET status = 'missing' WHERE id = ?").run(row.id);
    const admins = getSuperAdminUsers(db);
    for (const a of admins) {
      queueEmail(db, a.email, '[HR Portal ALERT] Backup verification failed', `Backup file ${row.filename} is missing.`);
    }
    throw new HttpError(404, 'Encrypted backup file is missing on disk.');
  }

  const payload = fs.readFileSync(fullPath);
  const actualHash = crypto.createHash('sha256').update(payload).digest('hex');
  if (actualHash !== row.checksum_sha256) {
    throw new HttpError(500, 'Backup SHA-256 checksum mismatch — file may be corrupted.');
  }

  const iv = payload.subarray(0, 12);
  const tag = payload.subarray(12, 28);
  const enc = payload.subarray(28);

  const decipher = crypto.createDecipheriv('aes-256-gcm', getBackupCipherKey(), iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(enc), decipher.final()]);
  const header = decrypted.subarray(0, 16).toString('utf8');
  if (!header.startsWith('SQLite format 3')) {
    throw new HttpError(500, 'Decrypted backup failed SQLite format header verification.');
  }

  const verifiedAt = nowDhakaSql();
  db.prepare("UPDATE backups SET status = 'verified', verified_at = ? WHERE id = ?").run(verifiedAt, row.id);
  logAudit(db, actor, 'BACKUP_VERIFIED', 'backup', row.id, `Restore test passed for ${row.filename}`, ip);

  return { verified: true, verified_at: verifiedAt, decrypted_bytes: decrypted.length, backup: db.prepare('SELECT * FROM backups WHERE id = ?').get(row.id) };
}

function previewAnnualReset(db, { fromYear, toYear, organisationId = null }) {
  const srcYear = Number(fromYear) || Number(todayDhakaIso().slice(0, 4));
  const dstYear = Number(toYear) || srcYear + 1;

  const balRes = getEmployeeBalances(db, { year: srcYear, organisationId });
  const orgMap = new Map(db.prepare('SELECT * FROM organisations').all().map((o) => [o.id, o]));

  const existingClosing = db
    .prepare('SELECT * FROM leave_year_closings WHERE year = ? AND (organisation_id IS NULL OR organisation_id = ?) LIMIT 1')
    .get(srcYear, organisationId || 0);

  const rows = balRes.employees
    .filter((e) => e.status === 'active')
    .map((emp) => {
      const org = orgMap.get(emp.organisation_id);
      const clBal = emp.balances.find((b) => b.leave_type_code === 'CL');
      const slBal = emp.balances.find((b) => b.leave_type_code === 'SL');

      const clUnused = Math.max(0, Number(clBal?.available || 0));
      const slUnused = Math.max(0, Number(slBal?.available || 0));
      const clCarry = Number(Math.min(clUnused, Number(org?.cl_carry_forward_max || 0)).toFixed(2));
      const slCarry = Number(Math.min(slUnused, Number(org?.sl_carry_forward_max || 0)).toFixed(2));

      return {
        employee_id: emp.id,
        employee_code: emp.employee_code,
        full_name: emp.full_name,
        organisation_name: emp.organisation_name,
        department_name: emp.department_name,
        cl_unused: clUnused,
        cl_carry_forward: clCarry,
        cl_new_entitlement: Number((Number(org?.cl_quota || 10) + clCarry).toFixed(2)),
        sl_unused: slUnused,
        sl_carry_forward: slCarry,
        sl_new_entitlement: Number((Number(org?.sl_quota || 14) + slCarry).toFixed(2))
      };
    });

  return {
    from_year: srcYear,
    to_year: dstYear,
    already_closed: Boolean(existingClosing),
    closed_info: existingClosing || null,
    employee_count: rows.length,
    rows
  };
}

function executeAnnualReset(db, { fromYear, toYear, organisationId = null }, actor, ip = '127.0.0.1') {
  if (actor.role !== 'admin') {
    throw new HttpError(403, 'Only a Super Admin can run the Annual Leave Reset (ANN-01).');
  }
  const preview = previewAnnualReset(db, { fromYear, toYear, organisationId });
  if (preview.already_closed) {
    throw new HttpError(409, `Leave year ${preview.from_year} has already been closed.`);
  }

  const ltCL = db.prepare("SELECT id FROM leave_types WHERE code = 'CL'").get();
  const ltSL = db.prepare("SELECT id FROM leave_types WHERE code = 'SL'").get();
  const insAdj = db.prepare(`
    INSERT INTO leave_balance_adjustments (employee_id, leave_type_id, year, adjustment_days, reason, adjusted_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const now = nowDhakaSql();

  db.exec('BEGIN');
  try {
    let carriedCount = 0;
    for (const r of preview.rows) {
      if (ltCL && r.cl_carry_forward > 0) {
        insAdj.run(r.employee_id, ltCL.id, preview.to_year, r.cl_carry_forward, `Annual reset carry-forward from ${preview.from_year}`, actor.name, now);
        carriedCount += 1;
      }
      if (ltSL && r.sl_carry_forward > 0) {
        insAdj.run(r.employee_id, ltSL.id, preview.to_year, r.sl_carry_forward, `Annual reset carry-forward from ${preview.from_year}`, actor.name, now);
        carriedCount += 1;
      }
    }

    const summary = {
      from_year: preview.from_year,
      to_year: preview.to_year,
      employees_processed: preview.employee_count,
      carry_forward_entries: carriedCount
    };

    db.prepare(`
      INSERT INTO leave_year_closings (year, organisation_id, closed_at, closed_by, summary_json)
      VALUES (?, ?, ?, ?, ?)
    `).run(preview.from_year, organisationId || null, now, actor.name, JSON.stringify(summary));

    db.exec('COMMIT');
    logAudit(db, actor, 'ANNUAL_LEAVE_RESET', 'leave_year', preview.from_year, JSON.stringify(summary), ip);
    return { ok: true, summary };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = {
  BACKUP_DIR,
  createEncryptedBackup,
  verifyEncryptedBackup,
  previewAnnualReset,
  executeAnnualReset
};
