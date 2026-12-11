/**
 * AI assistant (version 1, read-only) — chat endpoints for web and mobile.
 *
 *   POST /api/ai/chat        { message, chatId? }  → { chatId, reply, newChat, carriedOver, usage }
 *   GET  /api/ai/chat                               → the open chat's messages + today's usage
 *   POST /api/ai/chat/new                           → closes the open chat (user tapped "New chat")
 *   GET  /api/ai/usage                              → today's used / limit
 *   GET  /api/admin/ai-usage?days=30                → admin: cost and use per day and per user
 *
 * Daily message limits per person (env, optional):
 *   AI_DAILY_LIMIT_PAID (30), AI_DAILY_LIMIT_TRIAL (10), AI_DAILY_LIMIT_FREE (3)
 */
const crypto = require('crypto');
const AiChat = require('../models/AiChat');
const AiUsage = require('../models/AiUsage');
const User = require('../models/User');
const SubAdmin = require('../models/SubAdmin');
const SystemSetting = require('../models/SystemSetting');
const { subscriptionSummary } = require('../services/subscriptionSummary');
const ai = require('../services/ai/assistant');
const openrouter = require('../services/ai/openrouter');

const MAX_MESSAGE_CHARS = 1000;
const LIMITS = {
  paid: Number(process.env.AI_DAILY_LIMIT_PAID) || 30,
  trial: Number(process.env.AI_DAILY_LIMIT_TRIAL) || 10,
  free: Number(process.env.AI_DAILY_LIMIT_FREE) || 3,
};

