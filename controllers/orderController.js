// Orders are stored in the same fashiontally_designs collection as designs,
// distinguished by type: "order" — matching how mm (the tailor portal) works.
const Design = require('../models/Design');
const Staff = require('../models/Staff');
const SubAdmin = require('../models/SubAdmin');
const { invoiceOfOrder, orderDeleted, withoutLinkFields, withoutPayment } = require('../services/recordLinks');

/**
 * Who the order is given to. Only the business's own staff can be picked, and the name
 * always comes from their record. Returns { data } ready to save, or { error }.
 */
const withStaff = async (body, owner) => {
  const data = withoutLinkFields(body);
  delete data.assignedStaffName;
  if (data.assignedStaffId === undefined) return { data };
  const id = String(data.assignedStaffId || '');
  const staff = id && await Staff.findOne({ id, userEmail: String(owner || '').toLowerCase() }).select('name').lean();
  if (id && !staff) return { error: 'This staff member was not found. Please pick again.' };
  return { data: { ...data, assignedStaffId: id, assignedStaffName: staff ? staff.name : '' } };
};

const createOrder = async (req, res) => {
  try {
    const userEmail = req.effectiveEmail;
    const { data, error } = await withStaff(req.body, userEmail);
    if (error) return res.status(400).json({ success: false, error });

    const newOrder = new Design({
      ...data,
      type: 'order',   // always force type = "order"
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      userEmail,
      tailorId: userEmail,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await newOrder.save();
    res.status(201).json({ success: true, message: 'Order created successfully', data: newOrder });
  } catch (error) {
    console.error('❌ Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

const deleteOrder = async (req, res) => {
  try {
    const { id } = req.params;
    const deleted = await Design.findOneAndDelete({ id, type: 'order' });
    if (!deleted) return res.status(404).json({ success: false, error: 'Order not found' });
    await orderDeleted(deleted.userEmail, deleted).catch((e) => console.error('[links] invoice not updated:', e.message));
    res.json({ success: true, message: 'Order deleted successfully', data: deleted });
  } catch (error) {
    console.error('❌ Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

const editOrder = async (req, res) => {
  try {
    const { id } = req.params;
    const { data, error } = await withStaff(req.body, req.effectiveEmail);
    if (error) return res.status(400).json({ success: false, error });

    // Same match as the list: older orders were saved without a type
    const match = { id, $or: [{ type: 'order' }, { type: { $exists: false } }, { type: '' }] };
    // When the order has an invoice, payments are recorded there and the order follows it
    const current = await Design.findOne(match).select('id userEmail invoiceId').lean();
    const invoiced = current?.invoiceId && await invoiceOfOrder(current.userEmail, current);
    const updated = await Design.findOneAndUpdate(
      match,
      { $set: { ...(invoiced ? withoutPayment(data) : data), type: 'order', updatedAt: new Date().toISOString() } },
      { new: true }
    );
    if (!updated) return res.status(404).json({ success: false, error: 'Order not found' });
    res.json({ success: true, message: 'Order updated successfully', data: updated });
  } catch (error) {
    console.error('❌ Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

const getOrder = async (req, res) => {
  try {
    const { id } = req.params;
    const order = await Design.findOne({ id, type: 'order' });
    if (!order) return res.status(404).json({ success: false, error: 'Order not found' });
    res.json({ success: true, data: order });
  } catch (error) {
    console.error('❌ Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

const getOrderByEmail = async (req, res) => {
  try {
    const email = req.effectiveEmail;
    // Match mm: type === "order" OR no type set (legacy records)
    const orders = await Design.find({
      userEmail: email,
      $or: [{ type: 'order' }, { type: { $exists: false } }, { type: '' }],
    }).sort({ createdAt: -1 });
    res.json({ success: true, data: orders });
  } catch (error) {
    console.error('❌ Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/** Names to pick from on an order. Team members who handle orders may not see the Staff page, so names only. */
const getOrderStaff = async (req, res) => {
  try {
    const owner = String(req.effectiveEmail || '').toLowerCase();
    const me = String(req.user?.email || '').toLowerCase();
    if (me !== owner) {
      const member = await SubAdmin.findOne({ email: me }).select('permissions').lean();
      if (member?.permissions?.ordermanagement !== true && member?.permissions?.staff !== true) {
        return res.status(403).json({ success: false, code: 'NO_PERMISSION', error: "You don't have permission to assign orders." });
      }
    }
    const staff = await Staff.find({ userEmail: owner }).select('id name jobTitle status').sort({ name: 1 }).lean();
    res.json({
      success: true,
      data: staff.filter((s) => s.status !== 'Left').map(({ id, name, jobTitle, status }) => ({ id, name, jobTitle, status })),
    });
  } catch (error) {
    console.error('[orders] staff list failed:', error.message);
    res.status(500).json({ success: false, error: 'Could not load staff' });
  }
};

module.exports = { createOrder, deleteOrder, editOrder, getOrder, getOrderByEmail, getOrderStaff };
