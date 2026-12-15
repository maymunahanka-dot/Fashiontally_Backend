/**
 * Admin → Meta Ads. Read-only numbers about web sign-ups that came from Meta ads,
 * plus a breakdown of every new account (website / app / unknown) that adds up to All Users.
 *
 * "From an ad" = signed up on the website (signupSource 'web') with a Meta click id saved
 * (metaFbc, set from the ad click). Accounts from before tracking started, and app sign-ups,
 * have no ad data, so they are not counted here.
 *
 * Nothing here writes to the database or sends anything to Meta.
 */
const User = require('../models/User');
const Payment = require('../models/Payment');
const meta = require('../services/metaCapi');

const USER_FIELDS =
  'uid id name email state country createdAt signupSource metaFbc metaSent subscriptionType isTrialActive planType billingCycle subscriptionEndDate trialStartDate';

const PLAN_KEYS = ['STARTER', 'GROWTH', 'PROFESSIONAL'];

/** Date range from ?from=&to= (ISO dates). Default: last 30 days. */
function readRange(q) {
  const now = new Date();
  const to = q.to ? new Date(q.to) : now;
  const from = q.from ? new Date(q.from) : new Date(now.getTime() - 30 * 24 * 3600 * 1000);
  if (isNaN(from) || isNaN(to)) return null;
  return { from: from.toISOString(), to: to.toISOString() };
}

const fromAd = (u) => Boolean(String(u.metaFbc || '').trim());
const planKey = (p) => String(p || '').trim().toUpperCase();

/** Web sign-ups in the range, with each user's successful payments attached. */
async function loadUsers(range) {
  const users = await User.find({
    signupSource: 'web',
    createdAt: { $gte: range.from, $lte: range.to },
  })
    .select(USER_FIELDS)
    .lean();

  const emails = users.map((u) => String(u.email || '').toLowerCase()).filter(Boolean);
  const payments = emails.length
    ? await Payment.find({ status: 'successful', email: { $in: emails } })
        .select('email plantype planPrice billingCycle paidAt createdAt')
        .lean()
    : [];

  const byEmail = new Map();
  for (const p of payments) {
    const k = String(p.email || '').toLowerCase();
    if (!byEmail.has(k)) byEmail.set(k, []);
    byEmail.get(k).push(p);
  }

  const nowIso = new Date().toISOString();
  return users.map((u) => {
    const paid = byEmail.get(String(u.email || '').toLowerCase()) || [];
    paid.sort((a, b) => String(b.paidAt || b.createdAt).localeCompare(String(a.paidAt || a.createdAt)));
    const latest = paid[0];
    const revenue = paid.reduce((s, p) => s + (Number(p.planPrice) || 0), 0);
    const trialEnded = !paid.length && u.subscriptionEndDate && String(u.subscriptionEndDate) < nowIso;
    return {
      ...u,
      fromAd: fromAd(u),
      paid: paid.length > 0,
      payments: paid.length,
      revenue,
      paidPlan: latest ? planKey(latest.plantype) : '',
      paidCycle: latest?.billingCycle || '',
      status: paid.length ? 'paid' : trialEnded ? 'trial_ended' : 'trial',
    };
  });
}

/** Totals for one group of users */
function totals(list) {
  const signups = list.length;
  const paid = list.filter((u) => u.paid);
  const plans = Object.fromEntries(PLAN_KEYS.map((k) => [k, 0]));
  for (const u of paid) if (plans[u.paidPlan] !== undefined) plans[u.paidPlan] += 1;
  return {
    signups,
    trialsStarted: list.filter((u) => u.trialStartDate || u.metaSent?.startTrial || u.subscriptionType === 'trial' || u.paid).length,
    trialsEndedUnpaid: list.filter((u) => u.status === 'trial_ended').length,
    onTrial: list.filter((u) => u.status === 'trial').length,
    paid: paid.length,
    revenue: paid.reduce((s, u) => s + u.revenue, 0),
    conversionRate: signups ? Math.round((paid.length / signups) * 1000) / 10 : 0, // %
    plans,
  };
}

/**
 * Every new account in the range, split by where it signed up, so the numbers add up
 * to the same total as All Users:
 *   total = web + app + unknown   (unknown = no source saved, e.g. before tracking started)
 *   webFromAd = web sign-ups with a Meta click id; appSentToMeta = app sign-ups sent to Meta
 */
