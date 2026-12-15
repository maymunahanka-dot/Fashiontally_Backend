/**
 * "Continue with Google" for the mobile app, done in the phone's browser.
 *
 *   1. App opens   GET  /api/auth/google/app-start?challenge=…&return=fashiontally://google-auth
 *                  → we send the browser to Google's sign-in page (the website's Google client).
 *   2. Google posts POST /api/auth/google/app-callback  (id_token + state)
 *                  → we check the token, create/log in the account, and make a one-time code,
 *                    then send the browser back to the app: fashiontally://google-auth?code=…
 *   3. App calls   POST /api/auth/google/app-exchange { code, verifier }
 *                  → the code only works with the secret ("verifier") that never left the app,
 *                    so another app that catches the link can't use it. Returns the login.
 *
 * Needs, in Google Cloud → the website's OAuth client (GOOGLE_CLIENT_ID):
 *   Authorized redirect URI: https://backend.fashiontally.com/api/auth/google/app-callback
 * Optional env: GOOGLE_APP_REDIRECT_URI to override that address (e.g. for local testing).
 */

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { finishGoogleLogin, allowedGoogleAudiences, oauthClient } = require('./googleAuthController');

const CODE_TTL_MS = 5 * 60 * 1000;
const STATE_TTL = '10m';
// Only links back into our own app (release build, or the Expo dev build)
const RETURN_URL_OK = /^(fashiontally|exp\+fashiontally-app):\/\/[\w\-./]*$/i;
const CHALLENGE_OK = /^[A-Za-z0-9_-]{43}$/; // base64url SHA-256

// One-time codes live in memory for 5 minutes (one backend process under pm2)
const codes = new Map();
const sweep = () => {
  const now = Date.now();
  for (const [code, entry] of codes) if (entry.expires < now) codes.delete(code);
};

const log = (...args) => console.log('[googleApp]', ...args);

const LIVE_REDIRECT = 'https://backend.fashiontally.com/api/auth/google/app-callback';

// Must match "Authorized redirect URIs" in Google Cloud exactly (https, no port).
// Behind nginx the backend itself sees plain http on localhost, so only a real
// local test (http://localhost:5000 from this PC) uses http; everything else is the live https address.
const redirectUri = (req) => {
  if (process.env.GOOGLE_APP_REDIRECT_URI) return process.env.GOOGLE_APP_REDIRECT_URI.trim();
  const forwardedHost = String(req.get('x-forwarded-host') || '').split(',')[0].trim();
  const host = forwardedHost || String(req.get('host') || '');
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) && !req.get('x-forwarded-for');
  if (local) return `http://${host}/api/auth/google/app-callback`;
  if (/^[\w.-]+\.[a-z]{2,}$/i.test(host)) return `https://${host}/api/auth/google/app-callback`;
  return LIVE_REDIRECT;
};

const base64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Small page that sends the browser back into the app (with a button if it doesn't jump by itself) */
const backToAppPage = (res, url, title) => {
  const safe = escapeHtml(url);
  res
    .status(200)
    .set('Cache-Control', 'no-store')
    .type('html')
    .send(`<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="0;url=${safe}">
<title>FashionTally</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
    font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#050505;color:#f3f3f1;text-align:center}
  .box{padding:24px} h1{font-size:20px;font-weight:600;margin:0 0 8px} p{color:#a6a6a2;margin:0 0 20px}
  a{display:inline-block;padding:14px 26px;border-radius:999px;background:#16988d;color:#fff;text-decoration:none;font-weight:500}
</style></head><body><div class="box">
<h1>${escapeHtml(title)}</h1><p>Going back to the FashionTally app…</p>
<a href="${safe}">Open FashionTally</a></div>
<script>location.replace(${JSON.stringify(url)});</script>
</body></html>`);
};

const withParams = (url, params) => `${url}${url.includes('?') ? '&' : '?'}${new URLSearchParams(params)}`;

// ── 1. Start: send the browser to Google ─────────────────────────
const googleAppStart = (req, res) => {
  const challenge = String(req.query.challenge || '');
  const returnUrl = String(req.query.return || 'fashiontally://google-auth');
  const deviceId = String(req.query.deviceId || '').trim().slice(0, 100);

  if (!CHALLENGE_OK.test(challenge) || !RETURN_URL_OK.test(returnUrl)) {
    log('⛔ start refused: bad challenge or return link');
    return res.status(400).send('Bad request');
  }
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.JWT_SECRET) {
    log('⛔ GOOGLE_CLIENT_ID or JWT_SECRET missing');
    return res.status(500).send('Google sign-in is not set up on the server');
  }

  const nonce = base64url(crypto.randomBytes(16));
  const state = jwt.sign({ c: challenge, r: returnUrl, n: nonce, d: deviceId, p: 'google-app' }, process.env.JWT_SECRET, {
    expiresIn: STATE_TTL,
  });

  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(req),
    response_type: 'id_token',
    response_mode: 'form_post',
    scope: 'openid email profile',
    nonce,
    state,
    prompt: 'select_account',
  }).toString();

  log(`→ start: sending browser to Google (redirect ${redirectUri(req)})`);
  res.redirect(302, url.toString());
};

