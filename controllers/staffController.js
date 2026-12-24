/**
 * Staff (HR): the people who work for a business.
 *
 * Who can use it:
 *   - the owner: everything
 *   - a team member: only with the "staff" permission, and never pay or bank details
 *     (they are removed from what is sent back, and ignored in what is saved)
 * These checks run here on the server, not only in the apps.
 */
const crypto = require('crypto');
const Staff = require('../models/Staff');
const SubAdmin = require('../models/SubAdmin');
const StaffLogin = require('../models/StaffLogin');
const Attendance = require('../models/Attendance');
const Design = require('../models/Design'); // orders live here
const { getSettings, isTime, localParts, cleanUsername } = require('../services/attendance.service');
const { usernameProblem, createLogin, shownLogin } = require('./attendanceController')._internal;

const STATUSES = ['Active', 'On leave', 'Left'];
const PAY_TYPES = ['monthly', 'weekly', 'per_piece'];
const OWNER_ONLY = ['payType', 'payAmount', 'bankName', 'accountNumber', 'accountName'];
const MAX_STAFF = 500;

const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

/** Who is asking: { owner, isOwner } or sends 403 and returns null. */
async function access(req, res) {
  const owner = String(req.effectiveEmail || '').toLowerCase();
  const me = String(req.user?.email || '').toLowerCase();
  if (!owner) {
    res.status(401).json({ success: false, error: 'Not signed in' });
    return null;
  }
  if (me === owner) return { owner, isOwner: true };
  const member = await SubAdmin.findOne({ email: me }).select('permissions').lean();
  if (member?.permissions?.staff !== true) {
    res.status(403).json({ success: false, code: 'NO_PERMISSION', error: "You don't have permission to see staff. Ask the account owner." });
    return null;
  }
  return { owner, isOwner: false };
}

/** What the person may see of a staff record. */
const shown = (s, isOwner) => {
  const out = { ...s };
  delete out._id;
  delete out.__v;
  delete out.leaves;
  delete out.leftOn;
  if (!isOwner) OWNER_ONLY.forEach((k) => delete out[k]);
  return out;
};

