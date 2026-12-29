/**
 * AI assistant — create and edit records (never delete).
 *
 * The AI does NOT write anything itself. Its "prepare_*" tools only build a draft:
 *   { id, kind, title, lines: [[label, value]], requests: [{ method, path, body }] }
 * The chat shows the draft as a card; the person taps Confirm and THEIR app sends the
 * requests to the normal FashionTally endpoints (same checks, free-plan limits and
 * mobile sync as the forms). Cancel = nothing happens.
 *
 * Safety:
 *   - records are looked up only inside the signed-in business (ownerEmail)
 *   - the request bodies are built here, not by the AI
 *   - only create (POST) and edit (PUT) requests are ever built; there is no delete
 */
const crypto = require('crypto');
const { allowed, noPermission } = require('./tools');
const Client = require('../../models/Client');
const Design = require('../../models/Design');
const Invoice = require('../../models/Invoice');
const Appointment = require('../../models/Appointment');
const Inventory = require('../../models/Inventory');
const Measurement = require('../../models/Measurement');
const Transaction = require('../../models/Transaction');
const LoyaltyMember = require('../../models/LoyaltyMember');
const AppointmentBlock = require('../../models/AppointmentBlock');
const SubAdmin = require('../../models/SubAdmin');
const Staff = require('../../models/Staff');

