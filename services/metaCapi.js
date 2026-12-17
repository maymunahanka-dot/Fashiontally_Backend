/**
 * Meta Conversions API (server-side events) for the "Fashion Tally Website" dataset only.
 *
 * Settings (.env):
 *   META_CAPI_TOKEN        Conversions API access token (Events Manager → dataset → Settings)
 *   META_TEST_EVENT_CODE   optional; while set, events show under Events Manager → Test events
 *   META_PIXEL_ID          optional; defaults to the Fashion Tally Website dataset
 *
 * Rules:
 * - Does nothing when META_CAPI_TOKEN is empty. Never throws, never blocks the caller.
 * - Only the account holder's own details are sent, normalised and SHA-256 hashed
 *   (name, state, country) plus Meta's fbp/fbc click ids and the user id.
 *   Email only for website sign-ups that came from a Meta ad (a click id was saved);
 *   phone number never (business decision, Dec 2026).
 *   Never passwords, payment cards, or anything about the business's clients.
 * - Website sign-ups are sent as website events. App sign-ups are sent too (the app has no
 *   Meta tracking of its own) as action_source "other": Meta matches them as best it can
 *   from the hashed name, user id, IP and device. Turn off with META_SEND_APP_EVENTS=false.
 * - Click ids (fbc) saved before META_FBC_CLEAN_FROM were saved in a changed form (fixed
 *   9 Dec 2026), so they are never re-sent; Meta flags changed click ids.
 * - event_id matches the browser Pixel's eventID, so Meta counts each event once.
 * - Paid conversions are sent as Subscribe (not Purchase), by the business's choice.
 */
const crypto = require('crypto');

const PIXEL_ID = () => process.env.META_PIXEL_ID || '28665520126460459';
const TOKEN = () => String(process.env.META_CAPI_TOKEN || '').trim();
const TEST_CODE = () => String(process.env.META_TEST_EVENT_CODE || '').trim();
const API_VERSION = 'v21.0';
const SITE = () => process.env.FRONTEND_URL || 'https://www.fashiontally.com';

const enabled = () => Boolean(TOKEN());

const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
const clean = (v) => String(v ?? '').trim().toLowerCase();

// Meta wants phone numbers with the country code and digits only: 0803… → 234803…
const normPhone = (phone, country) => {
  let d = String(phone || '').replace(/\D/g, '');
  if (!d) return '';
  const nigeria = !country || /nigeria/i.test(country);
  if (nigeria && d.startsWith('0') && d.length === 11) d = `234${d.slice(1)}`;
  return d;
};

const COUNTRY_CODES = { nigeria: 'ng', ghana: 'gh', kenya: 'ke', 'south africa': 'za', 'united kingdom': 'gb', 'united states': 'us', cameroon: 'cm', 'côte d\'ivoire': 'ci', 'cote d\'ivoire': 'ci', senegal: 'sn', benin: 'bj', togo: 'tg', rwanda: 'rw', uganda: 'ug', tanzania: 'tz' };

/** Signed up on the website (older accounts without a source count as website) */
const isWebsiteUser = (user) => !user?.signupSource || user.signupSource === 'web';
const sendAppEvents = () => String(process.env.META_SEND_APP_EVENTS ?? 'true').trim().toLowerCase() !== 'false';

// Click ids saved before this were stored changed (lowercased/cut) by the old code
const FBC_CLEAN_FROM = () => process.env.META_FBC_CLEAN_FROM || '2026-12-10T00:00:00.000Z';
const savedFbcIsClean = (user) => {
  const created = new Date(user?.createdAt || 0).getTime();
  return created >= new Date(FBC_CLEAN_FROM()).getTime();
};

