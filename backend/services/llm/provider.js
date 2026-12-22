// LLM providers with automatic failover.
//   LLM_PROVIDERS=groq,anthropic,openai   (order = priority; default below)
// Each request tries providers in order and skips any without a key or
// whose key recently failed (per provider circuit breaker). Groq and
// OpenAI speak the OpenAI chat completions API; Claude uses the native
// Anthropic Messages API through an adapter that returns the same shape
// (content, OpenAI style tool_calls, usage), so callers never care which
// provider answered. If every provider fails, callers use offline mode.
// No SDK dependency; Node 18+ fetch.
const { embedOne, DIM } = require('./localEmbed');
const { modelFor } = require('./router');

class OfflineError extends Error {
  constructor(msg = 'No working LLM provider configured; using offline fallback') {
    super(msg);
    this.code = 'LLM_OFFLINE';
  }
}

const PROVIDERS = {
  groq: { type: 'openai', baseUrl: 'https://api.groq.com/openai/v1', keyEnv: 'GROQ_API_KEY' },
  anthropic: { type: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', keyEnv: 'ANTHROPIC_API_KEY' },
  openai: { type: 'openai', baseUrl: 'https://api.openai.com/v1', keyEnv: 'OPENAI_API_KEY' },
};

function order() {
  const raw = process.env.LLM_PROVIDERS || process.env.AI_PROVIDER || 'groq,anthropic,openai';
  return raw.split(',').map((s) => s.trim().toLowerCase()).filter((p) => PROVIDERS[p]);
}

// ---- per provider circuit breaker ----
const trippedUntil = {};
const COOLDOWN = { auth: 5 * 60 * 1000, rate: 60 * 1000, error: 30 * 1000 };
function trip(name, status) {
  const kind = status === 401 || status === 403 ? 'auth' : status === 429 ? 'rate' : 'error';
  trippedUntil[name] = Date.now() + COOLDOWN[kind];
  console.error(`LLM provider ${name} failed (${status || 'network'}); skipping it for ${COOLDOWN[kind] / 1000}s`);
}

function available() {
  if (process.env.LLM_OFFLINE === 'true') return [];
  return order().filter((p) => process.env[PROVIDERS[p].keyEnv] && Date.now() >= (trippedUntil[p] || 0));
}

const isOnline = () => available().length > 0;

/** Which provider would answer next (for audit labels and eval reports). */
function providerConfig() {
  return { provider: available()[0] || order()[0] || 'none' };
}

// ---- OpenAI compatible (Groq, OpenAI) ----
async function openaiChat(p, key, { model, messages, tools, json, temperature, maxTokens }) {
  const body = { model, messages, temperature, max_tokens: maxTokens };
  if (/gpt-oss/.test(model)) { body.reasoning_effort = 'low'; body.max_tokens = maxTokens + 1000; }
  if (tools?.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }
  if (json) body.response_format = { type: 'json_object' };
  const res = await fetch(`${p.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Number(process.env.LLM_TIMEOUT_MS || 30000)),
  });
  if (!res.ok) {
    const err = new Error(`chat failed (${res.status})`);
    err.status = res.status;
    err.detail = (await res.text().catch(() => '')).slice(0, 240);
    throw err;
  }
  const data = await res.json();
  const msg = data.choices?.[0]?.message || {};
  return {
    content: msg.content || '',
    toolCalls: msg.tool_calls || [],
    usage: { in: data.usage?.prompt_tokens || 0, out: data.usage?.completion_tokens || 0 },
    raw: msg,
  };
}

// ---- Anthropic Messages API adapter ----
function toAnthropic(messages) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const out = [];
  const push = (role, blocks) => {
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: String(m.content ?? '') }]);
    } else if (m.role === 'assistant') {
      const blocks = [];
      if (m.content) blocks.push({ type: 'text', text: String(m.content) });
      for (const tc of m.tool_calls || []) {
        let input = {};
        try {
          input = JSON.parse(tc.function?.arguments || '{}');
        } catch (_) {
          /* keep empty */
        }
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.function?.name, input });
      }
      if (blocks.length) push('assistant', blocks);
    } else {
      push('user', [{ type: 'text', text: String(m.content ?? '') }]);
    }
  }
  return { system, messages: out };
}

function extractJson(text) {
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  return a >= 0 && b > a ? text.slice(a, b + 1) : text;
}

async function anthropicChat(p, key, { model, messages, tools, json, temperature, maxTokens }) {
  const conv = toAnthropic(messages);
  const body = {
    model,
    max_tokens: maxTokens,
    temperature,
    system: json ? `${conv.system}\n\nRespond with a single valid JSON object and nothing else.` : conv.system,
    messages: conv.messages,
  };
  if (tools?.length) {
    body.tools = tools.map((t) => ({ name: t.function.name, description: t.function.description || t.function.name, input_schema: t.function.parameters }));
  }
  const res = await fetch(`${p.baseUrl}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Number(process.env.LLM_TIMEOUT_MS || 30000)),
  });
  if (!res.ok) {
    const err = new Error(`chat failed (${res.status})`);
    err.status = res.status;
    err.detail = (await res.text().catch(() => '')).slice(0, 240);
    throw err;
  }
  const data = await res.json();
  const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  const toolCalls = (data.content || [])
    .filter((b) => b.type === 'tool_use')
    .map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input || {}) } }));
  return {
    content: json ? extractJson(text) : text,
    toolCalls,
    usage: { in: data.usage?.input_tokens || 0, out: data.usage?.output_tokens || 0 },
    raw: { role: 'assistant', content: text || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
  };
}

