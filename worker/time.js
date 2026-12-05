// Asia/Dhaka (UTC+6) date & time utilities per SRS Section 1.5 & 7.4
const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function nowDhaka() {
  return new Date(Date.now() + DHAKA_OFFSET_MS);
}

export function todayDhakaIso() {
  return nowDhaka().toISOString().slice(0, 10);
}

export function nowDhakaSql() {
  return nowDhaka().toISOString().replace('T', ' ').slice(0, 19);
}

export function parseIsoDate(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt;
}

export function formatDisplayDate(dateStr) {
  const dt = parseIsoDate(String(dateStr || '').slice(0, 10));
  if (!dt) return String(dateStr || '');
  return `${DAYS_SHORT[dt.getUTCDay()]}, ${String(dt.getUTCDate()).padStart(2, '0')} ${MONTHS_SHORT[dt.getUTCMonth()]} ${dt.getUTCFullYear()}`;
}

export function timeToMinutes(hhmm) {
  if (!hhmm) return null;
  const parts = String(hhmm).trim().split(':').map(Number);
  if (parts.length < 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return null;
  return parts[0] * 60 + parts[1];
}

export function minutesToHHMM(totalMins) {
  const m = Math.max(0, Math.round(totalMins));
  return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export function formatTime12h(hhmmss) {
  if (!hhmmss) return '—';
  const raw = String(hhmmss).trim();
  const timePart = raw.includes(' ') ? raw.split(' ')[1] : raw;
  const parts = timePart.split(':').map(Number);
  if (parts.length < 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return raw;
  const h24 = parts[0];
  const mins = String(parts[1]).padStart(2, '0');
  const ampm = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${mins} ${ampm}`;
}

export function shiftMidpointHHMM(startHHMM, endHHMM) {
  const s = timeToMinutes(startHHMM);
  const e = timeToMinutes(endHHMM);
  if (s === null || e === null || e <= s) return '13:30';
  return minutesToHHMM(Math.round((s + e) / 2));
}

export function eachDateBetween(startDate, endDate) {
  const s = parseIsoDate(startDate);
  const e = parseIsoDate(endDate);
  if (!s || !e || e < s) return [];
  const out = [];
  const cur = new Date(s);
  while (cur <= e) {
    out.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return out;
}

export function addDaysIso(dateStr, delta) {
  const dt = parseIsoDate(dateStr);
  if (!dt) return dateStr;
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}