// ── 2. Callback: Google posts the ID token here ──────────────────
const googleAppCallback = async (req, res) => {
  let state;
  try {
    state = jwt.verify(String(req.body?.state || ''), process.env.JWT_SECRET);
    if (state?.p !== 'google-app' || !RETURN_URL_OK.test(state.r)) throw new Error('wrong state');
  } catch (e) {
    log('⛔ callback: state missing/expired —', e.message);
    return res.status(400).send('This sign-in link has expired. Please go back to the app and try again.');
  }

  const back = (params, title) => backToAppPage(res, withParams(state.r, params), title);

  if (req.body?.error || !req.body?.id_token) {
    log('↪ callback: cancelled at Google —', req.body?.error || 'no id_token');
    return back({ error: 'cancelled' }, 'Sign-in cancelled');
  }

  try {
    const ticket = await oauthClient.verifyIdToken({
      idToken: String(req.body.id_token),
      audience: allowedGoogleAudiences(),
    });
    const p = ticket.getPayload();
    if (!p?.email || p.nonce !== state.n) throw new Error('nonce or email mismatch');

    // Saved on new accounts (same as the website / email sign-up)
    req.body.deviceId = state.d || undefined;
    req.body.platform = 'app';
    const result = await finishGoogleLogin(req, {
      googleUid: p.sub,
      userEmail: p.email,
      userName: p.name || '',
      userPicture: p.picture || '',
      emailVerified: p.email_verified,
    });

    sweep();
    const code = base64url(crypto.randomBytes(32));
    codes.set(code, { result, challenge: state.c, expires: Date.now() + CODE_TTL_MS });
    log(`✅ callback: ${p.email} signed in (${result.isNewUser ? 'new account' : 'existing'}) — sending back to app`);
    return back({ code }, 'Signed in');
  } catch (e) {
    log('⛔ callback failed —', e.message);
    const reason = e.status === 403 ? 'disabled' : 'failed';
    return back({ error: reason }, 'Sign-in failed');
  }
};

// ── 3. Exchange: the app swaps the code (+ its secret) for the login ──
const googleAppExchange = (req, res) => {
  sweep();
  const code = String(req.body?.code || '');
  const verifier = String(req.body?.verifier || '');
  const entry = codes.get(code);

  if (!entry) {
    log('⛔ exchange: unknown or expired code');
    return res.status(400).json({ success: false, error: 'This sign-in has expired. Please try again.' });
  }
  const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
  if (verifier.length < 43 || challenge !== entry.challenge) {
    log('⛔ exchange: verifier does not match');
    return res.status(400).json({ success: false, error: 'Sign-in could not be confirmed. Please try again.' });
  }

  codes.delete(code); // one use only
  log(`✅ exchange: logged in ${entry.result.user?.email || ''} on the app`);
  res.json({ success: true, ...entry.result });
};

module.exports = { googleAppStart, googleAppCallback, googleAppExchange };
