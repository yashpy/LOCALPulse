// Langfuse tracing via its public ingestion REST API (no SDK needed).
// Enabled when LANGFUSE_PUBLIC_KEY + LANGFUSE_SECRET_KEY are set.
// Only redacted prompts are sent (the gateway redacts before calling this).
const crypto = require('crypto');

function enabled() {
  return Boolean(process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY);
}

async function traceGeneration({ name, model, input, output, usage, latencyMs, metadata, tenantId, userId }) {
  if (!enabled()) return;
  const host = process.env.LANGFUSE_HOST || 'https://cloud.langfuse.com';
  const now = new Date();
  const start = new Date(now.getTime() - (latencyMs || 0));
  const traceId = crypto.randomUUID();
  const batch = [
    {
      id: crypto.randomUUID(),
      type: 'trace-create',
      timestamp: now.toISOString(),
      body: { id: traceId, name, userId, sessionId: tenantId, metadata, tags: [`tenant:${tenantId || 'none'}`] },
    },
    {
      id: crypto.randomUUID(),
      type: 'generation-create',
      timestamp: now.toISOString(),
      body: {
        traceId,
        name,
        model,
        input,
        output,
        startTime: start.toISOString(),
        endTime: now.toISOString(),
        usage: { input: usage?.in || 0, output: usage?.out || 0, unit: 'TOKENS' },
        metadata,
      },
    },
  ];
  const auth = Buffer.from(`${process.env.LANGFUSE_PUBLIC_KEY}:${process.env.LANGFUSE_SECRET_KEY}`).toString('base64');
  try {
    await fetch(`${host}/api/public/ingestion`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Basic ${auth}` },
      body: JSON.stringify({ batch }),
      signal: AbortSignal.timeout(3000),
    });
  } catch (_) {
    // tracing must never break a request
  }
}

module.exports = { traceGeneration, enabled };
