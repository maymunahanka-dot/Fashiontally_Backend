// ─── Staff (HR), attendance and the staff clock-in side ─────────────────────

const user = [{ bearerAuth: [] }];
const staffAuth = [{ staffClockAuth: [] }];
const open = [];

const S = { type: 'string' };
const N = { type: 'number' };
const B = { type: 'boolean' };
const date = (description) => ({ type: 'string', example: '2026-12-22', ...(description ? { description } : {}) });
const time = (description) => ({ type: 'string', example: '09:00', ...(description ? { description } : {}) });
const obj = (properties, required) => ({ type: 'object', ...(required ? { required } : {}), properties });
const list = (items) => ({ type: 'array', items });
const pathParam = (name, description) => ({ in: 'path', name, required: true, schema: S, ...(description ? { description } : {}) });
const query = (name, description) => ({ in: 'query', name, required: false, schema: S, description });
const body = (properties, required) => ({ required: true, content: { 'application/json': { schema: obj(properties, required) } } });
const reply = (description, properties) => ({
  description,
  content: { 'application/json': { schema: obj({ success: { type: 'boolean', example: true }, ...properties }) } },
});
const err = (description) => ({ description });

const id = pathParam('id', 'Staff id');
const NOT_FOUND = { 404: err('Staff not found') };
// The owner, or a team member with the "staff" permission
const std = (ok, extra = {}) => ({
  200: ok, 401: err('No token or invalid token'), 403: err('NO_PERMISSION: a team member without the Staff permission'),
  ...extra, 500: err('Server error'),
});

// ── Shapes ──────────────────────────────────────────────────────────────────
const staffFields = {
  name: { type: 'string', maxLength: 120, example: 'Musa Ibrahim' },
  phone: { type: 'string', maxLength: 25, example: '08012345678' },
  email: { type: 'string', maxLength: 120 },
  photoUrl: { type: 'string', description: 'Must start with https://' },
  address: { type: 'string', maxLength: 300 },
  jobTitle: { type: 'string', maxLength: 80, example: 'Tailor' },
  startDate: date(),
  workStart: time('Clock in time for this person. Empty = the start time saved for the business.'),
  workEnd: { ...time('Clock out time for this person. Shown only.'), example: '17:00' },
  status: { type: 'string', enum: ['Active', 'On leave', 'Left'], default: 'Active' },
  payType: { type: 'string', enum: ['monthly', 'weekly', 'per_piece'], default: 'monthly', description: 'Owner only' },
  payAmount: { type: 'number', example: 40000, description: 'Owner only. Per month, per week or per piece.' },
  bankName: { type: 'string', maxLength: 80, description: 'Owner only' },
  accountNumber: { type: 'string', example: '0123456789', description: 'Owner only. 6 to 20 digits.' },
  accountName: { type: 'string', maxLength: 120, description: 'Owner only' },
  nextOfKinName: { type: 'string', maxLength: 120 },
  nextOfKinPhone: { type: 'string', maxLength: 25 },
  teamMemberEmail: { type: 'string', maxLength: 120, description: 'If this person is also a team member who uses the app' },
  notes: { type: 'string', maxLength: 1000 },
};
const timeZone = { type: 'string', example: 'Africa/Lagos', description: 'Time zone of the device. Kept the first time a login is made.' };
const username = { type: 'string', example: 'musa.tailor', description: '3 to 30 letters, numbers, dots, dashes or underscores. Must not be used by anyone else.' };
const code = { type: 'string', example: 'ABC234', description: 'The login code. Shown only once: only its hash is saved.' };
const login = { ...obj({ username, enabled: B }), nullable: true, description: 'null when this person has no login' };
const newLogin = obj({ username, enabled: B, code });
const staff = obj({ id: S, userEmail: { type: 'string', description: 'The business owner' }, ...staffFields, login, createdAt: S, updatedAt: S });

