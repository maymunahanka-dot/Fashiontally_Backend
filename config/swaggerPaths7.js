// ─── Admin routes that were missing from the docs ────────────────────────────
// Every route here needs the admin JWT from POST /api/admin/login,
// except where security is set to [] (no token).

const admin = [{ bearerAuth: [] }];
const user = [{ bearerAuth: [] }];
const open = [];

const pathParam = (name, description) => ({ in: 'path', name, required: true, schema: { type: 'string' }, ...(description ? { description } : {}) });
const query = (name, description, schema = { type: 'string' }) => ({ in: 'query', name, required: false, schema, ...(description ? { description } : {}) });
const json = (properties, required) => ({
  required: true,
  content: { 'application/json': { schema: { type: 'object', ...(required ? { required } : {}), properties } } },
});
const std = (okText = 'Success', extra = {}) => ({ 200: { description: okText }, 401: { description: 'No admin token or invalid token' }, ...extra, 500: { description: 'Server error' } });

const S = { type: 'string' };
const N = { type: 'number' };
const B = { type: 'boolean' };
const userType = pathParam('userType', 'Which list the account is in (e.g. user or team member)');
const userId = pathParam('id', 'Usually the account email (any case)');
const lang = { in: 'path', name: 'lang', required: true, schema: { type: 'string', enum: ['en', 'fr'] } };
const tplKey = pathParam('key', 'Template key, e.g. A1');

// A message to a user: push and/or email
const messageFields = {
  title: { type: 'string', maxLength: 120 },
  message: { type: 'string', maxLength: 2000 },
  push: { type: 'boolean', default: true, description: 'Send a push notification' },
  email: { type: 'boolean', default: false, description: 'Also send an email' },
};
// An admin email campaign
const campaignFields = {
  subject: S,
  message: S,
  buttonUrl: { type: 'string', description: 'Optional, must start with http:// or https://' },
};
const emailTemplateFields = { subject: { type: 'string', maxLength: 200 }, preview: { type: 'string', maxLength: 250 }, body: { type: 'string', maxLength: 6000 }, button: { type: 'string', maxLength: 60 } };
const pushTemplateFields = { title: S, body: S };
const dateRange = [query('from', 'Start date (YYYY-MM-DD)'), query('to', 'End date (YYYY-MM-DD)')];

