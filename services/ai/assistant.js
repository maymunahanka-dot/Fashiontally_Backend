/**
 * FashionTally AI assistant — reads data, and drafts creates/edits for the person to confirm
 * (see actions.js). It never deletes and never saves anything by itself.
 *
 * How tokens are kept low:
 *   - tiny system prompt; the how-to guide is fetched one topic at a time (get_help tool)
 *   - data tools return only small, pre-totalled results
 *   - only a short SUMMARY of older messages + the last few messages are sent
 *   - the summary is refreshed every SUMMARY_EVERY messages (not on every request)
 *   - a chat that gets too long is closed and a new one starts with the summary carried over
 *   - replies capped at REPLY_MAX_TOKENS
 */
const { complete } = require('./openrouter');
const { definitions: readTools, runTool, AREA_LABEL } = require('./tools');
const actions = require('./actions');

/** Tools for a request: apps that can send photos also get design / feedback / photo fields */
const toolsFor = (photosOn) => [...readTools, ...actions.definitionsFor({ photos: photosOn })];
const MAX_ACTIONS_PER_REPLY = 5;
const PHOTO_REPLY_MAX_TOKENS = 1600; // a paper full of measurements needs a longer tool call

const RECENT_MESSAGES = 4;       // sent in full with each request
const SUMMARY_EVERY = 8;         // un-summarised messages before the summary is refreshed
const REPLY_MAX_TOKENS = 900; // room for full how-to steps
const MAX_TOOL_ROUNDS = 4;
const TOOL_RESULT_MAX_CHARS = 3000;
const CHAT_MAX_MESSAGES = Number(process.env.AI_CHAT_MAX_MESSAGES) || 20;
const CHAT_MAX_REQUEST_TOKENS = Number(process.env.AI_CHAT_MAX_REQUEST_TOKENS) || 6000;

/** One line for a team member: what they may open (the tools also check this). */
const accessLine = (who) => {
  if (!who || who.isOwner) return null;
  const open = Object.entries(AREA_LABEL).filter(([k]) => who.permissions?.[k] === true).map(([, label]) => label);
  return `- The user is a team member, not the owner. They may only see and change: ${open.length ? open.join(', ') : 'nothing (dashboard only)'}. For anything else, say politely they don't have permission and should ask the account owner. They cannot add team members.`;
};

const systemPrompt = ({ businessName, summary, photosOn, who }) => {
  const lines = [
    `You are the FashionTally assistant, inside the FashionTally app for fashion designers and tailors.${businessName ? ` Business: ${businessName}.` : ''} Today is ${new Date().toISOString().slice(0, 10)}.`,
    '- For "how do I..." questions, call get_help with the topic (use "import" for importing from Excel/CSV, "growth_partner" for referral / Refer & Earn). Do not guess app steps. If no guide covers it, say so and point to support.',
    '- When explaining how to do something, give the full steps from the guide as a numbered list, plus the columns/fields and tips that apply. Do not shorten the steps.',
    '- For questions about their clients, orders, invoices, appointments, stock, money, designs, loyalty, feedback, staff, staff attendance, plan, referral earnings or team, call the data tools. Never invent names, numbers or dates; if a tool finds nothing, say so.',
    '- Use the exact counts the tools return (e.g. totalOrders, orders, hasMeasurements). Before saying a client has no measurements or orders, check with get_client.',
    '- To add or change records use prepare_change. It only drafts the change: the user sees a card and must tap Confirm. Never say something was saved, added or updated; say it is ready to confirm. Ask for any missing required detail first (never invent phone numbers, prices or dates).',
    '- You cannot delete anything. If asked, say they can delete it themselves in the app.',
    accessLine(who),
    '- Notes in [brackets] after your messages say what the user did with each card (confirmed, cancelled, failed).',
    '- Amounts are in the business currency (usually Naira, ₦). Format numbers with commas.',
    '- Keep answers about data short. How-to answers may be longer so no step is left out. Reply in the language the user writes in.',
  ];
  if (photosOn) {
    lines.push(
      '- The user can send photos (marked [Photo N attached]). A photo may be a design or style, finished work for a client\'s feedback, a fabric or stock item, or a paper / notebook page with measurements, client details, orders or other records written on it.',
      '- From a paper: read every value carefully and draft the records with prepare_change (e.g. create_client, save_measurements, create_order). Keep names and units as written. If a value is unclear, list what you read and ask; never guess numbers.',
      '- To put a photo on a record, pass its number in fields.photo (create_design, create_feedback, create_order, edit_order, create_inventory_item, edit_inventory_item, create_staff, edit_staff). Do not attach a photo of a paper to a record unless asked.',
      '- If it is not clear what the photo is for, ask in one short question (e.g. save it as a design, or as feedback?).',
      '- Staff (create_staff, edit_staff, list_staff) are the workers of the business. They cannot use the app; the owner can give them a separate login for clocking in and out and seeing the orders given to them (you cannot make it, change attendance or assign orders: see the "staff" guide). A team member (add_team_member) logs in to the app. If "add a worker / tailor" is meant, use create_staff.',
      '- You can also record money in or out (create_transaction), manage loyalty members, block days for appointments (block_days) and add a team member (add_team_member). Add a team member only when the user clearly asks: they get an email invite and can open the business.'
    );
  }
  if (summary) lines.push(`Earlier in this chat: ${summary}`);
  return lines.filter(Boolean).join('\n');
};

