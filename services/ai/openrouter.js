/**
 * Minimal OpenRouter client (OpenAI-style chat completions).
 *
 * Env (backend only — never in web/mobile code):
 *   OPENROUTER_API_KEY   required, the key from openrouter.ai/keys (no quotes)
 *   OPENROUTER_MODEL     optional, model id from openrouter.ai/models
 */
const API_URL = 'https://openrouter.ai/api/v1/chat/completions';
const DEFAULT_MODEL = 'anthropic/claude-haiku-5.5';

const enabled = () => Boolean(String(process.env.OPENROUTER_API_KEY || '').trim());
const model = () => String(process.env.OPENROUTER_MODEL || '').trim() || DEFAULT_MODEL;

/**
 * One request. Returns { message, usage: { tokensIn, tokensOut, cost } }.
 * Throws an Error with .status on failure.
 */
async function complete({ messages, tools, maxTokens = 500, temperature }) {
  if (!enabled()) {
    const e = new Error('AI assistant is not set up (OPENROUTER_API_KEY missing)');
    e.status = 503;
    throw e;
  }
  const body = {
    model: model(),
    messages,
    max_tokens: maxTokens,
    usage: { include: true }, // OpenRouter adds the cost to the reply
  };
  if (tools?.length) body.tools = tools;
  if (temperature !== undefined) body.temperature = temperature;

  const res = await fetch(API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${String(process.env.OPENROUTER_API_KEY).trim()}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://www.fashiontally.com',
      'X-Title': 'FashionTally',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45000),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const e = new Error(data?.error?.message || `OpenRouter error ${res.status}`);
    e.status = res.status === 402 ? 402 : res.status === 429 ? 429 : 502;
    throw e;
  }
  const message = data.choices?.[0]?.message || { role: 'assistant', content: '' };
  return {
    message,
    finishReason: data.choices?.[0]?.finish_reason,
    usage: {
      tokensIn: Number(data.usage?.prompt_tokens) || 0,
      tokensOut: Number(data.usage?.completion_tokens) || 0,
      cost: Number(data.usage?.cost) || 0, // US dollars
    },
  };
}

module.exports = { complete, enabled, model };
