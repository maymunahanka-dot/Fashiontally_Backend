/**
 * Read-only tools the AI assistant may call. Version 1 cannot add, edit or delete anything.
 *
 * Token saving:
 *   - each tool returns only the few fields needed, never full records
 *   - at most MAX_ROWS rows per call
 *   - totals are counted here, not by the AI
 *
 * Safety: every query is limited to the signed-in business (ownerEmail from the token).
 * The AI never chooses whose data it reads.
 */
const Client = require('../../models/Client');
const Design = require('../../models/Design');
const Invoice = require('../../models/Invoice');
const Appointment = require('../../models/Appointment');
const Inventory = require('../../models/Inventory');
const Transaction = require('../../models/Transaction');
const Measurement = require('../../models/Measurement');
const { getHelp, TOPICS } = require('./helpGuide');

const MAX_ROWS = 15;
const DAY_MS = 24 * 3600 * 1000;

const esc = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const like = (s) => new RegExp(esc(String(s).trim().slice(0, 60)), 'i');
const num = (v) => Number(v) || 0;
const day = (v) => (v ? String(v).slice(0, 10) : '');
const clampLimit = (v) => Math.min(Math.max(parseInt(v, 10) || 10, 1), MAX_ROWS);
const todayStr = () => new Date().toISOString().slice(0, 10);

/** Old web values → current ones */
const orderStatus = (s) => {
  const v = String(s || '').toLowerCase().trim();
  if (v === 'active' || v === 'in progress') return 'in-progress';
  if (v === 'archived') return 'completed';
  return v || 'pending';
};
const orderBalance = (o) => {
  const b = num(o.balanceDue) || num(o.balance);
  if (b) return b;
  const price = num(o.price) * (num(o.quantity) || 1) || num(o.price);
  return Math.max(price - num(o.depositPaid || o.deposit), 0);
};
const CLIENT_MEASURE_FIELDS = ['neck', 'chest', 'breastPoint', 'shoulder', 'waist', 'hips', 'thigh', 'knees', 'inseam',
  'sleeveLength', 'shirtLength', 'blouseLength', 'skirtLength', 'trouserLength'];

/** Is this order for this client? (orders link by id, phone or name) */
const orderIsFor = (o, c) =>
  (c.id && o.clientId === c.id) ||
  (c.phone && o.clientPhone && String(o.clientPhone).replace(/\D/g, '') === String(c.phone).replace(/\D/g, '')) ||
  (c.name && String(o.clientName || '').trim().toLowerCase() === String(c.name).trim().toLowerCase());

/**
 * A client's measurements. Body measurements added in the app are saved in the
 * Measurement collection (linked by the client's email); some older/imported ones sit on
 * the client record itself. Both are merged.
 */
async function clientMeasurements(owner, c) {
  const out = {};
  for (const k of CLIENT_MEASURE_FIELDS) if (String(c[k] || '').trim()) out[k] = c[k];
  const email = String(c.email || '').trim().toLowerCase();
  if (email) {
    const rows = await Measurement.find({ userEmail: owner, clientId: email }).select('name value unit').lean();
    for (const m of rows) if (m.name && String(m.value || '').trim()) out[m.name] = `${m.value}${m.unit ? ` ${m.unit}` : ''}`;
  }
  return out;
}

const invoiceStatus = (i) => String(i.status || 'Unpaid').toLowerCase();
const invoiceOwed = (i) => {
  const st = invoiceStatus(i);
  if (st === 'paid') return 0;
  return Math.max(num(i.amount) - num(i.amountPaid), 0);
};

