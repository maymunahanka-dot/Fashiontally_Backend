/**
 * Loyalty points for invoices and orders that are fully paid. A part payment gives none yet.
 *
 * Every award is kept on the member with the sale it came from, so what is still to be given
 * = money paid (0 until all of it is paid) − money already awarded, and the same payment never gives points twice.
 */
const crypto = require('crypto');
const LoyaltyMember = require('../models/LoyaltyMember');
const LoyaltySetting = require('../models/LoyaltySetting');
const { hasActivePlan } = require('./freePlan');
const links = require('./recordLinks');

const LEVELS = ['Bronze', 'Silver', 'Gold', 'Platinum'];
const DEFAULTS = { ask: true, nairaPerPoint: 1000, silver: 100000, gold: 500000, platinum: 1000000 };
const { num, owned, round2, text } = links;

const settingsOf = async (owner) => {
  const saved = await LoyaltySetting.findOne({ userEmail: owner }).lean();
  return Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, saved?.[k] ?? v]));
};

/** Loyalty must be open for this person: by permission and by plan */
const canUseLoyalty = async (req) => (await links.teamCan(req, 'crm')) && hasActivePlan(req.effectiveEmail).catch(() => true);

const levelFor = (spent, s) => (spent >= s.platinum ? 'Platinum' : spent >= s.gold ? 'Gold' : spent >= s.silver ? 'Silver' : 'Bronze');

/** The client of a sale as a member: by email, or by name when there is no email to compare */
const findMember = async (owner, client) => {
  if (client.email) {
    const byEmail = await LoyaltyMember.findOne({ tailorId: owned(owner), email: owned(client.email) }).lean();
    if (byEmail) return byEmail;
  }
  if (!client.name) return null;
  const sameName = await LoyaltyMember.find({ tailorId: owned(owner), name: owned(client.name) }).limit(20).lean();
  return sameName.find((m) => !client.email || !m.email) || null;
};

const sum = (rows, key) => round2(rows.reduce((total, r) => total + num(r[key]), 0));

/** `money`: what recordLinks.moneyOf says about the invoice or order */
const saleOf = async (owner, kind, id, money) => {
  const { invoice, order, total, gone } = money;
  const complete = total > 0 && (money.paid >= total || links.sameMoney(money.paid, total, true));
  const paid = complete ? money.paid : 0;
  const sourceIds = [...new Set([invoice && `invoice:${invoice.id}`, order && `order:${order.id}`, `${kind}:${id}`].filter(Boolean))];
  const holders = await LoyaltyMember.find({ tailorId: owned(owner), 'awards.sourceIds': { $in: sourceIds } }).lean();
  const held = holders.map((member) => {
    const awards = member.awards.filter((a) => a.sourceIds.some((x) => sourceIds.includes(x)));
    return { member, count: awards.length, amount: sum(awards, 'amount'), points: sum(awards, 'points') };
  });
  const recorded = sum(held, 'amount');
  const count = sum(held, 'count');
  const settled = links.sameMoney(paid, recorded, recorded > 0 && paid > 0);
  const pending = settled ? 0 : round2(paid - recorded);

  const settings = await settingsOf(owner);
  const record = invoice || order;
  const client = { name: text(record?.clientName, 120), email: text(record?.clientEmail, 200).toLowerCase() };
  let member = null;
  let amount = pending;
  let points = 0;
  if (pending < 0) {
    // taken back from whoever got them
    const holder = held.sort((a, b) => b.amount - a.amount)[0];
    member = holder.member;
    amount = -Math.min(-pending, holder.amount);
    points = holder.amount > 0 ? -Math.round((holder.points * -amount) / holder.amount) : 0;
  } else {
    member = await findMember(owner, client);
    points = Math.floor(pending / settings.nairaPerPoint);
  }
  // a payment too small for one point waits for the next one
  const due = pending < 0 || (points > 0 && !!(member || client.name));
  return { sourceIds, gone, paid, recorded, count, given: sum(held, 'points'), member, client, amount, points, due, settings };
};

/** For the apps: what to offer, or null when this person can't use loyalty */
const offerOf = async (req, kind, id, money) => {
  if (!(await canUseLoyalty(req))) return null;
  const s = await saleOf(req.effectiveEmail, kind, id, money);
  return {
    ask: s.settings.ask, due: s.due, points: s.points, given: s.given, hasAwards: s.count > 0,
    name: s.member?.name || s.client.name,
    member: s.member && { id: s.member.id, level: s.member.level || 'Bronze', points: num(s.member.points) },
  };
};

/** Gives (or takes back) the points. Returns { member, already }. `asked`: points typed in the app. */
const award = async (owner, s, asked) => {
  if (!s.due) return { already: true, member: s.member };
  const now = new Date().toISOString();
  const wanted = s.amount > 0 && asked !== undefined ? asked : s.points;
  // same money before, same money now, same records: it is the same tap
  const key = `${s.sourceIds[0]}|${s.count}|${s.recorded}|${s.paid}`;

  const addTo = async (member) => {
    // never below zero: points may have been used or edited by hand
    const points = Math.max(wanted, -num(member.points));
    const spent = Math.max(s.amount, -num(member.totalSpent));
    const saved = await LoyaltyMember.findOneAndUpdate(
      { id: member.id, 'awards.key': { $ne: key } },
      {
        $inc: { points, totalSpent: spent },
        $push: { awards: { key, sourceIds: s.sourceIds, amount: s.amount, points: wanted, date: now } },
        $set: { lastActivity: now, updatedAt: now },
      },
      { new: true },
    ).lean();
    if (!saved) return { already: true, member };
    // the level only goes up by itself; a level chosen by hand is never lowered
    const level = levelFor(num(saved.totalSpent), s.settings);
    if (LEVELS.indexOf(level) <= LEVELS.indexOf(saved.level || 'Bronze')) return { member: saved };
    return { member: await LoyaltyMember.findOneAndUpdate({ id: saved.id }, { $set: { level } }, { new: true }).lean() };
  };

  if (s.member) return addTo(s.member);
  // made from the client, so two taps can't add the same person twice
  const id = `loyal-${crypto.createHash('sha1').update(`${owner}|${s.client.email || s.client.name}`.toLowerCase()).digest('hex').slice(0, 24)}`;
  try {
    const doc = new LoyaltyMember({ id, tailorId: owner, ...s.client, level: 'Bronze', createdAt: now, updatedAt: now });
    await doc.save();
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
  return addTo(await LoyaltyMember.findOne({ id }).lean());
};

module.exports = { DEFAULTS, awardPoints: award, canUseLoyalty, offerOf, saleOf, settingsOf };
