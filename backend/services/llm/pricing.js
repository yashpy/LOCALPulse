// USD per 1M tokens. Provider prices change: verify against the provider's
// pricing page before quoting numbers, and override with LLM_PRICING_JSON.
const DEFAULT_PRICES = {
  'gpt-4o': { in: 2.5, out: 10.0 },
  'gpt-4o-mini': { in: 0.15, out: 0.6 },
  'text-embedding-3-small': { in: 0.02, out: 0 },
  'llama-3.3-70b-versatile': { in: 0.59, out: 0.79 },
  'llama-3.1-8b-instant': { in: 0.05, out: 0.08 },
  'local-hash-384': { in: 0, out: 0 },
  offline: { in: 0, out: 0 },
};

function prices() {
  try {
    return { ...DEFAULT_PRICES, ...JSON.parse(process.env.LLM_PRICING_JSON || '{}') };
  } catch (_) {
    return DEFAULT_PRICES;
  }
}

function costUsd(model, inputTokens, outputTokens) {
  const p = prices()[model] || { in: 0, out: 0 };
  return (inputTokens * p.in + outputTokens * p.out) / 1e6;
}

// Rough token estimate when the provider does not return usage.
const estimateTokens = (text) => Math.ceil(String(text || '').length / 4);

module.exports = { costUsd, estimateTokens, prices };