const addUsage = (total, u) => {
  total.tokensIn += u.tokensIn;
  total.tokensOut += u.tokensOut;
  total.cost += u.cost;
  total.lastTokensIn = u.tokensIn;
};

/** Messages not yet covered by the summary */
const unsummarised = (chat) => chat.messages.slice(chat.summarizedUpTo || 0);

/** A message as the AI sees it: its text plus what happened to any cards it prepared */
const STATUS_WORD = { pending: 'Not confirmed yet', done: 'Confirmed and saved', failed: 'Save failed', cancelled: 'Cancelled by user' };
/** "[Photo 2 attached]" for each photo of a message (the AI saw the photo itself only once) */
const photoNotes = (m, chatPhotos = []) =>
  (Array.isArray(m.images) ? m.images : []).map((url) => {
    const n = chatPhotos.indexOf(url) + 1;
    return n ? `[Photo ${n} attached]` : '[Photo attached]';
  });
const withActions = (m, chatPhotos) => {
  const list = Array.isArray(m.actions) ? m.actions : [];
  const notes = list.map((a) => `[${STATUS_WORD[a.status] || a.status}: ${a.title}${a.error ? ` (${a.error})` : ''}]`);
  const photos = photoNotes(m, chatPhotos);
  if (!notes.length && !photos.length) return String(m.content || '');
  return [String(m.content || ''), ...photos, ...notes].filter(Boolean).join('\n');
};

