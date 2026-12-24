/**
 * Attendance rules shared by the business side and the staff side.
 * Times are saved in UTC; days and start times are read in the business's time zone.
 */
const crypto = require('crypto');
const Staff = require('../models/Staff');
const StaffLogin = require('../models/StaffLogin');
const Attendance = require('../models/Attendance');
const AttendanceSetting = require('../models/AttendanceSetting');

const DEFAULTS = { startTime: '09:00', graceMinutes: 15, workDays: [1, 2, 3, 4, 5, 6], timeZone: 'Africa/Lagos' };
const MAX_SHIFT_MS = 16 * 3600 * 1000; // a day still open after this was forgotten, not a long shift

const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const isTime = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || ''));
const isTimeZone = (tz) => {
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return typeof tz === 'string' && tz.length > 0; } catch { return false; }
};

/** { date: 'YYYY-MM-DD', time: 'HH:MM' } of a moment, in a time zone */
const localParts = (when, timeZone) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(when)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
};

/** The moment a local date and time happens in a time zone */
const toUtc = (date, time, timeZone) => {
  const wanted = Date.parse(`${date}T${time}:00Z`);
  let guess = wanted;
  for (let i = 0; i < 2; i++) { // twice, for days when the clocks change
    const l = localParts(guess, timeZone);
    guess += wanted - Date.parse(`${l.date}T${l.time}:00Z`);
  }
  return new Date(guess);
};

const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const weekday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();
const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

const getSettings = async (owner) => {
  const s = await AttendanceSetting.findOne({ userEmail: owner }).lean();
  return { ...DEFAULTS, ...(s ? { startTime: s.startTime, graceMinutes: s.graceMinutes, workDays: s.workDays, timeZone: s.timeZone } : {}) };
};

/** The work hours for one person: their own start time if they have one */
const settingsFor = (settings, staff) => (staff.workStart ? { ...settings, startTime: staff.workStart } : settings);

/** Minutes late for a clock-in, or 0 (on time, within the allowance, or not a work day) */
const lateMinutes = (date, time, s) => {
  if (!s.workDays.includes(weekday(date))) return 0;
  const over = minutes(time) - minutes(s.startTime);
  return over > s.graceMinutes ? over : 0;
};

/** Every clock in and out of a saved day. Days saved before there could be many have one. */
const sessionsOf = (r) => (r.sessions?.length ? r.sessions : [{ in: r.clockIn, out: r.clockOut || null }]);

/** A saved day as the apps show it. minutes = time worked, without the breaks between sessions. */
const dayRecord = (r, s) => r && ({
  clockIn: r.clockIn, clockOut: r.clockOut || null,
  in: localParts(r.clockIn, s.timeZone).time,
  out: r.clockOut ? localParts(r.clockOut, s.timeZone).time : '',
  sessions: sessionsOf(r).map((x) => ({ in: localParts(x.in, s.timeZone).time, out: x.out ? localParts(x.out, s.timeZone).time : '' })),
  minutes: Math.round(sessionsOf(r).reduce((sum, x) => sum + (x.out ? Math.max(0, new Date(x.out) - new Date(x.in)) : 0), 0) / 60000),
  lateMinutes: r.lateMinutes || 0,
  edited: Boolean(r.edited),
});

/**
 * What a day counts as for one person. now = { date, time } in the business's time zone.
 * '' means the day does not count (before they started, after they left, or in the future).
 */
const dayStatus = ({ staff, login, record, date, settings, now }) => {
  if (record) return record.lateMinutes > 0 ? 'Late' : 'Present';
  if (!login) return '';
  const from = staff.startDate && staff.startDate > login.since ? staff.startDate : login.since;
  if (date < from || date > now.date) return '';
  if (staff.leftOn && date >= staff.leftOn) return '';
  const within = (spans) => (spans || []).some((s) => date >= s.from && (!s.to || date < s.to));
  if (within(login.offs)) return '';
  if (within(staff.leaves)) return 'On leave';
  if (!settings.workDays.includes(weekday(date))) return 'Day off';
  // The day the login was made or turned back on: they may not have had it in time
  if (date === login.since || (login.offs || []).some((o) => o.to === date)) return date === now.date ? 'Not in yet' : '';
  if (date === now.date && minutes(now.time) <= minutes(settings.startTime) + settings.graceMinutes) return 'Not in yet';
  return 'Absent';
};

