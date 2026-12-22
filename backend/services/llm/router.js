// Model router: send each task to the cheapest model that is good enough,
// on whichever provider is answering (see provider.js failover chain).
//  classify / rerank / hyde / judge (short, structured) -> small tier
//  answer / agent / reply (customer facing)              -> strong tier
// Override per provider: GROQ_MODEL_SMALL, ANTHROPIC_MODEL_STRONG, ...

const TIERS = {
  groq: { small: 'openai/gpt-oss-20b', strong: 'openai/gpt-oss-120b' },
  anthropic: { small: 'claude-haiku-5-5', strong: 'claude-sonnet-5-5' },
  openai: { small: 'gpt-4o-mini', strong: 'gpt-4o' },
};

const PURPOSE_TIER = {
  classify: 'small',
  rerank: 'small',
  hyde: 'small',
  judge: 'small',
  answer: 'strong',
  agent: 'strong',
  reply: 'strong',
};

function modelFor(provider, purpose) {
  const tier = PURPOSE_TIER[purpose] || 'strong';
  const t = TIERS[provider] || TIERS.openai;
  return process.env[`${provider.toUpperCase()}_MODEL_${tier.toUpperCase()}`] || t[tier];
}

/** Model for the first provider in the chain (used by cost modelling). */
function route(purpose) {
  const first = (process.env.LLM_PROVIDERS || process.env.AI_PROVIDER || 'groq').split(',')[0].trim().toLowerCase();
  return modelFor(TIERS[first] ? first : 'openai', purpose);
}

module.exports = { route, modelFor, PURPOSE_TIER, TIERS };
