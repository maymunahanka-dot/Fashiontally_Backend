/**
 * FashionTally AI assistant — version 1 (read-only).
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
const { definitions, runTool } = require('./tools');

const RECENT_MESSAGES = 4;       // sent in full with each request
const SUMMARY_EVERY = 8;         // un-summarised messages before the summary is refreshed
const REPLY_MAX_TOKENS = 900; // room for full how-to steps
const MAX_TOOL_ROUNDS = 4;
const TOOL_RESULT_MAX_CHARS = 3000;
const CHAT_MAX_MESSAGES = Number(process.env.AI_CHAT_MAX_MESSAGES) || 20;
const CHAT_MAX_REQUEST_TOKENS = Number(process.env.AI_CHAT_MAX_REQUEST_TOKENS) || 6000;

const systemPrompt = ({ businessName, summary }) => {
  const lines = [
    `You are the FashionTally assistant, inside the FashionTally app for fashion designers and tailors.${businessName ? ` Business: ${businessName}.` : ''} Today is ${new Date().toISOString().slice(0, 10)}.`,
    '- For "how do I..." questions, call get_help with the topic (use "import" for importing from Excel/CSV). Do not guess app steps.',
    '- When explaining how to do something, give the full steps from the guide as a numbered list, plus the columns/fields and tips that apply. Do not shorten the steps.',
    '- For questions about their clients, orders, invoices, appointments, stock or money, call the data tools. Never invent names, numbers or dates; if a tool finds nothing, say so.',
    '- Use the exact counts the tools return (e.g. totalOrders, orders, hasMeasurements). Before saying a client has no measurements or orders, check with get_client.',
    '- This version can only read data. It cannot add, edit or delete. If asked to, explain the steps instead (get_help).',
    '- Amounts are in the business currency (usually Naira, ₦). Format numbers with commas.',
    '- Keep answers about data short. How-to answers may be longer so no step is left out. Reply in the language the user writes in.',
  ];
  if (summary) lines.push(`Earlier in this chat: ${summary}`);
  return lines.join('\n');
};

const addUsage = (total, u) => {
  total.tokensIn += u.tokensIn;
  total.tokensOut += u.tokensOut;
  total.cost += u.cost;
  total.lastTokensIn = u.tokensIn;
};

/** Messages not yet covered by the summary */
const unsummarised = (chat) => chat.messages.slice(chat.summarizedUpTo || 0);

/** Short summary of older messages, merged with the existing summary. */
async function summarise(oldSummary, messages, total) {
  if (!messages.length) return oldSummary;
  const transcript = messages.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${String(m.content).slice(0, 600)}`).join('\n');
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
  return summarise(chat.summary, unsummarised(chat), total);
}

/**
 * Answer one user message. Mutates `chat` (messages, summary, tokens) — caller saves it.
 * @returns {{ reply: string, usage: {tokensIn, tokensOut, cost, lastTokensIn} }}
 */
async function answer({ ownerEmail, businessName, chat, text }) {
  const total = { tokensIn: 0, tokensOut: 0, cost: 0, lastTokensIn: 0 };

  const recent = unsummarised(chat).slice(-RECENT_MESSAGES).map((m) => ({ role: m.role, content: m.content }));
  const messages = [
    { role: 'system', content: systemPrompt({ businessName, summary: chat.summary }) },
    ...recent,
    { role: 'user', content: text },
  ];

  let reply = '';
  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const lastRound = round === MAX_TOOL_ROUNDS;
    const { message, usage } = await complete({
      messages,
      tools: lastRound ? undefined : definitions, // last round must answer
      maxTokens: REPLY_MAX_TOKENS,
    });
    addUsage(total, usage);

    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    if (!calls.length) {
      reply = String(message.content || '').trim();
      break;
    }
    messages.push({ role: 'assistant', content: message.content || '', tool_calls: calls });
    for (const call of calls) {
      const result = await runTool(ownerEmail, call.function?.name, call.function?.arguments);
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(result).slice(0, TOOL_RESULT_MAX_CHARS),
      });
    }
  }
  if (!reply) reply = "Sorry, I couldn't answer that. Please try asking another way.";

  // Store only the texts (tool data is never kept)
  const at = new Date().toISOString();
  chat.messages.push({ role: 'user', content: text, at }, { role: 'assistant', content: reply, at });

  // Refresh the summary every SUMMARY_EVERY messages, keeping the newest exchange in full
  if (unsummarised(chat).length >= SUMMARY_EVERY) {
    const upTo = chat.messages.length - 2;
    try {
      chat.summary = await summarise(chat.summary, chat.messages.slice(chat.summarizedUpTo || 0, upTo), total);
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
  return { reply, usage: total };
}

module.exports = { answer, chatIsFull, carryOverSummary, CHAT_MAX_MESSAGES };
