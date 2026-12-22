// Thin client for OpenAI compatible APIs (OpenAI, Groq) plus embeddings.
// No SDK dependency; Node 18+ fetch.
const { embedOne, DIM } = require('./localEmbed');

class OfflineError extends Error {
  constructor(msg = 'No LLM API key configured; using offline fallback') {
    super(msg);
    this.code = 'LLM_OFFLINE';
  }
}

function providerConfig() {
  const provider = (process.env.AI_PROVIDER || 'openai').toLowerCase();
  const cfg = {
    openai: { baseUrl: 'https://api.openai.com/v1', key: process.env.OPENAI_API_KEY },
    groq: { baseUrl: 'https://api.groq.com/openai/v1', key: process.env.GROQ_API_KEY },
  }[provider] || { baseUrl: process.env.AI_BASE_URL, key: process.env.AI_API_KEY };
  return { provider, ...cfg };
}

const isOnline = () => Boolean(providerConfig().key) && process.env.LLM_OFFLINE !== 'true';

/**
 * @returns {Promise<{ content: string, toolCalls: any[], usage: {in:number,out:number}, raw: any }>}
 */
async function chat({ model, messages, tools, json = false, temperature = 0.2, maxTokens = 700 }) {
  const cfg = providerConfig();
  if (!isOnline()) throw new OfflineError();
  const body = { model, messages, temperature, max_tokens: maxTokens };
  if (tools?.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }
  if (json) body.response_format = { type: 'json_object' };
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.key}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Number(process.env.LLM_TIMEOUT_MS || 30000)),
  });
  if (!res.ok) throw new Error(`${cfg.provider} chat failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  const msg = data.choices?.[0]?.message || {};
  return {
    content: msg.content || '',
    toolCalls: msg.tool_calls || [],
    usage: { in: data.usage?.prompt_tokens || 0, out: data.usage?.completion_tokens || 0 },
    raw: msg,
  };
}

/**
 * Embeddings, always 384 dims to match the pgvector column.
 * EMBED_PROVIDER=openai uses text-embedding-3-small with dimensions=384
 * (Matryoshka truncation). Anything else uses the local hashing embedder.
 */
async function embed(texts) {
  const useOpenAI = process.env.EMBED_PROVIDER === 'openai' && process.env.OPENAI_API_KEY && process.env.LLM_OFFLINE !== 'true';
  if (!useOpenAI) {
    return { vectors: texts.map(embedOne), model: 'local-hash-384', tokens: 0 };
  }
  const res = await fetch('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify({ model: 'text-embedding-3-small', input: texts, dimensions: DIM }),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`embedding failed (${res.status})`);
  const data = await res.json();
  return {
    vectors: data.data.map((d) => d.embedding),
    model: 'text-embedding-3-small',
    tokens: data.usage?.total_tokens || 0,
  };
}

module.exports = { chat, embed, isOnline, providerConfig, OfflineError };