/** Checks and cleans what the app sent. Returns { data } or { error }. */
function clean(body, isOwner, { creating }) {
  const b = body || {};
  const data = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
  if (creating || has('name')) {
    data.name = str(b.name, 120);
    if (!data.name) return { error: 'Name is required' };
  }
  for (const [k, max] of [['phone', 25], ['email', 120], ['photoUrl', 500], ['address', 300], ['jobTitle', 80],
    ['nextOfKinName', 120], ['nextOfKinPhone', 25], ['teamMemberEmail', 120], ['notes', 1000]]) {
    if (has(k)) data[k] = str(b[k], max);
  }
  if (data.email) data.email = data.email.toLowerCase();
  if (data.teamMemberEmail) data.teamMemberEmail = data.teamMemberEmail.toLowerCase();
  if (data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) return { error: 'Email is not valid' };
  if (data.photoUrl && !/^https:\/\//.test(data.photoUrl)) return { error: 'Photo must be an https link' };
  if (has('startDate')) {
    const d = str(b.startDate, 10);
    if (d && !isDate(d)) return { error: 'Start date must be YYYY-MM-DD' };
    data.startDate = d;
  }
  for (const k of ['workStart', 'workEnd']) {
    if (!has(k)) continue;
    data[k] = str(b[k], 5);
    if (data[k] && !isTime(data[k])) return { error: 'Clock in and clock out times must be like 09:00' };
  }
  if (has('status')) {
    if (!STATUSES.includes(b.status)) return { error: `Status must be one of: ${STATUSES.join(', ')}` };
    data.status = b.status;
  }
  // Pay and bank: only the owner can set them (a team member's values are ignored)
  if (isOwner) {
    if (has('payType')) {
      if (!PAY_TYPES.includes(b.payType)) return { error: 'Pay type must be monthly, weekly or per_piece' };
      data.payType = b.payType;
    }
    if (has('payAmount')) {
      const n = Number(String(b.payAmount ?? '').replace(/[₦,\s]/g, '') || 0);
      if (!Number.isFinite(n) || n < 0) return { error: 'Pay amount must be 0 or more' };
      data.payAmount = n;
    }
    for (const [k, max] of [['bankName', 80], ['accountName', 120]]) if (has(k)) data[k] = str(b[k], max);
    if (has('accountNumber')) {
      data.accountNumber = str(b.accountNumber, 20).replace(/\s/g, '');
      if (data.accountNumber && !/^\d{6,20}$/.test(data.accountNumber)) return { error: 'Account number must be digits only' };
    }
  }
  return { data };
}

/** Leave and leaving dates that go with a new status */
const statusDates = async (owner, old, status) => {
  if (!status || (old?.status || 'Active') === status) return {};
  const today = localParts(Date.now(), (await getSettings(owner)).timeZone).date;
  const leaves = (old?.leaves || []).map((l) => (l.to ? l : { from: l.from, to: today }));
  if (old?.leftOn) leaves.push({ from: old.leftOn, to: today }); // came back: the time away is not absence
  if (status === 'On leave') leaves.push({ from: today, to: '' });
  return { leaves, leftOn: status === 'Left' ? today : '' };
};

const getStaff = async (req, res) => {
  try {
    const who = await access(req, res);
    if (!who) return;
    const [rows, logins] = await Promise.all([
      Staff.find({ userEmail: who.owner }).sort({ name: 1 }).limit(MAX_STAFF).lean(),
      StaffLogin.find({ userEmail: who.owner }).select('staffId username enabled').lean(),
    ]);
    const loginOf = new Map(logins.map((l) => [l.staffId, shownLogin(l)]));
    res.json({ success: true, data: rows.map((s) => ({ ...shown(s, who.isOwner), login: loginOf.get(s.id) || null })), canSeePay: who.isOwner });
  } catch (error) {
    console.error('[staff] list failed:', error.message);
    res.status(500).json({ success: false, error: 'Could not load staff' });
  }
};

const createStaff = async (req, res) => {
  try {
    const who = await access(req, res);
    if (!who) return;
    const { data, error } = clean(req.body, who.isOwner, { creating: true });
    if (error) return res.status(400).json({ success: false, error });
    if ((await Staff.countDocuments({ userEmail: who.owner })) >= MAX_STAFF) {
      return res.status(400).json({ success: false, error: `You can save up to ${MAX_STAFF} staff.` });
    }
    // Optional login for clocking in and out: the code is made here and sent back once
    const username = cleanUsername(req.body?.username);
    if (username) {
      const problem = await usernameProblem(username);
      if (problem) return res.status(400).json({ success: false, field: 'username', error: problem });
    }
    const now = new Date().toISOString();
    const staff = await new Staff({
      ...data,
      ...(await statusDates(who.owner, null, data.status)),
      id: `staff_${Date.now()}${crypto.randomBytes(3).toString('hex')}`,
      userEmail: who.owner,
      createdAt: now,
      updatedAt: now,
    }).save();
    let login = null;
    if (username) {
      try {
        login = await createLogin({ owner: who.owner, staffId: staff.id, username, timeZone: req.body?.timeZone });
      } catch (error) {
        // The person is saved; the login can be made again from their page
        console.error('[staff] login failed:', error.message);
      }
    }
    res.status(201).json({
      success: true, message: 'Staff added',
      data: { ...shown(staff.toObject(), who.isOwner), login: shownLogin(login) },
      ...(login ? { login } : {}),
      ...(username && !login ? { loginError: 'Staff added, but the login could not be made. Try again from their page.' } : {}),
    });
  } catch (error) {
    console.error('[staff] create failed:', error.message);
    res.status(500).json({ success: false, error: 'Could not add staff' });
  }
};

const editStaff = async (req, res) => {
  try {
    const who = await access(req, res);
    if (!who) return;
    const { data, error } = clean(req.body, who.isOwner, { creating: false });
    if (error) return res.status(400).json({ success: false, error });
    if (data.status) {
      const old = await Staff.findOne({ id: req.params.id, userEmail: who.owner }).select('status leaves leftOn').lean();
      Object.assign(data, await statusDates(who.owner, old, data.status));
    }
    const updated = await Staff.findOneAndUpdate(
      { id: req.params.id, userEmail: who.owner },
      { $set: { ...data, updatedAt: new Date().toISOString() } },
      { new: true }
    ).lean();
    if (!updated) return res.status(404).json({ success: false, error: 'Staff not found' });
    if (data.name) await Design.updateMany({ assignedStaffId: updated.id }, { $set: { assignedStaffName: updated.name } });
    const login = await StaffLogin.findOne({ staffId: updated.id }).select('username enabled').lean();
    res.json({ success: true, message: 'Staff updated', data: { ...shown(updated, who.isOwner), login: shownLogin(login) } });
  } catch (error) {
    console.error('[staff] edit failed:', error.message);
    res.status(500).json({ success: false, error: 'Could not update staff' });
  }
};

const deleteStaff = async (req, res) => {
  try {
    const who = await access(req, res);
    if (!who) return;
    const deleted = await Staff.findOneAndDelete({ id: req.params.id, userEmail: who.owner }).lean();
    if (!deleted) return res.status(404).json({ success: false, error: 'Staff not found' });
    await Promise.all([
      StaffLogin.deleteOne({ staffId: deleted.id }),
      Attendance.deleteMany({ staffId: deleted.id }),
      Design.updateMany({ assignedStaffId: deleted.id }, { $set: { assignedStaffId: '', assignedStaffName: '' } }),
    ]);
    res.json({ success: true, message: 'Staff removed' });
  } catch (error) {
    console.error('[staff] delete failed:', error.message);
    res.status(500).json({ success: false, error: 'Could not remove staff' });
  }
};

module.exports = { getStaff, createStaff, editStaff, deleteStaff, _internal: { clean, shown, access } };
