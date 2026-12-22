// Turns "why are customers angry this month" into structured retrieval
// hints: a time window, a sentiment filter, likely topics, and (when the
// question is short or vague) a HyDE hypothetical review to embed.
const gateway = require('../llm/gateway');
const { isOnline } = require('../llm/provider');
const { lexicon } = require('../ai/classify');

const NEG_INTENT = /\b(angry|upset|unhappy|complain\w*|complaints?|negative|bad|worst|mad|frustrat\w*|issues?|problems?|wrong|hate|disappoint\w*|1 star|one star|low ratings?)\b/i;
const POS_INTENT = /\b(love|like|happy|praise|positive|best|good|great|5 star|five star|compliments?)\b/i;

function timeWindow(q, now = new Date()) {
  const s = q.toLowerCase();
  const d = (days) => new Date(now.getTime() - days * 864e5);
  if (/\btoday\b/.test(s)) return { since: d(1), label: 'today' };
  if (/\bthis week\b|\blast 7 days\b/.test(s)) return { since: d(7), label: 'last 7 days' };
  if (/\blast week\b/.test(s)) return { since: d(14), until: d(7), label: 'last week' };
  if (/\bthis month\b|\blast 30 days\b|\bpast month\b/.test(s)) return { since: d(30), label: 'last 30 days' };
  if (/\blast month\b/.test(s)) return { since: d(60), until: d(30), label: 'previous 30 days' };
  if (/\bthis quarter\b|\blast 90 days\b|\blast 3 months\b/.test(s)) return { since: d(90), label: 'last 90 days' };
  if (/\bthis year\b|\blast 12 months\b/.test(s)) return { since: d(365), label: 'last 12 months' };
  return null;
}

function intentOf(q) {
  // explicit intent words => hard filter; otherwise lexicon polarity of the
  // question ("rude", "slow", "dirty") => soft signal used by the reranker
  const sentiment = NEG_INTENT.test(q) ? 'negative' : POS_INTENT.test(q) ? 'positive' : null;
  const lx = lexicon(q);
  const soft = sentiment || (lx.sentiment !== 'neutral' ? lx.sentiment : null);
  const topics = lx.topics.filter((t) => t !== 'other');
  return { sentiment, soft, topics };
}

// HyDE: write the review that WOULD answer the question, then search with
// it. Short vague questions ("why angry?") embed far from actual reviews;
// a fake review embeds right next to real ones.
async function hyde(q, intent, ctx) {
  if (isOnline()) {
    try {
      const out = await gateway.complete({
        purpose: 'hyde',
        temperature: 0.3,
        maxTokens: 120,
        ctx,
        messages: [
          { role: 'system', content: 'Write one realistic 2 sentence customer review that would answer the owner question. No names, no preamble.' },
          { role: 'user', content: q },
        ],
      });
      return out.content.trim();
    } catch (_) {
      /* fall through */
    }
  }
  // Offline template HyDE keeps the technique testable without a key.
  const topicWords = {
    wait_time: 'waited a long time, service was slow',
    staff: 'the staff was rude and unfriendly',
    food_quality: 'the food was cold and bland',
    price: 'it was overpriced for what we got',
    cleanliness: 'the place was dirty and the bathroom was gross',
    service: 'the service was poor and we were ignored',
    parking: 'parking was impossible to find',
    booking: 'my appointment was cancelled without notice',
    ambiance: 'it was too loud and crowded',
    product_quality: 'the quality was poor and not what I asked for',
  };
  const parts = (intent.topics.length ? intent.topics : ['service', 'wait_time', 'staff', 'food_quality']).map((t) => topicWords[t]).filter(Boolean);
  if (intent.sentiment === 'positive') return `Loved it. Great friendly staff, fast service, delicious and fresh, would recommend.`;
  return `Really disappointed. ${parts.join('. ')}. Would not come back.`;
}

const needsHyde = (q) => process.env.HYDE !== 'off' && q.trim().split(/\s+/).length <= 12;

module.exports = { timeWindow, intentOf, hyde, needsHyde };