const esc = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const like = (s) => new RegExp(esc(String(s).trim().slice(0, 60)), 'i');
const exact = (s) => new RegExp(`^\\s*${esc(String(s).trim())}\\s*$`, 'i');
const num = (v) => Number(String(v ?? '').replace(/[₦,\s]/g, '')) || 0;
const str = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const has = (v) => v !== undefined && v !== null && String(v).trim() !== '';
const money = (n) => `₦${Math.round(num(n)).toLocaleString('en-US')}`;
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const isTime = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || ''));
const day = (v) => (v ? String(v).slice(0, 10) : '');
const newActionId = () => `act_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;

const ORDER_STATUS = ['pending', 'confirmed', 'in-progress', 'completed', 'delivered', 'cancelled'];
const APPT_STATUS = ['Scheduled', 'Confirmed', 'Completed', 'Cancelled'];
const UNITS = ['yards', 'meters', 'pieces', 'rolls', 'spools', 'sets'];
const MONEY_CATEGORIES = ['Sales', 'Materials', 'Equipment', 'Marketing', 'Utilities', 'Rent', 'Transportation', 'Other'];
const PAY_METHODS = ['Cash', 'Bank Transfer', 'Credit Card', 'Check', 'Other'];
const LOYALTY_LEVELS = ['Bronze', 'Silver', 'Gold', 'Platinum'];
const STAFF_STATUS = ['Active', 'On leave', 'Left'];
const PAY_TYPES = { monthly: 'monthly', weekly: 'weekly', per_piece: 'per piece' };
// Parts of the app a team member can open (same keys as the team form)
const TEAM_AREAS = ['dashboard', 'clients', 'designs', 'appointments', 'inventory', 'invoices', 'finances', 'crm', 'ordermanagement', 'settings', 'staff'];
const ORDER_CATEGORIES = ['Uniforms', 'Shirts', "Children's Wear", 'Dresses', 'Tops', 'Bottoms', 'Others'];

const fail = (error) => ({ error });
const paymentStatus = (price, paid) => (paid >= price && price > 0 ? 'paid' : paid > 0 ? 'partial' : 'unpaid');
const stockStatus = (qty, reorder) => (qty <= 0 ? 'Out of Stock' : qty <= reorder ? 'Low Stock' : 'In Stock');

// ── Finding the record the person means ─────────────────────────────────────
/** One client by name or phone. Returns { client } or { error / pickOne }. */
async function findClient(owner, query) {
  const q = str(query, 80);
  if (!q) return fail('Say which client (name or phone).');
  const digits = q.replace(/\D/g, '');
  const or = [{ name: like(q) }];
  if (digits.length >= 6) or.push({ phone: new RegExp(esc(digits.slice(-9))) });
  const rows = await Client.find({ userEmail: owner, $or: or }).limit(8).lean();
  if (!rows.length) return fail(`No client found for "${q}".`);
  if (rows.length === 1) return { client: rows[0] };
  const same = rows.filter((c) => exact(q).test(c.name || ''));
  if (same.length === 1) return { client: same[0] };
  return { pickOne: rows.map((c) => ({ name: c.name, phone: c.phone })), error: 'Several clients match. Ask which one.' };
}

const ordersOf = (owner) => ({
  userEmail: owner,
  $or: [{ type: 'order' }, { type: { $exists: false } }, { type: '' }, { type: null }],
});

// ── Tool definition: ONE compact tool (it is sent with every request, so it is kept small)
const KINDS = {
  create_client: 'name*, phone*, email, address, notes',
  edit_client: 'client* (name or phone), then only fields to change: name, phone, email, address, notes, status (Active|Inactive)',
  save_measurements: 'client*, measurements* [{name, value, unit: inches|cm}] (adds new, updates same name)',
  create_order: `client*, item* (design/style), due_date* YYYY-MM-DD, price* (total), deposit (paid now), fabric, quantity, notes, category (${ORDER_CATEGORIES.join('|')}), status`,
  edit_order: 'client*, item or due_date (to pick the order), then: status, new_due_date, price, amount_paid (total paid so far), fabric, notes',
  create_appointment: 'client*, date* YYYY-MM-DD, time* HH:MM 24h, purpose, duration, location, phone, notes',
  edit_appointment: `client*, date (current, to pick it), then: new_date, new_time, status (${APPT_STATUS.join('|')}), purpose, location, notes`,
  create_inventory_item: `name*, category*, quantity*, price* (per unit), unit (${UNITS.join('|')}), sku, reorder_point, color, supplier`,
  edit_inventory_item: 'item* (name or SKU), then: add_quantity (+/-) or set_quantity, price, reorder_point, name, category, unit',
  create_invoice: 'client*, items* [{description, quantity, price}], due_date* YYYY-MM-DD, amount_paid, tax_rate %, discount %, payment_method, notes',
  edit_invoice: 'invoice_number*, then: amount_paid (total paid so far) or mark_paid true, due_date, notes',
};

// Apps that can send photos (they say so with features: ['photos']) also get these.
// Older phone apps don't know design/feedback cards, so they never get them.
const PHOTO = 'photo (number of a photo sent in this chat, to put it on the record)';
const PHOTO_KINDS = {
  ...KINDS,
  create_order: `${KINDS.create_order}, ${PHOTO}`,
  edit_order: `${KINDS.edit_order}, ${PHOTO}`,
  create_inventory_item: `${KINDS.create_inventory_item}, ${PHOTO}`,
  edit_inventory_item: `${KINDS.edit_inventory_item}, ${PHOTO}`,
  create_design: `name*, category (${ORDER_CATEGORIES.join('|')}), description, price, client (name or phone, optional), ${PHOTO}`,
  create_feedback: `client* (name), comment*, rating (1-5, default 5), product_name, order_number, ${PHOTO}`,
  // Newer apps also know these records
  create_transaction: `type* (income|expense), amount* (naira), category* (${MONEY_CATEGORIES.join('|')}), description*, date YYYY-MM-DD (default today), payment_method (${PAY_METHODS.join('|')}), reference, notes`,
  edit_transaction: 'transaction* (description or reference), date (to pick it), then: amount, type, category, description, date_new, payment_method, notes',
  create_loyalty_member: `name* (a client name), email, level (${LOYALTY_LEVELS.join('|')}, default Bronze), points, total_spent, notes`,
  edit_loyalty_member: `member* (name or email), then: level (${LOYALTY_LEVELS.join('|')}), points (new total) or add_points (+/-), total_spent, notes`,
  block_days: 'block_dates [YYYY-MM-DD] (no appointments those days), unblock_dates [YYYY-MM-DD], block_weekends true|false',
  create_staff: `name*, phone, job_title (e.g. Tailor), email, address, start_date YYYY-MM-DD, status (${STAFF_STATUS.join('|')}), next_of_kin_name, next_of_kin_phone, notes, ${PHOTO}. Owner only: pay_type (${Object.keys(PAY_TYPES).join('|')}), pay_amount (naira), bank_name, account_number, account_name`,
  edit_staff: 'staff* (name or phone), then only fields to change: new_name and any create_staff field',
  add_team_member: `name*, email*, phone, role (e.g. Tailor, Manager), access [${TEAM_AREAS.join('|')}] (parts they can open; dashboard is always on). They get an invite email to set a password.`,
};

const toolFor = (kinds) => [{
  type: 'function',
  function: {
    name: 'prepare_change',
    description: `Draft a new record or a change for the user to confirm (nothing is saved until they tap Confirm). Order statuses: ${ORDER_STATUS.join('|')}. Fields per kind (* = required):\n${Object.entries(kinds).map(([k, v]) => `${k}: ${v}`).join('\n')}`,
    parameters: {
      type: 'object',
      properties: { kind: { type: 'string', enum: Object.keys(kinds) }, fields: { type: 'object' } },
      required: ['kind', 'fields'],
    },
  },
}];
const definitions = toolFor(KINDS);
const photoDefinitions = toolFor(PHOTO_KINDS);
/** The tool list for a request: with photo support or without. */
const definitionsFor = ({ photos } = {}) => (photos ? photoDefinitions : definitions);
const kindsFor = ({ photos } = {}) => (photos ? PHOTO_KINDS : KINDS);

/**
 * The link of photo number n in this chat. Returns { url } ('' when no photo was asked for)
 * or { error }. Only photos the person sent in this chat can be used.
 */
const photoFor = (ctx, n) => {
  if (!has(n)) return { url: '' };
  const i = Math.round(num(n));
  const list = Array.isArray(ctx?.photos) ? ctx.photos : [];
  if (!ctx?.photosOn) return { error: 'Photos are not supported in this app version.' };
  if (i < 1 || i > list.length) return { error: list.length ? `There is no photo ${n}. Photos in this chat: 1 to ${list.length}.` : 'No photo has been sent in this chat.' };
  return { url: list[i - 1] };
};

/**
 * The staff fields the AI passed, checked by the same rules as the staff form.
 * Returns { set, lines: [[label, field, text]] } or { error }. Pay and bank: owner only.
 */
const staffFields = (a, ctx) => {
  const set = {};
  const lines = [];
  const put = (label, key, value, text = value) => { set[key] = value; lines.push([label, key, text]); };
  if (has(a.job_title)) put('Job', 'jobTitle', str(a.job_title, 80));
  if (has(a.phone)) {
    const phone = str(a.phone, 25).replace(/[^\d+]/g, '');
    if (phone.replace(/\D/g, '').length < 7) return fail('That phone number is not valid.');
    put('Phone', 'phone', phone);
  }
  if (has(a.email)) {
    const email = str(a.email, 120).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('That email is not valid.');
    put('Email', 'email', email);
  }
  if (has(a.address)) put('Address', 'address', str(a.address));
  if (has(a.start_date)) {
    if (!isDate(a.start_date)) return fail('Start date must be YYYY-MM-DD.');
    put('Start date', 'startDate', a.start_date);
  }
  if (has(a.status)) {
    const status = STAFF_STATUS.find((x) => x.toLowerCase() === str(a.status, 20).toLowerCase());
    if (!status) return fail(`Status must be one of: ${STAFF_STATUS.join(', ')}.`);
    put('Status', 'status', status);
  }
  if (['pay_type', 'pay_amount', 'bank_name', 'account_number', 'account_name'].some((k) => has(a[k]))) {
    if (!ctx?.who?.isOwner) return fail('No permission: only the account owner can set pay or bank details. Tell the user politely.');
    if (has(a.pay_type)) {
      const type = str(a.pay_type, 20).toLowerCase().replace(/[\s-]+/g, '_');
      if (!Object.hasOwn(PAY_TYPES, type)) return fail('Pay type must be monthly, weekly or per_piece.');
      put('Paid', 'payType', type, PAY_TYPES[type]);
    }
    if (has(a.pay_amount)) {
      const amount = Number(String(a.pay_amount).replace(/[₦,\s]/g, ''));
      if (!Number.isFinite(amount) || amount < 0) return fail('Pay amount must be a number.');
      put('Pay', 'payAmount', amount, money(amount));
    }
    if (has(a.bank_name)) put('Bank', 'bankName', str(a.bank_name, 80));
    if (has(a.account_number)) {
      const n = str(a.account_number, 30).replace(/[\s-]/g, '');
      if (!/^\d{6,20}$/.test(n)) return fail('Account number must be digits only.');
      put('Account number', 'accountNumber', n);
    }
    if (has(a.account_name)) put('Account name', 'accountName', str(a.account_name, 120));
  }
  if (has(a.next_of_kin_name)) put('Next of kin', 'nextOfKinName', str(a.next_of_kin_name, 120));
  if (has(a.next_of_kin_phone)) put('Next of kin phone', 'nextOfKinPhone', str(a.next_of_kin_phone, 25));
  if (has(a.notes)) put('Notes', 'notes', str(a.notes, 1000));
  const photo = photoFor(ctx, a.photo);
  if (photo.error) return photo;
  if (photo.url) put('Photo', 'photoUrl', photo.url, `Photo ${Math.round(num(a.photo))}`);
  return { set, lines };
};

// ── Builders: check the input, look up the record, build the request(s) ────
const builders = {
  async prepare_create_client(owner, a) {
    const name = str(a.name, 120);
    const phone = str(a.phone, 25).replace(/[^\d+]/g, '');
    if (!name) return fail('Client name is required.');
    if (phone.replace(/\D/g, '').length < 7) return fail('A valid phone number is required.');
    const tail = phone.replace(/\D/g, '').slice(-9);
    const dup = await Client.findOne({ userEmail: owner, phone: new RegExp(`${esc(tail)}$`) }).select('name').lean();
    if (dup) return fail(`You already have a client with this phone number (${dup.name}).`);
    const body = { name, phone, email: str(a.email, 120).toLowerCase(), address: str(a.address), notes: str(a.notes, 500), status: 'Active' };
    return {
      kind: 'create_client',
      title: `Add client: ${name}`,
      lines: [['Name', name], ['Phone', phone], ['Email', body.email], ['Address', body.address], ['Notes', body.notes]],
      requests: [{ method: 'POST', path: '/api/client/create', body }],
    };
  },

  async prepare_edit_client(owner, a) {
    const found = await findClient(owner, a.client);
    if (!found.client) return found;
    const c = found.client;
    const set = {};
    if (has(a.name)) set.name = str(a.name, 120);
    if (has(a.phone)) set.phone = str(a.phone, 25).replace(/[^\d+]/g, '');
    if (has(a.address)) set.address = str(a.address);
    if (has(a.notes)) set.notes = str(a.notes, 500);
    if (a.status === 'Active' || a.status === 'Inactive') set.status = a.status;
    if (has(a.email)) {
      // Measurements are linked to the client's email; changing it would hide them
      if (c.email && String(c.email).toLowerCase() !== str(a.email).toLowerCase()) {
        return fail("Changing an existing client's email would disconnect their saved measurements. Change it in the client's page instead.");
      }
      set.email = str(a.email, 120).toLowerCase();
    }
    if (!Object.keys(set).length) return fail('Nothing to change was given.');
    const label = { name: 'Name', phone: 'Phone', email: 'Email', address: 'Address', notes: 'Notes', status: 'Status' };
    return {
      kind: 'edit_client',
      title: `Edit client: ${c.name}`,
      lines: Object.entries(set).map(([k, v]) => [label[k], `${c[k] || '—'} → ${v}`]),
      requests: [{ method: 'PUT', path: `/api/client/edit/${encodeURIComponent(c.id)}`, body: set }],
    };
  },

  async prepare_save_measurements(owner, a) {
    const found = await findClient(owner, a.client);
    if (!found.client) return found;
    const c = found.client;
    const email = str(c.email).toLowerCase();
    if (!email) return fail(`${c.name} has no email. Measurements are linked to the client's email, so add an email to the client first (prepare_edit_client).`);
    const list = (Array.isArray(a.measurements) ? a.measurements : [])
      .map((m) => ({ name: str(m?.name, 40), value: str(m?.value, 20), unit: m?.unit === 'cm' ? 'cm' : 'inches' }))
      .filter((m) => m.name && m.value)
      .slice(0, 30);
    if (!list.length) return fail('No measurements were given.');

    const existing = await Measurement.find({ userEmail: owner, clientId: email }).lean();
    const byName = new Map(existing.map((m) => [String(m.name).trim().toLowerCase(), m]));
    const toCreate = [];
    const requests = [];
    const lines = [];
    for (const m of list) {
      const old = byName.get(m.name.toLowerCase());
      if (old) {
        if (String(old.value) === m.value && (old.unit || 'inches') === m.unit) continue;
        requests.push({ method: 'PUT', path: `/api/measurement/edit/${encodeURIComponent(old.id)}`, body: { name: old.name, value: m.value, unit: m.unit } });
        lines.push([old.name, `${old.value} → ${m.value} ${m.unit}`]);
      } else {
        toCreate.push(m);
        lines.push([m.name, `${m.value} ${m.unit} (new)`]);
      }
    }
    if (toCreate.length) requests.unshift({ method: 'POST', path: '/api/measurement/create', body: { clientId: email, measurements: toCreate } });
    if (!requests.length) return fail('Those measurements are already saved with the same values.');
    return { kind: 'save_measurements', title: `Measurements: ${c.name}`, lines, requests };
  },

  async prepare_create_order(owner, a, ctx) {
    const photo = photoFor(ctx, a.photo);
    if (photo.error) return fail(photo.error);
    const item = str(a.item, 120);
    const dueDate = str(a.due_date, 10);
    const price = num(a.price);
    const deposit = num(a.deposit);
    if (!item) return fail('Say what is being made (design / style).');
    if (!isDate(dueDate)) return fail('Delivery date must be YYYY-MM-DD.');
    if (price <= 0) return fail('Price is required.');
    if (deposit > price) return fail('Deposit is more than the price.');
    const found = await findClient(owner, a.client);
    if (found.pickOne) return found;
    const c = found.client; // may be missing: orders can be for a name that is not saved as a client
    const clientName = c?.name || str(a.client, 120);
    const status = ORDER_STATUS.includes(a.status) ? a.status : 'in-progress';
    const category = ORDER_CATEGORIES.includes(a.category) ? a.category : 'Others';
    const body = {
      clientId: c?.id || '',
      clientName,
      clientPhone: c?.phone || '',
      clientEmail: c?.email || '',
      garmentType: category,
      garmentDescription: item,
      name: item,
      fabric: str(a.fabric, 80),
      quantity: Math.max(1, Math.round(num(a.quantity) || 1)),
      measurements: {},
      orderDate: new Date().toISOString().slice(0, 10),
      dueDate,
      basePrice: price,
      additionalItems: [],
      price,
      deposit,
      depositPaid: deposit,
      balance: price - deposit,
      balanceDue: price - deposit,
      specialInstructions: str(a.notes, 500),
      status,
      paymentStatus: paymentStatus(price, deposit),
      ...(photo.url ? { imageUrl: photo.url, images: [photo.url] } : {}),
    };
    return {
      kind: 'create_order',
      title: `New order: ${item} for ${clientName}`,
      image: photo.url,
      lines: [
        ['Client', c ? clientName : `${clientName} (not a saved client)`], ['Item', item], ['Category', category],
        ['Fabric', body.fabric], ['Quantity', String(body.quantity)], ['Delivery', dueDate],
        ['Price', money(price)], ['Deposit', money(deposit)], ['Balance', money(price - deposit)], ['Status', status], ['Notes', body.specialInstructions],
      ],
      requests: [{ method: 'POST', path: '/api/order/create', body }],
    };
  },

  async prepare_edit_order(owner, a, ctx) {
    const photo = photoFor(ctx, a.photo);
    if (photo.error) return fail(photo.error);
    const who = str(a.client, 80);
    if (!who) return fail('Say whose order it is.');
    const found = await findClient(owner, who);
    if (found.pickOne) return found;
    const c = found.client;
    const or = [{ clientName: like(c?.name || who) }];
    if (c?.id) or.push({ clientId: c.id });
    let rows = await Design.find({ ...ordersOf(owner), $and: [{ $or: or }] }).sort({ createdAt: -1 }).limit(50).lean();
    if (has(a.item)) rows = rows.filter((o) => like(a.item).test(`${o.garmentDescription || ''} ${o.name || ''} ${o.garmentType || ''}`));
    if (isDate(a.due_date)) rows = rows.filter((o) => day(o.dueDate) === a.due_date);
    if (!rows.length) return fail('No matching order found.');
    if (rows.length > 1) {
      return {
        error: 'Several orders match. Ask which one (by item or due date).',
        pickOne: rows.slice(0, 8).map((o) => ({ item: o.garmentDescription || o.name || o.garmentType, due: day(o.dueDate), status: o.status })),
      };
    }
    const o = rows[0];
    const set = {};
    const lines = [];
    if (ORDER_STATUS.includes(a.status)) { set.status = a.status; lines.push(['Status', `${o.status || '—'} → ${a.status}`]); }
    if (has(a.new_due_date)) {
      if (!isDate(a.new_due_date)) return fail('New due date must be YYYY-MM-DD.');
      set.dueDate = a.new_due_date; lines.push(['Delivery', `${day(o.dueDate) || '—'} → ${a.new_due_date}`]);
    }
    if (has(a.fabric)) { set.fabric = str(a.fabric, 80); lines.push(['Fabric', `${o.fabric || '—'} → ${set.fabric}`]); }
    if (has(a.notes)) { set.specialInstructions = str(a.notes, 500); lines.push(['Notes', set.specialInstructions]); }
    if (has(a.price) || has(a.amount_paid)) {
      const price = has(a.price) ? num(a.price) : num(o.price);
      const paid = has(a.amount_paid) ? num(a.amount_paid) : num(o.depositPaid || o.deposit);
      if (o.invoiceId && has(a.amount_paid)) return fail(`This order has invoice ${o.invoiceNumber}. Record the payment on the invoice with edit_invoice; the order's balance updates by itself.`);
      if (paid > price) return fail('Amount paid is more than the price.');
      Object.assign(set, o.invoiceId ? { price, basePrice: price } : {
        price, basePrice: price, depositPaid: paid, deposit: paid,
        balance: price - paid, balanceDue: price - paid, paymentStatus: paymentStatus(price, paid),
      });
      if (has(a.price)) lines.push(['Price', `${money(o.price)} → ${money(price)}`]);
      if (has(a.amount_paid)) lines.push(['Paid so far', `${money(o.depositPaid || o.deposit)} → ${money(paid)}`]);
      lines.push(o.invoiceId ? ['Invoice', `${o.invoiceNumber} is not changed`] : ['Balance', money(price - paid)]);
    }
    if (photo.url) {
      set.imageUrl = photo.url;
      set.images = [photo.url];
      lines.push(['Photo', o.imageUrl ? 'Replace the photo' : 'Add the photo']);
    }
    if (!lines.length) return fail('Nothing to change was given.');
    const item = o.garmentDescription || o.name || o.garmentType || 'order';
    return {
      kind: 'edit_order',
      title: `Edit order: ${item} for ${o.clientName}`,
      image: photo.url,
      lines,
      requests: [{ method: 'PUT', path: `/api/order/edit/${encodeURIComponent(o.id)}`, body: set }],
    };
  },

  async prepare_create_appointment(owner, a) {
    if (!isDate(a.date)) return fail('Date must be YYYY-MM-DD.');
    if (!isTime(a.time)) return fail('Time must be HH:MM (24-hour).');
    const found = await findClient(owner, a.client);
    if (found.pickOne) return found;
    const c = found.client;
    const clientName = c?.name || str(a.client, 120);
    const purpose = str(a.purpose, 80) || 'Fitting';
    const body = {
      clientName,
      date: a.date,
      time: a.time,
      purpose,
      appointmentType: purpose,
      duration: str(a.duration, 30) || '30 minutes',
      status: 'Scheduled',
      notes: str(a.notes, 500),
      location: str(a.location, 80) || 'Shop',
      phone: str(a.phone, 25) || c?.phone || '',
      email: c?.email || '',
    };
    return {
      kind: 'create_appointment',
      title: `Appointment: ${clientName}, ${a.date} ${a.time}`,
      lines: [['Client', clientName], ['Date', a.date], ['Time', a.time], ['Purpose', purpose], ['Duration', body.duration], ['Location', body.location], ['Notes', body.notes]],
      requests: [{ method: 'POST', path: '/api/appointment/create', body }],
    };
  },

  async prepare_edit_appointment(owner, a) {
    const who = str(a.client, 80);
    if (!who) return fail('Say whose appointment it is.');
    let rows = await Appointment.find({ userEmail: owner, clientName: like(who) }).sort({ date: -1 }).limit(30).lean();
    if (isDate(a.date)) rows = rows.filter((x) => day(x.date) === a.date);
    else {
      const today = new Date().toISOString().slice(0, 10);
      const upcoming = rows.filter((x) => day(x.date) >= today);
      if (upcoming.length) rows = upcoming;
    }
    if (!rows.length) return fail('No matching appointment found.');
    if (rows.length > 1) {
      return { error: 'Several appointments match. Ask which date.', pickOne: rows.slice(0, 8).map((x) => ({ client: x.clientName, date: day(x.date), time: x.time, purpose: x.purpose })) };
    }
    const x = rows[0];
    const set = {};
    const lines = [];
    if (has(a.new_date)) {
      if (!isDate(a.new_date)) return fail('New date must be YYYY-MM-DD.');
      set.date = a.new_date; lines.push(['Date', `${day(x.date)} → ${a.new_date}`]);
    }
    if (has(a.new_time)) {
      if (!isTime(a.new_time)) return fail('New time must be HH:MM (24-hour).');
      set.time = a.new_time; lines.push(['Time', `${x.time || '—'} → ${a.new_time}`]);
    }
    if (APPT_STATUS.includes(a.status)) { set.status = a.status; lines.push(['Status', `${x.status || '—'} → ${a.status}`]); }
    if (has(a.purpose)) { set.purpose = str(a.purpose, 80); set.appointmentType = set.purpose; lines.push(['Purpose', set.purpose]); }
    if (has(a.location)) { set.location = str(a.location, 80); lines.push(['Location', set.location]); }
    if (has(a.notes)) { set.notes = str(a.notes, 500); lines.push(['Notes', set.notes]); }
    if (!lines.length) return fail('Nothing to change was given.');
    return {
      kind: 'edit_appointment',
      title: `Edit appointment: ${x.clientName}, ${day(x.date)}`,
      lines,
      requests: [{ method: 'PUT', path: `/api/appointment/edit/${encodeURIComponent(x.id)}`, body: set }],
    };
  },

  async prepare_create_inventory_item(owner, a, ctx) {
    const photo = photoFor(ctx, a.photo);
    if (photo.error) return fail(photo.error);
    const name = str(a.name, 120);
    const category = str(a.category, 60);
    if (!name || !category) return fail('Item name and category are required.');
    const quantity = num(a.quantity);
    const price = num(a.price);
    const reorderPoint = num(a.reorder_point);
    const sku = str(a.sku, 40) || `${name.replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase() || 'ITM'}${Date.now().toString().slice(-4)}`;
    const dup = await Inventory.findOne({ userEmail: owner, sku: exact(sku) }).select('name').lean();
    if (dup) return fail(`SKU ${sku} is already used by ${dup.name}.`);
    const supplier = str(a.supplier, 80);
    const unit = UNITS.includes(a.unit) ? a.unit : 'pieces';
    const body = {
      name, sku, category, subcategory: '',
      suppliers: supplier ? [{ name: supplier, contact: '' }] : [],
      supplierName: supplier,
      quantity, unit, price, reorderPoint,
      status: stockStatus(quantity, reorderPoint),
      color: str(a.color, 40), description: '', imageUrl: photo.url,
    };
    return {
      kind: 'create_inventory',
      title: `Add stock item: ${name}`,
      image: photo.url,
      lines: [['Name', name], ['SKU', sku], ['Category', category], ['Quantity', `${quantity} ${unit}`], ['Price per unit', money(price)], ['Re-order point', String(reorderPoint)], ['Supplier', supplier], ['Color', body.color]],
      requests: [{ method: 'POST', path: '/api/inventory/create', body }],
    };
  },

  async prepare_edit_inventory_item(owner, a, ctx) {
    const photo = photoFor(ctx, a.photo);
    if (photo.error) return fail(photo.error);
    const q = str(a.item, 80);
    if (!q) return fail('Say which stock item.');
    let rows = await Inventory.find({ userEmail: owner, $or: [{ name: like(q) }, { sku: like(q) }] }).limit(8).lean();
    if (rows.length > 1) {
      const same = rows.filter((i) => exact(q).test(i.name || '') || exact(q).test(i.sku || ''));
      if (same.length === 1) rows = same;
    }
    if (!rows.length) return fail(`No stock item found for "${q}".`);
    if (rows.length > 1) return { error: 'Several items match. Ask which one.', pickOne: rows.map((i) => ({ name: i.name, sku: i.sku, quantity: i.quantity })) };
    const i = rows[0];
    const set = {};
    const lines = [];
    let qty = num(i.quantity);
    if (has(a.set_quantity)) qty = num(a.set_quantity);
    else if (has(a.add_quantity)) qty = num(i.quantity) + num(a.add_quantity);
    if (qty < 0) return fail(`That would make the stock negative (only ${i.quantity} ${i.unit || ''} left).`);
    if (qty !== num(i.quantity)) { set.quantity = qty; lines.push(['Quantity', `${num(i.quantity)} → ${qty} ${i.unit || ''}`.trim()]); }
    if (has(a.price)) { set.price = num(a.price); lines.push(['Price per unit', `${money(i.price)} → ${money(set.price)}`]); }
    const reorder = has(a.reorder_point) ? num(a.reorder_point) : num(i.reorderPoint);
    if (has(a.reorder_point)) { set.reorderPoint = reorder; lines.push(['Re-order point', `${num(i.reorderPoint)} → ${reorder}`]); }
    if (has(a.name)) { set.name = str(a.name, 120); lines.push(['Name', `${i.name} → ${set.name}`]); }
    if (has(a.category)) { set.category = str(a.category, 60); lines.push(['Category', `${i.category || '—'} → ${set.category}`]); }
    if (UNITS.includes(a.unit)) { set.unit = a.unit; lines.push(['Unit', `${i.unit || '—'} → ${a.unit}`]); }
    if (photo.url) { set.imageUrl = photo.url; lines.push(['Photo', i.imageUrl ? 'Replace the photo' : 'Add the photo']); }
    if (!lines.length) return fail('Nothing to change was given.');
    set.status = stockStatus(qty, reorder);
    return {
      kind: 'edit_inventory',
      title: `Edit stock: ${i.name}`,
      image: photo.url,
      lines,
      requests: [{ method: 'PUT', path: `/api/inventory/edit/${encodeURIComponent(i.id)}`, body: set }],
    };
  },

  async prepare_create_design(owner, a, ctx) {
    const photo = photoFor(ctx, a.photo);
    if (photo.error) return fail(photo.error);
    const name = str(a.name, 120);
    if (!name) return fail('Design name is required.');
    const price = num(a.price);
    if (price < 0) return fail('Price cannot be negative.');
    const asked = str(a.category, 60);
    const category = ORDER_CATEGORIES.find((x) => x.toLowerCase() === asked.toLowerCase()) || 'Others';
    const customCategory = category === 'Others' ? asked && asked.toLowerCase() !== 'others' ? asked : 'Others' : '';
    let c = null;
    if (has(a.client)) {
      const found = await findClient(owner, a.client);
      if (found.pickOne) return found;
      c = found.client || null;
      if (!c) return fail(`No client found for "${str(a.client, 80)}". Leave the client out or add the client first.`);
    }
    // Same fields as the design form; the design endpoint reads them from a "data" text
    const data = {
      name, category, customCategory, description: str(a.description, 1000), price,
      imageUrl: photo.url, images: photo.url ? [photo.url] : [],
      clientId: c?.id || '', clientName: c?.name || '', clientPhone: c?.phone || '',
      status: 'Active', type: 'design',
    };
    return {
      kind: 'create_design',
      title: `New design: ${name}`,
      image: photo.url,
      lines: [
        ['Name', name], ['Category', customCategory || category], ['Price', price ? money(price) : ''],
        ['Client', data.clientName], ['Description', data.description], ['Photo', photo.url ? 'Added' : 'No photo'],
      ],
      requests: [{ method: 'POST', path: '/api/design/create', body: { data: JSON.stringify(data) } }],
    };
  },

  async prepare_create_feedback(owner, a, ctx) {
    const photo = photoFor(ctx, a.photo);
    if (photo.error) return fail(photo.error);
    const comment = str(a.comment, 1000);
    if (!comment) return fail('The feedback text (comment) is required.');
    if (!has(a.client)) return fail('Say which client the feedback is from.');
    const rating = has(a.rating) ? Math.round(num(a.rating)) : 5;
    if (rating < 1 || rating > 5) return fail('Rating must be from 1 to 5.');
    const found = await findClient(owner, a.client);
    if (found.pickOne) return found;
    const c = found.client; // feedback can be from someone not saved as a client
    const clientName = c?.name || str(a.client, 120);
    // Same fields as the feedback form
    const body = {
      clientId: c?.id || `client_${Date.now()}`,
      clientName,
      clientEmail: c?.email || '',
      rating,
      comment,
      productName: str(a.product_name, 120),
      orderNumber: str(a.order_number, 40),
      invoiceNumber: '',
      status: 'approved',
      isPublic: true,
      imageUrl: photo.url,
    };
    return {
      kind: 'create_feedback',
      title: `New feedback from ${clientName}`,
      image: photo.url,
      lines: [
        ['Client', c ? clientName : `${clientName} (not a saved client)`], ['Rating', `${'★'.repeat(rating)}${'☆'.repeat(5 - rating)}`],
        ['Comment', comment], ['Product', body.productName], ['Order', body.orderNumber], ['Photo', photo.url ? 'Added' : 'No photo'],
      ],
      requests: [{ method: 'POST', path: '/api/feedback/create', body }],
    };
  },

  async prepare_create_invoice(owner, a) {
    if (!isDate(a.due_date)) return fail('Due date must be YYYY-MM-DD.');
    const items = (Array.isArray(a.items) ? a.items : [])
      .map((it) => ({ itemType: 'Service', category: '', description: str(it?.description, 120), quantity: Math.max(1, num(it?.quantity) || 1), price: num(it?.price) }))
      .filter((it) => it.description && it.price > 0)
      .slice(0, 20);
    if (!items.length) return fail('Add at least one item with a price.');
    const found = await findClient(owner, a.client);
    if (found.pickOne) return found;
    const c = found.client;
    const clientName = c?.name || str(a.client, 120);
    const subtotal = items.reduce((s, it) => s + it.quantity * it.price, 0);
    const discount = Math.min(Math.max(num(a.discount), 0), 100);
    const taxRate = Math.min(Math.max(num(a.tax_rate), 0), 100);
    const discountAmount = (subtotal * discount) / 100;
    const taxAmount = ((subtotal - discountAmount) * taxRate) / 100;
    const total = Math.round((subtotal - discountAmount + taxAmount) * 100) / 100;
    const paid = Math.min(num(a.amount_paid), total);
    const status = paid >= total ? 'Paid' : paid > 0 ? 'Partially Paid' : 'Unpaid';
    const invoiceNumber = `INV-${new Date().getFullYear()}-${Date.now().toString().slice(-5)}${Math.floor(Math.random() * 90 + 10)}`;
    const body = {
      invoiceNumber, clientName,
      clientEmail: c?.email || '', clientPhone: c?.phone || '', clientAddress: c?.address || '',
      status, paymentMethod: str(a.payment_method, 40) || 'Cash',
      createdDate: new Date().toISOString().slice(0, 10), dueDate: a.due_date,
      items, discount, taxRate, subtotal, discountAmount, taxAmount, amount: total, amountPaid: paid,
      notes: str(a.notes, 500),
    };
    return {
      kind: 'create_invoice',
      title: `New invoice for ${clientName}`,
      lines: [
        ['Client', clientName],
        ...items.map((it) => [it.description, `${it.quantity} × ${money(it.price)}`]),
        ['Discount', discount ? `${discount}%` : ''], ['Tax', taxRate ? `${taxRate}%` : ''],
        ['Total', money(total)], ['Paid', money(paid)], ['Status', status], ['Due', a.due_date],
      ],
      requests: [{ method: 'POST', path: '/api/invoice/create', body }],
    };
  },

  async prepare_edit_invoice(owner, a) {
    const n = str(a.invoice_number, 40);
    if (!n) return fail('Say the invoice number.');
    let rows = await Invoice.find({ userEmail: owner, invoiceNumber: like(n) }).limit(6).lean();
    if (rows.length > 1) { const same = rows.filter((i) => exact(n).test(i.invoiceNumber)); if (same.length === 1) rows = same; }
    if (!rows.length) return fail(`No invoice found for "${n}".`);
    if (rows.length > 1) return { error: 'Several invoices match. Ask which one.', pickOne: rows.map((i) => ({ number: i.invoiceNumber, client: i.clientName, amount: i.amount })) };
    const inv = rows[0];
    const total = num(inv.amount);
    const set = {};
    const lines = [];
    if (a.mark_paid === true || has(a.amount_paid)) {
      const paid = a.mark_paid === true ? total : Math.min(num(a.amount_paid), total);
      set.amountPaid = paid;
      set.status = paid >= total ? 'Paid' : paid > 0 ? 'Partially Paid' : 'Unpaid';
      lines.push(['Paid', `${money(inv.amountPaid)} → ${money(paid)} of ${money(total)}`], ['Status', `${inv.status || 'Unpaid'} → ${set.status}`]);
    }
    if (has(a.due_date)) {
      if (!isDate(a.due_date)) return fail('Due date must be YYYY-MM-DD.');
      set.dueDate = a.due_date; lines.push(['Due', `${day(inv.dueDate) || '—'} → ${a.due_date}`]);
    }
    if (has(a.notes)) { set.notes = str(a.notes, 500); lines.push(['Notes', set.notes]); }
    if (!lines.length) return fail('Nothing to change was given.');
    return {
      kind: 'edit_invoice',
      title: `Edit invoice ${inv.invoiceNumber} (${inv.clientName})`,
      lines,
      requests: [{ method: 'PUT', path: `/api/invoice/edit/${encodeURIComponent(inv.id)}`, body: set }],
    };
  },

  async prepare_create_transaction(owner, a) {
    const type = String(a.type || '').toLowerCase();
    if (type !== 'income' && type !== 'expense') return fail('Say if it is income (money in) or expense (money out).');
    const amount = num(a.amount);
    if (amount <= 0) return fail('Amount is required.');
    const description = str(a.description, 200);
    if (!description) return fail('Say what the money was for (description).');
    const category = MONEY_CATEGORIES.find((x) => x.toLowerCase() === str(a.category, 40).toLowerCase()) || (type === 'income' ? 'Sales' : 'Other');
    const date = has(a.date) ? str(a.date, 10) : new Date().toISOString().slice(0, 10);
    if (!isDate(date)) return fail('Date must be YYYY-MM-DD.');
    const paymentMethod = PAY_METHODS.find((x) => x.toLowerCase() === str(a.payment_method, 30).toLowerCase()) || 'Cash';
    // Same fields as the finance form
    const body = {
      description, amount, type, category, date, paymentMethod,
      reference: str(a.reference, 60) || `TXN-${Date.now().toString().slice(-6)}`,
      notes: str(a.notes, 500),
    };
    return {
      kind: 'create_transaction',
      title: `${type === 'income' ? 'Money in' : 'Money out'}: ${money(amount)}`,
      lines: [['Type', type === 'income' ? 'Income (money in)' : 'Expense (money out)'], ['Amount', money(amount)], ['For', description], ['Category', category], ['Date', date], ['Paid by', paymentMethod], ['Reference', body.reference], ['Notes', body.notes]],
      requests: [{ method: 'POST', path: '/api/transaction/create', body }],
    };
  },

  async prepare_edit_transaction(owner, a) {
    const q = str(a.transaction, 80);
    if (!q) return fail('Say which transaction (its description or reference).');
    const find = { userEmail: owner, $or: [{ description: like(q) }, { reference: like(q) }] };
    if (has(a.date)) { if (!isDate(a.date)) return fail('Date must be YYYY-MM-DD.'); find.date = new RegExp(`^${esc(a.date)}`); }
    const rows = await Transaction.find(find).sort({ createdAt: -1 }).limit(6).lean();
    if (!rows.length) return fail(`No transaction found for "${q}".`);
    if (rows.length > 1) return { error: 'Several transactions match. Ask which one (the date helps).', pickOne: rows.map((t) => ({ description: t.description, amount: t.amount, date: day(t.date), reference: t.reference })) };
    const t = rows[0];
    const set = {};
    const lines = [];
    if (has(a.amount)) { const v = num(a.amount); if (v <= 0) return fail('Amount must be more than 0.'); set.amount = v; lines.push(['Amount', `${money(t.amount)} → ${money(v)}`]); }
    if (has(a.type)) { const v = String(a.type).toLowerCase(); if (v !== 'income' && v !== 'expense') return fail('Type must be income or expense.'); set.type = v; lines.push(['Type', `${t.type || '—'} → ${v}`]); }
    if (has(a.category)) { const v = MONEY_CATEGORIES.find((x) => x.toLowerCase() === str(a.category, 40).toLowerCase()); if (!v) return fail(`Category must be one of: ${MONEY_CATEGORIES.join(', ')}.`); set.category = v; lines.push(['Category', `${t.category || '—'} → ${v}`]); }
    if (has(a.description)) { set.description = str(a.description, 200); lines.push(['For', `${t.description || '—'} → ${set.description}`]); }
    if (has(a.date_new)) { if (!isDate(a.date_new)) return fail('New date must be YYYY-MM-DD.'); set.date = a.date_new; lines.push(['Date', `${day(t.date) || '—'} → ${a.date_new}`]); }
    if (has(a.payment_method)) { const v = PAY_METHODS.find((x) => x.toLowerCase() === str(a.payment_method, 30).toLowerCase()) || 'Other'; set.paymentMethod = v; lines.push(['Paid by', `${t.paymentMethod || '—'} → ${v}`]); }
    if (has(a.notes)) { set.notes = str(a.notes, 500); lines.push(['Notes', set.notes]); }
    if (!lines.length) return fail('Nothing to change was given.');
    return {
      kind: 'edit_transaction',
      title: `Edit transaction: ${t.description || t.reference}`,
      lines,
      requests: [{ method: 'PUT', path: `/api/transaction/edit/${encodeURIComponent(t.id)}`, body: set }],
    };
  },

  async prepare_create_loyalty_member(owner, a) {
    const asked = str(a.name, 120);
    if (!asked) return fail('Say which client to add to the loyalty programme.');
    const found = await findClient(owner, asked);
    if (found.pickOne) return found;
    const c = found.client; // the form also allows a name that is not a saved client
    const name = c?.name || asked;
    const email = (str(a.email, 120) || str(c?.email, 120)).toLowerCase();
    const dupFind = { tailorId: owner, $or: [{ name: exact(name) }, ...(email ? [{ email: exact(email) }] : [])] };
    const dup = await LoyaltyMember.findOne(dupFind).select('name level').lean();
    if (dup) return fail(`${dup.name} is already in the loyalty programme (${dup.level || 'Bronze'}). Use edit_loyalty_member to change them.`);
    const level = LOYALTY_LEVELS.find((x) => x.toLowerCase() === str(a.level, 20).toLowerCase()) || 'Bronze';
    const points = Math.max(0, Math.round(num(a.points)));
    const totalSpent = Math.max(0, num(a.total_spent));
    // Same fields as the loyalty form
    const body = { name, email, level, points, totalSpent, notes: str(a.notes, 500), lastActivity: new Date().toISOString() };
    return {
      kind: 'create_loyalty_member',
      title: `Add to loyalty: ${name}`,
      lines: [['Name', c ? name : `${name} (not a saved client)`], ['Email', email], ['Level', level], ['Points', String(points)], ['Total spent', totalSpent ? money(totalSpent) : ''], ['Notes', body.notes]],
      requests: [{ method: 'POST', path: '/api/loyalty-member/create', body }],
    };
  },

  async prepare_edit_loyalty_member(owner, a) {
    const q = str(a.member, 80);
    if (!q) return fail('Say which loyalty member (name or email).');
    let rows = await LoyaltyMember.find({ tailorId: owner, $or: [{ name: like(q) }, { email: like(q) }] }).limit(6).lean();
    if (rows.length > 1) { const same = rows.filter((m) => exact(q).test(m.name || '') || exact(q).test(m.email || '')); if (same.length === 1) rows = same; }
    if (!rows.length) return fail(`No loyalty member found for "${q}". Use create_loyalty_member to add them.`);
    if (rows.length > 1) return { error: 'Several members match. Ask which one.', pickOne: rows.map((m) => ({ name: m.name, email: m.email, level: m.level })) };
    const m = rows[0];
    const set = {};
    const lines = [];
    if (has(a.level)) { const v = LOYALTY_LEVELS.find((x) => x.toLowerCase() === str(a.level, 20).toLowerCase()); if (!v) return fail(`Level must be one of: ${LOYALTY_LEVELS.join(', ')}.`); set.level = v; lines.push(['Level', `${m.level || 'Bronze'} → ${v}`]); }
    if (has(a.points) || has(a.add_points)) {
      const old = num(m.points);
      const change = Number(String(a.add_points ?? '').replace(/[,\s]/g, ''));
      if (!has(a.points) && !Number.isFinite(change)) return fail('add_points must be a number, like 50 or -20.');
      const v = Math.max(0, Math.round(has(a.points) ? num(a.points) : old + change));
      set.points = v; lines.push(['Points', `${old} → ${v}`]);
    }
    if (has(a.total_spent)) { set.totalSpent = Math.max(0, num(a.total_spent)); lines.push(['Total spent', `${money(m.totalSpent)} → ${money(set.totalSpent)}`]); }
    if (has(a.notes)) { set.notes = str(a.notes, 500); lines.push(['Notes', set.notes]); }
    if (!lines.length) return fail('Nothing to change was given.');
    set.lastActivity = new Date().toISOString();
    return {
      kind: 'edit_loyalty_member',
      title: `Edit loyalty member: ${m.name}`,
      lines,
      requests: [{ method: 'PUT', path: `/api/loyalty-member/edit/${encodeURIComponent(m.id)}`, body: set }],
    };
  },

  async prepare_block_days(owner, a) {
    const list = (v) => (Array.isArray(v) ? v : has(v) ? [v] : []).map((d) => str(d, 10));
    const add = list(a.block_dates);
    const remove = list(a.unblock_dates);
    const bad = [...add, ...remove].find((d) => !isDate(d));
    if (bad) return fail(`Dates must be YYYY-MM-DD ("${bad}" is not).`);
    const weekends = a.block_weekends === true || a.block_weekends === 'true' ? true : a.block_weekends === false || a.block_weekends === 'false' ? false : null;
    if (!add.length && !remove.length && weekends === null) return fail('Say which days to block or unblock.');
    if (add.length + remove.length > 60) return fail('That is too many days at once (60 at most).');
    const today = new Date().toISOString().slice(0, 10);
    if (add.some((d) => d < today)) return fail('You can only block today or later.');
    // The endpoint saves the whole list, so start from what is saved now
    const now = await AppointmentBlock.findOne({ userEmail: owner }).lean();
    const oldDates = Array.isArray(now?.dates) ? now.dates : [];
    const oldWeekends = Boolean(now?.blockWeekends);
    const dates = [...new Set([...oldDates.filter((d) => !remove.includes(d)), ...add])].sort();
    const blockWeekends = weekends === null ? oldWeekends : weekends;
    const newlyBlocked = add.filter((d) => !oldDates.includes(d));
    const freed = remove.filter((d) => oldDates.includes(d));
    if (!newlyBlocked.length && !freed.length && blockWeekends === oldWeekends) return fail('Those days are already set like that.');
    const lines = [];
    if (newlyBlocked.length) lines.push(['Block', newlyBlocked.join(', ')]);
    if (freed.length) lines.push(['Open again', freed.join(', ')]);
    if (blockWeekends !== oldWeekends) lines.push(['Weekends', blockWeekends ? 'Blocked' : 'Open']);
    // Appointments already booked on newly blocked days stay; say so
    if (newlyBlocked.length) {
      const booked = await Appointment.countDocuments({ userEmail: owner, status: { $ne: 'Cancelled' }, date: { $in: newlyBlocked.map((d) => new RegExp(`^${d}`)) } });
      if (booked) lines.push(['Note', `${booked} appointment${booked === 1 ? ' is' : 's are'} already booked on these days and will stay`]);
    }
    return {
      kind: 'block_days',
      title: newlyBlocked.length ? `Block ${newlyBlocked.length} day${newlyBlocked.length === 1 ? '' : 's'}` : 'Change blocked days',
      lines,
      requests: [{ method: 'PUT', path: '/api/appointment/blocked-days', body: { blockWeekends, dates } }],
    };
  },

  async prepare_create_staff(owner, a, ctx) {
    const name = str(a.name, 120);
    if (!name) return fail('Staff name is required.');
    const f = staffFields(a, ctx);
    if (f.error) return f;
    const phone = f.set.phone ? f.set.phone.replace(/\D/g, '').slice(-9) : '';
    const dup = await Staff.findOne({ userEmail: owner, $or: [{ name: exact(name) }, ...(phone.length >= 7 ? [{ phone: new RegExp(`${esc(phone)}$`) }] : [])] }).select('name').lean();
    const lines = f.lines.map(([k, , v]) => [k, v]);
    if (dup) lines.push(['Note', `You already have a staff member called ${dup.name} with this name or phone`]);
    return {
      kind: 'create_staff',
      title: `Add staff: ${name}`,
      lines: [['Name', name], ...lines],
      image: f.set.photoUrl,
      requests: [{ method: 'POST', path: '/api/staff/create', body: { name, status: 'Active', ...f.set } }],
    };
  },

  async prepare_edit_staff(owner, a, ctx) {
    const q = str(a.staff, 80);
    if (!q) return fail('Say which staff member (name or phone).');
    const digits = q.replace(/\D/g, '');
    let rows = await Staff.find({ userEmail: owner, $or: [{ name: like(q) }, ...(digits.length >= 6 ? [{ phone: new RegExp(esc(digits.slice(-9))) }] : [])] }).limit(6).lean();
    if (rows.length > 1) { const same = rows.filter((s) => exact(q).test(s.name || '')); if (same.length === 1) rows = same; }
    if (!rows.length) return fail(`No staff member found for "${q}". Use create_staff to add them.`);
    if (rows.length > 1) return { error: 'Several staff match. Ask which one.', pickOne: rows.map((s) => ({ name: s.name, job: s.jobTitle, phone: s.phone })) };
    const s = rows[0];
    const f = staffFields(a, ctx);
    if (f.error) return f;
    const set = { ...f.set };
    const lines = f.lines.map(([k, key, v]) => {
      const old = key === 'photoUrl' || key === 'accountNumber' ? '' // never send the saved account number to the AI
        : key === 'payAmount' ? (num(s.payAmount) ? money(s.payAmount) : '')
        : key === 'payType' ? PAY_TYPES[s.payType] : s[key];
      return [k, has(old) ? `${str(old, 120)} → ${v}` : v];
    });
    if (has(a.new_name)) { set.name = str(a.new_name, 120); lines.unshift(['Name', `${s.name} → ${set.name}`]); }
    if (!lines.length) return fail('Nothing to change was given.');
    return {
      kind: 'edit_staff',
      title: `Edit staff: ${s.name}`,
      lines,
      image: set.photoUrl,
      requests: [{ method: 'PUT', path: `/api/staff/edit/${encodeURIComponent(s.id)}`, body: set }],
    };
  },

  async prepare_add_team_member(owner, a) {
    const name = str(a.name, 80);
    const email = str(a.email, 120).toLowerCase();
    if (!name) return fail('Team member name is required.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('A valid email is required (they get an invite there).');
    if (email === String(owner).toLowerCase()) return fail('That is your own email.');
    const dup = await SubAdmin.findOne({ email }).select('_id').lean();
    if (dup) return fail('This email is already a team member.');
    const asked = (Array.isArray(a.access) ? a.access : has(a.access) ? String(a.access).split(/[,\s]+/) : []).map((x) => String(x).toLowerCase().replace(/[^a-z]/g, ''));
    const unknown = asked.filter((x) => x && !TEAM_AREAS.includes(x));
    if (unknown.length) return fail(`Unknown access: ${unknown.join(', ')}. Use: ${TEAM_AREAS.join(', ')}.`);
    const permissions = Object.fromEntries(TEAM_AREAS.map((k) => [k, k === 'dashboard' || asked.includes(k)]));
    const phone = str(a.phone, 25).replace(/[^\d+]/g, '');
    const role = str(a.role, 40) || 'admin';
    // Same fields as the team form
    const body = { name, email, phone, phoneNumber: phone, role, permissions };
    const open = TEAM_AREAS.filter((k) => permissions[k]);
    return {
      kind: 'add_team_member',
      title: `Add team member: ${name}`,
      lines: [['Name', name], ['Email', email], ['Phone', phone], ['Role', role], ['Can open', open.join(', ')], ['Invite', `An email goes to ${email} to set a password`]],
      requests: [{ method: 'POST', path: '/api/sub-admin/create', body }],
    };
  },
};

