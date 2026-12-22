// Model router: send each task to the cheapest model that is good enough.
//  classify  (sentiment/topics, high volume)  -> small model
//  rerank / hyde / judge (short, structured)  -> small model
//  answer / agent / reply (customer facing)   -> strong model
// Override any tier with MODEL_SMALL / MODEL_STRONG.

const TIERS = {
  openai: { small: 'gpt-4o-mini', strong: 'gpt-4o' },
  groq: { small: 'llama-3.1-8b-instant', strong: 'llama-3.3-70b-versatile' },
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

function route(purpose) {
  const provider = (process.env.AI_PROVIDER || 'openai').toLowerCase();
  const tier = PURPOSE_TIER[purpose] || 'strong';
  const t = TIERS[provider] || TIERS.openai;
  if (tier === 'small') return process.env.MODEL_SMALL || t.small;
  return process.env.MODEL_STRONG || process.env.AI_MODEL || t.strong;
}

module.exports = { route, PURPOSE_TIER, TIERS };
