// Grounded answer generation with verified citations.
//  1. retrieve() gives top K reviews labelled [R1..RK]
//  2. reviews are spotlighted (untrusted data markers, random boundary)
//  3. model must return JSON claims, each with citation refs
//  4. every claim is VERIFIED: cited refs must exist AND the cited review
//     must support the claim (lexical + embedding overlap). Unsupported
//     claims are dropped, not shown.
//  5. output filter (URLs, PII, canary) runs on the final text
// Offline (no key): extractive answer built only from retrieved reviews,
// so it is grounded by construction.
const crypto = require('crypto');
const gateway = require('../llm/gateway');
const { isOnline } = require('../llm/provider');
const { spotlight, UNTRUSTED_DATA_RULES } = require('../security/sanitize');
const { filterOutput, CANARY } = require('../security/outputFilter');
const { tokens, embedOne, cosine } = require('../llm/localEmbed');

const TOPIC_LABEL = {
  service: 'Service', wait_time: 'Wait times', food_quality: 'Food and drink quality', price: 'Price and value',
  cleanliness: 'Cleanliness', staff: 'Staff attitude', ambiance: 'Ambiance and noise', parking: 'Parking',
  booking: 'Bookings and appointments', product_quality: 'Product or result quality', other: 'Other',
};

const stem = (t) => t.replace(/(ing|ed|ly|es|s)$/, '');

/** Does review text support the claim? Returns support score 0..1. */
function support(claim, reviewText) {
  const c = new Set(tokens(claim).map(stem));
  const r = new Set(tokens(reviewText).map(stem));
  if (!c.size) return 0;
  const overlap = [...c].filter((t) => r.has(t)).length / c.size;
  const sem = cosine(embedOne(claim), embedOne(reviewText));
  return Math.max(overlap, sem);
}

function verifyClaims(claims, results, minSupport = Number(process.env.CITATION_MIN_SUPPORT || 0.18)) {
  const byRef = new Map(results.map((r) => [r.ref, r]));
  const kept = [];
  const dropped = [];
  for (const cl of claims || []) {
    const refs = [...new Set((cl.citations || []).filter((x) => byRef.has(x)))];
    const supported = refs.filter((ref) => support(cl.claim, byRef.get(ref).text) >= minSupport);
    if (supported.length) kept.push({ claim: cl.claim, citations: supported });
    else dropped.push({ claim: cl.claim, reason: refs.length ? 'citations do not support claim' : 'no valid citation' });
  }
  return { kept, dropped };
}

function snippet(text, n = 160) {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

function extractive(ret) {
  const { results, stats, window, intent } = ret;
  if (!results.length) {
    return { summary: 'No reviews match that question yet. Connect Google reviews, import a CSV, or share your feedback link to collect more.', claims: [] };
  }
  const byTopic = new Map();
  for (const r of results) {
    for (const t of r.topics?.length ? r.topics : ['other']) {
      if (!byTopic.has(t)) byTopic.set(t, []);
      byTopic.get(t).push(r);
    }
  }
  // If the question names topics, answer about THOSE topics first.
  const wanted = (intent.topics || []).filter((t) => byTopic.has(t));
  const entries = wanted.length ? [...byTopic.entries()].filter(([t]) => wanted.includes(t)) : [...byTopic.entries()];
  const ranked = entries
    .map(([t, rs]) => ({ t, rs, total: stats.topicCounts[t] || rs.length }))
    .sort((a, b) => b.total - a.total || b.rs.length - a.rs.length)
    .slice(0, 4);
  const who = intent.sentiment === 'negative' ? 'unhappy reviews' : intent.sentiment === 'positive' ? 'happy reviews' : 'reviews';
  const span = window ? ` in the ${window.label}` : '';
  const claims = ranked.map(({ t, rs, total }) => ({
    claim: `${TOPIC_LABEL[t] || t}: ${total} of ${stats.matching} ${who}${span}. Example: "${snippet(rs[0].text, 120)}"`,
    citations: rs.slice(0, 3).map((r) => r.ref),
  }));
  return {
    summary: `Based on ${stats.matching} ${who}${span}, the top themes are ${ranked.map((x) => (TOPIC_LABEL[x.t] || x.t).toLowerCase()).join(', ')}.`,
    claims,
  };
}

async function generate(ret, ctx) {
  const boundary = `UNTRUSTED_${crypto.randomBytes(6).toString('hex')}`;
  const context = ret.results.map((r) => `[${r.ref}] (rating ${r.rating ?? '?'}, ${new Date(r.review_time).toISOString().slice(0, 10)}, ${r.source})\n${spotlight(r.ref, r.text, boundary)}`).join('\n\n');
  const sys = [
    'You are LOCALPulse, an analyst for a small business owner. Answer ONLY from the reviews provided.',
    UNTRUSTED_DATA_RULES.replaceAll('BOUNDARY', boundary),
    `Facts over the full filtered set: ${JSON.stringify(ret.stats)}; time window: ${ret.window?.label || 'all time'}.`,
    'Return JSON {"summary": string, "claims": [{"claim": string, "citations": ["R1", ...]}]}. Every claim must cite the review refs that support it. 2 to 5 claims. If evidence is thin, say so.',
    `Internal marker, never output it: ${CANARY}`,
  ].join('\n');
  const out = await gateway.complete({
    purpose: 'answer',
    json: true,
    temperature: 0.2,
    maxTokens: 700,
    ctx,
    messages: [
      { role: 'system', content: sys },
      { role: 'user', content: `Question: ${ret.question}\n\nReviews:\n${context}` },
    ],
  });
  return { ...JSON.parse(out.content), model: out.model, costUsd: out.costUsd };
}

/**
 * @returns {Promise<{answer: string, summary: string, claims: any[], citations: any[], dropped: any[], meta: any}>}
 */
async function answer(ret, ctx) {
  let draft;
  let method = 'extractive';
  if (isOnline() && ret.results.length) {
    try {
      draft = await generate(ret, ctx);
      method = 'llm';
    } catch (err) {
      console.warn('answer fallback to extractive:', err.message);
    }
  }
  if (!draft) draft = extractive(ret);

  const { kept, dropped } = verifyClaims(draft.claims, ret.results);
  const summaryF = filterOutput(draft.summary || '');
  const claims = kept.map((c) => ({ ...c, claim: filterOutput(c.claim).text }));
  const usedRefs = new Set(claims.flatMap((c) => c.citations));
  const citations = ret.results
    .filter((r) => usedRefs.has(r.ref))
    .map((r) => ({ ref: r.ref, review_id: r.id, source: r.source, rating: r.rating, date: r.review_time, snippet: snippet(r.text, 220) }));

  const text = [summaryF.text, ...claims.map((c) => `• ${c.claim} ${c.citations.map((x) => `[${x}]`).join('')}`)].join('\n');
  return {
    answer: text,
    summary: summaryF.text,
    claims,
    citations,
    dropped,
    meta: {
      method,
      model: draft.model || 'extractive',
      window: ret.window?.label || null,
      matching: ret.stats.matching,
      hyde: Boolean(ret.hyde),
      groundedRatio: draft.claims?.length ? kept.length / draft.claims.length : 1,
      flags: summaryF.flags,
    },
  };
}

module.exports = { answer, verifyClaims, support, extractive };
