/**
 * middleware/turnstile.js
 *
 * Cloudflare Turnstile ("verify you are human") check for routes bots abuse:
 * forgot password and sending sign-up codes.
 *
 * - The website and app send the widget's token as `turnstileToken` in the JSON body.
 * - Off until TURNSTILE_SECRET_KEY is set in .env.
 * - The secret is tested once at start-up. A wrong secret would make Cloudflare refuse every
 *   token and lock real people out, so in that case the check turns itself off and says so in
 *   the log ("[turnstile] ... secret key is wrong"). GET /api/auth/human-check shows the state.
 * - If Cloudflare can't be reached, requests go through (the rate limits still apply).
 * - Requests that look like the native app (no Origin header, native user agent) are let through
 *   until TURNSTILE_REQUIRE_ALL=true, so people on older app versions without the box still work.
 */
const axios = require('axios');

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const NATIVE_UA = /okhttp|CFNetwork|Darwin|Expo|ReactNative/i;
const SECRET_PROBLEMS = ['missing-input-secret', 'invalid-input-secret'];
const HUMAN_MESSAGE = 'Please confirm you are human and try again.';

// 'off' (no secret) | 'checking' | 'on' | 'bad-secret' | 'unreachable'
let state = 'off';
let checkedSecret = null;

const verify = (secret, response) =>
  axios
    .post(VERIFY_URL, new URLSearchParams({ secret, response }).toString(), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: 8000,
      validateStatus: () => true, // Cloudflare answers a wrong secret with HTTP 400 and a JSON reason
    })
    .then((r) => r.data || {});

/** Checks the secret with a dummy token: Cloudflare answers "bad token" for a good secret
 *  and "bad secret" for a wrong one. */
const checkSecret = async () => {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) {
    state = 'off';
    checkedSecret = null;
    return state;
  }
  if (checkedSecret === secret && state !== 'unreachable') return state;
  checkedSecret = secret;
  state = 'checking';
  try {
    const data = await verify(secret, 'self-test');
    const codes = data['error-codes'] || [];
    if (codes.some((c) => SECRET_PROBLEMS.includes(c))) {
      state = 'bad-secret';
      console.error('[turnstile] ❌ TURNSTILE_SECRET_KEY is wrong (Cloudflare says: ' + codes.join(',') +
        '). The human check is OFF until it is fixed. Copy the Secret Key from the same Turnstile widget as the site key.');
    } else {
      state = 'on';
      console.log('✅ [turnstile] human check is ON');
    }
  } catch (error) {
    state = 'unreachable';
    console.error('[turnstile] could not reach Cloudflare to test the key, will retry:', error.message);
  }
  return state;
};

const looksLikeNativeApp = (req) => !req.headers.origin && NATIVE_UA.test(req.headers['user-agent'] || '');

/** One log line per request: what was decided and why (no tokens or emails) */
const log = (icon, req, what) => {
  const who = req.headers.origin ? `web ${req.headers.origin}` : looksLikeNativeApp(req) ? 'app' : 'other';
  console.log(`[turnstile] ${icon} ${req.method} ${req.originalUrl || req.path} — ${what} (${who}, ip ${req.ip})`);
};

const refuse = (res) =>
  res.status(403).json({ success: false, error: HUMAN_MESSAGE, message: HUMAN_MESSAGE, turnstile: true });

const requireHuman = async (req, res, next) => {
  const current = await checkSecret();
  if (current !== 'on') {
    // off, wrong key or Cloudflare down: never lock people out
    const why = { off: 'check is off (no TURNSTILE_SECRET_KEY)', 'bad-secret': 'check is off: secret key is wrong', unreachable: 'check skipped: Cloudflare unreachable' };
    log('↪', req, `let through, ${why[current] || current}`);
    return next();
  }
  const token = req.body?.turnstileToken;
  if (!token && process.env.TURNSTILE_REQUIRE_ALL !== 'true' && looksLikeNativeApp(req)) {
    log('↪', req, 'let through, app without a token (older app version)');
    return next();
  }
  if (!token || typeof token !== 'string' || token.length > 2048) {
    log('⛔', req, 'BLOCKED, no human-check token sent');
    return refuse(res);
  }

  try {
    const data = await verify(process.env.TURNSTILE_SECRET_KEY, token);
    if (data.success) {
      log('✅', req, `passed (widget host ${data.hostname || '-'})`);
      return next();
    }
    const codes = data['error-codes'] || [];
    if (codes.some((c) => SECRET_PROBLEMS.includes(c) || c === 'internal-error')) {
      // Our side or Cloudflare's, not the visitor's: let it through and re-test the key next time
      checkedSecret = null;
      log('↪', req, `let through, Cloudflare could not check it (${codes.join(',')})`);
      return next();
    }
    const meaning = codes.includes('timeout-or-duplicate') ? 'token expired or already used'
      : codes.includes('invalid-input-response') ? 'token is not valid' : 'Cloudflare said no';
    log('⛔', req, `BLOCKED, ${meaning} (${codes.join(',') || 'no code'}, widget host ${data.hostname || '-'})`);
    return refuse(res);
  } catch (error) {
    log('↪', req, `let through, could not reach Cloudflare (${error.message})`);
    return next();
  }
};

/** GET /api/auth/human-check: { enabled, state } — no secrets, for checking the set-up */
const humanCheckStatus = async (_req, res) => {
  const current = await checkSecret();
  res.json({ success: true, enabled: current === 'on', state: current, appMustSendToken: process.env.TURNSTILE_REQUIRE_ALL === 'true' });
};

module.exports = { requireHuman, humanCheckStatus, checkSecret };