/** Every counted day of a month for one person, newest first, with totals */
const monthFor = ({ staff, login, records, month, settings, now }) => {
  const byDate = new Map(records.map((r) => [r.date, r]));
  const days = [];
  const totals = { present: 0, late: 0, absent: 0, onLeave: 0, minutes: 0 };
  for (let d = `${month}-01`; d.startsWith(month) && d <= now.date; d = addDays(d, 1)) {
    const record = byDate.get(d);
    const status = dayStatus({ staff, login, record, date: d, settings, now });
    if (!status) continue;
    const shown = dayRecord(record, settings);
    days.push({ date: d, status, ...(shown || {}) });
    if (record) totals.present += 1; // late people did come
    if (status === 'Late') totals.late += 1;
    if (status === 'Absent') totals.absent += 1;
    if (status === 'On leave') totals.onLeave += 1;
    totals.minutes += shown?.minutes || 0;
  }
  return { month, days: days.reverse(), totals };
};

/** Everyone in the business on one day ('' = today): { date, today, rows, withoutLogin } */
const businessDay = async (owner, wanted = '') => {
  const settings = await getSettings(owner);
  const now = localParts(Date.now(), settings.timeZone);
  const date = wanted || now.date;
  const [people, logins, records] = await Promise.all([
    Staff.find({ userEmail: owner }).select('id name jobTitle photoUrl status startDate workStart leaves leftOn').sort({ name: 1 }).limit(500).lean(),
    StaffLogin.find({ userEmail: owner }).select('staffId enabled offs since').lean(),
    Attendance.find({ userEmail: owner, date }).lean(),
  ]);
  const loginOf = new Map(logins.map((l) => [l.staffId, l]));
  const recordOf = new Map(records.map((x) => [x.staffId, x]));
  const rows = people.map((s) => {
    const record = recordOf.get(s.id);
    return {
      staffId: s.id, name: s.name, jobTitle: s.jobTitle, photoUrl: s.photoUrl, hasLogin: loginOf.has(s.id),
      status: dayStatus({ staff: s, login: loginOf.get(s.id), record, date, settings: settingsFor(settings, s), now }),
      ...(dayRecord(record, settings) || {}),
    };
  }).filter((x) => x.status);
  return { date, today: now.date, rows, withoutLogin: people.filter((s) => s.status !== 'Left' && !loginOf.has(s.id)).length };
};

/** One person's month ('' = this month): { month, days, totals, today, hasLogin } */
const personMonth = async (owner, staff, wanted = '') => {
  const settings = settingsFor(await getSettings(owner), staff);
  const now = localParts(Date.now(), settings.timeZone);
  const month = wanted || now.date.slice(0, 7);
  const [login, records] = await Promise.all([
    StaffLogin.findOne({ staffId: staff.id, userEmail: owner }).lean(),
    Attendance.find({ staffId: staff.id, userEmail: owner, date: new RegExp(`^${month}-`) }).lean(),
  ]);
  return { ...monthFor({ staff, login, records, month, settings, now }), today: now.date, hasLogin: Boolean(login) };
};

// No 0/O, 1/I/L: easy to read out and copy by hand
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 6 }, () => CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)]).join('');
const cleanCode = (v) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20);
const cleanUsername = (v) => String(v ?? '').trim().toLowerCase();
const isUsername = (v) => /^[a-z0-9](?:[a-z0-9._-]{1,28})[a-z0-9]$/.test(v);

module.exports = {
  DEFAULTS, MAX_SHIFT_MS, isDate, isTime, isTimeZone, localParts, toUtc, addDays, weekday, getSettings, settingsFor, lateMinutes,
  sessionsOf, dayRecord, dayStatus, monthFor, businessDay, personMonth, newCode, cleanCode, cleanUsername, isUsername,
};
