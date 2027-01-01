// "Add this to Finance?" for invoices, orders and stock, and "Create invoice" for orders.
// The rules are in services/recordLinks.js.
const Inventory = require('../models/Inventory');
const Invoice = require('../models/Invoice');
const Transaction = require('../models/Transaction');
const links = require('../services/recordLinks');
const { offerOf } = require('../services/loyaltyLink');

const fail = (res, status, error, code) => res.status(status).json({ success: false, ...(code ? { code } : {}), error });
const crash = (res, where, error) => {
  console.error(`[links] ${where} failed:`, error.message);
  return fail(res, 500, 'Something went wrong. Please try again.');
};
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const plain = (doc) => (typeof doc?.toObject === 'function' ? doc.toObject({ virtuals: false }) : doc);
const noFinance = (res) => fail(res, 403, "You don't have permission to use Finance.", 'NO_PERMISSION');

/** Saves a Finance record whose id is made from what it is for, so a second tap can't add it again. */
const addOnce = async (fields) => {
  const now = new Date().toISOString();
  try {
    const doc = new Transaction({ ...fields, createdAt: now, updatedAt: now });
    await doc.save();
    return plain(doc);
  } catch (error) {
    if (error.code !== 11000) throw error;
    return null;
  }
};

/** GET /api/transaction/link/:kind/:id  what to ask about this invoice or order */
const getLink = async (req, res) => {
  try {
    const { kind, id } = req.params;
    const owner = req.effectiveEmail;
    if (kind === 'inventory') {
      const item = await Inventory.findOne({ id: String(id), userEmail: links.owned(owner) }).select('id name').lean();
      if (!item) return fail(res, 404, 'Not found', 'NOT_FOUND');
      return res.json({ success: true, link: { kind, id: item.id, label: item.name, canFinance: await links.canUseFinance(req) } });
    }
    if (kind !== 'invoice' && kind !== 'order') return fail(res, 400, 'Unknown kind');
    const [m, canFinance, canInvoice, canOrder] = await Promise.all([
      links.moneyOf(owner, kind, id), links.canUseFinance(req), links.teamCan(req, 'invoices'), links.teamCan(req, 'ordermanagement'),
    ]);
    // a problem with loyalty must not hide the Finance question
    const loyalty = await offerOf(req, kind, id, m).catch((error) => { console.error('[links] loyalty failed:', error.message); return null; });
    if (m.gone && !m.entries.length && !loyalty?.hasAwards) return fail(res, 404, 'Not found', 'NOT_FOUND');
    const { order, invoice } = m;
    res.json({
      success: true,
      link: {
        kind: m.source.kind,
        id: m.source.id,
        gone: m.gone,
        label: invoice?.invoiceNumber || (order && links.orderTitle(order)) || m.entries[0]?.sourceLabel || '',
        clientName: (invoice || order)?.clientName || '',
        paymentMethod: invoice?.paymentMethod || '',
        canFinance,
        canInvoice,
        ...(canFinance ? { paid: m.paid, recorded: m.recorded, pending: m.pending } : { paid: 0, recorded: 0, pending: 0 }),
        loyalty,
        // payments are recorded on the invoice when there is one
        payment: canInvoice || canOrder ? { paid: m.paid, total: m.total, canEdit: m.source.kind === 'invoice' ? canInvoice : canOrder } : null,
        order: order && { id: order.id, title: links.orderTitle(order), price: links.num(order.price) },
        invoice: invoice && { id: invoice.id, number: invoice.invoiceNumber, amount: links.num(invoice.amount), status: invoice.status },
        invoices: kind === 'order' && order && !invoice && canInvoice ? await links.invoicesToLink(owner, order) : [],
      },
    });
  } catch (error) { crash(res, 'read', error); }
};

/** Money paid went down: the newest linked records are lowered (or removed) by the difference. */
const lowerEntries = async (entries, by) => {
  let left = by;
  let last = null;
  const removed = [];
  for (const t of entries) {
    if (left < 0.01) break;
    const amount = links.num(t.amount);
    if (amount <= left + 0.005) {
      await Transaction.deleteOne({ id: t.id });
      links.mirrorDelete('fashiontally_transactions', t.id);
      removed.push(t.id);
      left = links.round2(left - amount);
    } else {
      last = await Transaction.findOneAndUpdate({ id: t.id }, { $set: { amount: links.round2(amount - left), updatedAt: new Date().toISOString() } }, { new: true }).lean();
      left = 0;
    }
  }
  return { data: last || undefined, removed };
};

/** Stock that was bought: every purchase is its own expense. `key` is made by the app, once per question. */
const addStock = async (req, res) => {
  const owner = req.effectiveEmail;
  const item = await Inventory.findOne({ id: String(req.params.id), userEmail: links.owned(owner) }).lean();
  if (!item) return fail(res, 404, 'Inventory item not found');
  const { type, amount, quantity, key, date, paymentMethod } = req.body || {};
  const cost = links.round2(links.num(amount));
  if (cost <= 0 || cost > 1e12) return fail(res, 400, 'Enter how much you paid.');
  const once = String(key || '').replace(/[^a-z0-9-]/gi, '').slice(0, 40);
  if (once.length < 6) return fail(res, 400, 'key is required');
  const bought = links.num(quantity);
  const data = await addOnce({
    id: `link-inventory-${item.id}-${once}`,
    userEmail: owner,
    type: type === 'income' ? 'income' : 'expense',
    category: type === 'income' ? 'Other' : 'Materials',
    amount: cost,
    paymentMethod: links.text(paymentMethod, 40),
    reference: links.text(item.sku, 80),
    description: `Stock: ${item.name}${bought > 0 ? ` (${bought}${item.unit ? ` ${item.unit}` : ''})` : ''}`,
    date: isDay(date) ? date : new Date().toISOString().slice(0, 10),
    sourceType: 'inventory', sourceId: item.id, sourceLabel: item.name || '',
  });
  return res.status(data ? 201 : 200).json({ success: true, already: !data, ...(data ? { data } : {}) });
};