const isActionTool = (name) => name === 'prepare_change';

// The page a team member needs permission for, to make each change (same names as the team form).
// 'owner' = only the account owner.
const KIND_AREA = {
  create_client: 'clients', edit_client: 'clients', save_measurements: 'clients',
  create_order: 'ordermanagement', edit_order: 'ordermanagement',
  create_appointment: 'appointments', edit_appointment: 'appointments', block_days: 'appointments',
  create_inventory_item: 'inventory', edit_inventory_item: 'inventory',
  create_invoice: 'invoices', edit_invoice: 'invoices',
  create_design: 'designs',
  create_feedback: 'crm', create_loyalty_member: 'crm', edit_loyalty_member: 'crm',
  create_transaction: 'finances', edit_transaction: 'finances',
  create_staff: 'staff', edit_staff: 'staff',
  add_team_member: 'owner',
};

/** Only these requests may ever be built (the web checks the same rule). */
const ALLOWED = /^\/api\/(?:(?:client|order|appointment|inventory|measurement|invoice|design|feedback|transaction|loyalty-member|staff)\/(?:create|edit\/[^/]+)|appointment\/blocked-days|sub-admin\/create)$/;
const safe = (action) =>
  action.requests.every((r) => (r.method === 'POST' || r.method === 'PUT') && ALLOWED.test(r.path));