const paths7 = {

  // ── Admin login setup ──
  '/api/admin/has-code': {
    get: { summary: 'Has an admin login code been set up yet?', tags: ['Admin Auth'], security: open, responses: { 200: { description: '{ hasCode }' }, 500: { description: 'Server error' } } },
  },
  '/api/admin/setup': {
    post: {
      summary: 'Create the first admin login code',
      tags: ['Admin Auth'], security: open,
      description: 'Only works while no admin code exists yet.',
      requestBody: json({ code: S, label: S }, ['code']),
      responses: { 200: { description: 'Code saved' }, 400: { description: 'Missing code' }, 403: { description: 'A code already exists' }, 500: { description: 'Server error' } },
    },
  },

  // ── Admin: users ──
  '/api/admin/users/export-emails': {
    get: { summary: 'Download all user emails (CSV)', tags: ['Admin Users'], security: admin, responses: std('CSV file') },
  },
  '/api/admin/users/bulk': {
    post: {
      summary: 'Do one action on many accounts',
      tags: ['Admin Users'], security: admin,
      requestBody: json({
        action: { type: 'string', enum: ['activate', 'deactivate', 'notify'] },
        targets: { type: 'array', maxItems: 500, items: { type: 'object', properties: { userType: S, id: S } } },
        notes: S,
        ...messageFields,
      }, ['action', 'targets']),
      responses: std('Done, with counts', { 400: { description: 'Bad action or no targets' } }),
    },
  },
  '/api/admin/users/details/{userType}/{id}': {
    get: { summary: 'Full details of one account', tags: ['Admin Users'], security: admin, parameters: [userType, userId], responses: std('Account details', { 404: { description: 'Not found' } }) },
  },
  '/api/admin/users/note/{userType}/{id}': {
    post: { summary: 'Add an admin note to an account', tags: ['Admin Users'], security: admin, parameters: [userType, userId], requestBody: json({ note: S }, ['note']), responses: std('Note added', { 400: { description: 'Empty note' }, 404: { description: 'Not found' } }) },
  },
  '/api/admin/users/password-reset/{userType}/{id}': {
    post: { summary: 'Email the user a password reset link', tags: ['Admin Users'], security: admin, parameters: [userType, userId], responses: std('Email sent', { 400: { description: 'Account has no email' }, 404: { description: 'Not found' }, 429: { description: 'Sent too recently' } }) },
  },
  '/api/admin/users/notify/{userType}/{id}': {
    post: { summary: 'Send one user a push and/or email', tags: ['Admin Users'], security: admin, parameters: [userType, userId], requestBody: json(messageFields, ['title', 'message']), responses: std('Sent', { 400: { description: 'Missing title or message' }, 404: { description: 'Not found' } }) },
  },

  // ── Admin: subscriptions ──
  '/api/admin/subscriptions/history': {
    get: { summary: 'Payment and plan history of one account', tags: ['Admin Subscriptions'], security: admin, parameters: [{ ...query('email'), required: true }], responses: std('History', { 400: { description: 'Missing email' }, 404: { description: 'Not found' } }) },
  },
  '/api/admin/subscriptions/recover-payment': {
    post: {
      summary: 'Apply a Flutterwave payment that did not reach the account',
      tags: ['Admin Subscriptions'], security: admin,
      description: 'Re-checks the transaction with Flutterwave, then gives the plan.',
      requestBody: json({ transactionId: S, email: S, planType: { type: 'string', example: 'GROWTH' } }, ['transactionId']),
      responses: std('Payment applied', { 400: { description: 'Missing id or payment not successful' } }),
    },
  },
  '/api/admin/subscriptions/record-payment': {
    post: {
      summary: 'Record a payment made outside the app (bank transfer, cash…)',
      tags: ['Admin Subscriptions'], security: admin,
      requestBody: json({
        email: S, planType: { type: 'string', example: 'GROWTH' }, billingCycle: { type: 'string', enum: ['monthly', 'yearly'] },
        amount: N, method: { type: 'string', example: 'bank_transfer' }, reference: S, notes: S, paidAt: { type: 'string', format: 'date-time' }, batchId: S,
      }, ['email', 'planType', 'amount']),
      responses: std('Payment recorded, plan updated', { 400: { description: 'Missing fields' }, 404: { description: 'Account not found' }, 409: { description: 'This reference was already recorded' } }),
    },
  },
  '/api/admin/subscriptions/bulk': {
    post: {
      summary: 'Give free time or record a payment for many accounts',
      tags: ['Admin Subscriptions'], security: admin,
      description: 'Uses the same extra fields as grant-trial (action trial) or record-payment (action payment).',
      requestBody: json({ action: { type: 'string', enum: ['trial', 'payment'] }, emails: { type: 'array', items: S } }, ['action', 'emails']),
      responses: std('Done, with counts', { 400: { description: 'Bad action or no emails' } }),
    },
  },

  // ── Admin: Meta ads ──
  '/api/admin/meta-ads/summary': {
    get: {
      summary: 'Where new users signed up: Meta ads vs other',
      tags: ['Admin Meta Ads'], security: admin,
      description: 'Counted from our own database (signupSource and the saved Meta click id), not from Facebook. Ad clicks and spend are not here.',
      parameters: dateRange,
      responses: std('{ range, all, ads, other, breakdown, trackingStart }', { 400: { description: 'Invalid date range' } }),
    },
  },
  '/api/admin/meta-ads/users': {
    get: {
      summary: 'The users behind the Meta ads numbers',
      tags: ['Admin Meta Ads'], security: admin,
      parameters: [
        ...dateRange,
        query('source', 'ads, other or all', { type: 'string', enum: ['ads', 'other', 'all'] }),
        query('status', 'paid, trial or trial_ended', { type: 'string', enum: ['paid', 'trial', 'trial_ended'] }),
        query('search', 'Name or email'),
        query('page', '', { type: 'integer', example: 1 }),
        query('limit', '', { type: 'integer', example: 50 }),
      ],
      responses: std('{ rows, total, page, limit, pages }', { 400: { description: 'Invalid date range' } }),
    },
  },
  '/api/admin/meta-ads/setup': {
    get: { summary: 'Is the Meta Conversions API ready? (never shows the token)', tags: ['Admin Meta Ads'], security: admin, responses: std('{ tokenSet, dataset, liveTestCode }') },
  },
  '/api/admin/meta-ads/test-event': {
    post: {
      summary: 'Send one test event to Meta and show its reply',
      tags: ['Admin Meta Ads'], security: admin,
      requestBody: json({ testCode: { type: 'string', example: 'TEST12345', description: 'Test code from Meta Events Manager → Test events' } }),
      responses: std('Meta accepted the event', { 400: { description: 'Meta did not accept it (reason in error)' } }),
    },
  },

  // ── Admin: AI usage ──
  '/api/admin/ai-usage': {
    get: { summary: 'AI assistant use and cost across all users', description: 'Totals, use per day, top users (with business, plan and credits left), credit pack sales and purchases, businesses that ran out of credits, and the USD to Naira rate used for cost (AI_USD_TO_NGN, default 1600).', tags: ['Admin AI'], security: admin, parameters: [query('days', 'How many days back (default 30)', { type: 'integer', example: 30 })], responses: std('Usage and cost numbers') },
  },
  '/api/admin/ai-usage/credits': {
    put: { summary: 'Set the monthly AI credits per plan', description: 'Whole numbers from 0 to 100,000. Takes effect straight away for every business (other server processes within 30 seconds).', tags: ['Admin AI'], security: admin, requestBody: json({ STARTER: { type: 'integer', example: 100 }, GROWTH: { type: 'integer', example: 300 }, PROFESSIONAL: { type: 'integer', example: 500 }, TRIAL: { type: 'integer', example: 30 } }, ['STARTER', 'GROWTH', 'PROFESSIONAL', 'TRIAL']), responses: std('Saved numbers', { 400: { description: 'A number is missing or not allowed' } }) },
  },

  // ── Admin: push notifications + the user's inbox ──
  '/api/admin/notifications/send': {
    post: { summary: 'Send a push notification to all users', tags: ['Admin Notifications'], security: admin, requestBody: json({ title: S, body: S }, ['title', 'body']), responses: std('Sent', { 400: { description: 'Missing title or body' } }) },
  },
  '/api/admin/notifications': {
    get: { summary: 'Past broadcasts', tags: ['Admin Notifications'], security: admin, responses: std('List of broadcasts') },
  },
  '/api/admin/notifications/{id}': {
    delete: { summary: 'Delete a broadcast', tags: ['Admin Notifications'], security: admin, parameters: [pathParam('id')], responses: std('Deleted', { 404: { description: 'Not found' } }) },
  },
  '/api/admin/notifications/run-daily': {
    post: { summary: 'Run the daily notifications job now', tags: ['Admin Notifications'], security: admin, responses: std('Job ran') },
  },
  '/api/admin/notifications/user/list': {
    get: { summary: 'My notification inbox (signed-in user)', tags: ['Notifications'], security: user, responses: std('Inbox items') },
  },
  '/api/admin/notifications/user/read/{id}': {
    put: { summary: 'Mark one inbox item read (signed-in user)', tags: ['Notifications'], security: user, parameters: [pathParam('id')], responses: std('Marked read') },
  },
  '/api/admin/notifications/user/read-all': {
    put: { summary: 'Mark all my inbox items read (signed-in user)', tags: ['Notifications'], security: user, responses: std('All marked read') },
  },

  // ── Admin: email campaigns (sent in daily batches) ──
  '/api/admin/emails/audience': {
    get: { summary: 'How many people each audience would reach', tags: ['Admin Emails'], security: admin, responses: std('Audience counts') },
  },
  '/api/admin/emails/quota': {
    get: { summary: 'Emails left to send today', tags: ['Admin Emails'], security: admin, responses: std('Daily quota') },
  },
  '/api/admin/emails/limits': {
    get: { summary: 'How the 300 emails a day are split (admin campaigns / automated emails)', tags: ['Admin Emails'], security: admin, responses: std('{ admin, auto, total, custom, updatedBy, updatedAt }') },
    put: {
      summary: 'Change the daily email split',
      tags: ['Admin Emails'], security: admin,
      description: 'Whole numbers. The two together cannot be more than the account total (300). Takes effect within 30 seconds on every server.',
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['admin', 'auto'], properties: { admin: { type: 'integer', example: 200 }, auto: { type: 'integer', example: 100 } } } } } },
      responses: { ...std('The new split'), 400: { description: 'Numbers wrong or over the total' } },
    },
  },
  '/api/admin/emails/preview': {
    post: { summary: 'Preview a campaign email (HTML)', tags: ['Admin Emails'], security: admin, requestBody: json({ ...campaignFields, name: { type: 'string', example: 'Ada Okafor', description: 'Name to show in the preview' } }), responses: std('HTML') },
  },
  '/api/admin/emails/test': {
    post: { summary: 'Send a test campaign email to one address', tags: ['Admin Emails'], security: admin, requestBody: json({ to: S, ...campaignFields }, ['to', 'subject', 'message']), responses: std('Sent', { 400: { description: 'Bad fields' }, 429: { description: 'Too many tests' }, 502: { description: 'Email provider error' }, 503: { description: 'Email not set up' } }) },
  },
  '/api/admin/emails': {
    get: { summary: 'All email campaigns', tags: ['Admin Emails'], security: admin, responses: std('Campaigns') },
    post: {
      summary: 'Create a campaign (sent in daily batches)',
      tags: ['Admin Emails'], security: admin,
      requestBody: json({
        ...campaignFields,
        audience: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['all', 'selected', 'status'] },
            emails: { type: 'array', items: S, description: 'For type selected' },
            statuses: { type: 'array', items: S, description: 'For type status' },
          },
        },
      }, ['subject', 'message']),
      responses: { 201: { description: 'Campaign created' }, 400: { description: 'Bad fields or empty audience' }, 401: { description: 'No admin token' }, 503: { description: 'Email not set up' }, 500: { description: 'Server error' } },
    },
  },
  '/api/admin/emails/{id}': {
    get: { summary: 'One campaign with its progress', tags: ['Admin Emails'], security: admin, parameters: [pathParam('id')], responses: std('Campaign') },
    delete: { summary: 'Delete a campaign', tags: ['Admin Emails'], security: admin, parameters: [pathParam('id')], responses: std('Deleted') },
  },
  '/api/admin/emails/{id}/cancel': {
    post: { summary: 'Stop a campaign that is still sending', tags: ['Admin Emails'], security: admin, parameters: [pathParam('id')], responses: std('Cancelled') },
  },
  '/api/admin/emails/{id}/retry': {
    post: { summary: 'Retry the emails that failed', tags: ['Admin Emails'], security: admin, parameters: [pathParam('id')], responses: std('Queued again') },
  },

  // ── Admin: automated emails ──
  '/api/admin/email-automation': {
    get: { summary: 'Automated emails: settings, templates and numbers', tags: ['Admin Email Automation'], security: admin, responses: std('Overview') },
  },
  '/api/admin/email-automation/settings': {
    put: {
      summary: 'Turn automated emails or single sequences on/off, set the offer',
      tags: ['Admin Email Automation'], security: admin,
      requestBody: json({ enabled: B, sequences: { type: 'object', additionalProperties: B, example: { A: true, G: false } }, offer: { type: 'object', description: 'Discount offer used in the free-to-paid emails' } }),
      responses: std('Saved'),
    },
  },
  '/api/admin/email-automation/templates/{key}/{lang}': {
    put: { summary: 'Save edited text of one automated email', tags: ['Admin Email Automation'], security: admin, parameters: [tplKey, lang], requestBody: json(emailTemplateFields), responses: std('Saved') },
    delete: { summary: 'Go back to the built-in text', tags: ['Admin Email Automation'], security: admin, parameters: [tplKey, lang], responses: std('Reset') },
  },
  '/api/admin/email-automation/preview': {
    post: { summary: 'Preview one automated email (HTML)', tags: ['Admin Email Automation'], security: admin, requestBody: json({ key: S, lang: { type: 'string', enum: ['en', 'fr'] }, draft: { type: 'object', properties: emailTemplateFields } }, ['key']), responses: std('HTML') },
  },
  '/api/admin/email-automation/test': {
    post: { summary: 'Send one automated email to a test address', tags: ['Admin Email Automation'], security: admin, requestBody: json({ to: S, key: S, lang: { type: 'string', enum: ['en', 'fr'] }, draft: { type: 'object', properties: emailTemplateFields } }, ['to', 'key']), responses: std('Sent') },
  },
  '/api/admin/email-automation/test-all': {
    post: { summary: 'Send every (or chosen) automated email to a test address', tags: ['Admin Email Automation'], security: admin, requestBody: json({ to: S, lang: { type: 'string', enum: ['en', 'fr', 'both'] }, keys: { type: 'array', items: S } }, ['to']), responses: std('Sent') },
  },
  '/api/admin/email-automation/log': {
    get: { summary: 'Automated emails that were sent', tags: ['Admin Email Automation'], security: admin, parameters: [query('template'), query('status'), query('q', 'Email search'), query('limit', '1–500, default 100', { type: 'integer' })], responses: std('Log rows') },
  },
  '/api/admin/email-automation/upcoming': {
    get: { summary: 'Automated emails due to go out next', tags: ['Admin Email Automation'], security: admin, responses: std('Upcoming list') },
  },

  // ── Admin: automated push notifications ──
  '/api/admin/push-automation': {
    get: { summary: 'Automated pushes: settings, templates and numbers', tags: ['Admin Push Automation'], security: admin, responses: std('Overview') },
  },
  '/api/admin/push-automation/settings': {
    put: { summary: 'Turn automated pushes or single sequences on/off', tags: ['Admin Push Automation'], security: admin, requestBody: json({ enabled: B, sequences: { type: 'object', additionalProperties: B } }), responses: std('Saved') },
  },
  '/api/admin/push-automation/templates/{key}/{lang}': {
    put: { summary: 'Save edited text of one automated push', tags: ['Admin Push Automation'], security: admin, parameters: [tplKey, lang], requestBody: json(pushTemplateFields), responses: std('Saved') },
    delete: { summary: 'Go back to the built-in text', tags: ['Admin Push Automation'], security: admin, parameters: [tplKey, lang], responses: std('Reset') },
  },
  '/api/admin/push-automation/preview': {
    post: { summary: 'Preview one automated push', tags: ['Admin Push Automation'], security: admin, requestBody: json({ key: S, lang: { type: 'string', enum: ['en', 'fr'] }, draft: { type: 'object', properties: pushTemplateFields } }, ['key']), responses: std('Preview') },
  },
  '/api/admin/push-automation/test': {
    post: { summary: 'Send one automated push to a test account', tags: ['Admin Push Automation'], security: admin, requestBody: json({ to: { type: 'string', description: 'Email of the account to send to' }, key: S, lang: { type: 'string', enum: ['en', 'fr'] }, inbox: { type: 'boolean', description: 'Also put it in the app inbox' }, draft: { type: 'object', properties: pushTemplateFields } }, ['to', 'key']), responses: std('Sent') },
  },
  '/api/admin/push-automation/log': {
    get: { summary: 'Automated pushes that were sent', tags: ['Admin Push Automation'], security: admin, parameters: [query('template'), query('status'), query('q', 'Email search'), query('limit', '1–500, default 100', { type: 'integer' })], responses: std('Log rows') },
  },
  '/api/admin/push-automation/upcoming': {
    get: { summary: 'Automated pushes due to go out next', tags: ['Admin Push Automation'], security: admin, responses: std('Upcoming list') },
  },

  // ── Admin: Refer & Earn ──
  '/api/admin/referrals/overview': {
    get: { summary: 'Refer & Earn totals', tags: ['Admin Referrals'], security: admin, responses: std('Totals') },
  },
  '/api/admin/referrals/participants': {
    get: { summary: 'People who refer others', tags: ['Admin Referrals'], security: admin, parameters: [query('q', 'Name, email or code')], responses: std('Participants') },
  },
  '/api/admin/referrals/participants/{email}/suspend': {
    post: { summary: 'Suspend or un-suspend a referrer', tags: ['Admin Referrals'], security: admin, parameters: [pathParam('email')], requestBody: json({ suspended: B, reason: { type: 'string', maxLength: 300 } }, ['suspended']), responses: std('Saved') },
  },
  '/api/admin/referrals/referrals': {
    get: { summary: 'All referrals', tags: ['Admin Referrals'], security: admin, parameters: [query('status'), query('rewardStatus'), query('review'), query('referrer', 'Referrer email')], responses: std('Referrals') },
  },
  '/api/admin/referrals/referrals/{id}/reverse': {
    post: { summary: 'Cancel the reward of a referral', tags: ['Admin Referrals'], security: admin, parameters: [pathParam('id')], requestBody: json({ reason: S }), responses: std('Reversed') },
  },
  '/api/admin/referrals/referrals/{id}/review/{action}': {
    post: { summary: 'Approve, hold or reject a flagged referral', tags: ['Admin Referrals'], security: admin, parameters: [pathParam('id'), { in: 'path', name: 'action', required: true, schema: { type: 'string', enum: ['approve', 'hold', 'reject'] } }], requestBody: json({ reason: S }), responses: std('Saved') },
  },
  '/api/admin/referrals/payouts': {
    get: { summary: 'Payout requests', tags: ['Admin Referrals'], security: admin, parameters: [query('status')], responses: std('Payouts') },
  },
  '/api/admin/referrals/payouts/{id}/{action}': {
    post: { summary: 'Approve, reject or mark a payout paid', tags: ['Admin Referrals'], security: admin, parameters: [pathParam('id'), { in: 'path', name: 'action', required: true, schema: { type: 'string', enum: ['approve', 'reject', 'paid'] } }], requestBody: json({ reference: { type: 'string', description: 'Bank transfer reference (for paid)' }, reason: { type: 'string', description: 'Why (for reject)' } }), responses: std('Saved') },
  },
  '/api/admin/referrals/settings': {
    put: {
      summary: 'Change the Refer & Earn rules',
      tags: ['Admin Referrals'], security: admin,
      requestBody: json({
        enabled: B, rewards: { type: 'object', description: 'Reward per plan, e.g. { STARTER, GROWTH, PROFESSIONAL }' }, holdDays: N, minPayout: N,
        secondPaymentWindowDays: N, yearlyQualifies: B, flagSignupsPerDay: N, flagSignupsPerMonth: N,
      }),
      responses: std('Saved'),
    },
  },
  '/api/admin/referrals/export': {
    get: { summary: 'Download referrals or payouts (CSV)', tags: ['Admin Referrals'], security: admin, parameters: [query('type', 'payouts, or anything else for referrals', { type: 'string', enum: ['referrals', 'payouts'] })], responses: std('CSV file') },
  },

  // ── Old email blast (Firebase users) ──
  '/api/email-blast/users': {
    get: { summary: 'Firebase users for the old email blast', tags: ['Email Blast'], security: open, description: 'Note: this route has no token check in the code.', responses: { 200: { description: 'Users' }, 500: { description: 'Server error' } } },
  },
  '/api/email-blast/status': {
    get: { summary: 'Progress of the running email blast', tags: ['Email Blast'], security: open, description: 'Note: this route has no token check in the code.', responses: { 200: { description: 'Status' } } },
  },
  '/api/email-blast/send': {
    post: { summary: 'Start an email blast', tags: ['Email Blast'], security: open, description: 'Note: this route has no token check in the code.', requestBody: json({ message: { type: 'string', description: 'HTML message' }, recipients: { description: 'Who to send to' } }, ['message', 'recipients']), responses: { 202: { description: 'Started' }, 400: { description: 'Bad fields' }, 409: { description: 'A blast is already running' }, 500: { description: 'Server error' } } },
  },

  // ── Firebase ↔ MongoDB sync control ──
  '/api/sync/status': {
    get: { summary: 'Sync status and numbers', tags: ['Sync'], security: admin, responses: std('Status') },
  },
  '/api/sync/logs': {
    get: { summary: 'Recent sync logs', tags: ['Sync'], security: admin, responses: std('Logs') },
  },
  '/api/sync/toggle': {
    put: { summary: 'Turn the sync on or off', tags: ['Sync'], security: admin, requestBody: json({ enabled: B }, ['enabled']), responses: std('Saved') },
  },
  '/api/sync/shutdown': {
    post: { summary: 'Stop the sync completely', tags: ['Sync'], security: admin, responses: std('Stopped') },
  },
};

module.exports = paths7;