/** POST /api/transaction/link/:kind/:id  makes Finance match the money paid on an invoice or order, or adds a stock purchase */
const addLink = async (req, res) => {
  try {
    const { kind, id } = req.params;
    if (!['invoice', 'order', 'inventory'].includes(kind)) return fail(res, 400, 'Unknown kind');
    if (!(await links.canUseFinance(req))) return noFinance(res);
    if (kind === 'inventory') return await addStock(req, res);

    const { type, date, paymentMethod } = req.body || {};
    const m = await links.moneyOf(req.effectiveEmail, kind, id);
    if (m.gone) return fail(res, 404, 'Not found');
    if (!m.pending) return res.json({ success: true, already: true });
    if (m.pending < 0) return res.json({ success: true, ...(await lowerEntries(m.entries, -m.pending)) });

    const { invoice, order } = m;
    const label = invoice ? invoice.invoiceNumber : links.orderTitle(order);
    const clientName = (invoice || order).clientName;
    const expense = type === 'expense';
    const data = await addOnce({
      // same money before, same money now, same records: it is the same tap
      id: `link-${m.source.kind}-${m.source.id}-${m.entries.length}-${Math.round(m.recorded * 100)}-${Math.round(m.paid * 100)}`,
      userEmail: req.effectiveEmail,
      type: expense ? 'expense' : 'income',
      category: expense ? 'Other' : 'Sales',
      amount: m.pending,
      paymentMethod: links.text(paymentMethod, 40) || invoice?.paymentMethod || '',
      reference: invoice ? label : `#FT-${String(order.id).slice(-6).toUpperCase()}`,
      description: `${invoice ? `Invoice ${label}` : `Order: ${label}`}${clientName ? ` · ${clientName}` : ''}`,
      date: isDay(date) ? date : new Date().toISOString().slice(0, 10),
      sourceType: m.source.kind, sourceId: m.source.id, sourceLabel: label || '',
    });
    res.status(data ? 201 : 200).json({ success: true, already: !data, ...(data ? { data } : {}) });
  } catch (error) { crash(res, 'add', error); }
};

/** POST /api/transaction/link/:kind/:id/remove  the invoice or order was deleted: take its money out of Finance too */
const removeLink = async (req, res) => {
  try {
    const { kind, id } = req.params;
    if (kind !== 'invoice' && kind !== 'order') return fail(res, 400, 'Unknown kind');
    if (!(await links.canUseFinance(req))) return noFinance(res);
    const m = await links.moneyOf(req.effectiveEmail, kind, id);
    if (!m.gone) return fail(res, 409, 'This record still exists.', 'STILL_EXISTS');
    for (const t of m.entries) {
      await Transaction.deleteOne({ id: t.id });
      links.mirrorDelete('fashiontally_transactions', t.id);
    }
    res.json({ success: true, removed: m.entries.map((t) => t.id) });
  } catch (error) { crash(res, 'remove', error); }
};

/** Before the free plan limit: an order that already has an invoice, or gets an existing one, makes no new invoice. */
const useExistingInvoice = async (req, res, next) => {
  try {
    const owner = req.effectiveEmail;
    if (!(await links.teamCan(req, 'invoices'))) return fail(res, 403, "You don't have permission to create invoices.", 'NO_PERMISSION');
    const order = await links.findOrder(owner, req.params.orderId);
    if (!order) return fail(res, 404, 'Order not found');
    const current = await links.invoiceOfOrder(owner, order);
    if (current) return res.json({ success: true, already: true, data: current });
    const pick = req.body?.invoiceId;
    if (pick) {
      const invoice = await links.findInvoice(owner, pick);
      if (!invoice) return fail(res, 404, 'Invoice not found');
      if (invoice.orderId && await links.findOrder(owner, invoice.orderId)) return fail(res, 409, 'This invoice is already on another order.', 'IN_USE');
      return res.json({ success: true, data: await links.linkInvoice(order, invoice) });
    }
    req.linkOrder = order;
    return next();
  } catch (error) { return crash(res, 'invoice', error); }
};

/** POST /api/invoice/from-order/:orderId */
const createFromOrder = async (req, res) => {
  try {
    const order = req.linkOrder;
    const now = new Date().toISOString();
    const id = `order-${order.id}`; // one invoice per order, even on a double tap
    let data;
    try {
      const doc = new Invoice({ ...links.invoiceFieldsFor(order), id, userEmail: req.effectiveEmail, createdAt: now, updatedAt: now });
      await doc.save();
      data = plain(doc);
    } catch (error) {
      if (error.code !== 11000) throw error;
      data = await links.findInvoice(req.effectiveEmail, id);
      if (!data) throw error;
    }
    await links.syncOrderFromInvoice(data);
    res.status(201).json({ success: true, message: 'Invoice created successfully', data });
  } catch (error) { crash(res, 'invoice', error); }
};

module.exports = { getLink, addLink, removeLink, useExistingInvoice, createFromOrder };