/**
 * Runs the prepare_change tool. Returns { action?, forAi }:
 *   action → shown to the person as a card to confirm
 *   forAi  → the short result the AI sees (it must tell the person to check and confirm)
 */
async function prepareAction(ownerEmail, name, rawArgs, ctx = {}) {
  let args = {};
  try {
    args = typeof rawArgs === 'string' ? JSON.parse(rawArgs || '{}') : rawArgs || {};
    if (typeof args !== 'object' || Array.isArray(args)) args = {};
  } catch {
    return { forAi: { error: 'Invalid arguments' } };
  }
  try {
    // ctx.photosOn: this app can show photo cards (and design / feedback cards)
    const kinds = kindsFor({ photos: ctx.photosOn });
    const builder = Object.hasOwn(kinds, args.kind) ? builders[`prepare_${args.kind}`] : null;
    if (!builder) return { forAi: { error: `Unknown kind. Use one of: ${Object.keys(kinds).join(', ')}` } };
    // A team member can only change what their permissions allow (the owner can change everything)
    const area = KIND_AREA[args.kind];
    const who = ctx.who;
    if (area === 'owner' && !who?.isOwner) {
      return { forAi: { error: 'No permission: only the account owner can add team members. Tell the user politely and do not draft it.' } };
    }
    if (area !== 'owner' && !allowed(who, area)) return { forAi: noPermission(area) };
    const fields = args.fields && typeof args.fields === 'object' && !Array.isArray(args.fields) ? args.fields : {};
    const out = await builder(ownerEmail, fields, ctx);
    if (!out || out.error || !out.requests) return { forAi: out || { error: 'Could not prepare that' } };
    if (!safe(out)) return { forAi: { error: 'That change is not allowed.' } };
    const action = {
      id: newActionId(),
      kind: out.kind,
      title: out.title,
      lines: out.lines.filter(([, v]) => has(v)).map(([k, v]) => [String(k), String(v)]),
      requests: out.requests,
      status: 'pending',
      ...(out.image ? { image: out.image } : {}), // the photo going on the record, shown on the card
    };
    return {
      action,
      forAi: { prepared: action.title, details: Object.fromEntries(action.lines), note: 'NOT saved yet. Tell the user to check the card and tap Confirm.' },
    };
  } catch (e) {
    console.error(`[ai] prepare_change ${args.kind} failed:`, e.message);
    return { forAi: { error: 'Could not prepare that right now' } };
  }
}

module.exports = { definitions, definitionsFor, isActionTool, prepareAction, ALLOWED, _internal: { findClient, builders, photoFor } };