/** user_data for Meta from a FashionTally account (+ the current request when there is one) */
const userData = (user = {}, req) => {
  const ud = {};
  // Email: only website users who came from a Meta ad. Phone: never (business decision)
  const cameFromAd = Boolean(String(req?.body?.fbc || user.metaFbc || '').trim());
  const email = clean(user.email);
  if (email && cameFromAd && isWebsiteUser(user)) ud.em = [sha(email)];
  const [fn, ...rest] = clean(user.name).split(/\s+/).filter(Boolean);
  if (fn) ud.fn = [sha(fn)];
  if (rest.length) ud.ln = [sha(rest[rest.length - 1])];
  const st = clean(user.state).replace(/[^a-z]/g, '');
  if (st) ud.st = [sha(st)];
  const cc = COUNTRY_CODES[clean(user.country)];
  if (cc) ud.country = [sha(cc)];
  const id = String(user._id || user.uid || user.id || '');
  if (id) ud.external_id = [sha(id)];
  const fbp = req?.body?.fbp || user.metaFbp;
  // Fresh from this request, or saved at sign-up (only if saved by the fixed code)
  const fbc = req?.body?.fbc || (savedFbcIsClean(user) ? user.metaFbc : '');
  if (fbp) ud.fbp = String(fbp).slice(0, 200);
  // Send the click id exactly as received: Meta flags shortened or changed values
  if (fbc && String(fbc).length <= 2000) ud.fbc = String(fbc).trim();
  const ip = req ? String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim() : user.signupIp;
  const ua = req ? req.headers['user-agent'] : user.signupUserAgent;
  if (ip) ud.client_ip_address = ip;
  if (ua) ud.client_user_agent = String(ua).slice(0, 500);
  return ud;
};

/**
 * Sends one event. Fire-and-forget: returns a promise that always resolves
 * ({ sent: boolean, reason?: string }).
 */
