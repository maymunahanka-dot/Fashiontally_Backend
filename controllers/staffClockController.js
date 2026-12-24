/**
 * The staff side: sign in with a username and code, clock in, clock out, see own days
 * and the orders given to them.
 *
 * These tokens are signed with a different key from app logins, so verifyToken refuses
 * them: a staff member can never reach clients, other orders, money or other staff.
 */
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const Staff = require('../models/Staff');
const StaffLogin = require('../models/StaffLogin');
const Attendance = require('../models/Attendance');
const BrandSetting = require('../models/BrandSetting');
const Design = require('../models/Design'); // orders live here
const { isDisabled } = require('../services/disabledAccounts');
const a = require('../services/attendance.service');

const PURPOSE = 'staff-clock';
const TOKEN_TTL = '12h';
const MAX_WRONG = 5;
const LOCK_MINUTES = 15;
const WRONG = 'The username or code is wrong.';
const OFF = 'This login is turned off. Ask your manager.';
// Checked when the username is unknown, so both cases take the same time
const DUMMY_HASH = bcrypt.hashSync('not-a-real-code', 10);

const secret = () => {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not set');
  return `${process.env.JWT_SECRET}:${PURPOSE}`;
};
const bad = (res, status, error, code) => res.status(status).json({ success: false, error, ...(code ? { code } : {}) });

/** The staff record when this login may be used, or null */
const usable = async (login) => {
  if (!login?.enabled) return null;
  const staff = await Staff.findOne({ id: login.staffId, userEmail: login.userEmail }).lean();
  if (!staff || staff.status === 'Left') return null;
  return (await isDisabled(login.userEmail, login.userEmail)) ? null : staff;
};

/** The day being worked: today's (also after clocking out), or last night's if still open. */
const currentRecord = async (staffId, today) => {
  const record = await Attendance.findOne({ staffId, date: today }).lean();
  if (record) return record;
  const open = await Attendance.findOne({ staffId, date: a.addDays(today, -1), clockOut: null }).lean();
  return open && Date.now() - new Date(a.sessionsOf(open).at(-1).in).getTime() < a.MAX_SHIFT_MS ? open : null;
};

/** Everything the clock page shows */
const pageFor = async (staff, login) => {
  const settings = a.settingsFor(await a.getSettings(login.userEmail), staff);
  const now = a.localParts(Date.now(), settings.timeZone);
  const lastMonth = a.addDays(`${now.date.slice(0, 7)}-01`, -1).slice(0, 7);
  const [brand, record, records] = await Promise.all([
    BrandSetting.findOne({ userEmail: login.userEmail }).select('businessName').lean(),
    currentRecord(staff.id, now.date),
    Attendance.find({ staffId: staff.id, date: { $gte: `${lastMonth}-01` } }).lean(),
  ]);
  const month = (m) => a.monthFor({ staff, login, records: records.filter((r) => r.date.startsWith(m)), month: m, settings, now });
  const thisMonth = month(now.date.slice(0, 7));
  return {
    username: login.username, name: staff.name, jobTitle: staff.jobTitle, photoUrl: staff.photoUrl,
    businessName: brand?.businessName || '',
    startTime: settings.startTime, endTime: staff.workEnd || '', today: now.date, timeZone: settings.timeZone,
    state: record && !record.clockOut ? 'in' : 'out',
    current: record ? { date: record.date, ...a.dayRecord(record, settings) } : null,
    totals: thisMonth.totals,
    days: [...thisMonth.days, ...month(lastMonth).days].slice(0, 31),
  };
};

const login = async (req, res) => {
  try {
    const username = a.cleanUsername(req.body?.username);
    const code = a.cleanCode(req.body?.code);
    if (!username || !code) return bad(res, 400, 'Enter your username and code.');
    const found = await StaffLogin.findOne({ username });
    if (found?.lockedUntil && found.lockedUntil.getTime() > Date.now()) {
      return bad(res, 429, 'Too many wrong tries. Please wait 15 minutes.', 'LOCKED');
    }
    const right = await bcrypt.compare(code, found?.codeHash || DUMMY_HASH);
    if (!found || !right) {
      if (found) {
        const after = await StaffLogin.findOneAndUpdate({ staffId: found.staffId }, { $inc: { failed: 1 } }, { new: true }).lean();
        if (after?.failed >= MAX_WRONG) {
          await StaffLogin.updateOne({ staffId: found.staffId }, { $set: { failed: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60000) } });
        }
      }
      return bad(res, 401, WRONG);
    }
    const staff = await usable(found);
    if (!staff) return bad(res, 403, OFF, 'LOGIN_OFF');
    await StaffLogin.updateOne({ staffId: found.staffId }, { $set: { failed: 0, lockedUntil: null, lastLoginAt: new Date().toISOString() } });
    const token = jwt.sign({ staffId: found.staffId, v: found.version, purpose: PURPOSE }, secret(), { expiresIn: TOKEN_TTL });
    res.json({ success: true, token, data: await pageFor(staff, found) });
  } catch (error) {
    console.error('[staff-clock] login failed:', error.message);
    bad(res, 500, 'Could not sign in. Please try again.');
  }
};

