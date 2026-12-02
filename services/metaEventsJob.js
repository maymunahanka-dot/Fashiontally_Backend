/**
 * Hourly Meta (Conversions API) events that come from account activity, not a request:
 * - TrialExpired: the 3-day free trial has ended and the user hasn't paid
 * - FirstClientAdded, FirstInvoiceCreated, FirstAppointmentCreated, FirstDesignOrOrderRecorded
 * Each goes once per user (flag in user.metaSent). Only accounts created after this feature
 * started are looked at (older activity isn't reported), and only website sign-ups.
 * Does nothing while META_CAPI_TOKEN is empty.
 */
const cron = require('node-cron');
const User = require('../models/User');
const Client = require('../models/Client');
const Invoice = require('../models/Invoice');
const Appointment = require('../models/Appointment');
const Order = require('../models/Order');
const Design = require('../models/Design');
const meta = require('./metaCapi');

// Accounts created before this date are left alone (their activity predates the tracking)
const TRACKING_START = process.env.META_EVENTS_START || '2026-12-03T00:00:00.000Z';
const LOOKBACK_DAYS = 30; // engagement events only for accounts up to 30 days old
const BATCH = 300;

const FIRSTS = [
  { flag: 'firstClient', event: 'FirstClientAdded', find: (email) => Client.findOne({ userEmail: email }, 'createdAt').sort({ createdAt: 1 }).lean() },
  { flag: 'firstInvoice', event: 'FirstInvoiceCreated', find: (email) => Invoice.findOne({ userEmail: email }, 'createdAt').sort({ createdAt: 1 }).lean() },
  { flag: 'firstAppointment', event: 'FirstAppointmentCreated', find: (email) => Appointment.findOne({ userEmail: email }, 'createdAt').sort({ createdAt: 1 }).lean() },
  {
    flag: 'firstDesignOrOrder',
    event: 'FirstDesignOrOrderRecorded',
    find: async (email) => {
      const [o, d] = await Promise.all([
        Order.findOne({ userEmail: email }, 'createdAt').sort({ createdAt: 1 }).lean(),
        Design.findOne({ userEmail: email }, 'createdAt').sort({ createdAt: 1 }).lean(),
      ]);
      if (!o) return d;
      if (!d) return o;
      return String(o.createdAt) <= String(d.createdAt) ? o : d;
    },
  },
];

const webOnly = { $or: [{ signupSource: 'web' }, { signupSource: { $in: ['', null] } }, { signupSource: { $exists: false } }] };

const markSent = (user, flag) =>
  User.updateOne({ _id: user._id }, { $set: { [`metaSent.${flag}`]: new Date().toISOString() } });

async function runMetaEventsJob() {
  if (!meta.enabled()) return { skipped: 'no token' };
  const now = new Date();
  const counts = { trialExpired: 0, firsts: 0 };

  // ── TrialExpired ────────────────────────────────────────────
  const expired = await User.find({
    ...webOnly,
    subscriptionType: 'trial',
    subscriptionEndDate: { $lt: now.toISOString() },
    createdAt: { $gte: TRACKING_START },
    'metaSent.trialExpired': { $exists: false },
  })
    .limit(BATCH)
    .lean();
  for (const u of expired) {
    await markSent(u, 'trialExpired');
    meta.sendEvent({
      eventName: 'TrialExpired',
      eventId: `trialexp-${u._id}`,
      user: u,
      eventTime: u.subscriptionEndDate,
      sourcePath: '/subscription',
      customData: { content_name: u.planType || 'trial', status: 'trial_expired' },
    });
    counts.trialExpired += 1;
  }

  // ── First client / invoice / appointment / design-or-order ──
  const since = new Date(now.getTime() - LOOKBACK_DAYS * 86400000).toISOString();
  const recent = await User.find({
    createdAt: { $gte: since > TRACKING_START ? since : TRACKING_START },
    // both conditions need their own $or, so they go inside $and
    $and: [webOnly, { $or: FIRSTS.map((f) => ({ [`metaSent.${f.flag}`]: { $exists: false } })) }],
  })
    .limit(BATCH)
    .lean();
  for (const u of recent) {
    for (const f of FIRSTS) {
      if (u.metaSent?.[f.flag]) continue;
      const first = await f.find(u.email);
      if (!first) continue;
      await markSent(u, f.flag);
      meta.sendEvent({ eventName: f.event, eventId: `${f.flag}-${u._id}`, user: u, eventTime: first.createdAt, sourcePath: '/dashboard' });
      counts.firsts += 1;
    }
  }
  if (counts.trialExpired || counts.firsts) console.log('[meta-events]', JSON.stringify(counts));
  return counts;
}

function startMetaEventsScheduler() {
  // 20 minutes past every hour
  cron.schedule('20 * * * *', () => {
    runMetaEventsJob().catch((e) => console.warn('[meta-events] run failed:', e.message));
  });
}

module.exports = { runMetaEventsJob, startMetaEventsScheduler, TRACKING_START };
