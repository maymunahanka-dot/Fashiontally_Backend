/**
 * AI assistant (version 1, read-only) — chat endpoints for web and mobile.
 *
 *   POST /api/ai/chat        { message, chatId?, photos?, features? }  → { chatId, reply, actions, images, newChat, carriedOver, usage }
 *                            photos: up to 3 "data:image/jpeg;base64,…" (message may then be empty)
 *                            features: ['photos'] = this app shows photo / design / feedback cards
 *   GET  /api/ai/chat                               → the open chat's messages + the credits
 *   POST /api/ai/chat/new                           → closes the open chat (user tapped "New chat")
 *   GET  /api/ai/usage                              → the business's AI credits
 *   GET  /api/ai/credits                            → credits + the packs that can be bought
 *   POST /api/ai/credits/verify                     → add a pack after paying on the website
 *   GET  /api/admin/ai-usage?days=30                → admin: cost and use per day and per user
 *
 * Two ways of counting messages, picked per request:
 *   • Credits (new apps and the website send ?billing=credits): each message costs 1 AI
 *     credit (services/aiCredits.js): monthly plan credits, then bought packs.
 *   • Daily limit (older phone apps, which don't send it): the old system, unchanged.
 *     Per person per day: AI_DAILY_LIMIT_PAID (30), AI_DAILY_LIMIT_TRIAL (10),
 *     AI_DAILY_LIMIT_FREE (3). Starts again every day.
 * Once every phone has the new app, the daily limit can be removed.
 */
const crypto = require('crypto');
const AiChat = require('../models/AiChat');
const AiUsage = require('../models/AiUsage');
const AiCredits = require('../models/AiCredits');
const AiCreditPurchase = require('../models/AiCreditPurchase');
const User = require('../models/User');
const SubAdmin = require('../models/SubAdmin');
const SystemSetting = require('../models/SystemSetting');
const ai = require('../services/ai/assistant');
const aiPhotos = require('../services/ai/photos');
const openrouter = require('../services/ai/openrouter');
const credits = require('../services/aiCredits');
const { subscriptionSummary } = require('../services/subscriptionSummary');

const MAX_MESSAGE_CHARS = 1000;

// ── Daily limit: the old system, kept for phone apps that don't know about credits ──
const DAILY_LIMITS = {
  paid: Number(process.env.AI_DAILY_LIMIT_PAID) || 30,
  trial: Number(process.env.AI_DAILY_LIMIT_TRIAL) || 10,
  free: Number(process.env.AI_DAILY_LIMIT_FREE) || 3,
};
/** New apps and the website ask for credits; anything else gets the daily limit. */
const usesCredits = (req) => String(req.query?.billing || req.body?.billing || '').toLowerCase() === 'credits';

const today = () => new Date().toISOString().slice(0, 10);
const newId = () => `ai_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
const actorOf = (req) => String(req.user?.email || '').toLowerCase();
const ownerOf = (req) => String(req.effectiveEmail || req.user?.email || '').toLowerCase();
const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`);

/** The business owner's account and the subscription switch (credits come from the owner's plan). */
async function ownerAndSetting(ownerEmail) {
  const [setting, user] = await Promise.all([
    SystemSetting.findOne({ id: 'subscription' }).lean(),
    // Some accounts were saved with capital letters in the email
    User.findOne({ email: new RegExp(`^${escapeRegex(ownerEmail)}$`, 'i') }).lean(),
  ]);
  return { setting, user };
}

/** The business's AI credits, in the "usage" shape the web and app read (used / limit / remaining). */
async function creditUsage(ownerEmail, owner) {
  const { setting, user } = owner || (await ownerAndSetting(ownerEmail));
  return credits.balance(ownerEmail, user, setting);
}

/** Daily limit from the business owner's plan (team members each get it). Same rules as before credits. */
function dailyLimitFor({ setting, user }) {
  if (setting && setting.subscriptionsEnabled === false) return DAILY_LIMITS.paid;
  const status = user ? subscriptionSummary(user).status : 'expired';
  return status === 'active' ? DAILY_LIMITS.paid : status === 'trial' ? DAILY_LIMITS.trial : DAILY_LIMITS.free;
}

/** Today's messages for one person, in the old "usage" shape. */
async function usageToday(actorEmail, limit) {
  const row = await AiUsage.findOne({ actorEmail, day: today() }).lean();
  const used = row?.messages || 0;
  return { used, limit, remaining: Math.max(limit - used, 0) };
}