/** Short summary of older messages, merged with the existing summary. */
async function summarise(oldSummary, messages, total, chatPhotos = []) {
  if (!messages.length) return oldSummary;
  const transcript = messages.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${withActions(m, chatPhotos).slice(0, 600)}`).join('\n');
  const { message, usage } = await complete({
    maxTokens: 150,
    messages: [
      {
        role: 'system',
        content: 'Update the running summary of a chat between a fashion business owner and their assistant. Keep names, numbers and open questions that may matter later. Max 3 short sentences. Output only the summary.',
      },
      { role: 'user', content: `Current summary: ${oldSummary || '(none)'}\n\nNew messages:\n${transcript}` },
    ],
  });
  addUsage(total, usage);
  return String(message.content || oldSummary || '').trim().slice(0, 800);
}

/** True when the chat should be closed and a new one started. */
const chatIsFull = (chat) =>
  chat.messages.length >= CHAT_MAX_MESSAGES || (chat.lastTokensIn || 0) > CHAT_MAX_REQUEST_TOKENS;

/** Summary to carry into a new chat (summarises whatever is left). */
async function carryOverSummary(chat, total) {
  return summarise(chat.summary, unsummarised(chat), total, chat.photos);
}

/**
 * Answer one user message. Mutates `chat` (messages, photos, summary, tokens) — caller saves it.
 * photos:   [{ dataUrl, url }] sent with this message (url = the saved copy); the AI sees them now
 * photosOn: the app can send photos and show design / feedback / photo cards
 * @returns {{ reply: string, usage: {tokensIn, tokensOut, cost, lastTokensIn} }}
 */
async function answer({ ownerEmail, who, businessName, chat, text, photos = [], photosOn = false }) {
  const total = { tokensIn: 0, tokensOut: 0, cost: 0, lastTokensIn: 0 };
  // Every photo in a chat gets a number (1, 2, 3…) so a record can use it later
  if (!Array.isArray(chat.photos)) chat.photos = [];
  const recent = unsummarised(chat).slice(-RECENT_MESSAGES).map((m) => ({ role: m.role, content: withActions(m, chat.photos) }));
  const images = photos.map((p) => p.url);
  chat.photos.push(...images);
  const userMessage = { role: 'user', content: text, ...(images.length ? { images } : {}) };
  const userText = withActions({ ...userMessage, content: text || '(no text, only the photo)' }, chat.photos);
  const tools = toolsFor(photosOn);
  const messages = [
    { role: 'system', content: systemPrompt({ businessName, summary: chat.summary, photosOn, who }) },
    ...recent,
    {
      role: 'user',
      content: photos.length
        ? [{ type: 'text', text: userText }, ...photos.map((p) => ({ type: 'image_url', image_url: { url: p.dataUrl } }))]
        : userText,
    },
  ];

  let reply = '';
  const prepared = []; // draft changes for the person to confirm
  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const lastRound = round === MAX_TOOL_ROUNDS;
    const { message, usage } = await complete({
      messages,
      tools: lastRound ? undefined : tools, // last round must answer
      maxTokens: photos.length ? PHOTO_REPLY_MAX_TOKENS : REPLY_MAX_TOKENS,
    });
    addUsage(total, usage);

    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    if (!calls.length) {
      reply = String(message.content || '').trim();
      break;
    }
    messages.push({ role: 'assistant', content: message.content || '', tool_calls: calls });
    for (const call of calls) {
      const name = call.function?.name;
      let result;
      if (actions.isActionTool(name)) {
        if (prepared.length >= MAX_ACTIONS_PER_REPLY) {
          result = { error: `At most ${MAX_ACTIONS_PER_REPLY} changes at a time. Ask the user to confirm these first.` };
        } else {
          const out = await actions.prepareAction(ownerEmail, name, call.function?.arguments, { photos: chat.photos, photosOn, who });
          if (out.action) prepared.push(out.action);
          result = out.forAi;
        }
      } else {
        result = await runTool(ownerEmail, name, call.function?.arguments, who);
      }
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(result).slice(0, TOOL_RESULT_MAX_CHARS),
      });
    }
  }
  if (!reply) reply = prepared.length ? 'Please check the details below and tap Confirm.' : "Sorry, I couldn't answer that. Please try asking another way.";

  // Store only the texts (tool data is never kept)
  const at = new Date().toISOString();
  chat.messages.push({ ...userMessage, at }, { role: 'assistant', content: reply, at, ...(prepared.length ? { actions: prepared } : {}) });

  // Refresh the summary every SUMMARY_EVERY messages, keeping the newest exchange in full
  if (unsummarised(chat).length >= SUMMARY_EVERY) {
    const upTo = chat.messages.length - 2;
    try {
      chat.summary = await summarise(chat.summary, chat.messages.slice(chat.summarizedUpTo || 0, upTo), total, chat.photos);
      chat.summarizedUpTo = upTo;
    } catch (e) {
      console.error('[ai] summary failed (will retry next time):', e.message);
    }
  }

  chat.tokensIn = (chat.tokensIn || 0) + total.tokensIn;
  chat.tokensOut = (chat.tokensOut || 0) + total.tokensOut;
  chat.cost = (chat.cost || 0) + total.cost;
  chat.lastTokensIn = total.lastTokensIn;
  chat.updatedAt = at;
  return { reply, actions: prepared, usage: total };
}

module.exports = { answer, chatIsFull, carryOverSummary, CHAT_MAX_MESSAGES };