/** Middleware: only a valid staff token; the login is checked again on every request. */
const verifyStaff = async (req, res, next) => {
  let payload;
  try {
    payload = jwt.verify(String(req.headers.authorization || '').split('Bearer ')[1], secret());
  } catch {
    return bad(res, 401, 'Please sign in again.', 'SIGN_IN');
  }
  try {
    if (payload.purpose !== PURPOSE) return bad(res, 401, 'Please sign in again.', 'SIGN_IN');
    const found = await StaffLogin.findOne({ staffId: payload.staffId }).lean();
    if (!found || found.version !== payload.v) return bad(res, 401, 'Please sign in again.', 'SIGN_IN');
    const staff = await usable(found);
    if (!staff) return bad(res, 401, OFF, 'SIGN_IN');
    req.staff = staff;
    req.staffLogin = found;
    next();
  } catch (error) {
    console.error('[staff-clock] check failed:', error.message);
    bad(res, 500, 'Something went wrong. Please try again.');
  }
};

const handler = (what, fn) => async (req, res) => {
  try {
    const refused = await fn(req);
    if (refused) return bad(res, 409, refused);
    res.json({ success: true, data: await pageFor(req.staff, req.staffLogin) });
  } catch (error) {
    console.error(`[staff-clock] ${what} failed:`, error.message);
    bad(res, 500, 'Something went wrong. Please try again.');
  }
};

const me = handler('page', async () => '');

/** People can clock in and out as often as they need in a day. Only the first clock in can be late. */
const clockIn = handler('clock in', async ({ staff, staffLogin }) => {
  const settings = a.settingsFor(await a.getSettings(staffLogin.userEmail), staff);
  const at = new Date(); // the server's time, not the phone's
  const now = a.localParts(at, settings.timeZone);
  const record = await currentRecord(staff.id, now.date);
  if (record) {
    // The clockOut check stops two quick taps from adding two
    const again = record.clockOut && await Attendance.findOneAndUpdate(
      { id: record.id, clockOut: { $ne: null } },
      { $set: { clockOut: null, sessions: [...a.sessionsOf(record), { in: at, out: null }] } }
    ).lean();
    return again ? '' : 'You are already clocked in.';
  }
  try {
    await Attendance.create({
      id: `${staff.id}_${now.date}`, userEmail: staffLogin.userEmail, staffId: staff.id, date: now.date,
      clockIn: at, sessions: [{ in: at, out: null }], lateMinutes: a.lateMinutes(now.date, now.time, settings),
    });
  } catch (error) {
    if (error.code === 11000) return 'You are already clocked in.'; // tapped twice
    throw error;
  }
  return '';
});

const clockOut = handler('clock out', async ({ staff, staffLogin }) => {
  const settings = await a.getSettings(staffLogin.userEmail);
  const record = await currentRecord(staff.id, a.localParts(Date.now(), settings.timeZone).date);
  if (!record) return 'You have not clocked in yet.';
  if (record.clockOut) return 'You have already clocked out.';
  const at = new Date();
  const sessions = a.sessionsOf(record);
  await Attendance.updateOne(
    { id: record.id, clockOut: null },
    { $set: { clockOut: at, sessions: [...sessions.slice(0, -1), { in: sessions.at(-1).in, out: at }] } }
  );
  return '';
});

/** Older web orders used other words */
const orderStatus = (s) => {
  const v = String(s || '').toLowerCase();
  return { active: 'in-progress', archived: 'completed' }[v] || v || 'pending';
};

/** Only what is needed to make the item: no prices, and no phone or email of the client */
const orderForStaff = (o) => ({
  id: o.id,
  title: o.name || o.garmentDescription || o.garmentType || '',
  clientName: o.clientName || '',
  garmentType: o.garmentType || o.category || '',
  fabric: o.fabric || o.materials?.[0] || '',
  color: o.color || '',
  quantity: o.quantity || 1,
  measurements: o.measurements || {},
  instructions: o.specialInstructions || o.notes || o.description || '',
  images: [...new Set([o.imageUrl, ...(o.images || [])].filter(Boolean))],
  dueDate: o.dueDate || '',
  status: orderStatus(o.status),
  createdAt: o.createdAt || '',
});

/** Orders given to the person signed in */
const orders = async (req, res) => {
  try {
    const list = await Design.find({ assignedStaffId: req.staff.id, type: 'order' }).sort({ createdAt: -1 }).limit(300).lean();
    const own = list.filter((o) => String(o.userEmail).toLowerCase() === req.staffLogin.userEmail);
    res.json({ success: true, data: own.map(orderForStaff) });
  } catch (error) {
    console.error('[staff-clock] orders failed:', error.message);
    bad(res, 500, 'Something went wrong. Please try again.');
  }
};

module.exports = { login, verifyStaff, me, clockIn, clockOut, orders };
