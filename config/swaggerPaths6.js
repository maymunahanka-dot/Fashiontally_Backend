// ─── App & website routes that were missing from the docs ────────────────────
// Sign-in extras, scan lookup, payments, system settings, AI assistant,
// Fashion Refab, Refer & Earn and the email unsubscribe link.

// Small helpers so each route stays short
const bearer = [{ bearerAuth: [] }];
const admin = [{ bearerAuth: [] }]; // admin JWT from POST /api/admin/login
const open = []; // no token needed

const pathParam = (name, description) => ({ in: 'path', name, required: true, schema: { type: 'string' }, ...(description ? { description } : {}) });
const query = (name, description, schema = { type: 'string' }) => ({ in: 'query', name, required: false, schema, ...(description ? { description } : {}) });
const json = (properties, required) => ({
  required: true,
  content: { 'application/json': { schema: { type: 'object', ...(required ? { required } : {}), properties } } },
});
const ok = (description = 'Success') => ({ 200: { description } });

const S = { type: 'string' };
const N = { type: 'number' };
const B = { type: 'boolean' };

// The Meta ad fields the website/app may send on sign-up (see services/metaCapi.js)
const metaSignupFields = {
  platform: { type: 'string', enum: ['web', 'app'], example: 'web', description: 'Where the person is signing up. Saved as signupSource.' },
  fbc: { type: 'string', example: 'fb.1.1712345678901.IwAR0abc', description: 'Meta ad click id (_fbc cookie or built from ?fbclid). Shows the person came from a Meta ad.' },
  fbp: { type: 'string', example: 'fb.1.1712345678901.123456789', description: 'Meta browser id (_fbp cookie).' },
};

// What a new account gets back so the website can send the same events from the browser (Meta counts them once)
const metaReply = {
  type: 'object',
  nullable: true,
  description: 'Only for a brand-new account. Event ids for CompleteRegistration and StartTrial, used by the Meta pixel to avoid double counting.',
  properties: {
    registrationEventId: { type: 'string', example: 'reg_665f1c2ab1234567890abcd' },
    trialEventId: { type: 'string', example: 'trial_665f1c2ab1234567890abcd' },
  },
};

