/**
 * Staff logins and attendance, for the business (owner, or a team member with the "staff" permission).
 * The staff side is in staffClockController.
 */
const bcrypt = require('bcryptjs');
const Staff = require('../models/Staff');
const StaffLogin = require('../models/StaffLogin');
const Attendance = require('../models/Attendance');
const AttendanceSetting = require('../models/AttendanceSetting');
const a = require('../services/attendance.service');

const USERNAME_RULE = 'Username must be 3 to 30 letters, numbers, dots or dashes (no spaces).';
const TAKEN = 'This username is already taken. Try another one.';

/** Refuses people without access, and turns unexpected errors into a plain message */
const guarded = (what, fn) => async (req, res) => {
  try {
    const { access } = require('./staffController')._internal;
    const who = await access(req, res);
    if (who) await fn(req, res, who);
  } catch (error) {
    console.error(`[attendance] ${what} failed:`, error.message);
    if (!res.headersSent) res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
  }
};
const bad = (res, error, status = 400) => res.status(status).json({ success: false, error });

const shownLogin = (l) => (l ? { username: l.username, enabled: l.enabled !== false } : null);

/** Error text when a username cannot be used, or '' */
const usernameProblem = async (username, staffId = '') => {
  if (!a.isUsername(username)) return USERNAME_RULE;
  const other = await StaffLogin.findOne({ username }).select('staffId').lean();
  return other && other.staffId !== staffId ? TAKEN : '';
};

/** The first time, remember the business's time zone from the owner's device */
const rememberTimeZone = async (owner, timeZone) => {
  if (!a.isTimeZone(timeZone)) return;
  await AttendanceSetting.updateOne({ userEmail: owner }, { $setOnInsert: { userEmail: owner, timeZone } }, { upsert: true });
};

/** Makes a login. The code is returned once and only its hash is saved. */
const createLogin = async ({ owner, staffId, username, timeZone }) => {
  await rememberTimeZone(owner, timeZone);
  const settings = await a.getSettings(owner);
  const code = a.newCode();
  await StaffLogin.create({
    staffId, userEmail: owner, username, codeHash: await bcrypt.hash(code, 10),
    since: a.localParts(Date.now(), settings.timeZone).date,
  });
  return { username, enabled: true, code };
};

/** POST /api/staff/login/:id  { username?, newCode?, enabled?, timeZone? } — `code` comes back only when it is new */
const saveLogin = guarded('save login', async (req, res, { owner }) => {
  const staff = await Staff.findOne({ id: req.params.id, userEmail: owner }).lean();
  if (!staff) return bad(res, 'Staff not found', 404);
  const b = req.body || {};
  const login = await StaffLogin.findOne({ staffId: staff.id, userEmail: owner });
  const asked = b.username !== undefined ? a.cleanUsername(b.username) : login?.username || '';
  if (!login || asked !== login.username) {
    const problem = await usernameProblem(asked, staff.id);
    if (problem) return bad(res, problem);
  }
  try {
    if (!login) return res.status(201).json({ success: true, data: await createLogin({ owner, staffId: staff.id, username: asked, timeZone: b.timeZone }) });
    let code;
    login.username = asked;
    if (b.newCode === true) {
      code = a.newCode();
      login.codeHash = await bcrypt.hash(code, 10);
      login.version += 1; // the old code's sessions stop working
      login.failed = 0;
      login.lockedUntil = null;
    }
    if (typeof b.enabled === 'boolean' && b.enabled !== login.enabled) {
      login.enabled = b.enabled;
      login.version += 1;
      const today = a.localParts(Date.now(), (await a.getSettings(owner)).timeZone).date;
      const offs = login.offs.map((o) => ({ from: o.from, to: o.to || today }));
      login.offs = b.enabled ? offs : [...offs, { from: today, to: '' }];
    }
    await login.save();
    res.json({ success: true, data: { ...shownLogin(login), ...(code ? { code } : {}) } });
  } catch (error) {
    if (error.code === 11000) return bad(res, TAKEN);
    throw error;
  }
});

const getAttendanceSettings = guarded('read settings', async (_req, res, { owner }) => {
  res.json({ success: true, data: await a.getSettings(owner) });
});

