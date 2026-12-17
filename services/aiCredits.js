/**
 * AI credits. 1 credit = 1 message to the AI assistant.
 *
 * Every business gets plan credits each month (the month starts on the day the
 * plan started, e.g. paid on the 14th → resets on the 14th). Unused plan credits
 * don't carry over. Credit packs bought on the website are added on top, never
 * expire and are only used once the month's plan credits are gone.
 * Team members use their business owner's credits.
 *
 * Credits per plan are set by the admin (AI page → Credit settings) and saved in
 * system settings (id "ai-credits"). Until the admin saves them, these env values
 * (or the numbers after them) are used: AI_CREDITS_STARTER (100),
 * AI_CREDITS_GROWTH (300), AI_CREDITS_PROFESSIONAL (500), AI_CREDITS_TRIAL (30).
 */
const mongoose = require('mongoose');
const AiCredits = require('../models/AiCredits');
const AiCreditPurchase = require('../models/AiCreditPurchase');
const SubAdmin = require('../models/SubAdmin');
const SystemSetting = require('../models/SystemSetting');
const { subscriptionSummary } = require('./subscriptionSummary');

const envNumber = (name, fallback) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

/** Monthly credits per plan (changed in place when the admin saves new numbers) */
const PLAN_CREDITS = {
  STARTER: envNumber('AI_CREDITS_STARTER', 100),
  GROWTH: envNumber('AI_CREDITS_GROWTH', 300),
  PROFESSIONAL: envNumber('AI_CREDITS_PROFESSIONAL', 500),
};
/** Credits for the whole free trial */
const CONFIG = { trial: envNumber('AI_CREDITS_TRIAL', 30) };

// ── Admin-set numbers (saved in system settings) ─────────────────────────────

const SETTINGS_ID = 'ai-credits';
const MAX_CREDITS = 100000;
const SETTINGS_TTL_MS = 30 * 1000; // other server processes pick up a change within 30 s
let settingsLoadedAt = 0;

const applySettings = (saved) => {
  if (!saved || typeof saved !== 'object') return;
  for (const key of ['STARTER', 'GROWTH', 'PROFESSIONAL']) {
    const v = Number(saved[key]);
    if (Number.isInteger(v) && v >= 0) PLAN_CREDITS[key] = v;
  }
  const t = Number(saved.TRIAL);
  if (Number.isInteger(t) && t >= 0) CONFIG.trial = t;
};

/** Reads the admin's numbers from the database (at most every 30 s). */
const loadSettings = async (force = false) => {
  if (!force && Date.now() - settingsLoadedAt < SETTINGS_TTL_MS) return;
  settingsLoadedAt = Date.now();
  if (mongoose.connection.readyState !== 1) return; // no database (tests): keep the defaults
  try {
    const doc = await SystemSetting.findOne({ id: SETTINGS_ID }).lean();
    applySettings(doc?.aiCredits);
  } catch (error) {
    console.error('[ai-credits] could not load settings:', error.message);
  }
};

/** The numbers in use now: { STARTER, GROWTH, PROFESSIONAL, TRIAL } */
const currentSettings = () => ({ ...PLAN_CREDITS, TRIAL: CONFIG.trial });

/**
 * Admin saves new monthly credits per plan (whole numbers, 0 to 100,000).
 * Takes effect straight away: a business that already used more than its new
 * number simply has 0 plan credits left until next month.
 */
const saveSettings = async (values, adminEmail = '') => {
  const next = {};
  for (const key of ['STARTER', 'GROWTH', 'PROFESSIONAL', 'TRIAL']) {
    const v = Number(values?.[key]);
    if (!Number.isInteger(v) || v < 0 || v > MAX_CREDITS) {
      throw Object.assign(new Error(`${key} must be a whole number from 0 to ${MAX_CREDITS}`), { status: 400 });
    }
    next[key] = v;
  }
  await SystemSetting.updateOne(
    { id: SETTINGS_ID },
    { $set: { aiCredits: next, updatedBy: adminEmail, updatedAt: new Date().toISOString() }, $setOnInsert: { id: SETTINGS_ID } },
    { upsert: true }
  );
  applySettings(next);
  settingsLoadedAt = Date.now();
  return currentSettings();
};

/** Credit packs sold on the website (price in Naira) */
const PACKS = {
  P100: { id: 'P100', credits: 100, price: 1000 },
  P500: { id: 'P500', credits: 500, price: 4000 },
};

/** Payment references for credit packs: aicredits-{userKey}-{PACK}-{timestamp} */
const REF_PREFIX = 'aicredits-';
const isCreditReference = (ref) => String(ref || '').startsWith(REF_PREFIX);
const packFromReference = (ref) => {
  const parts = String(ref || '').split('-');
  return parts.length >= 4 ? PACKS[parts[parts.length - 2]] || null : null;
};

const lower = (v) => String(v || '').trim().toLowerCase();

/** The business an email belongs to (a team member's owner, or the email itself). */
const ownerOfEmail = async (email) => {
  const e = lower(email);
  if (!e) return '';
  const member = await SubAdmin.findOne({ email: e }).select('invitedBy').lean();
  return member?.invitedBy ? lower(member.invitedBy) : e;
};

