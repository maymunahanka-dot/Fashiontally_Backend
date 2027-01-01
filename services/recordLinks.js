/**
 * Links between orders, invoices, stock and Finance.
 *
 *   • An invoice made from an order carries `orderId`; the order carries `invoiceId`.
 *     Payments are then recorded on the invoice and the order's balance follows it.
 *   • A Finance record made from an invoice, an order or a stock purchase carries
 *     `sourceType` + `sourceId`. What is still to be added = money paid − money already added,
 *     so the same payment is never counted twice.
 *
 * Only the server sets these fields: `withoutLinkFields` removes them from what apps send.
 */
const Design = require('../models/Design');
const Invoice = require('../models/Invoice');
const LoyaltyMember = require('../models/LoyaltyMember');
const SubAdmin = require('../models/SubAdmin');
const Transaction = require('../models/Transaction');
const { hasActivePlan } = require('./freePlan');

const LINK_FIELDS = ['orderId', 'invoiceId', 'invoiceNumber', 'sourceType', 'sourceId', 'sourceLabel'];
const PAYMENT_FIELDS = ['deposit', 'depositPaid', 'balance', 'balanceDue', 'paymentStatus'];

const without = (data, fields) => Object.fromEntries(Object.entries(data || {}).filter(([k]) => !fields.includes(k)));
/** For orders and transactions. Invoices keep their own number, so they only lose `orderId`. */
const withoutLinkFields = (data) => without(data, LINK_FIELDS);
const withoutOrderId = (data) => without(data, ['orderId']);
const withoutPayment = (data) => without(data, PAYMENT_FIELDS);

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const round2 = (n) => Math.round(n * 100) / 100;
const text = (v, max) => String(v ?? '').trim().slice(0, max);
/** Records of one account (older ones may differ in case) */
const owned = (email) => new RegExp(`^${String(email || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
const isOrder = { $or: [{ type: 'order' }, { type: { $exists: false } }, { type: '' }] };

const findOrder = (owner, id) => (id ? Design.findOne({ id: String(id), userEmail: owned(owner), ...isOrder }).lean() : null);
const findInvoice = (owner, id) => (id ? Invoice.findOne({ id: String(id), userEmail: owned(owner) }).lean() : null);

/** Money received on an invoice. Older invoices marked Paid count as fully paid. */
const paidOnInvoice = (inv) => {
  const total = num(inv?.amount);
  if (inv?.status === 'Paid') return total;
  if (inv?.status === 'Partially Paid') return Math.min(num(inv.amountPaid), total);
  return 0;
};
const paidOnOrder = (o) => num(o?.depositPaid) || num(o?.deposit);
/** What the whole order costs */
const orderTotal = (o) => num(o?.price) || round2(num(o?.basePrice) + (o?.additionalItems || []).reduce((sum, x) => sum + num(x?.price), 0));
const orderTitle = (o) => o?.garmentDescription || o?.name || o?.title || o?.garmentType || 'Order';

/** While the MongoDB watcher is off, records changed next to the main one are copied to Firebase here. */
const mirror = (collection, doc) => {
  try {
    const sync = require('./syncScheduler.service');
    if (doc && !sync.isMongoWatchActive()) sync.pushToFirebase(collection, doc).catch(() => {});
  } catch (error) { console.error('[links] copy failed:', error.message); }
};
const mirrorDelete = (collection, id) => {
  try { require('./syncScheduler.service').pushDeleteToFirebase(collection, id).catch(() => {}); }
  catch (error) { console.error('[links] copy failed:', error.message); }
};

const saveOrder = async (id, set) => {
  const saved = await Design.findOneAndUpdate({ id }, { $set: { ...set, updatedAt: new Date().toISOString() } }, { new: true }).lean();
  mirror('fashiontally_designs', saved);
  return saved;
};
const saveInvoice = async (id, set) => {
  const saved = await Invoice.findOneAndUpdate({ id }, { $set: { ...set, updatedAt: new Date().toISOString() } }, { new: true }).lean();
  mirror('fashiontally_invoices', saved);
  return saved;
};

/** The order's payment fields, as its invoice says */
const paymentFrom = (invoice) => {
  const total = num(invoice.amount);
  const paid = paidOnInvoice(invoice);
  const balance = Math.max(0, round2(total - paid));
  return {
    deposit: paid, depositPaid: paid, balance, balanceDue: balance,
    paymentStatus: paid <= 0 ? 'unpaid' : balance > 0 ? 'partial' : 'paid',
  };
};

/** After an invoice is saved: its order shows the same money. Returns the order, or null. */
const syncOrderFromInvoice = async (invoice) => {
  if (!invoice?.orderId) return null;
  const order = await findOrder(invoice.userEmail, invoice.orderId);
  if (!order) return null;
  return saveOrder(order.id, { ...paymentFrom(invoice), invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber || '' });
};

/** The invoice of an order, if it still exists */
const invoiceOfOrder = async (owner, order) => {
  const invoice = await findInvoice(owner, order?.invoiceId);
  return invoice && invoice.orderId === order.id ? invoice : null;
};

/** Finance records and loyalty points move with the money: deleting one side of a pair hands them to the other. */
const moveEntries = async (owner, from, to) => {
  const q = { userEmail: owned(owner), sourceType: from.kind, sourceId: from.id };
  const rows = await Transaction.find(q).lean();
  for (const row of rows) {
    const saved = await Transaction.findOneAndUpdate({ id: row.id }, { $set: { sourceType: to.kind, sourceId: to.id, sourceLabel: to.label } }, { new: true }).lean();
    mirror('fashiontally_transactions', saved);
  }
  const [was, now] = [`${from.kind}:${from.id}`, `${to.kind}:${to.id}`];
  const members = await LoyaltyMember.find({ tailorId: owned(owner), 'awards.sourceIds': was }).lean();
  for (const member of members) {
    const awards = member.awards.map((a) => (a.sourceIds.includes(was) ? { ...a, sourceIds: [...new Set([...a.sourceIds, now])] } : a));
    const saved = await LoyaltyMember.findOneAndUpdate({ id: member.id }, { $set: { awards } }, { new: true }).lean();
    mirror('loyaltyMembers', saved);
  }
};

/** After an invoice is deleted: the order stays, with what was paid, but without an invoice. */
const invoiceDeleted = async (owner, invoice) => {
  const order = await findOrder(owner, invoice?.orderId);
  if (!order || order.invoiceId !== invoice.id) return;
  await saveOrder(order.id, { invoiceId: '', invoiceNumber: '' });
  await moveEntries(owner, { kind: 'invoice', id: invoice.id }, { kind: 'order', id: order.id, label: orderTitle(order) });
};

/** After an order is deleted: its invoice stays on its own. */
const orderDeleted = async (owner, order) => {
  const invoice = await invoiceOfOrder(owner, order);
  if (!invoice) return;
  await saveInvoice(invoice.id, { orderId: '' });
  await moveEntries(owner, { kind: 'order', id: order.id }, { kind: 'invoice', id: invoice.id, label: invoice.invoiceNumber });
};

/** The invoice an order turns into: same items, same total, the deposit already on it. */
const invoiceFieldsFor = (order) => {
  const extras = (order.additionalItems || [])
    .map((x) => ({ category: 'Design Work', description: text(x?.name, 200) || 'Item', quantity: 1, price: num(x?.price) }))
    .filter((x) => x.price > 0);
  const extrasTotal = extras.reduce((sum, x) => sum + x.price, 0);
  const total = num(order.price) || num(order.basePrice) + extrasTotal;
  const main = round2(total - extrasTotal);
  const title = orderTitle(order);
  // an order whose extras don't add up to its price is billed as one line
  const items = main >= 0 ? [{ category: 'Design Work', description: title, quantity: 1, price: main }, ...extras]
    : [{ category: 'Design Work', description: title, quantity: 1, price: total }];
  const paid = Math.min(Math.max(0, paidOnOrder(order)), total);
  const today = new Date();
  const due = text(order.dueDate, 10);
  return {
    invoiceNumber: `INV-${today.getFullYear()}-${Date.now().toString().slice(-4)}`,
    clientName: order.clientName || '', clientEmail: order.clientEmail || '', clientPhone: order.clientPhone || '',
    status: total > 0 && paid >= total ? 'Paid' : paid > 0 ? 'Partially Paid' : 'Unpaid',
    paymentMethod: 'Cash',
    items, subtotal: total, discount: 0, discountAmount: 0, taxRate: 0, taxAmount: 0, amount: total, amountPaid: paid, notes: '',
    linkedDesigns: order.designId ? [order.designId] : [],
    createdDate: today.toISOString().slice(0, 10),
    dueDate: /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : new Date(today.getTime() + 7 * 86400000).toISOString().slice(0, 10),
    orderId: order.id,
  };
};

/** One of this client's own invoices is put on the order. Money already paid on either side is kept. */
const linkInvoice = async (order, invoice) => {
  const total = num(invoice.amount);
  const paid = Math.min(total, Math.max(paidOnInvoice(invoice), paidOnOrder(order)));
  const set = { orderId: order.id };
  if (paid > paidOnInvoice(invoice)) Object.assign(set, { amountPaid: paid, status: paid >= total ? 'Paid' : 'Partially Paid' });
  const saved = await saveInvoice(invoice.id, set);
  await syncOrderFromInvoice(saved);
  return saved;
};

/** Invoices of the same client that are not on an order yet, newest first */
const invoicesToLink = async (owner, order) => {
  const same = [];
  if (order.clientEmail) same.push({ clientEmail: owned(order.clientEmail) });
  if (order.clientPhone) same.push({ clientPhone: order.clientPhone });
  if (order.clientName) same.push({ clientName: owned(order.clientName) });
  if (!same.length) return [];
  const rows = await Invoice.find({ userEmail: owned(owner), $or: same }).sort({ createdAt: -1 }).limit(30).lean();
  return rows.filter((i) => !i.orderId).slice(0, 5).map((i) => ({ id: i.id, number: i.invoiceNumber, amount: num(i.amount), date: text(i.createdDate || i.createdAt, 10) }));
};

/** A team member needs the permission; the owner can always. */
const teamCan = async (req, permission) => {
  const owner = String(req.effectiveEmail || '').toLowerCase();
  const me = String(req.user?.email || '').toLowerCase();
  if (me === owner) return true;
  const member = await SubAdmin.findOne({ email: me }).select('permissions').lean();
  return member?.permissions?.[permission] === true;
};
/** Finance must be open for this person: by permission and by plan */
const canUseFinance = async (req) => (await teamCan(req, 'finances')) && hasActivePlan(req.effectiveEmail).catch(() => true);

/** Small differences come from changing money to another currency and back, not from a payment */
const sameMoney = (a, b, already) => Math.abs(a - b) < (already ? Math.min(20, Math.max(0.01, Math.max(a, b) * 0.01)) : 0.01);

/**
 * What one record has to do with Finance: its price (`total`), money paid, money already added, and the rest.
 * An order that has an invoice answers for its invoice. `gone`: the record was deleted.
 */
const moneyOf = async (owner, kind, id) => {
  let order = null;
  let invoice = null;
  if (kind === 'order') {
    order = await findOrder(owner, id);
    invoice = order && await invoiceOfOrder(owner, order);
  } else {
    invoice = await findInvoice(owner, id);
    order = invoice && await findOrder(owner, invoice.orderId);
  }
  const source = invoice ? { kind: 'invoice', id: invoice.id } : { kind, id };
  const from = [{ sourceType: source.kind, sourceId: source.id }];
  // a deposit added before the invoice existed counts for the invoice too
  if (invoice && order) from.push({ sourceType: 'order', sourceId: order.id });
  const entries = await Transaction.find({ userEmail: owned(owner), $or: from }).sort({ createdAt: -1 }).lean();
  const recorded = round2(entries.reduce((sum, t) => sum + num(t.amount), 0));
  const gone = !invoice && !order;
  const paid = invoice ? paidOnInvoice(invoice) : order ? paidOnOrder(order) : 0;
  const total = invoice ? num(invoice.amount) : orderTotal(order);
  const settled = sameMoney(paid, recorded, recorded > 0 && paid > 0);
  return { source, order, invoice, entries, recorded, paid, total, gone, pending: settled ? 0 : round2(paid - recorded) };
};

module.exports = {
  canUseFinance, findInvoice, findOrder, invoiceDeleted, invoiceFieldsFor, invoiceOfOrder, invoicesToLink, linkInvoice, mirror,
  mirrorDelete, moneyOf, num, orderDeleted, orderTitle, owned, paidOnInvoice, round2, sameMoney, syncOrderFromInvoice, teamCan, text,
  withoutLinkFields, withoutOrderId, withoutPayment,
};
