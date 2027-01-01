const LoyaltyMember = require('../models/LoyaltyMember');
const LoyaltySetting = require('../models/LoyaltySetting');
const links = require('../services/recordLinks');
const loyalty = require('../services/loyaltyLink');

/** Which sales gave points is only written by the server */
const withoutAwards = ({ awards, ...data } = {}) => data;

const createLoyaltyMember = async (req, res) => {
  try {
    const data = withoutAwards(req.body);
    const userEmail = req.effectiveEmail;
    const newMember = new LoyaltyMember({
      ...data,
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      tailorId: userEmail,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await newMember.save();
    res.status(201).json({ success: true, message: 'Loyalty member created successfully', data: newMember });
  } catch (error) {
    console.error('❌ Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

const deleteLoyaltyMember = async (req, res) => {
  try {
    const { id } = req.params;
    const deleted = await LoyaltyMember.findOneAndDelete({ id });
    if (!deleted) return res.status(404).json({ success: false, error: 'Loyalty member not found' });
    res.json({ success: true, message: 'Loyalty member deleted successfully', data: deleted });
  } catch (error) {
    console.error('❌ Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

const editLoyaltyMember = async (req, res) => {
  try {
    const { id } = req.params;
    const data = withoutAwards(req.body);
    const updated = await LoyaltyMember.findOneAndUpdate(
      { id },
      { $set: { ...data, updatedAt: new Date().toISOString() } },
      { new: true }
    );
    if (!updated) return res.status(404).json({ success: false, error: 'Loyalty member not found' });
    res.json({ success: true, message: 'Loyalty member updated successfully', data: updated });
  } catch (error) {
    console.error('❌ Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

const getLoyaltyMember = async (req, res) => {
  try {
    const { id } = req.params;
    const member = await LoyaltyMember.findOne({ id });
    if (!member) return res.status(404).json({ success: false, error: 'Loyalty member not found' });
    res.json({ success: true, data: member });
  } catch (error) {
    console.error('❌ Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

const getLoyaltyMemberByEmail = async (req, res) => {
  try {
    const email = req.effectiveEmail;
    const members = await LoyaltyMember.find({ tailorId: email }).select('-awards').sort({ points: -1 });
    res.json({ success: true, data: members });
  } catch (error) {
    console.error('❌ Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

const noPermission = (res) => res.status(403).json({ success: false, code: 'NO_PERMISSION', error: "You don't have permission to use Loyalty." });
const crash = (res, error) => {
  console.error('[loyalty] failed:', error.message);
  return res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
};

/** POST /from-sale/:kind/:id  points for the money paid on an invoice or order; adds the client first when needed */
const addFromSale = async (req, res) => {
  try {
    const { kind, id } = req.params;
    if (kind !== 'invoice' && kind !== 'order') return res.status(400).json({ success: false, error: 'Unknown kind' });
    if (!(await loyalty.canUseLoyalty(req))) return noPermission(res);
    const typed = req.body?.points;
    const points = typed === undefined ? undefined : Number(typed);
    if (points !== undefined && !(Number.isInteger(points) && points >= 0 && points <= 1e6)) {
      return res.status(400).json({ success: false, error: 'Points must be a whole number.' });
    }
    const owner = req.effectiveEmail;
    const sale = await loyalty.saleOf(owner, kind, id, await links.moneyOf(owner, kind, id));
    if (sale.gone && !sale.count) return res.status(404).json({ success: false, error: 'Not found' });
    const { member, already = false } = await loyalty.awardPoints(owner, sale, points);
    res.json({ success: true, already, ...(member ? { data: member } : {}) });
  } catch (error) { crash(res, error); }
};

/** GET /settings */
const getSettings = async (req, res) => {
  try {
    if (!(await loyalty.canUseLoyalty(req))) return noPermission(res);
    res.json({ success: true, settings: await loyalty.settingsOf(req.effectiveEmail) });
  } catch (error) { crash(res, error); }
};

/** PUT /settings  only what is sent changes */
const saveSettings = async (req, res) => {
  try {
    if (!(await loyalty.canUseLoyalty(req))) return noPermission(res);
    const owner = req.effectiveEmail;
    const next = await loyalty.settingsOf(owner);
    for (const key of Object.keys(loyalty.DEFAULTS)) {
      if (req.body?.[key] === undefined) continue;
      next[key] = key === 'ask' ? req.body.ask === true : links.round2(Number(req.body[key]));
    }
    const amounts = [next.nairaPerPoint, next.silver, next.gold, next.platinum];
    if (!amounts.every((n) => n > 0 && n <= 1e12)) return res.status(400).json({ success: false, error: 'Every amount must be more than 0.' });
    if (!(next.silver < next.gold && next.gold < next.platinum)) {
      return res.status(400).json({ success: false, error: 'Gold must be more than Silver, and Platinum more than Gold.' });
    }
    await LoyaltySetting.updateOne({ userEmail: owner }, { $set: next }, { upsert: true });
    res.json({ success: true, settings: next }); // not "data": that would be copied to Firebase as a member
  } catch (error) { crash(res, error); }
};

module.exports = {
  createLoyaltyMember, deleteLoyaltyMember, editLoyaltyMember, getLoyaltyMember, getLoyaltyMemberByEmail,
  addFromSale, getSettings, saveSettings,
};