const saveAttendanceSettings = guarded('save settings', async (req, res, { owner }) => {
  const b = req.body || {};
  const grace = Number(b.graceMinutes);
  const days = Array.isArray(b.workDays) ? [...new Set(b.workDays.map(Number))].sort() : [];
  if (!a.isTime(b.startTime)) return bad(res, 'Choose a start time.');
  if (!Number.isInteger(grace) || grace < 0 || grace > 240) return bad(res, 'Minutes allowed must be from 0 to 240.');
  if (!days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return bad(res, 'Choose at least one work day.');
  const set = { startTime: b.startTime, graceMinutes: grace, workDays: days, ...(a.isTimeZone(b.timeZone) ? { timeZone: b.timeZone } : {}) };
  await AttendanceSetting.updateOne({ userEmail: owner }, { $set: set }, { upsert: true });
  res.json({ success: true, data: await a.getSettings(owner) });
});

/** GET /api/staff/attendance?date=YYYY-MM-DD — everyone on one day (default today) */
const getDay = guarded('read day', async (req, res, { owner }) => {
  const date = req.query.date ? String(req.query.date) : '';
  if (date && !a.isDate(date)) return bad(res, 'Date must be YYYY-MM-DD.');
  res.json({ success: true, data: await a.businessDay(owner, date) });
});

/** GET /api/staff/attendance/:id?month=YYYY-MM — one person's month (default this month) */
const getPerson = guarded('read person', async (req, res, { owner }) => {
  const staff = await Staff.findOne({ id: req.params.id, userEmail: owner }).lean();
  if (!staff) return bad(res, 'Staff not found', 404);
  const month = req.query.month ? String(req.query.month) : '';
  if (month && !a.isDate(`${month}-01`)) return bad(res, 'Month must be YYYY-MM.');
  res.json({ success: true, data: await a.personMonth(owner, staff, month) });
});

/**
 * Turns the typed times of a day into moments: { sessions } or { error }.
 * A time earlier than the one before it means after midnight.
 */
const readSessions = (list, date, timeZone) => {
  const sessions = [];
  let day = date;
  let last = '';
  const moment = (time) => {
    if (time < last) day = a.addDays(day, 1);
    last = time;
    return a.toUtc(day, time, timeZone);
  };
  for (const [i, s] of list.entries()) {
    const from = String(s?.in || '');
    const to = String(s?.out || '');
    if (!a.isTime(from)) return { error: 'Enter the clock in time.' };
    if (!to && i < list.length - 1) return { error: 'Enter the clock out time.' };
    if (to && !a.isTime(to)) return { error: 'The clock out time is not valid.' };
    if (to === from) return { error: 'Clock in and clock out cannot be the same time.' };
    const start = moment(from);
    const end = to ? moment(to) : null;
    if (end && end - start > a.MAX_SHIFT_MS) return { error: 'That is more than 16 hours. Please check the times.' };
    sessions.push({ in: start, out: end });
  }
  const end = sessions.at(-1).out || sessions.at(-1).in;
  if (day !== date && end - sessions[0].in > a.MAX_SHIFT_MS) {
    return { error: list.length > 1 ? 'Please put the times in order, the earliest first.' : 'That is more than 16 hours. Please check the times.' };
  }
  if (end.getTime() > Date.now()) return { error: 'That time has not come yet.' };
  return { sessions };
};

/** PUT /api/staff/attendance/:id/:date  { sessions: [{ in: 'HH:MM', out: 'HH:MM' | '' }] } — an empty list removes the day */
const editDay = guarded('edit day', async (req, res, { owner }) => {
  const { id: staffId, date } = req.params;
  const list = req.body?.sessions;
  if (!a.isDate(date)) return bad(res, 'Date must be YYYY-MM-DD.');
  if (!Array.isArray(list) || list.length > 50) return bad(res, 'Enter the clock in time.');
  const staff = await Staff.findOne({ id: staffId, userEmail: owner }).select('id workStart').lean();
  if (!staff) return bad(res, 'Staff not found', 404);
  if (!list.length) {
    await Attendance.deleteOne({ staffId, userEmail: owner, date });
    return res.json({ success: true, data: null });
  }
  const settings = a.settingsFor(await a.getSettings(owner), staff);
  const { error, sessions } = readSessions(list, date, settings.timeZone);
  if (error) return bad(res, error);
  const saved = await Attendance.findOneAndUpdate(
    { id: `${staffId}_${date}`, userEmail: owner },
    {
      $set: {
        clockIn: sessions[0].in, clockOut: sessions.at(-1).out, sessions,
        lateMinutes: a.lateMinutes(date, list[0].in, settings), edited: true, editedBy: String(req.user?.email || '').toLowerCase(),
      },
      $setOnInsert: { staffId, date },
    },
    { new: true, upsert: true }
  ).lean();
  res.json({ success: true, data: { date, status: saved.lateMinutes > 0 ? 'Late' : 'Present', ...a.dayRecord(saved, settings) } });
});

module.exports = { saveLogin, getAttendanceSettings, saveAttendanceSettings, getDay, getPerson, editDay, _internal: { usernameProblem, createLogin, shownLogin } };
