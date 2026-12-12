/**
 * middleware/turnstile.js
 *
 * Cloudflare Turnstile ("verify you are human") check for routes bots abuse:
 * forgot password and sending sign-up codes.
 *
 * - The web page sends the widget's token as `turnstileToken` in the JSON body.
 * - Off until TURNSTILE_SECRET_KEY is set in .env, so deploying this changes nothing by itself.
 * - The mobile app has no widget yet: requests that look like the native app (no Origin
 *   header and a native user agent) are let through and rely on the rate limits instead.
 *   Set TURNSTILE_REQUIRE_ALL=true once the app sends a token too.
 */
const axios = require('axios');

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const NATIVE_UA = /okhttp|CFNetwork|Darwin|Expo|ReactNative/i;

const looksLikeNativeApp = (req) => !req.headers.origin && NATIVE_UA.test(req.headers['user-agent'] || '');

const requireHuman = async (req, res, next) => {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return next();
  if (process.env.TURNSTILE_REQUIRE_ALL !== 'true' && looksLikeNativeApp(req)) return next();

  const token = req.body?.turnstileToken;
  const fail = () =>
    res.status(403).json({
      success: false,
      error: 'Please confirm you are human and try again.',
      message: 'Please confirm you are human and try again.',
      turnstile: true,
    });
  if (!token || typeof token !== 'string' || token.length > 2048) return fail();

  try {
    const { data } = await axios.post(
      VERIFY_URL,
      // No remoteip: behind proxies it can differ from what Cloudflare saw and only adds a way to fail
      new URLSearchParams({ secret, response: token }).toString(),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 8000 }
    );
    if (data?.success) return next();
    console.warn('[turnstile] rejected:', (data?.['error-codes'] || []).join(',') || 'no reason', 'host:', data?.hostname || '-', req.path);
    return fail();
  } catch (error) {
    // Cloudflare unreachable: let the request through, the rate limits still apply
    console.error('[turnstile] verify failed, letting request through:', error.message);
    return next();
  }
};

module.exports = { requireHuman };
