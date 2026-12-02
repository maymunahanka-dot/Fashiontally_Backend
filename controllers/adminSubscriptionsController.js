const User = require('../models/User');
const { sendSubscriptionCancelledEmail } = require('../services/emailService');
const { sendNotification } = require('../services/notification.service');

const Payment = require('../models/Payment');
const { subscriptionSummary } = require('../services/subscriptionSummary');
const { firebaseAccountTimes, joinedDate } = require('../services/firebaseAccountTimes');

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Emails may have been saved with capitals: match them whatever the case. */
const byEmail = (email) => ({ email: new RegExp(`^${escapeRegex(String(email).trim())}$`, 'i') });
const adminName = (req) => req.admin?.label || 'Admin';
const logEntry = (req, action, details, note) => ({
  action,
  details,
  note: String(note || '').trim().slice(0, 500),
  admin: adminName(req),
  at: new Date().toISOString(),
});

const paidAtMs = (p) => {
  const ms = new Date(p.paidAt || p.createdAt).getTime();
  return Number.isFinite(ms) ? ms : NaN;
};

/** Successful payments, and the same grouped by email (lower-case). */
const paymentsByEmail = async () => {
  const payments = await Payment.find({ status: 'successful' }).lean();
  const map = new Map();
  for (const p of payments) {
    const key = String(p.email || '').toLowerCase();
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(p);
  }
  return { payments, map };
};