const paths6 = {

  // ── Auth: Google sign-in for the mobile app (done in the phone's browser) ──
  '/api/auth/google/app-start': {
    get: {
      summary: 'App Google sign-in, step 1: open Google',
      tags: ['Auth'], security: open,
      description: 'The app opens this in the phone browser. It redirects to Google\'s sign-in page.',
      parameters: [
        { ...query('challenge', 'base64url SHA-256 of the app\'s secret verifier (43 characters)'), required: true },
        { ...query('return', 'Where to send the browser back to. Must be fashiontally:// or exp+fashiontally-app://'), required: true },
        query('deviceId', 'Device id, used for referral and abuse checks'),
      ],
      responses: { 302: { description: 'Redirect to Google' }, 400: { description: 'Bad challenge or return address' }, 500: { description: 'Server error' } },
    },
  },
  '/api/auth/google/app-callback': {
    post: {
      summary: 'App Google sign-in, step 2: Google posts back here',
      tags: ['Auth'], security: open,
      description: 'Called by Google, not by the app. Checks the Google token, creates or logs in the account, then redirects the browser back into the app with a one-time code.',
      requestBody: { required: true, content: { 'application/x-www-form-urlencoded': { schema: { type: 'object', properties: { id_token: S, state: S, error: S } } } } },
      responses: { 302: { description: 'Redirect back into the app with ?code=…' }, 400: { description: 'Expired or bad sign-in' } },
    },
  },
  '/api/auth/google/app-exchange': {
    post: {
      summary: 'App Google sign-in, step 3: swap the code for a login',
      tags: ['Auth'], security: open,
      requestBody: json({ code: { type: 'string', description: 'One-time code from the redirect' }, verifier: { type: 'string', description: 'The secret the challenge was made from' } }, ['code', 'verifier']),
      responses: {
        200: {
          description: 'Logged in — returns token, user, isNewUser and meta',
          content: { 'application/json': { schema: { type: 'object', properties: { token: S, isNewUser: B, user: { type: 'object' }, meta: metaReply } } } },
        },
        400: { description: 'Code expired or could not be confirmed' },
      },
    },
  },

  // ── Auth: human check + email OTP ──
  '/api/auth/human-check': {
    get: {
      summary: 'Is the Cloudflare Turnstile human check switched on?',
      tags: ['Auth'], security: open,
      description: 'The website calls this to know whether it must show the Turnstile box before sending an OTP.',
      responses: ok('{ success, enabled, state, appMustSendToken }'),
    },
  },
  '/api/auth/verify-email-otp': {
    post: {
      summary: 'Check the 6-digit email code',
      tags: ['Auth'], security: open,
      description: 'Rate limited. On success returns verificationToken; send it as emailVerificationToken with /api/auth/signup.',
      requestBody: json({ email: { type: 'string', example: 'jane@example.com' }, otp: { type: 'string', example: '123456' } }, ['email', 'otp']),
      responses: { 200: { description: '{ success, verificationToken }' }, 400: { description: 'Wrong or expired code (with attemptsLeft)' }, 429: { description: 'Too many tries' }, 500: { description: 'Server error' } },
    },
  },

  // ── Auth: reset password from the email link ──
  '/api/auth/reset-password': {
    get: {
      summary: 'Reset password page (HTML) opened from the email link',
      tags: ['Auth'], security: open,
      parameters: [{ ...query('token', 'Reset token from the email'), required: true }],
      responses: { 200: { description: 'HTML page with the new-password form' }, 400: { description: 'Missing or expired token' } },
    },
    post: {
      summary: 'Save the new password',
      tags: ['Auth'], security: open,
      requestBody: json({ token: S, newPassword: S, confirmPassword: S }, ['token', 'newPassword', 'confirmPassword']),
      responses: { 200: { description: 'Password changed' }, 400: { description: 'Token expired or passwords do not match' }, 500: { description: 'Server error' } },
    },
  },

  // ── User ──
  '/api/user/create': {
    post: {
      summary: 'Create a user record',
      tags: ['User'], security: bearer,
      requestBody: json({ name: S, email: S, phone: S, country: S }),
      responses: { 201: { description: 'Created' }, 500: { description: 'Server error' } },
    },
  },
  '/api/user/language': {
    put: {
      summary: 'Save the user\'s language (used for emails and push)',
      tags: ['User'], security: bearer,
      requestBody: json({ language: { type: 'string', enum: ['en', 'fr'], example: 'fr' } }, ['language']),
      responses: { 200: { description: 'Saved' }, 400: { description: 'Unsupported language' }, 500: { description: 'Server error' } },
    },
  },

  // ── Campaign ──
  '/api/campaign/edit/{id}': {
    put: {
      summary: 'Edit a campaign', tags: ['Campaign'],
      parameters: [pathParam('id')],
      requestBody: json({ title: S, message: S, status: S }),
      responses: { 200: { description: 'Updated' }, 500: { description: 'Server error' } },
    },
  },
  '/api/campaign/delete/{id}': {
    delete: { summary: 'Delete a campaign', tags: ['Campaign'], parameters: [pathParam('id')], responses: { 200: { description: 'Deleted' }, 500: { description: 'Server error' } } },
  },

  // ── Appointment: days the business is closed ──
  '/api/appointment/blocked-days': {
    get: {
      summary: 'Get the days no appointments can be booked',
      tags: ['Appointment'], security: bearer,
      responses: { 200: { description: 'Blocked dates and the weekend setting' }, 500: { description: 'Server error' } },
    },
    put: {
      summary: 'Save the days no appointments can be booked',
      tags: ['Appointment'], security: bearer,
      requestBody: json({ dates: { type: 'array', items: { type: 'string', example: '2026-12-25' } }, blockWeekends: B }),
      responses: { 200: { description: 'Saved' }, 500: { description: 'Server error' } },
    },
  },

  // ── Brand setting ──
  '/api/brand-setting/exchange-rate': {
    get: {
      summary: 'Currency exchange rates (per 1 USD), refreshed hourly',
      tags: ['Brand Setting'], security: open,
      responses: { 200: { description: '{ usdToNgn, rates: { NGN, XOF, ... }, updatedAt }' }, 502: { description: 'Could not load the rate' } },
    },
  },

  // ── Smart Scan: find a stock item by its QR code / barcode ──
  '/api/inventory/code/{code}': {
    get: {
      summary: 'Smart Scan: find an inventory item by its QR code or barcode',
      tags: ['Inventory'], security: bearer,
      description: 'Used by Smart Scan (web and app). Matches the item\'s `barcode` field (not case sensitive) inside the signed-in business. To record a sale after scanning, lower the quantity with PUT /api/inventory/edit/{id}.',
      parameters: [pathParam('code', 'The scanned QR / barcode value')],
      responses: { 200: { description: 'The matching inventory item' }, 400: { description: 'No code given' }, 404: { description: 'No item has this code' }, 500: { description: 'Server error' } },
    },
  },

  // ── SMS (admin) ──
  '/api/sms/edit/{id}': {
    put: { summary: 'Edit an SMS record', tags: ['SMS'], security: admin, parameters: [pathParam('id')], requestBody: json({ message: S, status: S }), responses: { 200: { description: 'Updated' }, 500: { description: 'Server error' } } },
  },
  '/api/sms/delete/{id}': {
    delete: { summary: 'Delete an SMS record', tags: ['SMS'], security: admin, parameters: [pathParam('id')], responses: { 200: { description: 'Deleted' }, 500: { description: 'Server error' } } },
  },

  // ── Payment ──
  '/api/payment/edit/{id}': {
    put: { summary: 'Edit a payment record', tags: ['Payment'], security: bearer, parameters: [pathParam('id')], requestBody: json({ status: S, amount: N }), responses: { 200: { description: 'Updated' }, 404: { description: 'Not found' }, 500: { description: 'Server error' } } },
  },
  '/api/payment/get-by-email/{email}': {
    get: { summary: 'Payments for an email (same as /api/payment/list)', tags: ['Payment'], security: bearer, parameters: [pathParam('email')], responses: { 200: { description: 'List of payments' }, 500: { description: 'Server error' } } },
  },
  '/api/payment/flutterwave/verify': {
    post: {
      summary: 'Check a Flutterwave payment and turn on the plan',
      tags: ['Payment'], security: [{ bearerAuth: [] }, {}],
      description: 'Token is optional (pay link payments have none). The server re-checks the payment with Flutterwave before giving the plan. Also sends the Meta Purchase / Subscribe event when switched on.',
      requestBody: json({ transactionId: S, txRef: S, planType: { type: 'string', example: 'GROWTH' }, status: S }),
      responses: { 200: { description: 'Payment confirmed, plan updated' }, 400: { description: 'Missing ids or payment failed' }, 503: { description: 'Flutterwave not set up' } },
    },
  },
  '/api/payment/flutterwave/status': {
    get: {
      summary: 'Has this Flutterwave payment been applied yet?',
      tags: ['Payment'], security: open,
      parameters: [query('transactionId'), query('txRef')],
      responses: { 200: { description: 'Payment status' }, 500: { description: 'Server error' } },
    },
  },
  '/api/payment/flutterwave/webhook': {
    post: {
      summary: 'Flutterwave webhook',
      tags: ['Payment'], security: open,
      description: 'Called by Flutterwave only. Checked with the verif-hash header.',
      requestBody: json({ event: S, data: { type: 'object' } }),
      responses: { 200: { description: 'Received' }, 401: { description: 'Bad signature' }, 500: { description: 'Server error' } },
    },
  },
  '/api/payment/paystack/verify': {
    post: {
      summary: 'Check a Paystack payment and turn on the plan',
      tags: ['Payment'], security: [{ bearerAuth: [] }, {}],
      description: 'Token is optional (pay link payments have none). Also sends the Meta Purchase / Subscribe event when switched on.',
      requestBody: json({ reference: S, txRef: S, planType: { type: 'string', example: 'GROWTH' } }),
      responses: { 200: { description: 'Payment confirmed, plan updated' }, 400: { description: 'Missing reference or payment failed' }, 503: { description: 'Paystack not set up' } },
    },
  },
  '/api/payment/paystack/webhook': {
    post: {
      summary: 'Paystack webhook',
      tags: ['Payment'], security: open,
      description: 'Called by Paystack only. Checked with the x-paystack-signature header.',
      requestBody: json({ event: S, data: { type: 'object' } }),
      responses: { 200: { description: 'Received' }, 401: { description: 'Bad signature' } },
    },
  },

  // ── Pay link (pay for the plan on the website from the app) ──
  '/api/pay-link/create': {
    post: {
      summary: 'Make a 30-minute link to the website pay page',
      tags: ['Payment'], security: bearer,
      description: 'A team member\'s link pays for the owner\'s account. Body is optional: purpose "ai-credits" links to the AI credit packs page (/pay-credits) instead of the plans page (/pay).',
      requestBody: { required: false, content: { 'application/json': { schema: { type: 'object', properties: { purpose: { type: 'string', enum: ['plan', 'ai-credits'] } } } } } },
      responses: { 200: { description: '{ url, expiresAt }' }, 404: { description: 'User not found' }, 500: { description: 'Server error' } },
    },
  },
  '/api/pay-link/{token}': {
    get: {
      summary: 'Open a pay link (who is paying and their plan)',
      tags: ['Payment'], security: open,
      parameters: [pathParam('token')],
      responses: { 200: { description: 'Account and plan summary' }, 404: { description: 'Link not found' }, 410: { description: 'Link expired or used' }, 500: { description: 'Server error' } },
    },
  },
  '/api/pay-link/{token}/ai-credits': {
    get: {
      summary: 'AI credits left and packs for sale (the /pay-credits page opened from the app)',
      tags: ['Payment', 'AI Assistant'], security: open,
      description: 'The link token stands in for a login, for the business owner the link was made for. Same reply as GET /api/ai/credits.',
      parameters: [pathParam('token')],
      responses: { 200: { description: '{ usage, planCredits, trialCredits, packs }' }, 410: { description: 'Link expired' }, 500: { description: 'Server error' } },
    },
  },
  '/api/pay-link/{token}/ai-credits/verify': {
    post: {
      summary: 'Confirm an AI credit pack payment made on the /pay-credits page',
      tags: ['Payment', 'AI Assistant'], security: open,
      description: 'Same as POST /api/ai/credits/verify, with the link token instead of a login. The server checks the payment with the gateway itself.',
      parameters: [pathParam('token')],
      requestBody: json({ gateway: S, reference: S, transactionId: S }),
      responses: { 200: { description: '{ pending, added, alreadyProcessed, usage }' }, 400: { description: 'Not a valid credits payment' }, 410: { description: 'Link expired' }, 502: { description: 'Could not confirm yet' } },
    },
  },

  // ── Subscription cancelation ──
  '/api/subscription-cancelation/edit/{id}': {
    put: { summary: 'Edit a cancelation record', tags: ['Subscription Cancelation'], parameters: [pathParam('id')], requestBody: json({ reason: S, status: S }), responses: { 200: { description: 'Updated' }, 404: { description: 'Not found' }, 500: { description: 'Server error' } } },
  },
  '/api/subscription-cancelation/delete/{id}': {
    delete: { summary: 'Delete a cancelation record', tags: ['Subscription Cancelation'], parameters: [pathParam('id')], responses: { 200: { description: 'Deleted' }, 500: { description: 'Server error' } } },
  },

  // ── System setting ──
  '/api/system-setting/create': {
    post: { summary: 'Create a system setting', tags: ['System Setting'], security: admin, requestBody: json({ id: S }), responses: { 201: { description: 'Created' }, 500: { description: 'Server error' } } },
  },
  '/api/system-setting/edit/{id}': {
    put: { summary: 'Edit a system setting', tags: ['System Setting'], security: admin, parameters: [pathParam('id')], requestBody: json({}), responses: { 200: { description: 'Updated' }, 404: { description: 'Not found' }, 500: { description: 'Server error' } } },
  },
  '/api/system-setting/delete/{id}': {
    delete: { summary: 'Delete a system setting', tags: ['System Setting'], security: admin, parameters: [pathParam('id')], responses: { 200: { description: 'Deleted' }, 500: { description: 'Server error' } } },
  },
  '/api/system-setting/version-check': {
    get: {
      summary: 'Does this app version have to update?',
      tags: ['System Setting'], security: open,
      description: 'Called by the mobile app on launch.',
      parameters: [query('version', 'App version, e.g. 2.3.0')],
      responses: ok('{ forceUpdate, needsUpdate, minimumVersion, updateMessage, storeUrlAndroid, storeUrlIos }'),
    },
  },
  '/api/system-setting/force-update': {
    get: { summary: 'Read the force-update setting', tags: ['System Setting'], security: admin, responses: { 200: { description: 'Force-update setting' }, 500: { description: 'Server error' } } },
    put: {
      summary: 'Change the force-update setting', tags: ['System Setting'], security: admin,
      requestBody: json({ forceUpdate: B, minimumVersion: { type: 'string', example: '2.3.0' }, updateMessage: S, storeUrlAndroid: S, storeUrlIos: S }),
      responses: { 200: { description: 'Saved' }, 500: { description: 'Server error' } },
    },
  },

  // ── Customer service ──
  '/api/cs-auth/update-pin': {
    put: { summary: 'Change the customer service PIN', tags: ['Customer Service'], security: admin, requestBody: json({ newPin: S }, ['newPin']), responses: { 200: { description: 'Changed' }, 400: { description: 'Bad PIN' }, 500: { description: 'Server error' } } },
  },

  // ── AI assistant ──
  '/api/ai/chat': {
    post: {
      summary: 'Send a message to the AI assistant',
      tags: ['AI Assistant'], security: bearer,
      description: 'Costs 1 AI credit (402 AI_NO_CREDITS when none are left). Rate limited. The AI can read the business data and suggest actions (create client, order, invoice, appointment, stock…). Actions come back as draft cards; nothing is saved until the user confirms (see /api/ai/chat/action). Replies in the user\'s language.\n\nPhotos: apps that send features: ["photos"] may add up to 3 photos (JPG/PNG/WEBP as data URLs, max 4 MB each; the message may then be empty). The photos are saved to Cloudinary and numbered per chat (photo 1, 2…). The AI can read a paper (measurements, client details, orders) and draft the records, or put a photo on a new design, feedback, order or stock item. Cards with a photo have an image link.',
      requestBody: json({
        message: { type: 'string', example: 'Who still owes me?' },
        chatId: { type: 'string', description: 'Continue this chat. Leave out to use the current one.' },
        photos: { type: 'array', maxItems: 3, items: { type: 'string', example: 'data:image/jpeg;base64,/9j/4AAQ…' }, description: 'Needs features: ["photos"].' },
        features: { type: 'array', items: { type: 'string', enum: ['photos'] }, description: 'What this app can show. "photos" turns on photos and the design / feedback cards.' },
      }),
      responses: { 200: { description: 'AI reply, with any draft action cards, and images (links of the saved photos)' }, 400: { description: 'Empty or too long message, or a bad photo (code AI_BAD_PHOTO)' }, 402: { description: 'No AI credits left (code AI_NO_CREDITS)' }, 429: { description: 'Too many messages' }, 503: { description: 'AI not set up' } },
    },
    get: { summary: 'Get the current AI chat', tags: ['AI Assistant'], security: bearer, responses: { 200: { description: 'Chat messages' }, 500: { description: 'Server error' } } },
  },
  '/api/ai/chat/new': {
    post: { summary: 'Start a new, empty AI chat', tags: ['AI Assistant'], security: bearer, responses: { 200: { description: 'New chat' }, 500: { description: 'Server error' } } },
  },
  '/api/ai/chat/action': {
    post: {
      summary: 'Tell the AI the user confirmed or cancelled a draft card',
      tags: ['AI Assistant'], security: bearer,
      requestBody: json({ actionId: S, status: { type: 'string', enum: ['confirmed', 'cancelled', 'failed'] }, error: { type: 'string', description: 'Why it failed, if it did' } }, ['actionId', 'status']),
      responses: { 200: { description: 'Saved' }, 400: { description: 'Bad status' }, 404: { description: 'Action not found' }, 500: { description: 'Server error' } },
    },
  },
  '/api/ai/plan-credits': {
    get: { summary: 'Monthly AI credits per plan (public)', description: 'For the pricing cards on the home, pay and subscription pages. Set by the admin; cached for 60 seconds.', tags: ['AI Assistant'], security: [], responses: { 200: { description: '{ plans: { STARTER, GROWTH, PROFESSIONAL }, trial }' } } },
  },
  '/api/ai/credits': {
    get: {
      summary: 'AI credits of the business and the packs that can be bought',
      tags: ['AI Assistant'], security: bearer,
      description: '1 credit = 1 message. Monthly plan credits: Starter 100, Growth 300, Professional 500 (trial 30). Bought credits never expire and are used after the plan credits. Team members share the owner\'s credits.',
      responses: { 200: { description: '{ usage: { remaining, planCredits, planLeft, bought, resetsAt, ... }, planCredits, trialCredits, packs: [{ id, credits, price }] }' }, 500: { description: 'Server error' } },
    },
  },
  '/api/ai/credits/verify': {
    post: {
      summary: 'Add a credit pack after paying on the website',
      tags: ['AI Assistant'], security: bearer,
      description: 'The server checks the payment with Paystack or Flutterwave. The reference must be aicredits-{userKey}-{P100|P500}-{timestamp}, paid in NGN, at least the pack price, by this business. Safe to call twice. The gateway webhooks also add the credits.',
      requestBody: json({ gateway: { type: 'string', enum: ['paystack', 'flutterwave'] }, reference: { type: 'string', example: 'aicredits-jane.example.com-P100-1765000000000' }, transactionId: { type: 'string', description: 'Flutterwave only' } }, ['gateway', 'reference']),
      responses: { 200: { description: '{ pending, added, alreadyProcessed, usage }' }, 400: { description: 'Not a valid credits payment' }, 502: { description: 'Could not confirm yet (credits come via the webhook)' }, 503: { description: 'Gateway not set up' } },
    },
  },
  '/api/ai/usage': {
    get: { summary: 'AI credits left for this business (same as usage in /api/ai/credits)', tags: ['AI Assistant'], security: bearer, responses: { 200: { description: 'Usage numbers' }, 500: { description: 'Server error' } } },
  },

  // ── Fashion Refab (leftover fabric marketplace) ──
  '/api/refab/listings': {
    get: {
      summary: 'Public list of fabric listings',
      tags: ['Refab'], security: open,
      parameters: [query('q', 'Search words'), query('fabric'), query('city'), query('price', 'Price band'), query('sort', 'newest (default) or price', { type: 'string', example: 'newest' }), query('hideSold', 'true to hide sold items'), query('page', 'Page number', { type: 'integer', example: 1 })],
      responses: { 200: { description: 'Listings and paging' }, 500: { description: 'Server error' } },
    },
  },
  '/api/refab/listings/{id}': {
    get: { summary: 'One public listing', tags: ['Refab'], security: open, parameters: [pathParam('id')], responses: { 200: { description: 'Listing' }, 404: { description: 'Not found' } } },
  },
  '/api/refab/listings/{id}/track': {
    post: { summary: 'Count a view or a contact tap', tags: ['Refab'], security: open, parameters: [pathParam('id')], requestBody: json({ event: { type: 'string', enum: ['view', 'contact'] } }, ['event']), responses: { 200: { description: 'Counted' }, 400: { description: 'Bad event' } } },
  },
  '/api/refab/listings/{id}/report': {
    post: { summary: 'Report a listing', tags: ['Refab'], security: open, parameters: [pathParam('id')], requestBody: json({ reason: { type: 'string', maxLength: 300 } }), responses: { 200: { description: 'Reported' }, 404: { description: 'Not found' } } },
  },
  '/api/refab/mine': {
    get: { summary: 'My own listings', tags: ['Refab'], security: bearer, responses: { 200: { description: 'Listings' }, 500: { description: 'Server error' } } },
  },
  '/api/refab': {
    post: {
      summary: 'Create a listing', tags: ['Refab'], security: bearer,
      requestBody: json({
        title: S, fabric: S, colours: { type: 'array', items: S }, quantity: S, price: N, description: S,
        images: { type: 'array', items: { type: 'string', description: 'Image URL' } }, city: S, area: S, phone: S, pickupOnly: B,
      }, ['title', 'fabric', 'quantity', 'price', 'city', 'area', 'phone']),
      responses: { 201: { description: 'Created' }, 400: { description: 'Missing or bad fields' }, 500: { description: 'Server error' } },
    },
  },
  '/api/refab/{id}': {
    put: {
      summary: 'Edit my listing', tags: ['Refab'], security: bearer, parameters: [pathParam('id')],
      requestBody: json({ title: S, fabric: S, colours: { type: 'array', items: S }, quantity: S, price: N, description: S, images: { type: 'array', items: S }, city: S, area: S, phone: S, pickupOnly: B, status: { type: 'string', enum: ['available', 'reserved', 'sold'] } }),
      responses: { 200: { description: 'Updated' }, 400: { description: 'Bad fields' }, 404: { description: 'Not found' } },
    },
    delete: { summary: 'Delete my listing', tags: ['Refab'], security: bearer, parameters: [pathParam('id')], responses: { 200: { description: 'Deleted' }, 404: { description: 'Not found' } } },
  },
  '/api/refab/{id}/status': {
    patch: { summary: 'Mark my listing available, reserved or sold', tags: ['Refab'], security: bearer, parameters: [pathParam('id')], requestBody: json({ status: { type: 'string', enum: ['available', 'reserved', 'sold'] } }, ['status']), responses: { 200: { description: 'Updated' }, 400: { description: 'Bad status' }, 404: { description: 'Not found' } } },
  },

  // ── Refer & Earn (user side) ──
  '/api/referral/check/{code}': {
    get: { summary: 'Is this referral code real? (shows the referrer\'s first name)', tags: ['Referral'], security: open, parameters: [pathParam('code')], responses: ok('{ success, data: { valid, code, name } }') },
  },
  '/api/referral/click': {
    post: { summary: 'Count a click on a referral link', tags: ['Referral'], security: open, requestBody: json({ code: S }, ['code']), responses: ok('Counted') },
  },
  '/api/referral/me': {
    get: { summary: 'My referral code, people I referred, rewards and payouts', tags: ['Referral'], security: bearer, responses: ok('Referral dashboard data') },
  },
  '/api/referral/bank': {
    put: { summary: 'Save the bank account rewards are paid to', tags: ['Referral'], security: bearer, requestBody: json({ bankName: S, accountNumber: { type: 'string', example: '0123456789', description: '10 digits' }, accountName: S }, ['bankName', 'accountNumber', 'accountName']), responses: { 200: { description: 'Saved' }, 400: { description: 'Bad bank details' } } },
  },
  '/api/referral/payout': {
    post: { summary: 'Ask to be paid my available rewards', tags: ['Referral'], security: bearer, responses: { 201: { description: 'Payout requested' }, 400: { description: 'Below the minimum, or no bank details' } } },
  },

  // ── Email unsubscribe link (in marketing emails) ──
  '/api/email/unsubscribe': {
    get: {
      summary: 'Unsubscribe page (HTML) from the email link',
      tags: ['Email'], security: open,
      parameters: [{ ...query('e', 'Email address'), required: true }, { ...query('t', 'Signed token for that email'), required: true }],
      responses: { 200: { description: 'HTML "you are unsubscribed" page' }, 500: { description: 'Server error' } },
    },
    post: {
      summary: 'One-click unsubscribe (List-Unsubscribe-Post, used by Gmail etc.)',
      tags: ['Email'], security: open,
      parameters: [{ ...query('e', 'Email address'), required: true }, { ...query('t', 'Signed token for that email'), required: true }],
      responses: { 200: { description: 'ok' }, 500: { description: 'Server error' } },
    },
  },

  // ── Test ──
  '/api/test-auth': {
    get: { summary: 'Check that a token works', tags: ['Auth'], security: bearer, responses: { 200: { description: '{ success, message, user, effectiveEmail }' }, 401: { description: 'No token or invalid token' } } },
  },
};

module.exports = { paths6, metaSignupFields, metaReply };