// ── Plan credits and the monthly period ──────────────────────────────────────

/** Same date one month later (31 Jan → 28/29 Feb). */
const addMonth = (date) => {
  const d = new Date(date.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
};

/** The monthly period we are in now, counted from the plan's start date. */
const currentPeriod = (anchorIso, now = new Date()) => {
  let start = new Date(anchorIso || '');
  if (!Number.isFinite(start.getTime()) || start > now) {
    start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)); // fall back to the calendar month
  }
  let end = addMonth(start);
  // Step forward month by month (a yearly plan has 12 credit months)
  for (let i = 0; end <= now && i < 1200; i++) {
    start = end;
    end = addMonth(start);
  }
  return { start: start.toISOString(), end: end.toISOString() };
};

/** Plan prices, to name the plan of an old account from what it paid */
const PLAN_PRICES = [
  ['PROFESSIONAL', 15000, 150000],
  ['GROWTH', 10000, 100000],
  ['STARTER', 5000, 50000],
];

/**
 * STARTER / GROWTH / PROFESSIONAL for an active paid account, whatever way the plan
 * name was saved ("Growth", "GROWTH", "Pro", "Professional plan"...). An active plan
 * always gets credits: if the name means nothing, the amount paid decides, then Growth
 * (the default plan of every account).
 */
const paidPlanKey = (planName, user) => {
  const name = String(planName || '').toLowerCase();
  if (name.includes('prof') || name.includes('pro') || name.includes('premium') || name.includes('enterprise')) return 'PROFESSIONAL';
  if (name.includes('grow')) return 'GROWTH';
  if (name.includes('start') || name.includes('basic')) return 'STARTER';
  const paid = Number(user?.payment_amount) || 0;
  const byYear = PLAN_PRICES.find(([, , yearly]) => paid >= yearly);
  const byMonth = PLAN_PRICES.find(([, monthly]) => paid >= monthly);
  return (byYear || byMonth || ['GROWTH'])[0];
};

/**
 * How many credits the business's plan gives each month.
 * @returns {{ plan: string, status: string, monthly: number, anchor: string|null }}
 */
const planAllowance = (user, setting) => {
  if (setting && setting.subscriptionsEnabled === false) {
    return { plan: 'PROFESSIONAL', status: 'active', monthly: PLAN_CREDITS.PROFESSIONAL, anchor: null };
  }
  if (!user) return { plan: '', status: 'expired', monthly: 0, anchor: null };
  const s = subscriptionSummary(user);
  const plan = String(s.plan || '').toUpperCase();
  if (s.status === 'active') {
    const key = paidPlanKey(s.plan, user);
    return { plan: key, status: s.status, monthly: PLAN_CREDITS[key], anchor: s.startDate };
  }
  if (s.status === 'trial') return { plan: 'TRIAL', status: s.status, monthly: CONFIG.trial, anchor: s.startDate };
  return { plan, status: s.status, monthly: 0, anchor: s.startDate || null }; // ended: only bought credits work
};

/** Makes sure the business has a credits row for the current period. */
const ensureRow = async (ownerEmail, periodStart) => {
  try {
    await AiCredits.updateOne(
      { ownerEmail },
      { $setOnInsert: { periodStart, used: 0, bought: 0, totalBought: 0, updatedAt: new Date().toISOString() } },
      { upsert: true }
    );
  } catch (error) {
    if (error.code !== 11000) throw error; // two requests made it at once: fine
  }
  // New month → plan credits start again
  await AiCredits.updateOne({ ownerEmail, periodStart: { $ne: periodStart } }, { $set: { periodStart, used: 0 } });
};

/** What the business has now. `limit/used/remaining` keep the shape the apps already read. */
const balance = async (ownerEmail, user, setting) => {
  await loadSettings();
  const allowance = planAllowance(user, setting);
  const period = currentPeriod(allowance.anchor);
  await ensureRow(ownerEmail, period.start);
  const row = await AiCredits.findOne({ ownerEmail }).lean();
  const planUsed = Math.min(row?.used || 0, allowance.monthly);
  const planLeft = Math.max(allowance.monthly - planUsed, 0);
  const bought = Math.max(row?.bought || 0, 0);
  return {
    plan: allowance.plan,
    status: allowance.status,
    planCredits: allowance.monthly,
    planUsed,
    planLeft,
    bought,
    remaining: planLeft + bought,
    used: planUsed,
    limit: planLeft + bought + planUsed,
    periodStart: period.start,
    resetsAt: period.end,
  };
};

/**
 * Same numbers as balance(), from a credits row already loaded, without writing
 * anything (for the admin page, which looks at many businesses at once).
 */
const peekBalance = (row, user, setting) => {
  const allowance = planAllowance(user, setting);
  const period = currentPeriod(allowance.anchor);
  const samePeriod = row && row.periodStart === period.start;
  const planUsed = Math.min(samePeriod ? row.used || 0 : 0, allowance.monthly);
  const planLeft = Math.max(allowance.monthly - planUsed, 0);
  const bought = Math.max(row?.bought || 0, 0);
  return { plan: allowance.plan, status: allowance.status, planCredits: allowance.monthly, planUsed, planLeft, bought, remaining: planLeft + bought, resetsAt: period.end };
};

