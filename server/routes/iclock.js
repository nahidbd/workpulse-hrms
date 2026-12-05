const { checkDeviceRateLimit } = require('../services/authService');
const { ingestRawPunches, parseZKTecoDat } = require('../services/attendanceEngine');
const { nowDhakaSql } = require('../utils/time');

function readTextBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 10 * 1024 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendPlain(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

// ZKTeco Cloud Server Push (ADMS) — SRS Section 5.2, ATT-01, ATT-08
async function handleIclockRequest(req, res, urlObj, db) {
  const pathname = urlObj.pathname;
  const sn = String(urlObj.searchParams.get('SN') || urlObj.searchParams.get('sn') || '').trim();
  const table = String(urlObj.searchParams.get('table') || '').toUpperCase();
  const clientIp = req.socket?.remoteAddress || req.headers['x-forwarded-for'] || '127.0.0.1';

  if (!sn) {
    return sendPlain(res, 400, 'ERROR: Missing SN parameter');
  }

  // Rate limit 1,200 req/min per terminal (Section 5.2)
  if (!checkDeviceRateLimit(sn)) {
    return sendPlain(res, 429, 'ERROR: Rate limit exceeded (1200 req/min)');
  }

  const now = nowDhakaSql();
  let device = db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(sn);

  if (!device) {
    // ATT-08: Record unknown terminals attempting to push so IT sees them on Devices page
    const ins = db.prepare(`
      INSERT INTO devices (name, serial_number, ip_address, connection_type, last_contact_at, last_ip, is_known, status)
      VALUES (?, ?, '', 'adms', ?, ?, 0, 'unknown')
    `).run(`Unknown Terminal (${sn})`, sn, now, String(clientIp));
    device = db.prepare('SELECT * FROM devices WHERE id = ?').get(ins.lastInsertRowid);
  } else {
    db.prepare("UPDATE devices SET last_contact_at = ?, last_ip = ?, status = 'online' WHERE id = ?")
      .run(now, String(clientIp), device.id);
  }

  // Handshake / options
  if (req.method === 'GET' && pathname === '/iclock/cdata') {
    const body = [
      `GET OPTION FROM: ${sn}`,
      'Stamp=0',
      'OpStamp=0',
      'ErrorDelay=30',
      'Delay=10',
      'TransTimes=00:00;14:05',
      'TransInterval=1',
      'TransFlag=TransData AttLog',
      'TimeZone=6',
      'Realtime=1',
      'Encrypt=0'
    ].join('\n');
    return sendPlain(res, 200, body);
  }

  // Receive attendance logs (POST /iclock/cdata or /iclock/querydata)
  if (req.method === 'POST' && (pathname === '/iclock/cdata' || pathname === '/iclock/querydata')) {
    const rawText = await readTextBody(req);
    if (!device.is_known) {
      // Unknown terminal recorded, do not trust punches until IT approves device
      return sendPlain(res, 200, 'OK:0 (Device pending admin approval)');
    }
    if (pathname === '/iclock/cdata' && table && table !== 'ATTLOG') {
      return sendPlain(res, 200, 'OK');
    }
    const punches = parseZKTecoDat(rawText);
    const summary = ingestRawPunches(db, punches, {
      source: 'push',
      deviceSn: sn,
      deviceId: device.id
    });
    return sendPlain(res, 200, `OK:${summary.inserted}`);
  }

  // Deliver queued resend commands (DATA QUERY ATTLOG)
  if (req.method === 'GET' && pathname === '/iclock/getrequest') {
    if (device.pending_command) {
      return sendPlain(res, 200, device.pending_command);
    }
    return sendPlain(res, 200, 'OK');
  }

  // Acknowledge executed command
  if (req.method === 'POST' && pathname === '/iclock/devicecmd') {
    await readTextBody(req);
    db.prepare('UPDATE devices SET pending_command = NULL WHERE id = ?').run(device.id);
    return sendPlain(res, 200, 'OK');
  }

  return sendPlain(res, 404, 'ERROR: Unknown /iclock endpoint');
}

module.exports = { handleIclockRequest };
