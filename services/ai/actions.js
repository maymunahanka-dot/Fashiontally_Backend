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
const Client = require('../../models/Client');
const Design = require('../../models/Design');
const Invoice = require('../../models/Invoice');
const Appointment = require('../../models/Appointment');
const Inventory = require('../../models/Inventory');
const Measurement = require('../../models/Measurement');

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
const definitions = [{
  type: 'function',
  function: {
    name: 'prepare_change',
    description: `Draft a new record or a change for the user to confirm (nothing is saved until they tap Confirm). Order statuses: ${ORDER_STATUS.join('|')}. Fields per kind (* = required):\n${Object.entries(KINDS).map(([k, v]) => `${k}: ${v}`).join('\n')}`,
    parameters: {
      type: 'object',
      properties: { kind: { type: 'string', enum: Object.keys(KINDS) }, fields: { type: 'object' } },
      required: ['kind', 'fields'],
    },
  },
}];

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

  async prepare_create_order(owner, a) {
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
    };
    return {
      kind: 'create_order',
      title: `New order: ${item} for ${clientName}`,
      lines: [
        ['Client', c ? clientName : `${clientName} (not a saved client)`], ['Item', item], ['Category', category],
        ['Fabric', body.fabric], ['Quantity', String(body.quantity)], ['Delivery', dueDate],
        ['Price', money(price)], ['Deposit', money(deposit)], ['Balance', money(price - deposit)], ['Status', status], ['Notes', body.specialInstructions],
      ],
      requests: [{ method: 'POST', path: '/api/order/create', body }],
    };
  },

  async prepare_edit_order(owner, a) {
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
      if (paid > price) return fail('Amount paid is more than the price.');
      Object.assign(set, {
        price, basePrice: price, depositPaid: paid, deposit: paid,
        balance: price - paid, balanceDue: price - paid, paymentStatus: paymentStatus(price, paid),
      });
      if (has(a.price)) lines.push(['Price', `${money(o.price)} → ${money(price)}`]);
      if (has(a.amount_paid)) lines.push(['Paid so far', `${money(o.depositPaid || o.deposit)} → ${money(paid)}`]);
      lines.push(['Balance', money(price - paid)]);
    }
    if (!lines.length) return fail('Nothing to change was given.');
    const item = o.garmentDescription || o.name || o.garmentType || 'order';
    return {
      kind: 'edit_order',
      title: `Edit order: ${item} for ${o.clientName}`,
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

  async prepare_create_inventory_item(owner, a) {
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
      color: str(a.color, 40), description: '', imageUrl: '',
    };
    return {
      kind: 'create_inventory',
      title: `Add stock item: ${name}`,
      lines: [['Name', name], ['SKU', sku], ['Category', category], ['Quantity', `${quantity} ${unit}`], ['Price per unit', money(price)], ['Re-order point', String(reorderPoint)], ['Supplier', supplier], ['Color', body.color]],
      requests: [{ method: 'POST', path: '/api/inventory/create', body }],
    };
  },

  async prepare_edit_inventory_item(owner, a) {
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
    if (!lines.length) return fail('Nothing to change was given.');
    set.status = stockStatus(qty, reorder);
    return {
      kind: 'edit_inventory',
      title: `Edit stock: ${i.name}`,
      lines,
      requests: [{ method: 'PUT', path: `/api/inventory/edit/${encodeURIComponent(i.id)}`, body: set }],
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
};

const isActionTool = (name) => name === 'prepare_change';

/** Only these requests may ever be built (the web checks the same rule). */
const ALLOWED = /^\/api\/(client|order|appointment|inventory|measurement|invoice)\/(create|edit\/[^/]+)$/;
const safe = (action) =>
  action.requests.every((r) => (r.method === 'POST' || r.method === 'PUT') && ALLOWED.test(r.path));

/**
 * Runs the prepare_change tool. Returns { action?, forAi }:
 *   action → shown to the person as a card to confirm
 *   forAi  → the short result the AI sees (it must tell the person to check and confirm)
 */
async function prepareAction(ownerEmail, name, rawArgs) {
  let args = {};
  try {
    args = typeof rawArgs === 'string' ? JSON.parse(rawArgs || '{}') : rawArgs || {};
    if (typeof args !== 'object' || Array.isArray(args)) args = {};
  } catch {
    return { forAi: { error: 'Invalid arguments' } };
  }
  try {
    const builder = builders[`prepare_${args.kind}`];
    if (!builder) return { forAi: { error: `Unknown kind. Use one of: ${Object.keys(KINDS).join(', ')}` } };
    const fields = args.fields && typeof args.fields === 'object' && !Array.isArray(args.fields) ? args.fields : {};
    const out = await builder(ownerEmail, fields);
    if (!out || out.error || !out.requests) return { forAi: out || { error: 'Could not prepare that' } };
    if (!safe(out)) return { forAi: { error: 'That change is not allowed.' } };
    const action = {
      id: newActionId(),
      kind: out.kind,
      title: out.title,
      lines: out.lines.filter(([, v]) => has(v)).map(([k, v]) => [String(k), String(v)]),
      requests: out.requests,
      status: 'pending',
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

module.exports = { definitions, isActionTool, prepareAction, ALLOWED, _internal: { findClient, builders } };