/**
 * Try providers in priority order; the first success wins.
 * @returns {Promise<{ content: string, toolCalls: any[], usage: {in:number,out:number}, raw: any,
 *                     provider: string, model: string, attempts: any[] }>}
 */
async function chat(req) {
  const list = available();
  if (!list.length) throw new OfflineError();
  const attempts = [];
  let lastErr;
  for (const name of list) {
    const p = PROVIDERS[name];
    const model = modelFor(name, req.purpose || 'answer');
    const args = { model, messages: req.messages, tools: req.tools, json: req.json, temperature: req.temperature ?? 0.2, maxTokens: req.maxTokens ?? 700 };
    try {
      const out = p.type === 'anthropic' ? await anthropicChat(p, process.env[p.keyEnv], args) : await openaiChat(p, process.env[p.keyEnv], args);
      return { ...out, provider: name, model, attempts };
    } catch (err) {
      lastErr = err;
      attempts.push({ provider: name, model, status: err.status || 'network', detail: err.detail || String(err.message).slice(0, 120) });
      trip(name, err.status);
    }
  }
  const e = new Error(`all LLM providers failed: ${attempts.map((a) => `${a.provider}:${a.status}`).join(', ')}`);
  e.cause = lastErr;
  e.attempts = attempts;
  throw e;
}

/**
 * Embeddings, always 384 dims to match the pgvector column.
 * EMBED_PROVIDER=openai uses text-embedding-3-small with dimensions=384.
 * Anything else (default) uses the local hashing embedder. Groq and
 * Anthropic have no embedding endpoint, so local is the default.
 */
async function embed(texts) {
  const local = () => ({ vectors: texts.map(embedOne), model: 'local-hash-384', tokens: 0 });
  const useOpenAI =
    process.env.EMBED_PROVIDER === 'openai' && process.env.OPENAI_API_KEY && process.env.LLM_OFFLINE !== 'true' && Date.now() >= (trippedUntil.openai_embed || 0);
  if (!useOpenAI) return local();
  const res = await fetch('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify({ model: 'text-embedding-3-small', input: texts, dimensions: DIM }),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) {
    trip('openai_embed', res.status);
    // A bad key must not take the product down. Local vectors live in a
    // different space: run scripts/reembed.js after fixing the key.
    if (res.status === 401 || res.status === 403) return local();
    throw new Error(`embedding failed (${res.status})`);
  }
  const data = await res.json();
  return { vectors: data.data.map((d) => d.embedding), model: 'text-embedding-3-small', tokens: data.usage?.total_tokens || 0 };
}

module.exports = { chat, embed, isOnline, providerConfig, available, OfflineError, toAnthropic, PROVIDERS };
