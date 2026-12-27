// Calendar dates (YYYY-MM-DD) in local time. toISOString() reports UTC, so a
// date built at local midnight reads back as the previous day anywhere east
// of UTC (an Australian CSV import shifted every row by one), and "today"
// rolls over to tomorrow during a US evening.
function localDate(d = new Date()) {
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

// 'YYYY-MM-DD' (anything after the day is ignored) -> [year, month 1-12, day],
// or null when it isn't a real calendar date.
function parseDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return [y, mo, d];
}

const pad2 = (n) => String(n).padStart(2, '0');

// A calendar date some months later. The day is clamped to the end of a
// shorter month, the way a contract or service schedule reads: Jan 31 plus one
// month is Feb 28 (or 29), not Mar 3 as Date#setMonth would have it.
function addMonths(dayStr, months) {
  const p = parseDay(dayStr);
  if (!p || !Number.isFinite(Number(months))) return null;
  const total = p[0] * 12 + (p[1] - 1) + Math.trunc(Number(months));
  const y = Math.floor(total / 12);
  const mo = total - y * 12; // 0-11
  const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  return `${y}-${pad2(mo + 1)}-${pad2(Math.min(p[2], last))}`;
}

// Whole calendar days from one date to another (negative when `to` is
// earlier). Counted on the calendar rather than from a clock time, so a date
// stays "today" all day instead of tipping over at noon or on a DST change.
function daysBetween(fromStr, toStr) {
  const a = parseDay(fromStr);
  const b = parseDay(toStr);
  if (!a || !b) return null;
  return Math.round((Date.UTC(b[0], b[1] - 1, b[2]) - Date.UTC(a[0], a[1] - 1, a[2])) / 86400000);
}

// A calendar date some days later (or earlier, for a negative count).
function addDays(dayStr, days) {
  const p = parseDay(dayStr);
  if (!p || !Number.isFinite(Number(days))) return null;
  const dt = new Date(Date.UTC(p[0], p[1] - 1, p[2] + Math.round(Number(days))));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

module.exports = { localDate, parseDay, addMonths, daysBetween, addDays };