/**
 * Takes 1 credit (plan credits first, then bought ones). Atomic, so parallel
 * messages can't spend more than there is.
 * @returns {Promise<{ from: 'plan'|'bought', periodStart: string }|null>} null = no credits left
 */
const spendOne = async (ownerEmail, user, setting) => {
  await loadSettings();
  const allowance = planAllowance(user, setting);
  const period = currentPeriod(allowance.anchor);
  await ensureRow(ownerEmail, period.start);
  const now = new Date().toISOString();
  if (allowance.monthly > 0) {
    const r = await AiCredits.updateOne(
      { ownerEmail, periodStart: period.start, used: { $lt: allowance.monthly } },
      { $inc: { used: 1 }, $set: { updatedAt: now } }
    );
    if (r.modifiedCount) return { from: 'plan', periodStart: period.start };
  }
  const r = await AiCredits.updateOne({ ownerEmail, bought: { $gt: 0 } }, { $inc: { bought: -1 }, $set: { updatedAt: now } });
  if (r.modifiedCount) return { from: 'bought', periodStart: period.start };
  return null;
};

/** Gives back a credit when the AI could not answer. */
const refundOne = async (ownerEmail, spent) => {
  if (!spent) return;
  if (spent.from === 'plan') {
    await AiCredits.updateOne({ ownerEmail, periodStart: spent.periodStart, used: { $gt: 0 } }, { $inc: { used: -1 } });
  } else {
    await AiCredits.updateOne({ ownerEmail }, { $inc: { bought: 1 } });
  }
};

// ── Buying credit packs ──────────────────────────────────────────────────────

/**
 * Adds a paid pack. `tx` is a payment the server itself confirmed with the gateway,
 * in the shared shape { id, status, currency, amount, tx_ref, meta, customer, created_at }.
 * Safe to call twice for the same payment (the browser and the webhook both do).
 * @param {object} opts
 * @param {'flutterwave'|'paystack'} opts.gateway
 * @param {string} [opts.expectedOwner] the signed-in business; the payment must belong to it
 */
const applyPurchase = async (tx, { gateway, expectedOwner } = {}) => {
  if (!tx || String(tx.status || '').toLowerCase() !== 'successful') throw new Error('Payment was not successful');
  if (String(tx.currency || 'NGN').toUpperCase() !== 'NGN') throw new Error(`Unexpected currency: ${tx.currency}`);
  const reference = String(tx.tx_ref || '');
  if (!isCreditReference(reference)) throw new Error('Not an AI credits payment');
  const pack = packFromReference(reference);
  if (!pack) throw new Error('Unknown credit pack');
  const amount = Number(tx.amount) || 0;
  if (amount < pack.price) throw new Error(`Amount paid (₦${amount}) is below the pack price (₦${pack.price})`);

  const payerEmail = lower(tx.meta?.email || tx.customer?.email);
  const ownerEmail = await ownerOfEmail(payerEmail);
  if (!ownerEmail) throw new Error('No account on this payment');
  if (expectedOwner && ownerEmail !== lower(expectedOwner)) throw new Error('This payment belongs to another account');

  const existing = await AiCreditPurchase.findOne({ reference }).lean();
  if (existing) return { alreadyProcessed: true, credits: existing.credits, ownerEmail: existing.ownerEmail };

  try {
    await AiCreditPurchase.create({
      reference,
      providerId: String(tx.id || ''),
      gateway,
      ownerEmail,
      payerEmail,
      pack: pack.id,
      credits: pack.credits,
      amount,
      currency: 'NGN',
      paidAt: tx.created_at || new Date().toISOString(),
    });
  } catch (error) {
    if (error.code === 11000) return { alreadyProcessed: true, credits: pack.credits, ownerEmail }; // the other call won
    throw error;
  }
  await AiCredits.updateOne(
    { ownerEmail },
    {
      $inc: { bought: pack.credits, totalBought: pack.credits },
      $set: { updatedAt: new Date().toISOString() },
      $setOnInsert: { periodStart: '', used: 0 },
    },
    { upsert: true }
  );
  console.log(`[ai-credits] +${pack.credits} credits for ${ownerEmail} (${gateway} ${reference}, ₦${amount})`);
  return { alreadyProcessed: false, credits: pack.credits, ownerEmail };
};

module.exports = {
  paidPlanKey,
  peekBalance,
  loadSettings,
  saveSettings,
  currentSettings,
  PLAN_CREDITS,
  PACKS,
  REF_PREFIX,
  isCreditReference,
  packFromReference,
  ownerOfEmail,
  currentPeriod,
  planAllowance,
  balance,
  spendOne,
  refundOne,
  applyPurchase,
};

/** Trial credits right now (a getter, because the admin can change it) */
Object.defineProperty(module.exports, 'TRIAL_CREDITS', { enumerable: true, get: () => CONFIG.trial });