// ── Tool definitions (OpenAI / OpenRouter function format) ──────────────────
const definitions = [
  {
    type: 'function',
    function: {
      name: 'get_help',
      description: 'Step-by-step guide for using FashionTally. Use for any "how do I..." question.',
      parameters: {
        type: 'object',
        properties: { topic: { type: 'string', enum: TOPICS } },
        required: ['topic'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_clients',
      description: 'Find clients by name or phone, or leave query empty to list clients. Each result has its number of orders and whether body measurements are saved. Also returns the total client count.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' }, limit: { type: 'integer' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_client',
      description: "One client's full details: contact, notes, all saved body measurements, total number of orders with the 5 most recent, and unpaid invoices.",
      parameters: {
        type: 'object',
        properties: { name_or_phone: { type: 'string' } },
        required: ['name_or_phone'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_orders',
      description: 'Orders with totals. Filter by status, due within N days, overdue, or unpaid balance.',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['pending', 'confirmed', 'in-progress', 'completed', 'delivered', 'cancelled', 'open'] },
          due_within_days: { type: 'integer' },
          overdue_only: { type: 'boolean' },
          unpaid_only: { type: 'boolean' },
          client: { type: 'string' },
          limit: { type: 'integer' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_invoices',
      description: 'Invoices with totals owed. Filter by unpaid (includes partly paid), paid, overdue, or client.',
      parameters: {
        type: 'object',
        properties: {
          filter: { type: 'string', enum: ['unpaid', 'paid', 'overdue', 'all'] },
          client: { type: 'string' },
          limit: { type: 'integer' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_appointments',
      description: 'Appointments for today, upcoming, or past.',
      parameters: {
        type: 'object',
        properties: {
          range: { type: 'string', enum: ['today', 'upcoming', 'past'] },
          limit: { type: 'integer' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'check_inventory',
      description: 'Stock items. Search by name, or list only low-stock items (at or below reorder point).',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' }, low_stock_only: { type: 'boolean' }, limit: { type: 'integer' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'finance_summary',
      description: 'Income, expenses and profit totals for a period, with top categories.',
      parameters: {
        type: 'object',
        properties: { period: { type: 'string', enum: ['this_month', 'last_month', 'last_30_days', 'this_year'] } },
        required: ['period'],
      },
    },
  },
];

// ── Handlers ────────────────────────────────────────────────────────────────
const ordersFilter = (owner) => ({
  userEmail: owner,
  $or: [{ type: 'order' }, { type: { $exists: false } }, { type: '' }, { type: null }],
});

const handlers = {
  get_help: async (_owner, { topic }) => ({ guide: getHelp(topic) }),

  search_clients: async (owner, { query, limit }) => {
    const filter = { userEmail: owner };
    if (query && String(query).trim()) {
      const re = like(query);
      filter.$or = [{ name: re }, { phone: re }];
    }
    const [total, rows, orders, measured] = await Promise.all([
      Client.countDocuments({ userEmail: owner }),
      Client.find(filter).select(`id name phone email totalSpent lastOrder ${CLIENT_MEASURE_FIELDS.join(' ')}`)
        .sort({ createdAt: -1 }).limit(clampLimit(limit)).lean(),
      Design.find(ordersFilter(owner)).select('clientId clientPhone clientName').limit(5000).lean(),
      Measurement.find({ userEmail: owner }).select('clientId').lean(),
    ]);
    const measuredEmails = new Set(measured.map((m) => String(m.clientId || '').toLowerCase()));
    return {
      totalClients: total,
      results: rows.map((c) => ({
        name: c.name,
        phone: c.phone,
        totalSpent: num(c.totalSpent),
        lastOrder: day(c.lastOrder),
        orders: orders.filter((o) => orderIsFor(o, c)).length,
        hasMeasurements:
          CLIENT_MEASURE_FIELDS.some((k) => String(c[k] || '').trim()) ||
          (c.email ? measuredEmails.has(String(c.email).toLowerCase()) : false),
      })),
    };
  },

  get_client: async (owner, { name_or_phone }) => {
    const re = like(name_or_phone || '');
    const matches = await Client.find({ userEmail: owner, $or: [{ name: re }, { phone: re }] }).limit(5).lean();
    if (!matches.length) return { found: false };
    if (matches.length > 1) return { found: 'several', pickOne: matches.map((c) => ({ name: c.name, phone: c.phone })) };
    const c = matches[0];

    const [measurements, allOrders, invoices] = await Promise.all([
      clientMeasurements(owner, c),
      Design.find(ordersFilter(owner))
        .select('clientId clientPhone clientName garmentType category status dueDate price quantity balance balanceDue deposit depositPaid createdAt')
        .sort({ createdAt: -1 }).limit(5000).lean(),
      Invoice.find({ userEmail: owner, clientName: c.name }).select('invoiceNumber amount amountPaid status dueDate').lean(),
    ]);
    const orders = allOrders.filter((o) => orderIsFor(o, c));
    const unpaid = invoices.filter((i) => invoiceOwed(i) > 0);
    return {
      name: c.name, phone: c.phone, email: c.email || undefined, address: c.address || undefined,
      notes: c.notes ? String(c.notes).slice(0, 200) : undefined,
      totalSpent: num(c.totalSpent),
      measurements: Object.keys(measurements).length ? measurements : 'none saved',
      totalOrders: orders.length,
      recentOrders: orders.slice(0, 5).map((o) => ({ item: o.garmentType || o.category, status: orderStatus(o.status), due: day(o.dueDate), balance: orderBalance(o) })),
      unpaidInvoices: unpaid.map((i) => ({ number: i.invoiceNumber, owed: invoiceOwed(i), due: day(i.dueDate) })),
      totalOwedOnInvoices: unpaid.reduce((s, i) => s + invoiceOwed(i), 0),
    };
  },

  list_orders: async (owner, { status, due_within_days, overdue_only, unpaid_only, client, limit }) => {
    let rows = await Design.find(ordersFilter(owner))
      .select('clientName garmentType category status dueDate price quantity balance balanceDue deposit depositPaid')
      .sort({ createdAt: -1 }).limit(1000).lean();
    const today = todayStr();
    const closed = new Set(['completed', 'delivered', 'cancelled']);
    rows = rows.map((o) => ({ ...o, st: orderStatus(o.status), due: day(o.dueDate) }));

    if (status === 'open') rows = rows.filter((o) => !closed.has(o.st));
    else if (status) rows = rows.filter((o) => o.st === status);
    if (client) { const re = like(client); rows = rows.filter((o) => re.test(o.clientName || '')); }
    if (overdue_only) rows = rows.filter((o) => o.due && o.due < today && !closed.has(o.st));
    if (due_within_days) {
      const end = new Date(Date.now() + num(due_within_days) * DAY_MS).toISOString().slice(0, 10);
      rows = rows.filter((o) => o.due && o.due >= today && o.due <= end && !closed.has(o.st));
      rows.sort((a, b) => a.due.localeCompare(b.due));
    }
    if (unpaid_only) rows = rows.filter((o) => orderBalance(o) > 0 && o.st !== 'cancelled');

    return {
      count: rows.length,
      totalBalance: rows.reduce((s, o) => s + orderBalance(o), 0),
      results: rows.slice(0, clampLimit(limit)).map((o) => ({
        client: o.clientName, item: o.garmentType || o.category, status: o.st, due: o.due, balance: orderBalance(o),
      })),
    };
  },

  list_invoices: async (owner, { filter = 'unpaid', client, limit }) => {
    const q = { userEmail: owner };
    if (client) q.clientName = like(client);
    let rows = await Invoice.find(q).select('invoiceNumber clientName amount amountPaid status dueDate').sort({ createdAt: -1 }).limit(1000).lean();
    const today = todayStr();
    if (filter === 'unpaid') rows = rows.filter((i) => invoiceOwed(i) > 0);
    if (filter === 'paid') rows = rows.filter((i) => invoiceOwed(i) === 0);
    if (filter === 'overdue') rows = rows.filter((i) => invoiceOwed(i) > 0 && day(i.dueDate) && day(i.dueDate) < today);
    return {
      count: rows.length,
      totalAmount: rows.reduce((s, i) => s + num(i.amount), 0),
      totalOwed: rows.reduce((s, i) => s + invoiceOwed(i), 0),
      results: rows.slice(0, clampLimit(limit)).map((i) => ({
        number: i.invoiceNumber, client: i.clientName, amount: num(i.amount), owed: invoiceOwed(i), status: i.status, due: day(i.dueDate),
      })),
    };
  },

  list_appointments: async (owner, { range = 'upcoming', limit }) => {
    const today = todayStr();
    const q = { userEmail: owner };
    if (range === 'today') q.date = new RegExp(`^${today}`);
    if (range === 'upcoming') q.date = { $gte: today };
    if (range === 'past') q.date = { $lt: today };
    const rows = await Appointment.find(q).select('clientName date time purpose status location')
      .sort({ date: range === 'past' ? -1 : 1 }).limit(clampLimit(limit)).lean();
    return {
      results: rows.map((a) => ({ client: a.clientName, date: day(a.date), time: a.time, purpose: a.purpose, status: a.status, location: a.location })),
    };
  },

  check_inventory: async (owner, { query, low_stock_only, limit }) => {
    const q = { userEmail: owner };
    if (query && String(query).trim()) q.name = like(query);
    let rows = await Inventory.find(q).select('name category quantity unit price reorderPoint').limit(1000).lean();
    if (low_stock_only) rows = rows.filter((i) => num(i.quantity) <= num(i.reorderPoint));
    return {
      count: rows.length,
      results: rows.slice(0, clampLimit(limit)).map((i) => ({
        name: i.name, category: i.category, quantity: num(i.quantity), unit: i.unit, price: num(i.price), reorderPoint: num(i.reorderPoint),
      })),
    };
  },

  finance_summary: async (owner, { period = 'this_month' }) => {
    const now = new Date();
    const y = now.getUTCFullYear(), m = now.getUTCMonth();
    const iso = (d) => d.toISOString().slice(0, 10);
    let from, to = iso(now);
    if (period === 'this_month') from = iso(new Date(Date.UTC(y, m, 1)));
    else if (period === 'last_month') { from = iso(new Date(Date.UTC(y, m - 1, 1))); to = iso(new Date(Date.UTC(y, m, 0))); }
    else if (period === 'this_year') from = iso(new Date(Date.UTC(y, 0, 1)));
    else from = iso(new Date(now.getTime() - 30 * DAY_MS));

    const rows = await Transaction.find({ userEmail: owner }).select('type category amount date createdAt').lean();
    let income = 0, expense = 0;
    const cats = { income: {}, expense: {} };
    for (const t of rows) {
      const d = day(t.date) || day(t.createdAt);
      if (!d || d < from || d > to) continue;
      const kind = String(t.type || '').toLowerCase() === 'expense' ? 'expense' : 'income';
      const amt = num(t.amount);
      if (kind === 'income') income += amt; else expense += amt;
      const c = t.category || 'Other';
      cats[kind][c] = (cats[kind][c] || 0) + amt;
    }
    const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([category, total]) => ({ category, total }));
    return { from, to, income, expense, profit: income - expense, topIncome: top(cats.income), topExpenses: top(cats.expense) };
  },
};

/** Runs one tool call from the AI. Bad names/args return an error object instead of throwing. */
const runTool = async (ownerEmail, name, rawArgs) => {
  const fn = handlers[name];
  if (!fn) return { error: `Unknown tool ${name}` };
  let args = {};
  try {
    args = typeof rawArgs === 'string' ? JSON.parse(rawArgs || '{}') : rawArgs || {};
    if (typeof args !== 'object' || Array.isArray(args)) args = {};
  } catch {
    return { error: 'Invalid arguments' };
  }
  try {
    return await fn(ownerEmail, args);
  } catch (e) {
    console.error(`[ai] tool ${name} failed:`, e.message);
    return { error: 'Could not read that data right now' };
  }
};

module.exports = { definitions, runTool, _internal: { orderStatus, orderBalance, invoiceOwed } };