// GET all users with subscription data (status worked out the same way the apps do)
const getSubscriptions = async (req, res) => {
  try {
    const [users, { payments, map }, fbTimes] = await Promise.all([
      User.find({}, '-fcmTokens').sort({ createdAt: -1 }).lean(),
      paymentsByEmail(),
      firebaseAccountTimes(),
    ]);
    const now = Date.now();

    const usersList = users.map((u) => {
      const sum = subscriptionSummary(u, now);
      const own = map.get(String(u.email || '').toLowerCase()) || [];
      const lastPayment = own.reduce((last, p) => (!last || paidAtMs(p) > paidAtMs(last) ? p : last), null);
      return {
        id: u._id.toString(),
        email: u.email,
        name: u.name || 'Unknown User',
        phone: u.phone || u.phoneNumber || '',
        role: u.role || 'Designer',
        createdAt: joinedDate(u.createdAt, fbTimes.get(String(u.email || '').toLowerCase())),
        // 'trial' | 'active' | 'trial_ended' | 'expired' | 'cancelled' | 'free'
        status: !u.subscriptionType && !sum.endDate ? 'free' : sum.status,
        isActive: sum.isActive,
        subscriptionType: u.subscriptionType || 'free',
        planType: sum.plan,
        billingCycle: sum.billingCycle,
        subscriptionStartDate: sum.startDate,
        subscriptionEndDate: sum.endDate,
        daysLeft: sum.daysLeft,
        lastPaymentAmount: lastPayment ? Number(lastPayment.planPrice) || 0 : Number(u.payment_amount) || 0,
        lastPaymentDate: lastPayment ? lastPayment.paidAt || lastPayment.createdAt : u.payment_date || null,
        totalPaid: own.reduce((t, p) => t + (Number(p.planPrice) || 0), 0),
        paymentCount: own.length,
        adminLog: (u.adminLog || []).slice(-5),
      };
    });

    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    const revenueThisMonth = payments
      .filter((p) => paidAtMs(p) >= monthStart.getTime())
      .reduce((t, p) => t + (Number(p.planPrice) || 0), 0);

    const stats = {
      totalUsers: usersList.length,
      activePaid: usersList.filter((u) => u.status === 'active').length,
      activeTrial: usersList.filter((u) => u.status === 'trial').length,
      expired: usersList.filter((u) => u.status === 'expired' || u.status === 'trial_ended').length,
      expiringSoon: usersList.filter((u) => u.isActive && u.daysLeft <= 7).length,
      revenueThisMonth,
      revenueTotal: payments.reduce((t, p) => t + (Number(p.planPrice) || 0), 0),
    };
    // kept for older admin builds
    stats.subscribedUsers = stats.activePaid + stats.activeTrial;
    stats.trialUsers = stats.activeTrial;
    stats.monthlyRevenue = revenueThisMonth;

    res.json({ success: true, data: { users: usersList, stats } });
  } catch (error) {
    console.error('❌ Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// GET one user's payments and admin actions
const getSubscriptionHistory = async (req, res) => {
  try {
    const email = String(req.query.email || '').trim();
    if (!email) return res.status(400).json({ success: false, error: 'email is required' });
    const [user, payments] = await Promise.all([
      User.findOne(byEmail(email), 'email name adminLog').lean(),
      Payment.find(byEmail(email)).lean(),
    ]);
    if (!user) return res.status(404).json({ success: false, error: 'User not found' });
    payments.sort((a, b) => (paidAtMs(b) || 0) - (paidAtMs(a) || 0));
    res.json({
      success: true,
      data: {
        payments: payments.map((p) => ({
          id: p.id,
          amount: Number(p.planPrice) || 0,
          plan: p.plantype,
          billingCycle: p.billingCycle,
          status: p.status,
          gateway: p.gateway,
          reference: p.providerTransactionId || p.transactionId || '',
          paidAt: p.paidAt || p.createdAt,
          method: p.paymentMethod || '',
          note: p.note || '',
          recordedBy: p.recordedBy || '',
        })),
        adminLog: (user.adminLog || []).slice().reverse(),
      },
    });
  } catch (error) {
    console.error('❌ Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST grant free time.
 * - Active paid plan: the months are added to the end of the paid plan (never cut short).
 * - Active trial: the months are added to the end of the trial.
 * - Otherwise: a new trial starts today.
 */
const grantTrial = async (req, res) => {
  try {
    const { email, planType, notes } = req.body;
    const months = parseInt(req.body.months, 10);
    if (!email || !planType || !months) {
      return res.status(400).json({ success: false, error: 'email, planType and months are required' });
    }
    if (months < 1 || months > 24) {
      return res.status(400).json({ success: false, error: 'months must be between 1 and 24' });
    }

    const user = await User.findOne(byEmail(email));
    if (!user) return res.status(404).json({ success: false, error: 'User not found' });

    const sum = subscriptionSummary(user);
    const now = new Date();
    const from = sum.isActive && sum.endDate ? new Date(sum.endDate) : now;
    const endDate = new Date(from);
    endDate.setMonth(endDate.getMonth() + months);
    const endDay = endDate.toISOString().slice(0, 10);

    let set;
    let details;
    let message;
    if (sum.status === 'active') {
      set = { subscriptionEndDate: endDate.toISOString(), isSubscribed: true };
      details = `Added ${months} free month(s) to paid ${sum.plan} plan (now ends ${endDay})`;
      message = `${months} free month(s) added to ${user.name}'s paid ${sum.plan} plan`;
    } else if (sum.status === 'trial') {
      set = { subscriptionEndDate: endDate.toISOString(), planType, isSubscribed: true, isTrialActive: true };
      details = `Extended trial by ${months} month(s) on ${planType} (now ends ${endDay})`;
      message = `Trial extended for ${user.name}`;
    } else {
      set = {
        isSubscribed: true,
        subscriptionType: 'trial',
        planType,
        subscriptionEndDate: endDate.toISOString(),
        trialStartDate: now.toISOString(),
        isTrialActive: true,
      };
      details = `Granted ${months}-month ${planType} trial (ends ${endDay})`;
      message = `Trial granted to ${user.name}`;
    }

    await User.updateOne(
      { _id: user._id },
      {
        $set: { ...set, updatedAt: now.toISOString() },
        $push: { adminLog: logEntry(req, 'grant_trial', details, notes) },
      }
    );
    res.json({ success: true, message, details });
  } catch (error) {
    console.error('❌ Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// POST cancel subscription (ends access straight away; payments are one-off, nothing renews)
const cancelSubscription = async (req, res) => {
  try {
    const { email, notes } = req.body;
    if (!email) return res.status(400).json({ success: false, error: 'email is required' });

    const previous = await User.findOne(byEmail(email));
    if (!previous) return res.status(404).json({ success: false, error: 'User not found' });

    const sum = subscriptionSummary(previous);
    if (!sum.isActive) {
      return res.status(400).json({ success: false, error: 'This user has no active subscription to cancel' });
    }

    await User.updateOne(
      { _id: previous._id },
      {
        $set: {
          isSubscribed: false,
          subscriptionType: 'free',
          planType: 'Free',
          isTrialActive: false,
          subscriptionEndDate: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        $push: {
          adminLog: logEntry(
            req,
            'cancel',
            `Cancelled ${sum.status === 'trial' ? 'trial' : 'paid'} ${sum.plan} plan with ${sum.daysLeft} day(s) left`,
            notes
          ),
        },
      }
    );

    res.json({ success: true, message: `Subscription cancelled for ${previous.name}` });
    sendSubscriptionCancelledEmail(previous.email, { name: previous.name, planType: sum.plan, byAdmin: true });
    sendNotification(
      String(previous._id),
      'Subscription cancelled',
      `Your ${sum.plan || 'FashionTally'} subscription was cancelled by our team. Contact support if this is a mistake.`,
      { type: 'subscription_cancelled' },
      { audience: 'owner' },
    ).catch(() => {});
  } catch (error) {
    console.error('❌ Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// POST recover a Flutterwave payment that never reached FashionTally
const recoverPayment = async (req, res) => {
  try {
    const transactionId = req.body.transactionId || req.body.transaction_id;
    const email = req.body.email || '';
    const planType = req.body.planType || req.body.plantype || '';

    if (!transactionId) {
      return res.status(400).json({ success: false, error: 'Flutterwave transactionId is required' });
    }

    const { verifyAndActivate } = require('../services/flutterwavePayment.service');
    const result = await verifyAndActivate({
      transactionId,
      email,
      planType,
      allowEmailOverride: Boolean(email),
    });

    res.json({
      success: true,
      message: result.message,
      alreadyProcessed: result.alreadyProcessed,
      data: {
        email: result.user?.email,
        name: result.user?.name,
        planType: result.user?.planType,
        subscriptionEndDate: result.user?.subscriptionEndDate,
        paymentAmount: result.payment?.planPrice,
      },
    });
  } catch (error) {
    console.error('❌ recoverPayment:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * POST record a payment the customer made outside the app (bank transfer, cash...).
 * It is a real paid subscription, the same as a Flutterwave payment:
 * - a 'successful' payment is saved (gateway 'manual'), so it shows in payment history and revenue
 * - the plan becomes paid (not a trial); renewing a paid plan early adds the time after its end
 * - the usual receipt email and "payment successful" notification are sent
 * - it counts for Refer & Earn like any other payment
 * Body: { email, planType, billingCycle: 'monthly'|'yearly', amount, method, reference?, paidAt? (YYYY-MM-DD), notes? }
 */
const PAYMENT_METHODS = { bank_transfer: 'Bank transfer', cash: 'Cash', pos: 'POS', other: 'Other' };

const recordPayment = async (req, res) => {
  try {
    const {
      PLAN_PRICES, YEARLY_PLAN_PRICES, newSubscriptionEnd, newSubscriptionStart, pushPaymentSuccess,
    } = require('../services/flutterwavePayment.service');
    const { sendSubscriptionReceipt } = require('../services/emailService');

    const email = String(req.body.email || '').trim();
    const plan = String(req.body.planType || '').trim().toUpperCase();
    const billingCycle = req.body.billingCycle === 'yearly' ? 'yearly' : 'monthly';
    const amount = Math.round(Number(req.body.amount) * 100) / 100;
    const method = PAYMENT_METHODS[req.body.method] ? req.body.method : 'other';
    const reference = String(req.body.reference || '').trim().slice(0, 120);
    const notes = String(req.body.notes || '').trim().slice(0, 500);
    // Set by the bulk action: one reference may cover several accounts in the same batch
    const batchId = String(req.body.batchId || '').slice(0, 60);

    if (!email) return res.status(400).json({ success: false, error: 'email is required' });
    if (!PLAN_PRICES[plan]) return res.status(400).json({ success: false, error: 'Choose Starter, Growth or Professional' });
    if (!Number.isFinite(amount) || amount <= 0 || amount > 10000000) {
      return res.status(400).json({ success: false, error: 'Enter the amount paid in Naira' });
    }

    // Date paid: a day (YYYY-MM-DD), not in the future; today when left out
    const now = new Date();
    let paidAt = now.toISOString();
    if (req.body.paidAt) {
      const day = String(req.body.paidAt).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || isNaN(new Date(`${day}T12:00:00Z`))) {
        return res.status(400).json({ success: false, error: 'Date paid is not a valid date' });
      }
      if (day !== now.toISOString().slice(0, 10)) {
        paidAt = new Date(`${day}T12:00:00Z`).toISOString();
        if (new Date(paidAt) > now) return res.status(400).json({ success: false, error: 'Date paid cannot be in the future' });
      }
    }

    const user = await User.findOne(byEmail(email));
    if (!user) return res.status(404).json({ success: false, error: 'User not found' });

    // The same transfer must not be recorded twice
    if (reference) {
      const dup = await Payment.findOne({
        gateway: 'manual',
        transactionId: reference,
        ...(batchId ? { paymentBatch: { $ne: batchId } } : {}),
      }).lean();
      if (dup) {
        return res.status(409).json({ success: false, error: `A payment with reference "${reference}" was already recorded (${dup.email})` });
      }
    }

    const days = billingCycle === 'yearly' ? 365 : 30;
    const subscriptionEndDate = newSubscriptionEnd(user, paidAt, days);
    const subscriptionStartDate = newSubscriptionStart(user, paidAt);
    const listPrice = (billingCycle === 'yearly' ? YEARLY_PLAN_PRICES : PLAN_PRICES)[plan];

    const payment = await Payment.create({
      id: `PAY-MANUAL-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      userId: user.uid || user.id || '',
      email: user.email,
      name: user.name || '',
      phone: user.phone || '',
      plantype: plan,
      planPrice: amount,
      billingCycle,
      status: 'successful',
      gateway: 'manual',
      transactionId: reference,
      paidAt,
      paymentMethod: method,
      note: notes,
      recordedBy: adminName(req),
      paymentBatch: batchId,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });

    const planLabel = plan.charAt(0) + plan.slice(1).toLowerCase();
    const endDay = subscriptionEndDate.slice(0, 10);
    const details =
      `Recorded ₦${amount.toLocaleString('en-NG')} ${PAYMENT_METHODS[method]} payment: ` +
      `${planLabel} ${billingCycle} (ends ${endDay})` +
      (reference ? `, ref ${reference}` : '') +
      (amount !== listPrice ? ` — list price ₦${listPrice.toLocaleString('en-NG')}` : '');

    const updatedUser = await User.findOneAndUpdate(
      { _id: user._id },
      {
        $set: {
          isSubscribed: true,
          subscriptionType: 'paid',
          planType: plan,
          subscriptionEndDate,
          subscriptionStartDate,
          billingCycle,
          isTrialActive: false,
          payment_amount: amount,
          payment_date: paidAt,
          txRef: reference,
          transactionId: payment.id,
          updatedAt: now.toISOString(),
        },
        $push: { adminLog: logEntry(req, 'record_payment', details, notes) },
      },
      { new: true }
    );

    // Same as a Flutterwave payment: receipt email, Refer & Earn, push notification
    sendSubscriptionReceipt(user.email, payment.toObject(), updatedUser || user).catch(() => {});
    require('../services/referral.service').onPaymentSuccess(updatedUser || user, payment.toObject()).catch(() => {});
    pushPaymentSuccess(updatedUser || user, payment);
    // Meta ads (server side): a verified payment, like the gateway payments
    require('../services/metaCapi').trackPayment(updatedUser || user, payment.toObject(), { gateway: 'manual' }).catch(() => {});

    console.log(`[admin] ${adminName(req)} recorded payment for ${user.email}: ${details}`);
    res.json({
      success: true,
      message: `Payment recorded. ${user.name || user.email} is on ${planLabel} until ${endDay}.`,
      details,
      data: { paymentId: payment.id, subscriptionEndDate },
    });
  } catch (error) {
    console.error('❌ recordPayment:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/** Runs one of the handlers above for a single user and returns what it answered (no HTTP). */
const runFor = (handler, req, body) =>
  new Promise((resolve) => {
    let status = 200;
    const res = {
      status(code) { status = code; return res; },
      json(out) { resolve({ status, ...out }); return res; },
    };
    handler({ ...req, body }, res).catch((error) => resolve({ status: 500, success: false, error: error.message }));
  });

/**
 * POST bulk: grant free time or record a payment for several users at once.
 * Body: { emails: [...], action: 'trial' | 'payment', ...the same fields as /grant-trial or /record-payment }
 * Each user goes through exactly the same rules as the single action (plan, end date, receipt
 * email, Refer & Earn, admin log). A reference can be shared by the users of one bulk payment.
 */
const bulkSubscriptions = async (req, res) => {
  try {
    const action = req.body.action;
    if (!['trial', 'payment'].includes(action)) {
      return res.status(400).json({ success: false, error: 'action must be "trial" or "payment"' });
    }
    const seen = new Set();
    const emails = (Array.isArray(req.body.emails) ? req.body.emails : [])
      .map((e) => String(e || '').trim())
      .filter((e) => e && !seen.has(e.toLowerCase()) && seen.add(e.toLowerCase()));
    if (!emails.length) return res.status(400).json({ success: false, error: 'No users selected' });
    if (emails.length > 200) return res.status(400).json({ success: false, error: 'At most 200 users at a time' });

    const { emails: _all, action: _a, ...common } = req.body;
    const batchId = `BATCH-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const handler = action === 'trial' ? grantTrial : recordPayment;

    const results = [];
    for (const email of emails) {
      const out = await runFor(handler, req, { ...common, email, ...(action === 'payment' ? { batchId } : {}) });
      results.push({ email, ok: !!out.success, message: out.success ? out.message : out.error || 'Failed' });
    }
    const done = results.filter((r) => r.ok).length;
    const failed = results.length - done;
    console.log(`[admin] ${adminName(req)} bulk ${action}: ${done} done, ${failed} failed`);
    res.json({
      success: true,
      message: `${action === 'trial' ? 'Free time given to' : 'Payment recorded for'} ${done} user(s)${failed ? `, ${failed} failed` : ''}`,
      done,
      failed,
      results,
    });
  } catch (error) {
    console.error('❌ bulkSubscriptions:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

module.exports = { getSubscriptions, getSubscriptionHistory, grantTrial, cancelSubscription, recoverPayment, recordPayment, bulkSubscriptions };
