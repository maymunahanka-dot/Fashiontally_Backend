/**
 * Team members per plan (people the owner invites; the owner is not counted).
 * Matches the plan cards: Starter = just you, Growth = up to 3, Professional = up to 10.
 *
 *   • Free trial: the Growth limit, so people can try a small team.
 *   • Plan ended: no new members (the apps lock most screens anyway).
 *   • Subscriptions switched off by the admin: no limit.
 *   • Accounts that already have more members keep them all; they just can't add new ones.
 */
const User = require('../models/User');
const SubAdmin = require('../models/SubAdmin');
const SystemSetting = require('../models/SystemSetting');
const { subscriptionSummary } = require('./subscriptionSummary');
const { paidPlanKey } = require('./aiCredits');

const TEAM_LIMITS = { STARTER: 0, GROWTH: 3, PROFESSIONAL: 10 };
const PLAN_NAMES = { STARTER: 'Starter', GROWTH: 'Growth', PROFESSIONAL: 'Professional', TRIAL: 'free trial', ENDED: 'ended plan' };

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The owner's plan and how many team members it allows.
 * @returns {Promise<{ plan: string, limit: number|null }>} limit null = no limit
 */
const teamLimitFor = async (ownerEmail) => {
  const [setting, user] = await Promise.all([
    SystemSetting.findOne({ id: 'subscription' }).lean(),
    User.findOne({ email: new RegExp(`^${escapeRegex(ownerEmail)}$`, 'i') }).lean(),
  ]);
  if (setting && setting.subscriptionsEnabled === false) return { plan: 'ALL', limit: null };
  if (!user) return { plan: 'ENDED', limit: 0 };
  const s = subscriptionSummary(user);
  if (s.status === 'trial') return { plan: 'TRIAL', limit: TEAM_LIMITS.GROWTH };
  if (s.status !== 'active') return { plan: 'ENDED', limit: 0 };
  const key = paidPlanKey(s.plan, user);
  return { plan: key, limit: TEAM_LIMITS[key] ?? TEAM_LIMITS.GROWTH };
};

/** Team members the owner has now. */
const teamCount = (ownerEmail) => SubAdmin.countDocuments({ invitedBy: ownerEmail });

/**
 * Checks whether the owner may add one more member.
 * @returns {Promise<{ ok: boolean, plan: string, limit: number|null, count: number, error?: string }>}
 */
const canAddTeamMember = async (ownerEmail) => {
  const [{ plan, limit }, count] = await Promise.all([teamLimitFor(ownerEmail), teamCount(ownerEmail)]);
  if (limit === null || count < limit) return { ok: true, plan, limit, count };
  const name = PLAN_NAMES[plan] || plan;
  const error =
    plan === 'ENDED'
      ? 'Your plan has ended. Renew your plan to add team members.'
      : limit === 0
        ? `The ${name} plan is for just you. Upgrade to Growth to add team members.`
        : `Your ${name} plan allows up to ${limit} team members. Upgrade your plan to add more.`;
  return { ok: false, plan, limit, count, error };
};

module.exports = { TEAM_LIMITS, teamLimitFor, teamCount, canAddTeamMember };