const sessions = list(obj({ in: time(), out: { type: 'string', example: '13:00', description: 'Empty while still clocked in' } }));
const dayFields = {
  clockIn: { type: 'string', format: 'date-time', description: 'First clock in (UTC)' },
  clockOut: { type: 'string', format: 'date-time', nullable: true, description: 'Last clock out (UTC). null while clocked in.' },
  in: time('First clock in, business time'),
  out: { type: 'string', example: '17:30', description: 'Last clock out, business time. Empty while clocked in.' },
  sessions,
  minutes: { type: 'integer', example: 450, description: 'Minutes worked in finished sessions, without the breaks' },
  lateMinutes: { type: 'integer', example: 0, description: 'Only the first clock in can be late' },
  edited: { type: 'boolean', description: 'The times were corrected by the business' },
};
const dayStatus = {
  type: 'string', enum: ['Present', 'Late', 'Absent', 'On leave', 'Day off', 'Not in yet'],
  description: 'The clock times are only there when the person came (Present or Late)',
};
const day = obj({ date: date(), status: dayStatus, ...dayFields });
const totals = obj({
  present: { type: 'integer', description: 'Days they came, late days included' },
  late: { type: 'integer' }, absent: { type: 'integer' }, onLeave: { type: 'integer' }, minutes: { type: 'integer' },
});
const loyaltySettings = {
  ask: { type: 'boolean', description: 'Offer points when a payment is saved' }, nairaPerPoint: { type: 'number', example: 1000 },
  silver: { type: 'number', example: 100000 }, gold: { type: 'number', example: 500000 }, platinum: { type: 'number', example: 1000000 },
};
const settings = {
  startTime: time(),
  graceMinutes: { type: 'integer', minimum: 0, maximum: 240, example: 15, description: 'Minutes allowed before a person is late' },
  workDays: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 }, example: [1, 2, 3, 4, 5, 6], description: '0 = Sunday' },
  timeZone: { type: 'string', example: 'Africa/Lagos' },
};

const clockPage = obj({
  username, name: S, jobTitle: S, photoUrl: S, businessName: S,
  startTime: time(), endTime: { type: 'string', example: '17:00' }, today: date(), timeZone: S,
  state: { type: 'string', enum: ['in', 'out'], description: 'Clocked in or not, now' },
  current: { ...obj({ date: date(), ...dayFields }), nullable: true, description: 'The day being worked. null before the first clock in.' },
  totals: { ...totals, description: 'This month' },
  days: { ...list(day), description: 'Up to 31 days of this and last month, newest first' },
});
const clockStd = (extra = {}) => ({
  200: reply('The clock page, up to date', { data: clockPage }),
  401: err('SIGN_IN: no staff token, an old one, or the login was turned off'), ...extra, 500: err('Server error'),
});