async function breakdown(range) {
  const inRange = { createdAt: { $gte: range.from, $lte: range.to } };
  const [total, web, webFromAd, app, appSentToMeta] = await Promise.all([
    User.countDocuments(inRange),
    User.countDocuments({ ...inRange, signupSource: 'web' }),
    User.countDocuments({ ...inRange, signupSource: 'web', metaFbc: { $nin: ['', null] } }),
    User.countDocuments({ ...inRange, signupSource: 'app' }),
    User.countDocuments({ ...inRange, signupSource: 'app', 'metaSent.completeRegistration': { $exists: true } }),
  ]);
  return { total, web, webFromAd, app, appSentToMeta, unknown: Math.max(total - web - app, 0) };
}

// GET /api/admin/meta-ads/summary?from=&to=
const getSummary = async (req, res) => {
  try {
    const range = readRange(req.query);
    if (!range) return res.status(400).json({ success: false, error: 'Invalid date range' });
    const [users, signupsBySource] = await Promise.all([loadUsers(range), breakdown(range)]);
    const ads = users.filter((u) => u.fromAd);
    const other = users.filter((u) => !u.fromAd);
    res.json({
      success: true,
      data: {
        range,
        all: totals(users),
        ads: totals(ads),
        other: totals(other),
        breakdown: signupsBySource,
        trackingStart: process.env.META_EVENTS_START || '2026-12-03T00:00:00.000Z',
      },
    });
  } catch (error) {
    console.error('[admin meta-ads] summary:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// GET /api/admin/meta-ads/users?from=&to=&source=ads|other|all&status=&search=&page=&limit=
const getUsers = async (req, res) => {
  try {
    const range = readRange(req.query);
    if (!range) return res.status(400).json({ success: false, error: 'Invalid date range' });
    const source = ['ads', 'other', 'all'].includes(req.query.source) ? req.query.source : 'ads';
    const status = ['paid', 'trial', 'trial_ended'].includes(req.query.status) ? req.query.status : '';
    const search = String(req.query.search || '').trim().toLowerCase();
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 25, 1), 100);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);

    let list = await loadUsers(range);
    if (source === 'ads') list = list.filter((u) => u.fromAd);
    if (source === 'other') list = list.filter((u) => !u.fromAd);
    if (status) list = list.filter((u) => u.status === status);
    if (search) {
      list = list.filter((u) =>
        [u.name, u.email, u.state].some((v) => String(v || '').toLowerCase().includes(search))
      );
    }
    list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

    const total = list.length;
    const rows = list.slice((page - 1) * limit, page * limit).map((u) => ({
      id: u.uid || u.id || String(u._id),
      name: u.name || '',
      email: u.email || '',
      state: u.state || '',
      createdAt: u.createdAt || '',
      fromAd: u.fromAd,
      status: u.status,
      plan: u.paidPlan || planKey(u.planType),
      cycle: u.paidCycle || u.billingCycle || '',
      revenue: u.revenue,
      payments: u.payments,
      events: {
        completeRegistration: Boolean(u.metaSent?.completeRegistration),
        startTrial: Boolean(u.metaSent?.startTrial),
        subscribe: u.paid, // sent with each verified payment
        trialExpired: Boolean(u.metaSent?.trialExpired),
        firstClient: Boolean(u.metaSent?.firstClient),
        firstInvoice: Boolean(u.metaSent?.firstInvoice),
        firstAppointment: Boolean(u.metaSent?.firstAppointment),
        firstDesignOrOrder: Boolean(u.metaSent?.firstDesignOrOrder),
      },
    }));

    res.json({ success: true, data: { rows, total, page, limit, pages: Math.max(Math.ceil(total / limit), 1) } });
  } catch (error) {
    console.error('[admin meta-ads] users:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// GET /api/admin/meta-ads/setup — is the Conversions API ready? (never returns the token)
const getSetup = (req, res) => {
  res.json({
    success: true,
    data: {
      tokenSet: meta.enabled(),
      dataset: meta.datasetId(),
      liveTestCode: Boolean(String(process.env.META_TEST_EVENT_CODE || '').trim()),
    },
  });
};

// POST /api/admin/meta-ads/test-event { testCode } — one test event, shows Meta's reply
const postTestEvent = async (req, res) => {
  try {
    const result = await meta.sendTestEvent(req.body?.testCode);
    console.log(`[admin meta-ads] test event by ${req.admin?.email || 'admin'}: ${result.sent ? 'sent' : result.reason}`);
    res.status(result.sent ? 200 : 400).json({ success: result.sent, data: result, error: result.sent ? undefined : result.reason });
  } catch (error) {
    console.error('[admin meta-ads] test event:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

module.exports = { getSummary, getUsers, getSetup, postTestEvent };
