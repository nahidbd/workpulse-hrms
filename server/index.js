const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { getDb } = require('./db');
const { handleApiRequest } = require('./routes/api');
const { handleIclockRequest } = require('./routes/iclock');
const { recalculateRange, getSettings } = require('./services/attendanceEngine');
const { todayDhakaIso } = require('./utils/time');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.csv': 'text/csv; charset=utf-8'
};

function setSecurityHeaders(res) {
  // SEC-01: Security headers
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (process.env.HR_FORCE_HTTPS === 'true') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

function serveStatic(req, res, pathname) {
  const safePath = path.normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, '');
  let filePath = path.join(PUBLIC_DIR, safePath === '/' ? 'index.html' : safePath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Internal Server Error');
      return;
    }
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300'
    });
    res.end(content);
  });
}

function createAppServer(customDb = null) {
  const db = customDb || getDb();
  // Initial daily attendance sync from recent seeded punches so dashboard & live board are immediately ready
  const settings = getSettings(db);
  recalculateRange(db, {
    startDate: settings.HR_DATA_FROM > '2026-11-28' ? settings.HR_DATA_FROM : '2026-11-28',
    endDate: todayDhakaIso()
  });

  return http.createServer(async (req, res) => {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

    // ZKTeco ADMS /iclock plain HTTP push endpoint (exempt from CSRF/auth per SEC-04 & Section 5.2)
    if (urlObj.pathname.startsWith('/iclock/')) {
      return handleIclockRequest(req, res, urlObj, db);
    }

    setSecurityHeaders(res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (urlObj.pathname.startsWith('/api/')) {
      return handleApiRequest(req, res, urlObj, db);
    }

    return serveStatic(req, res, urlObj.pathname);
  });
}

if (require.main === module) {
  const PORT = Number(process.env.PORT || 3456);
  const HOST = process.env.HOST || '127.0.0.1';
  const server = createAppServer();
  server.listen(PORT, HOST, () => {
    console.log(`HR Portal (HRMS v2.0) running at http://${HOST}:${PORT}`);
  });
}

module.exports = { createAppServer };