const today = () => new Date().toISOString().slice(0, 10);
const newId = () => `ai_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
const actorOf = (req) => String(req.user?.email || '').toLowerCase();
const ownerOf = (req) => String(req.effectiveEmail || req.user?.email || '').toLowerCase();

/** Limit comes from the business owner's plan (team members share it). */
async function dailyLimit(ownerEmail) {
  const [setting, user] = await Promise.all([
    SystemSetting.findOne({ id: 'subscription' }).lean(),
    User.findOne({ email: ownerEmail }).lean(),
  ]);
  if (setting && setting.subscriptionsEnabled === false) return { limit: LIMITS.paid, user };
  const status = user ? subscriptionSummary(user).status : 'expired';
  const limit = status === 'active' ? LIMITS.paid : status === 'trial' ? LIMITS.trial : LIMITS.free;
  return { limit, user };
}

async function usageToday(actorEmail, limit) {
  const row = await AiUsage.findOne({ actorEmail, day: today() }).lean();
  const used = row?.messages || 0;
  return { used, limit, remaining: Math.max(limit - used, 0), canReset: usageResetAllowed() };
}

/** Who is asking: the owner sees everything, a team member only what they're allowed to. */
async function whoIs(actorEmail, ownerEmail) {
  if (actorEmail === ownerEmail) return { isOwner: true };
  const member = await SubAdmin.findOne({ email: actorEmail }).select('permissions').lean();
  return { isOwner: false, permissions: member?.permissions || {} };
}

const openChat = (actorEmail) => AiChat.findOne({ actorEmail, closed: false }).sort({ updatedAt: -1 });

// POST /api/ai/chat
const postChat = async (req, res) => {
  const actorEmail = actorOf(req);
  const ownerEmail = ownerOf(req);
  const text = String(req.body?.message || '').trim();

  if (!text) return res.status(400).json({ success: false, error: 'Message is required' });
  if (text.length > MAX_MESSAGE_CHARS) {
    return res.status(400).json({ success: false, error: `Message is too long (max ${MAX_MESSAGE_CHARS} characters)` });
  }
  if (!openrouter.enabled()) {
    return res.status(503).json({ success: false, error: 'The assistant is not available right now', code: 'AI_NOT_SET_UP' });
  }

  let reserved = false;
  const day = today();
  try {
    const { limit, user } = await dailyLimit(ownerEmail);

    // Reserve one message first (atomic), so parallel requests can't pass the limit
    const row = await AiUsage.findOneAndUpdate(
      { actorEmail, day },
      { $inc: { messages: 1 }, $setOnInsert: { userEmail: ownerEmail } },
      { upsert: true, new: true }
    );
    reserved = true;
    if (row.messages > limit) {
      await AiUsage.updateOne({ actorEmail, day }, { $inc: { messages: -1 } });
      reserved = false;
      return res.status(429).json({
        success: false,
        code: 'AI_DAILY_LIMIT',
        error: "You've reached today's assistant limit. It resets tomorrow.",
        usage: { used: limit, limit, remaining: 0, canReset: usageResetAllowed() },
      });
    }

    // Find the chat (or start one)
    let chat = req.body?.chatId
      ? await AiChat.findOne({ id: String(req.body.chatId), actorEmail, closed: false })
      : null;
    if (!chat) chat = await openChat(actorEmail);

    // Chat too long → close it and start a new one that remembers a short summary
    let newChat = false;
    let carriedOver = '';
    const extra = { tokensIn: 0, tokensOut: 0, cost: 0, lastTokensIn: 0 };
    if (chat && ai.chatIsFull(chat)) {
      carriedOver = await ai.carryOverSummary(chat, extra).catch(() => chat.summary || '');
      chat.closed = true;
      chat.updatedAt = new Date().toISOString();
      await chat.save();
      chat = null;
      newChat = true;
    }
    if (!chat) {
      chat = new AiChat({ id: newId(), userEmail: ownerEmail, actorEmail, summary: carriedOver });
    }

    const { reply, actions, usage } = await ai.answer({
      ownerEmail,
      who: await whoIs(actorEmail, ownerEmail),
      businessName: user?.businessName || '',
      chat,
      text,
    });
    chat.tokensIn += extra.tokensIn;
    chat.tokensOut += extra.tokensOut;
    chat.cost += extra.cost;
    await chat.save();

    await AiUsage.updateOne(
      { actorEmail, day },
      {
        $inc: {
          tokensIn: usage.tokensIn + extra.tokensIn,
          tokensOut: usage.tokensOut + extra.tokensOut,
          cost: usage.cost + extra.cost,
        },
      }
    );

    res.json({
      success: true,
      data: {
        chatId: chat.id,
        reply,
        actions, // draft creates/edits for the person to confirm
        newChat,
        carriedOver: newChat ? carriedOver : '',
        usage: { used: row.messages, limit, remaining: Math.max(limit - row.messages, 0), canReset: usageResetAllowed() },
      },
    });
  } catch (error) {
    // Failed answers don't count against the daily limit
    if (reserved) await AiUsage.updateOne({ actorEmail, day }, { $inc: { messages: -1 } }).catch(() => {});
    console.error('[ai] chat failed:', error.message);
    const status = error.status === 503 ? 503 : error.status === 429 ? 429 : 502;
    res.status(status).json({
      success: false,
      code: error.status === 402 ? 'AI_CREDIT' : 'AI_ERROR',
      error: 'The assistant could not answer right now. Please try again.',
    });
  }
};

// GET /api/ai/chat
const getChat = async (req, res) => {
  try {
    const actorEmail = actorOf(req);
    const { limit } = await dailyLimit(ownerOf(req));
    const chat = await openChat(actorEmail).lean();
    res.json({
      success: true,
      data: {
        chatId: chat?.id || null,
        messages: (chat?.messages || []).slice(-20),
        enabled: openrouter.enabled(),
        usage: await usageToday(actorEmail, limit),
      },
    });
  } catch (error) {
    console.error('[ai] get chat:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
};

// POST /api/ai/chat/new
const postNewChat = async (req, res) => {
  try {
    const now = new Date().toISOString();
    await AiChat.updateMany({ actorEmail: actorOf(req), closed: false }, { $set: { closed: true, updatedAt: now } });
    res.json({ success: true, data: { chatId: null } });
  } catch (error) {
    console.error('[ai] new chat:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
};

// POST /api/ai/chat/action  { chatId, actionId, status: 'done'|'failed'|'cancelled', error? }
// Records what the person did with a draft card (the save itself already went through the
// normal endpoint from their app). Costs no AI tokens; the AI sees it on the next message.
const ACTION_STATUSES = new Set(['done', 'failed', 'cancelled']);
const postActionResult = async (req, res) => {
  try {
    const { chatId, actionId, status } = req.body || {};
    if (!ACTION_STATUSES.has(status)) return res.status(400).json({ success: false, error: 'Bad status' });
    const chat = await AiChat.findOne({ id: String(chatId || ''), actorEmail: actorOf(req) });
    if (!chat) return res.status(404).json({ success: false, error: 'Chat not found' });
    let action = null;
    for (const m of chat.messages) {
      action = (m.actions || []).find((a) => a && a.id === String(actionId || ''));
      if (action) break;
    }
    if (!action) return res.status(404).json({ success: false, error: 'Action not found' });
    if (action.status === 'done') return res.json({ success: true, data: { status: 'done' } }); // never undo "done"
    action.status = status;
    action.error = status === 'failed' ? String(req.body.error || '').slice(0, 200) : undefined;
    action.at = new Date().toISOString();
    chat.markModified('messages');
    chat.updatedAt = action.at;
    await chat.save();
    res.json({ success: true, data: { status } });
  } catch (error) {
    console.error('[ai] action result:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
};

// GET /api/ai/usage
const getUsage = async (req, res) => {
  try {
    const { limit } = await dailyLimit(ownerOf(req));
    res.json({ success: true, data: await usageToday(actorOf(req), limit) });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// POST /api/ai/usage/reset — TESTING ONLY. Works only when AI_ALLOW_USAGE_RESET=true
// (never set it on the live server). Sets today's message count back to 0 for this
// person; tokens and cost stay recorded.
const usageResetAllowed = () => String(process.env.AI_ALLOW_USAGE_RESET || '').toLowerCase() === 'true';

const postResetUsage = async (req, res) => {
  if (!usageResetAllowed()) return res.status(403).json({ success: false, error: 'Usage reset is turned off.' });
  try {
    const actorEmail = actorOf(req);
    await AiUsage.updateOne({ actorEmail, day: today() }, { $set: { messages: 0 } });
    const { limit } = await dailyLimit(ownerOf(req));
    res.json({ success: true, data: await usageToday(actorEmail, limit) });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// GET /api/admin/ai-usage?days=30
const getAdminUsage = async (req, res) => {
  try {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
    const from = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10);
    const rows = await AiUsage.find({ day: { $gte: from } }).lean();

    const sum = (list) => list.reduce(
      (t, r) => ({
        messages: t.messages + (r.messages || 0),
        tokensIn: t.tokensIn + (r.tokensIn || 0),
        tokensOut: t.tokensOut + (r.tokensOut || 0),
        cost: t.cost + (r.cost || 0),
      }),
      { messages: 0, tokensIn: 0, tokensOut: 0, cost: 0 }
    );
    const group = (key) => {
      const m = new Map();
      for (const r of rows) {
        const k = r[key];
        if (!m.has(k)) m.set(k, []);
        m.get(k).push(r);
      }
      return [...m.entries()].map(([k, list]) => ({ [key]: k, ...sum(list) }));
    };

    res.json({
      success: true,
      data: {
        enabled: openrouter.enabled(),
        model: openrouter.model(),
        limits: LIMITS,
        from,
        totals: { ...sum(rows), people: new Set(rows.map((r) => r.actorEmail)).size },
        perDay: group('day').sort((a, b) => a.day.localeCompare(b.day)),
        topUsers: group('actorEmail').sort((a, b) => b.messages - a.messages).slice(0, 20),
      },
    });
  } catch (error) {
    console.error('[admin ai-usage]:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
};

module.exports = { postChat, getChat, postNewChat, postActionResult, getUsage, postResetUsage, usageResetAllowed, getAdminUsage };
