/**
 * services/emailLimits.js
 *
 * How the old Brevo account's 300 free emails a day are shared:
 *   admin — admin email campaigns   (default 150, or ADMIN_EMAIL_DAILY_LIMIT)
 *   auto  — automated emails        (default 150, or AUTOMATION_EMAIL_DAILY_LIMIT)
 * The admin can change the split on the admin Email page. It is saved in SystemSetting
 * (id "email-limits") and every server picks a change up within 30 seconds.
 * The two together can't go over the account's daily total (BREVO_DAILY_LIMIT, default 300).
 */
const mongoose = require('mongoose');
const SystemSetting = require('../models/SystemSetting');

const SETTINGS_ID = 'email-limits';
const SETTINGS_TTL_MS = 30 * 1000;
const KEYS = ['admin', 'auto'];
const ENV = { admin: 'ADMIN_EMAIL_DAILY_LIMIT', auto: 'AUTOMATION_EMAIL_DAILY_LIMIT' };

const envNumber = (name, fallback) => {
  const n = parseInt(process.env[name], 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

/** The account's whole day: the split must fit inside it. */
const accountTotal = () => envNumber('BREVO_DAILY_LIMIT', 300);
const defaults = () => ({ admin: envNumber(ENV.admin, 150), auto: envNumber(ENV.auto, 150) });

let saved = null; // { admin, auto } from the admin, or null = use the defaults
let savedBy = '';
let savedAt = '';
let loadedAt = 0;

const loadLimits = async (force = false) => {
  if (!force && Date.now() - loadedAt < SETTINGS_TTL_MS) return;
  loadedAt = Date.now();
  if (mongoose.connection.readyState !== 1) return; // no database (tests): keep what we have
  try {
    const doc = await SystemSetting.findOne({ id: SETTINGS_ID }).lean();
    const v = doc?.emailLimits;
    saved = v && KEYS.every((k) => Number.isInteger(v[k]) && v[k] >= 0) ? { admin: v.admin, auto: v.auto } : null;
    savedBy = saved ? doc.updatedBy || '' : '';
    savedAt = saved ? doc.updatedAt || '' : '';
  } catch (error) {
    console.error('[email-limits] could not load:', error.message);
  }
};

/** Today's number for "admin" or "auto" (call loadLimits first to be current). */
const limitFor = (key) => (saved || defaults())[key];

const currentLimits = () => ({
  ...(saved || defaults()),
  total: accountTotal(),
  custom: Boolean(saved),
  updatedBy: savedBy,
  updatedAt: savedAt,
});

/** Checks and saves a new split. Throws an Error with .status 400 when the numbers are wrong. */
const saveLimits = async (values = {}, adminEmail = '') => {
  const total = accountTotal();
  const next = {};
  for (const key of KEYS) {
    const raw = values[key];
    const n = raw === '' || raw === null || typeof raw === 'boolean' ? NaN : Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > total) {
      const error = new Error(`Each number must be a whole number from 0 to ${total}.`);
      error.status = 400;
      throw error;
    }
    next[key] = n;
  }
  if (next.admin + next.auto > total) {
    const error = new Error(`The two together can't be more than ${total} a day (the Brevo account's free limit).`);
    error.status = 400;
    throw error;
  }
  const at = new Date().toISOString();
  await SystemSetting.updateOne(
    { id: SETTINGS_ID },
    { $set: { emailLimits: next, updatedBy: adminEmail, updatedAt: at }, $setOnInsert: { id: SETTINGS_ID } },
    { upsert: true }
  );
  saved = next;
  savedBy = adminEmail;
  savedAt = at;
  loadedAt = Date.now();
  return currentLimits();
};

module.exports = { loadLimits, limitFor, currentLimits, saveLimits, accountTotal };
