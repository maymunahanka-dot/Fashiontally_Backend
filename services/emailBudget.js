/**
 * services/emailBudget.js
 *
 * Daily email allowances, so one kind of email can never use up a Brevo account's free
 * 300 a day. Counted per Lagos day in one table (EmailQuota), so every server shares one count.
 *
 * Old Brevo account (BREVO_API_KEY), 300 a day:
 *   admin campaigns   150 a day (ADMIN_EMAIL_DAILY_LIMIT, counted in adminEmailQueue)
 *   auto  — automated emails                    150 a day (AUTOMATION_EMAIL_DAILY_LIMIT)
 *   The admin can change the admin/auto split on the admin Email page (services/emailLimits).
 * New Brevo account (NEW_BREVO_API_KEY), 300 a day:
 *   otp   — verification codes                  150 a day (OTP_EMAIL_DAILY_LIMIT)
 *   reset — password reset links                 50 a day (RESET_EMAIL_DAILY_LIMIT)
 *   other — welcome, receipts, plan reminders   100 a day (OTHER_EMAIL_DAILY_LIMIT)
 *           and the other account emails
 *
 * Emails a person must get about their own account (payment receipts, password changed,
 * team invites...) are counted in "other" but still sent when it is full.
 */
const EmailQuota = require('../models/EmailQuota');
const emailLimits = require('./emailLimits');

const TIMEZONE = 'Africa/Lagos';
const DEFAULTS = { otp: 150, reset: 50, other: 100, auto: 150 };
const ENV = {
  otp: 'OTP_EMAIL_DAILY_LIMIT',
  reset: 'RESET_EMAIL_DAILY_LIMIT',
  other: 'OTHER_EMAIL_DAILY_LIMIT',
  auto: 'AUTOMATION_EMAIL_DAILY_LIMIT',
};

const lagosDay = (date = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);

const limitOf = (bucket) => {
  if (bucket === 'auto') return emailLimits.limitFor('auto'); // set by the admin
  const n = parseInt(process.env[ENV[bucket]], 10);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULTS[bucket];
};

const rowDay = (bucket) => `${bucket}:${lagosDay()}`;

/** Takes one email from today's allowance. false = used up (nothing taken). `always` takes it anyway. */
const claimEmail = async (bucket, { always = false } = {}) => {
  if (bucket === 'auto') await emailLimits.loadLimits();
  const day = rowDay(bucket);
  try {
    await EmailQuota.updateOne({ day }, { $setOnInsert: { sent: 0 } }, { upsert: true });
  } catch (error) {
    if (error.code !== 11000) throw error; // another server created today's row first
  }
  const filter = always ? { day } : { day, sent: { $lt: limitOf(bucket) } };
  const row = await EmailQuota.findOneAndUpdate(filter, { $inc: { sent: 1 } }, { new: true });
  if (!row) console.warn(`[emailBudget] today's ${bucket} allowance (${limitOf(bucket)}) is used up`);
  return Boolean(row);
};

/** Gives one back (the email was not sent after all). */
const refundEmail = (bucket) => EmailQuota.updateOne({ day: rowDay(bucket), sent: { $gt: 0 } }, { $inc: { sent: -1 } });

/** { limit, sentToday, leftToday } for a bucket */
const budgetStatus = async (bucket) => {
  if (bucket === 'auto') await emailLimits.loadLimits();
  const row = await EmailQuota.findOne({ day: rowDay(bucket) }).lean();
  const limit = limitOf(bucket);
  const sentToday = row?.sent || 0;
  return { limit, sentToday, leftToday: Math.max(0, limit - sentToday), day: lagosDay() };
};

module.exports = { claimEmail, refundEmail, budgetStatus, limitOf };