/** The usage this request should see: credits, or today's count for older apps. */
async function usageFor(req, owner) {
  if (usesCredits(req)) return creditUsage(ownerOf(req), owner);
  return usageToday(actorOf(req), dailyLimitFor(owner || (await ownerAndSetting(ownerOf(req)))));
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
  const features = Array.isArray(req.body?.features) ? req.body.features.map(String) : [];
  let photos;
  try {
    photos = aiPhotos.readPhotos(req.body?.photos);
  } catch (e) {
    return res.status(400).json({ success: false, error: e.message, code: 'AI_BAD_PHOTO' });
  }
  // Photos need an app that can show them (it says so); a photo alone is a message too
  const photosOn = features.includes('photos');
  if (photos.length && !photosOn) return res.status(400).json({ success: false, error: 'Please update the app to send photos', code: 'AI_BAD_PHOTO' });

  if (!text && !photos.length) return res.status(400).json({ success: false, error: 'Message is required' });
  if (text.length > MAX_MESSAGE_CHARS) {
    return res.status(400).json({ success: false, error: `Message is too long (max ${MAX_MESSAGE_CHARS} characters)` });
  }
  if (!openrouter.enabled()) {
    return res.status(503).json({ success: false, error: 'The assistant is not available right now', code: 'AI_NOT_SET_UP' });
  }

  let spent = null;
  let reserved = false; // daily limit: a message counted for today
  const daily = !usesCredits(req);
  const day = today();
  try {
    const owner = await ownerAndSetting(ownerEmail);
    const { user } = owner;

    if (daily) {
      // Older phone apps: the daily limit. Count the message first (atomic), so parallel
      // requests can't pass the limit.
      const limit = dailyLimitFor(owner);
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
          usage: { used: limit, limit, remaining: 0 },
        });
      }
    } else {
      // Take 1 credit first (atomic), so parallel messages can't spend more than there is
      spent = await credits.spendOne(ownerEmail, owner.user, owner.setting);
    }
    if (!daily && !spent) {
      return res.status(402).json({
        success: false,
        code: 'AI_NO_CREDITS',
        error: "You've used all your AI credits. Buy more credits to keep going.",
        usage: await creditUsage(ownerEmail, owner),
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

    // Save the photos first, so the records the AI drafts can use them
    let saved = [];
    if (photos.length) {
      const urls = await aiPhotos.savePhotos(photos).catch((e) => {
        console.error('[ai] photo upload failed:', e.message);
        throw Object.assign(new Error('Could not save the photo'), { status: 502, code: 'AI_PHOTO_UPLOAD' });
      });
      saved = photos.map((p, i) => ({ dataUrl: p.dataUrl, url: urls[i] }));
    }

    const { reply, actions, usage } = await ai.answer({
      ownerEmail,
      who: await whoIs(actorEmail, ownerEmail),
      businessName: user?.businessName || '',
      chat,
      text,
      photos: saved,
      photosOn,
    });
    chat.tokensIn += extra.tokensIn;
    chat.tokensOut += extra.tokensOut;
    chat.cost += extra.cost;
    await chat.save();

    // Per person per day: for the admin cost view
    await AiUsage.updateOne(
      { actorEmail, day },
      {
        $setOnInsert: { userEmail: ownerEmail },
        $inc: {
          messages: daily ? 0 : 1, // the daily limit counted it already
          tokensIn: usage.tokensIn + extra.tokensIn,
          tokensOut: usage.tokensOut + extra.tokensOut,
          cost: usage.cost + extra.cost,
        },
      },
      { upsert: true }
    );

    res.json({
      success: true,
      data: {
        chatId: chat.id,
        reply,
        actions, // draft creates/edits for the person to confirm
        images: saved.map((p) => p.url), // the saved photos of the question
        newChat,
        carriedOver: newChat ? carriedOver : '',
        usage: await usageFor(req, owner),
      },
    });
  } catch (error) {
    // Failed answers don't cost a credit
    if (spent) await credits.refundOne(ownerEmail, spent).catch(() => {});
    if (reserved) await AiUsage.updateOne({ actorEmail, day }, { $inc: { messages: -1 } }).catch(() => {});
    console.error('[ai] chat failed:', error.message);
    const status = error.status === 503 ? 503 : error.status === 429 ? 429 : 502;
    res.status(status).json({
      success: false,
      code: error.code === 'AI_PHOTO_UPLOAD' ? error.code : error.status === 402 ? 'AI_CREDIT' : 'AI_ERROR',
      error: error.code === 'AI_PHOTO_UPLOAD' ? 'Could not upload the photo. Please try again.' : 'The assistant could not answer right now. Please try again.',
    });
  }
};

// GET /api/ai/chat
const getChat = async (req, res) => {
  try {
    const actorEmail = actorOf(req);
    const chat = await openChat(actorEmail).lean();
    res.json({
      success: true,
      data: {
        chatId: chat?.id || null,
        messages: (chat?.messages || []).slice(-20),
        enabled: openrouter.enabled(),
        usage: await usageFor(req),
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
    res.json({ success: true, data: await usageFor(req) });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// GET /api/ai/credits — the business's credits and the packs it can buy
const getCredits = async (req, res) => {
  try {
    await credits.loadSettings();
    res.json({
      success: true,
      data: {
        usage: await creditUsage(ownerOf(req)),
        planCredits: credits.PLAN_CREDITS,
        trialCredits: credits.TRIAL_CREDITS,
        packs: Object.values(credits.PACKS),
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// POST /api/ai/credits/verify  { gateway: 'paystack'|'flutterwave', reference, transactionId? }
// Called by the website after the pack checkout. The server checks the payment with the
// gateway itself; nothing the browser says about the amount is trusted. The webhooks
// add the credits too, if the person closes the page before this runs.
const PENDING = ['ongoing', 'pending', 'processing', 'queued'];
const postVerifyCredits = async (req, res) => {
  const gateway = req.body?.gateway === 'paystack' ? 'paystack' : 'flutterwave';
  const reference = String(req.body?.reference || '').trim();
  const transactionId = String(req.body?.transactionId || '').trim();
  if (!credits.isCreditReference(reference)) return res.status(400).json({ success: false, error: 'reference is required' });
  try {
    let tx;
    if (gateway === 'paystack') {
      const paystack = require('../services/paystackPayment.service');
      if (!paystack.hasPaystackSecret()) {
        return res.status(503).json({ success: false, error: 'Paystack payments are not available right now.' });
      }
      const data = await paystack.verifyPaystackTransaction(reference);
      if (PENDING.includes(String(data.status || '').toLowerCase())) {
        return res.json({ success: true, data: { pending: true, usage: await creditUsage(ownerOf(req)) } });
      }
      tx = paystack.toCommonTransaction(data);
    } else {
      if (!transactionId) return res.status(400).json({ success: false, error: 'transactionId is required' });
      const flw = require('../services/flutterwavePayment.service');
      tx = await flw.verifyFlutterwaveTransaction(transactionId);
      if (String(tx.tx_ref || '') !== reference) throw new Error('Transaction reference mismatch');
    }
    const result = await credits.applyPurchase(tx, { gateway, expectedOwner: ownerOf(req) });
    res.json({
      success: true,
      data: { pending: false, added: result.credits, alreadyProcessed: result.alreadyProcessed, usage: await creditUsage(ownerOf(req)) },
    });
  } catch (error) {
    console.warn('[ai-credits] verify failed:', error.message);
    const known = /not successful|below the pack price|another account|Unknown credit pack|reference mismatch|Unexpected currency/i.test(error.message);
    res.status(known ? 400 : 502).json({
      success: false,
      error: known
        ? "This payment couldn't be added as AI credits. If you were charged, please contact support."
        : "We couldn't confirm your payment yet. If you were charged, your credits will be added in a few minutes.",
    });
  }
};

/** Credit packs sold since a day (YYYY-MM-DD): how many, credits and Naira. */
async function creditSales(from) {
  const rows = await AiCreditPurchase.find({ createdAt: { $gte: from } }).select('credits amount').lean();
  return {
    packs: rows.length,
    credits: rows.reduce((t, r) => t + (r.credits || 0), 0),
    naira: rows.reduce((t, r) => t + (r.amount || 0), 0),
  };
}

/** Owner accounts (and the subscription switch) for many emails at once. Read-only. */
async function ownersByEmail(emails) {
  const list = [...new Set(emails.filter(Boolean).map((e) => String(e).toLowerCase()))];
  const [setting, users] = await Promise.all([
    SystemSetting.findOne({ id: 'subscription' }).lean(),
    list.length
      ? User.find({ email: { $in: list.map((e) => new RegExp(`^${escapeRegex(e)}$`, 'i')) } })
          .select('email name businessName subscriptionType planType payment_amount billingCycle isSubscribed subscriptionStartDate subscriptionEndDate trialStartDate payment_date')
          .lean()
      : [],
  ]);
  const map = new Map(users.map((u) => [String(u.email).toLowerCase(), u]));
  return { setting, map };
}

/** Adds the business, its plan and the credits left to each top user. */
async function withCredits(top, rows) {
  const ownerOfActor = new Map(rows.map((r) => [r.actorEmail, (r.userEmail || r.actorEmail).toLowerCase()]));
  const owners = top.map((t) => ownerOfActor.get(t.actorEmail) || t.actorEmail);
  const [{ setting, map }, creditRows] = await Promise.all([
    ownersByEmail(owners),
    AiCredits.find({ ownerEmail: { $in: owners } }).lean(),
  ]);
  const rowOf = new Map(creditRows.map((r) => [r.ownerEmail, r]));
  return top.map((t, i) => {
    const owner = owners[i];
    const u = map.get(owner);
    const bal = credits.peekBalance(rowOf.get(owner), u, setting);
    return {
      ...t,
      ownerEmail: owner,
      business: u?.businessName || u?.name || '',
      plan: bal.plan,
      status: bal.status,
      remaining: bal.remaining,
      planCredits: bal.planCredits,
      bought: bal.bought,
    };
  });
}

/** Right now: businesses with a credits row, how many ran out, bought credits not used yet. */
async function creditsNow() {
  const creditRows = await AiCredits.find({}).lean();
  const { setting, map } = await ownersByEmail(creditRows.map((r) => r.ownerEmail));
  const ranOut = [];
  let unusedBought = 0;
  for (const r of creditRows) {
    const bal = credits.peekBalance(r, map.get(r.ownerEmail), setting);
    unusedBought += bal.bought;
    if (bal.remaining === 0 && (r.used > 0 || r.totalBought > 0)) {
      const u = map.get(r.ownerEmail);
      ranOut.push({ ownerEmail: r.ownerEmail, business: u?.businessName || u?.name || '', plan: bal.plan, status: bal.status, resetsAt: bal.planCredits ? bal.resetsAt : null });
    }
  }
  return { businesses: creditRows.length, ranOut: ranOut.length, ranOutList: ranOut.slice(0, 50), unusedBought };
}

// GET /api/admin/ai-usage?days=30
const getAdminUsage = async (req, res) => {
  try {
    await credits.loadSettings(true);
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
        credits: { plans: credits.PLAN_CREDITS, trial: credits.TRIAL_CREDITS, packs: Object.values(credits.PACKS) },
        creditSales: await creditSales(from),
        usdToNgn: Number(process.env.AI_USD_TO_NGN) || 1600,
        from,
        totals: { ...sum(rows), people: new Set(rows.map((r) => r.actorEmail)).size },
        perDay: group('day').sort((a, b) => a.day.localeCompare(b.day)),
        topUsers: await withCredits(group('actorEmail').sort((a, b) => b.messages - a.messages).slice(0, 20), rows),
        purchases: await AiCreditPurchase.find({ createdAt: { $gte: from } })
          .sort({ createdAt: -1 })
          .limit(100)
          .select('reference gateway ownerEmail payerEmail pack credits amount currency paidAt createdAt')
          .lean(),
        creditsNow: await creditsNow(),
      },
    });
  } catch (error) {
    console.error('[admin ai-usage]:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
};

// GET /api/ai/plan-credits — public: monthly AI credits per plan, for the pricing cards
const getPlanCredits = async (req, res) => {
  try {
    await credits.loadSettings();
    const now = credits.currentSettings();
    res.set('Cache-Control', 'public, max-age=60');
    res.json({ success: true, data: { plans: { STARTER: now.STARTER, GROWTH: now.GROWTH, PROFESSIONAL: now.PROFESSIONAL }, trial: now.TRIAL } });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// PUT /api/admin/ai-usage/credits — admin sets the monthly credits per plan
const putAdminCredits = async (req, res) => {
  try {
    const saved = await credits.saveSettings(req.body, req.admin?.email || req.user?.email || 'admin');
    res.json({ success: true, data: { plans: { STARTER: saved.STARTER, GROWTH: saved.GROWTH, PROFESSIONAL: saved.PROFESSIONAL }, trial: saved.TRIAL } });
  } catch (error) {
    res.status(error.status || 500).json({ success: false, error: error.message });
  }
};

module.exports = {
  getPlanCredits,
  putAdminCredits,
  postChat,
  getChat,
  postNewChat,
  postActionResult,
  getUsage,
  getCredits,
  postVerifyCredits,
  getAdminUsage,
};