module.exports = {
  // ── Staff ─────────────────────────────────────────────────────────────────
  '/api/staff/list': {
    get: {
      summary: 'All staff of the business', tags: ['Staff'], security: user,
      description: 'For the owner, or a team member with the Staff permission. Team members never get pay or bank details.',
      responses: std(reply('Staff sorted by name (up to 500)', { data: list(staff), canSeePay: { type: 'boolean', description: 'true for the owner' } })),
    },
  },
  '/api/staff/create': {
    post: {
      summary: 'Add a staff member', tags: ['Staff'], security: user,
      description: 'Send a username to also make a clock-in login. Its code comes back once, in login.code. Pay and bank fields from a team member are ignored.',
      requestBody: body({ ...staffFields, username, timeZone }, ['name']),
      responses: {
        201: reply('Staff added', {
          message: S, data: staff, login: { ...newLogin, description: 'Only when a login was made' },
          loginError: { type: 'string', description: 'The person was saved, but the login could not be made' },
        }),
        400: err('Bad value, username taken (field: "username"), or 500 staff already'),
        401: err('No token or invalid token'), 403: err('NO_PERMISSION: a team member without the Staff permission'), 500: err('Server error'),
      },
    },
  },
  '/api/staff/edit/{id}': {
    put: {
      summary: 'Edit a staff member', tags: ['Staff'], security: user, parameters: [id],
      description: 'Send only the fields to change. A new name is also put on the orders given to them. To change the login use POST /api/staff/login/{id}.',
      requestBody: body(staffFields),
      responses: std(reply('Staff updated', { message: S, data: staff }), { 400: err('Bad value'), ...NOT_FOUND }),
    },
  },
  '/api/staff/delete/{id}': {
    delete: {
      summary: 'Delete a staff member', tags: ['Staff'], security: user, parameters: [id],
      description: 'Also deletes their login and attendance, and takes them off their orders. The orders stay.',
      responses: std(reply('Staff removed', { message: S }), NOT_FOUND),
    },
  },
  '/api/staff/login/{id}': {
    post: {
      summary: 'Make or change a staff clock-in login', tags: ['Staff'], security: user, parameters: [id],
      description: 'Makes the login if there is none (username needed). Later: change the username, ask for a new code, or turn it on or off. A new code, or turning it on or off, signs the person out.',
      requestBody: body({
        username, newCode: { type: 'boolean', description: 'true = make a new code; the old one stops working' }, enabled: B, timeZone,
      }),
      responses: std(reply('Login changed. code is only there when newCode was true.', { data: newLogin }), {
        201: reply('Login made', { data: newLogin }), 400: err('Username not valid or already taken'), ...NOT_FOUND,
      }),
    },
  },

  // ── Attendance (business side) ────────────────────────────────────────────
  '/api/staff/attendance': {
    get: {
      summary: 'Attendance of everyone on one day', tags: ['Staff attendance'], security: user,
      parameters: [query('date', 'YYYY-MM-DD. Default: today.')],
      responses: std(reply('The day', {
        data: obj({
          date: date(), today: date(),
          rows: list(obj({ staffId: S, name: S, jobTitle: S, photoUrl: S, hasLogin: B, status: dayStatus, ...dayFields })),
          withoutLogin: { type: 'integer', description: 'Staff with no login, so not counted' },
        }),
      }), { 400: err('Date must be YYYY-MM-DD') }),
    },
  },
  '/api/staff/attendance/{id}': {
    get: {
      summary: "One person's month", tags: ['Staff attendance'], security: user,
      parameters: [id, query('month', 'YYYY-MM. Default: this month.')],
      responses: std(reply('The month', {
        data: obj({ month: { type: 'string', example: '2026-12' }, days: { ...list(day), description: 'Newest first' }, totals, today: date(), hasLogin: B }),
      }), { 400: err('Month must be YYYY-MM'), ...NOT_FOUND }),
    },
  },
  '/api/staff/attendance/{id}/{date}': {
    put: {
      summary: 'Correct, add or remove the times of a day', tags: ['Staff attendance'], security: user,
      parameters: [id, pathParam('date', 'YYYY-MM-DD')],
      description: 'Replaces all the times of that day. Times are in the business time zone, earliest first; a time earlier than the one before it means after midnight. An empty list removes the day.',
      requestBody: body({ sessions: { ...sessions, maxItems: 50, example: [{ in: '09:00', out: '13:00' }, { in: '14:00', out: '17:30' }] } }, ['sessions']),
      responses: std(reply('The saved day, or null when it was removed', { data: { ...day, nullable: true } }), {
        400: err('Bad date or time, more than 16 hours, or a time that has not come yet'), ...NOT_FOUND,
      }),
    },
  },
  '/api/staff/attendance-settings': {
    get: {
      summary: 'Work days, start time and minutes allowed', tags: ['Staff attendance'], security: user,
      description: 'Used for everyone; a staff member with their own workStart uses that start time. The apps no longer have a page for this.',
      responses: std(reply('Settings (defaults when none are saved)', { data: obj(settings) })),
    },
    put: {
      summary: 'Save work days, start time and minutes allowed', tags: ['Staff attendance'], security: user,
      description: 'The apps no longer have a page for this.',
      requestBody: body(settings, ['startTime', 'graceMinutes', 'workDays']),
      responses: std(reply('Saved settings', { data: obj(settings) }), { 400: err('Bad start time, minutes or work days') }),
    },
  },

  // ── Staff side ────────────────────────────────────────────────────────────
  '/api/staff-clock/login': {
    post: {
      summary: 'Staff sign in with username and code', tags: ['Staff clock-in'], security: open,
      description: 'The token lasts 12 hours and works only on /api/staff-clock. Put it in staffClockAuth (Authorize) to try the links below.',
      requestBody: body({ username: { type: 'string', example: 'musa.tailor' }, code: { type: 'string', example: 'ABC234' } }, ['username', 'code']),
      responses: {
        200: reply('Signed in', { token: S, data: clockPage }),
        400: err('Username or code is empty'), 401: err('Wrong username or code'), 403: err('LOGIN_OFF: the login is turned off or the person left'),
        429: err('LOCKED after 5 wrong codes (15 minutes), or too many wrong tries from one connection'), 500: err('Server error'),
      },
    },
  },
  '/api/staff-clock/me': {
    get: { summary: 'The clock page: state, today, this month', tags: ['Staff clock-in'], security: staffAuth, responses: clockStd() },
  },
  '/api/staff-clock/clock-in': {
    post: {
      summary: 'Clock in', tags: ['Staff clock-in'], security: staffAuth,
      description: 'No body. Uses the server time. Can be done many times a day; only the first one can be late.',
      responses: clockStd({ 409: err('Already clocked in') }),
    },
  },
  '/api/staff-clock/clock-out': {
    post: {
      summary: 'Clock out', tags: ['Staff clock-in'], security: staffAuth, description: 'No body. Uses the server time.',
      responses: clockStd({ 409: err('Not clocked in yet, or already clocked out') }),
    },
  },
  '/api/staff-clock/orders': {
    get: {
      summary: 'Orders given to the person signed in', tags: ['Staff clock-in'], security: staffAuth,
      description: 'Newest first. No prices, and no phone or email of the client.',
      responses: {
        200: reply('Orders', {
          data: list(obj({
            id: S, title: S, clientName: S, garmentType: S, fabric: S, color: S, quantity: N, measurements: { type: 'object' },
            instructions: S, images: list(S), dueDate: S, status: { type: 'string', example: 'in-progress' }, createdAt: S,
          })),
        }),
        401: err('SIGN_IN: no staff token, an old one, or the login was turned off'), 500: err('Server error'),
      },
    },
  },

  // ── Orders ────────────────────────────────────────────────────────────────
  '/api/order/staff': {
    get: {
      summary: 'Staff an order can be given to', tags: ['Order'], security: user,
      description: 'Names only, without people who left. For the owner, or a team member with the Orders or Staff permission.',
      responses: {
        200: reply('Staff sorted by name', { data: list(obj({ id: S, name: S, jobTitle: S, status: { type: 'string', enum: ['Active', 'On leave'] } })) }),
        401: err('No token or invalid token'), 403: err('NO_PERMISSION: a team member who may not assign orders'), 500: err('Server error'),
      },
    },
  },

  // ── Links between orders, invoices, stock and Finance ─────────────────────
  '/api/transaction/link/{kind}/{id}': {
    get: {
      summary: 'What to ask about an invoice or order', tags: ['Transaction'], security: user,
      description: 'pending = money paid minus money already in Finance (negative when the paid amount went down). An order that has an invoice answers for its invoice. gone = the record was deleted but its money is still in Finance.',
      parameters: [{ ...pathParam('kind', 'inventory answers only id, label and canFinance'), schema: { type: 'string', enum: ['invoice', 'order', 'inventory'] } }, pathParam('id', 'Invoice, order or stock item id')],
      responses: {
        200: reply('The link', { link: obj({
          kind: S, id: S, gone: B, label: S, clientName: S, paymentMethod: S, canFinance: B, canInvoice: B, paid: N, recorded: N, pending: N,
          payment: { ...obj({ paid: N, total: N, canEdit: B }), nullable: true },
          loyalty: { ...obj({ ask: B, due: B, points: N, given: N, hasAwards: B, name: S, member: { ...obj({ id: S, level: S, points: N }), nullable: true } }), nullable: true },
          order: { ...obj({ id: S, title: S, price: N }), nullable: true },
          invoice: { ...obj({ id: S, number: S, amount: N, status: S }), nullable: true },
          invoices: list(obj({ id: S, number: S, amount: N, date: date() })),
        }) }),
        401: err('No token or invalid token'), 404: err('Not found'), 500: err('Server error'),
      },
    },
    post: {
      summary: 'Add the money of an invoice, order or stock purchase to Finance', tags: ['Transaction'], security: user,
      description: 'For an invoice or order the server works out the amount: only money that is not in Finance yet. When the paid amount went down, the newest linked records are lowered. Sending it twice adds nothing.',
      parameters: [{ ...pathParam('kind'), schema: { type: 'string', enum: ['invoice', 'order', 'inventory'] } }, pathParam('id', 'Invoice, order or stock item id')],
      requestBody: body({
        type: { type: 'string', enum: ['income', 'expense'] }, date: date('Default today'), paymentMethod: { type: 'string', example: 'Cash' },
        amount: { type: 'number', description: 'Stock only: how much was paid' }, quantity: { type: 'number', description: 'Stock only' },
        key: { type: 'string', description: 'Stock only, required: made once per purchase, at least 6 letters or numbers' },
      }),
      responses: {
        200: reply('Nothing to add (already: true), or the records were lowered', { already: B, removed: list(S) }),
        201: reply('Added', { already: B, data: { type: 'object' } }),
        400: err('Bad kind, amount or key'), 401: err('No token or invalid token'), 403: err('NO_PERMISSION: no access to Finance'), 404: err('Not found'), 500: err('Server error'),
      },
    },
  },
  '/api/transaction/link/{kind}/{id}/remove': {
    post: {
      summary: 'Remove the money of a deleted invoice or order from Finance', tags: ['Transaction'], security: user,
      parameters: [{ ...pathParam('kind'), schema: { type: 'string', enum: ['invoice', 'order'] } }, pathParam('id', 'Id of the deleted invoice or order')],
      responses: {
        200: reply('Removed', { removed: list(S) }), 401: err('No token or invalid token'), 403: err('NO_PERMISSION'),
        409: err('STILL_EXISTS: the invoice or order was not deleted'), 500: err('Server error'),
      },
    },
  },
  '/api/loyalty-member/from-sale/{kind}/{id}': {
    post: {
      summary: 'Give loyalty points for an invoice or order that is fully paid', tags: ['Loyalty Member'], security: user,
      description: 'Only money that has not given points yet counts, so sending it twice adds nothing. A client who is not a member is added first. When the paid amount went down, or the sale was deleted, points are taken back.',
      parameters: [{ ...pathParam('kind'), schema: { type: 'string', enum: ['invoice', 'order'] } }, pathParam('id', 'Invoice or order id')],
      requestBody: body({ points: { type: 'integer', description: 'Default: worked out from the settings' } }),
      responses: {
        200: reply('The member', { already: B, data: { type: 'object' } }), 400: err('Bad kind or points'), 401: err('No token or invalid token'),
        403: err('NO_PERMISSION: no access to CRM'), 404: err('Not found'), 500: err('Server error'),
      },
    },
  },
  '/api/loyalty-member/settings': {
    get: {
      summary: 'How points and levels work for this business', tags: ['Loyalty Member'], security: user,
      responses: { 200: reply('Settings (defaults when none are saved)', { settings: obj(loyaltySettings) }), 401: err('No token or invalid token'), 403: err('NO_PERMISSION'), 500: err('Server error') },
    },
    put: {
      summary: 'Save how points and levels work', tags: ['Loyalty Member'], security: user, description: 'Send only what changes. Amounts are in Naira.',
      requestBody: body(loyaltySettings),
      responses: { 200: reply('Saved settings', { settings: obj(loyaltySettings) }), 400: err('An amount is 0 or the levels are not in order'), 401: err('No token or invalid token'), 403: err('NO_PERMISSION'), 500: err('Server error') },
    },
  },
  '/api/invoice/from-order/{orderId}': {
    post: {
      summary: 'Create the invoice of an order', tags: ['Invoice'], security: user,
      description: 'Same items, total, due date and deposit as the order. An order has one invoice: calling it again returns that one. Afterwards payments are recorded on the invoice and the order follows.',
      parameters: [pathParam('orderId')],
      requestBody: body({ invoiceId: { type: 'string', description: 'Use this existing invoice of the client instead of making a new one' } }),
      responses: {
        200: reply('The existing invoice', { already: B, data: { type: 'object' } }), 201: reply('Created', { data: { type: 'object' } }),
        401: err('No token or invalid token'), 403: err('NO_PERMISSION or FREE_PLAN_LIMIT'), 404: err('Not found'), 409: err('IN_USE: that invoice is on another order'), 500: err('Server error'),
      },
    },
  },
};
