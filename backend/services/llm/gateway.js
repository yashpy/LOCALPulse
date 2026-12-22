// Single choke point for every model call: routing, cost accounting,
// audit log (governance), Langfuse trace (observability).
// Callers never call provider.chat directly.
const crypto = require('crypto');
const provider = require('./provider');
const { costUsd } = require('./pricing');
const { traceGeneration } = require('./tracing');

// In process sink so evals/tests can measure cost without a DB.
const memorySink = [];

async function audit(ctx, row) {
  memorySink.push(row);
  if (memorySink.length > 5000) memorySink.shift();
  if (!ctx?.user || !ctx?.db) return;
  try {
    await ctx.db.tenantQuery(
      ctx.user,
      `INSERT INTO llm_calls (business_id, user_id, purpose, provider, model, prompt_sha256,
         input_tokens, output_tokens, cost_usd, latency_ms, cache_hit, blocked, flags)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        ctx.businessId || null,
        ctx.user.id && ctx.user.id !== '00000000-0000-0000-0000-000000000000' ? ctx.user.id : null,
        row.purpose, row.provider, row.model, row.promptSha256,
        row.inputTokens, row.outputTokens, row.costUsd, row.latencyMs,
        row.cacheHit, row.blocked, JSON.stringify(row.flags || {}),
      ]
    );
  } catch (err) {
    console.error('audit log write failed', err.message);
  }
}

const sha = (x) => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');

/**
 * @param {{ purpose: string, messages: any[], tools?: any[], json?: boolean,
 *           temperature?: number, maxTokens?: number, ctx?: any, flags?: object }} req
 */
async function complete(req) {
  const t0 = Date.now();
  const base = {
    purpose: req.purpose,
    provider: provider.providerConfig().provider,
    model: 'pending',
    promptSha256: sha(req.messages),
    cacheHit: false,
    blocked: false,
    flags: req.flags || {},
  };
  try {
    const out = await provider.chat({ purpose: req.purpose, messages: req.messages, tools: req.tools, json: req.json, temperature: req.temperature, maxTokens: req.maxTokens });
    const latencyMs = Date.now() - t0;
    const model = out.model;
    const flags = out.attempts?.length ? { ...base.flags, failover: out.attempts } : base.flags;
    const row = { ...base, provider: out.provider, model, flags, inputTokens: out.usage.in, outputTokens: out.usage.out, costUsd: costUsd(model, out.usage.in, out.usage.out), latencyMs };
    await audit(req.ctx, row);
    traceGeneration({
      name: req.purpose, model, input: req.messages, output: out.content || out.toolCalls,
      usage: out.usage, latencyMs, metadata: base.flags, tenantId: req.ctx?.businessId, userId: req.ctx?.user?.id,
    });
    return { ...out, model, costUsd: row.costUsd, latencyMs };
  } catch (err) {
    if (err.code !== 'LLM_OFFLINE') {
      await audit(req.ctx, { ...base, model: 'none', inputTokens: 0, outputTokens: 0, costUsd: 0, latencyMs: Date.now() - t0, flags: { ...base.flags, error: err.message.slice(0, 200), attempts: err.attempts } });
    }
    throw err;
  }
}

/** Record a call that never reached a model (cache hit, offline fallback, blocked). */
async function recordLocal(ctx, purpose, { cacheHit = false, blocked = false, flags = {}, model = 'offline' } = {}) {
  await audit(ctx, { purpose, provider: 'local', model, promptSha256: '', inputTokens: 0, outputTokens: 0, costUsd: 0, latencyMs: 0, cacheHit, blocked, flags });
}

module.exports = { complete, recordLocal, memorySink };