const sendEvent = async ({ eventName, eventId, user, req, customData, eventTime, sourcePath = '/', testCode }) => {
  // testCode: only for one-off test events (admin / script); otherwise META_TEST_EVENT_CODE is used
  const code = String(testCode || TEST_CODE() || '').trim();
  try {
    if (!enabled()) return { sent: false, reason: 'no token' };
    const fromWebsite = isWebsiteUser(user);
    if (!fromWebsite && !sendAppEvents()) return { sent: false, reason: 'app user' };
    const event = {
      event_name: eventName,
      event_time: Math.floor((eventTime ? new Date(eventTime).getTime() : Date.now()) / 1000),
      // App sign-ups: no website page; Meta matches them by hashed email/phone
      action_source: fromWebsite ? 'website' : 'other',
      ...(fromWebsite ? { event_source_url: `${SITE().replace(/\/$/, '')}${sourcePath}` } : {}),
      user_data: userData(user, req),
      ...(eventId ? { event_id: String(eventId).slice(0, 200) } : {}),
      ...(customData ? { custom_data: customData } : {}),
    };
    const body = { data: [event], ...(code ? { test_event_code: code } : {}) };
    const res = await fetch(`https://graph.facebook.com/${API_VERSION}/${PIXEL_ID()}/events?access_token=${encodeURIComponent(TOKEN())}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.warn(`[meta-capi] ${eventName} rejected: ${out?.error?.message || res.status}`);
      return { sent: false, reason: out?.error?.message || `HTTP ${res.status}` };
    }
    console.log(`[meta-capi] ${eventName} sent (${fromWebsite ? 'website' : 'app'})${code ? ' (test)' : ''} id=${eventId || '-'}`);
    return { sent: true, response: out };
  } catch (error) {
    console.warn(`[meta-capi] ${eventName} failed: ${error.message}`);
    return { sent: false, reason: error.message };
  }
};

/**
 * One test event for Events Manager → Test Events (admin button / script). Always uses the
 * given TEST code, so it can never count as a real event. Made-up person, nothing saved.
 */
const sendTestEvent = async (testCode) => {
  const code = String(testCode || '').trim();
  const dataset = PIXEL_ID();
  const eventName = 'CompleteRegistration';
  const eventId = `test-${Date.now()}`;
  const base = { eventName, dataset, testCode: code, eventId };
  if (!/^TEST\w+$/i.test(code)) return { ...base, sent: false, reason: 'Enter the test code from Events Manager → Test Events (starts with TEST).' };
  if (!enabled()) return { ...base, sent: false, reason: 'META_CAPI_TOKEN is not set on the server.' };
  const result = await sendEvent({
    eventName,
    eventId,
    testCode: code,
    user: { _id: eventId, email: 'capi-test@fashiontally.test', name: 'Capi Test', state: 'Lagos', country: 'Nigeria', signupSource: 'web' },
    req: { headers: { 'user-agent': 'FashionTally CAPI test' }, socket: { remoteAddress: '102.89.0.1' }, body: {} },
    sourcePath: '/signup',
    customData: { content_name: 'FashionTally account', status: 'registered' },
  });
  return { ...base, ...result, sentAt: new Date().toISOString() };
};

/** Event ids shared with the browser Pixel (same name + same id = counted once) */
const eventIds = {
  registration: (user) => `reg-${user._id || user.uid || user.email}`,
  trial: (user) => `trial-${user._id || user.uid || user.email}`,
  // Browser uses the gateway reference (Flutterwave tx_ref / Paystack reference)
  subscribe: (payment) => `subscribe-${payment.transactionId || payment.providerTransactionId || payment.id}`,
};

/** Sign-up: the account is created and its free trial has started */
const trackSignup = (user, req) => {
  const plan = String(user.planType || 'trial');
  sendEvent({ eventName: 'CompleteRegistration', eventId: eventIds.registration(user), user, req, sourcePath: '/signup', customData: { content_name: 'FashionTally account', status: 'registered' } });
  sendEvent({ eventName: 'StartTrial', eventId: eventIds.trial(user), user, req, sourcePath: '/signup', customData: { content_name: plan, currency: 'NGN', value: 500, predicted_ltv: 500 } });
};

/**
 * A verified, successful payment → Subscribe (the paid-conversion event FashionTally uses;
 * no Purchase is sent). Every payment, with the amount; subscription_type says whether it
 * is a new subscriber or a renewal. Same event id as the browser, so Meta counts it once.
 */
const trackPayment = async (user, payment, { gateway } = {}) => {
  try {
    if (!payment || payment.status !== 'successful') return;
    const Payment = require('../models/Payment');
    const paidBefore = await Payment.countDocuments({ email: payment.email, status: 'successful', id: { $ne: payment.id } });
    const plan = String(payment.plantype || '').toUpperCase();
    const value = Number(payment.planPrice) || 0;
    sendEvent({
      eventName: 'Subscribe',
      eventId: eventIds.subscribe(payment),
      user,
      eventTime: payment.paidAt,
      sourcePath: '/subscription/callback',
      customData: {
        value,
        currency: 'NGN',
        predicted_ltv: value,
        content_name: `${plan} (${payment.billingCycle || 'monthly'})`,
        content_ids: [plan || 'PLAN'],
        content_type: 'product',
        order_id: String(payment.transactionId || payment.providerTransactionId || payment.id),
        payment_gateway: gateway || payment.gateway || '',
        subscription_type: paidBefore ? 'renewal' : 'new',
      },
    });
  } catch (error) {
    console.warn('[meta-capi] payment tracking failed:', error.message);
  }
};

/**
 * New account: remember where it signed up (web/app) and Meta's click ids from that visit,
 * send CompleteRegistration + StartTrial, and return the event ids so the website can send
 * the same events from the browser (Meta then counts them once).
 */
const onNewAccount = async (user, req) => {
  try {
    const User = require('../models/User');
    const body = req?.body || {};
    const source = body.platform === 'app' ? 'app' : 'web';
    const ip = String(req?.headers?.['x-forwarded-for'] || req?.socket?.remoteAddress || '').split(',')[0].trim();
    const now = new Date().toISOString();
    const set = {
      signupSource: source,
      metaFbp: String(body.fbp || '').slice(0, 200),
      metaFbc: String(body.fbc || '').trim().length <= 2000 ? String(body.fbc || '').trim() : '',
      signupIp: ip,
      signupUserAgent: String(req?.headers?.['user-agent'] || '').slice(0, 500),
    };
    const fresh = { ...(user.toObject ? user.toObject() : user), ...set };
    if (enabled() && (isWebsiteUser(fresh) || sendAppEvents())) {
      set['metaSent.completeRegistration'] = now;
      set['metaSent.startTrial'] = now;
      trackSignup(fresh, req);
    }
    await User.updateOne({ _id: user._id }, { $set: set });
    return { registrationEventId: eventIds.registration(user), trialEventId: eventIds.trial(user) };
  } catch (error) {
    console.warn('[meta-capi] sign-up tracking failed:', error.message);
    return null;
  }
};

module.exports = { enabled, sendEvent, sendTestEvent, datasetId: () => PIXEL_ID(), trackSignup, trackPayment, onNewAccount, eventIds, isWebsiteUser, userData, normPhone };
