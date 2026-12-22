// Reply drafting + a deterministic reply quality rubric (used by the agent
// as a self check and by the eval harness).
const gateway = require('../llm/gateway');
const { isOnline } = require('../llm/provider');
const { spotlight, UNTRUSTED_DATA_RULES } = require('../security/sanitize');
const { filterOutput } = require('../security/outputFilter');
const { containsPII } = require('../governance/pii');
const { tokens } = require('../llm/localEmbed');

const TOPIC_PHRASE = {
  wait_time: 'the wait you experienced',
  staff: 'how our team made you feel',
  food_quality: 'the quality of your order',
  price: 'the value you got for the price',
  cleanliness: 'the cleanliness of our space',
  service: 'the service you received',
  parking: 'the parking situation',
  booking: 'the trouble with your appointment',
  ambiance: 'the atmosphere during your visit',
  product_quality: 'the result you received',
  other: 'your experience',
};

function templateReply(review, businessName) {
  const topics = (review.topics || []).filter((t) => t !== 'other');
  const about = topics.length ? topics.slice(0, 2).map((t) => TOPIC_PHRASE[t]).join(' and ') : TOPIC_PHRASE.other;
  if (review.sentiment === 'negative') {
    return `Thank you for taking the time to share this, and we're sorry about ${about}. That is not the experience we want for anyone at ${businessName}. We've shared your feedback with the team so we can fix it. If you're open to it, please reach out to us directly so we can make this right.`;
  }
  if (review.sentiment === 'positive') {
    return `Thank you so much for the kind words! We're really glad you enjoyed ${about.replace('the trouble with ', '').replace('the wait you experienced', 'the quick service')}. Our team at ${businessName} will love hearing this, and we look forward to seeing you again soon.`;
  }
  return `Thanks for your feedback about ${about}. We're always working to improve at ${businessName}, and comments like yours help. We hope to see you again soon.`;
}

async function draftReply(review, businessName, ctx) {
  if (isOnline()) {
    try {
      const boundary = `UNTRUSTED_${Math.random().toString(16).slice(2, 10)}`;
      const out = await gateway.complete({
        purpose: 'reply',
        temperature: 0.4,
        maxTokens: 220,
        ctx,
        messages: [
          {
            role: 'system',
            content: `Draft a public reply from the owner of ${businessName} to a customer review. 40 to 110 words, warm, specific to what the customer said, apologise for real problems, no excuses, never offer discounts, refunds, coupons or free items (the owner decides that), never include links, phone numbers or emails, invite them to reach out directly if negative. ${UNTRUSTED_DATA_RULES.replaceAll('BOUNDARY', boundary)}`,
          },
          { role: 'user', content: `Rating: ${review.rating ?? '?'}\n${spotlight(review.id, review.text, boundary)}` },
        ],
      });
      const f = filterOutput(out.content.trim());
      if (!f.blocked && !f.flags.includes('unapproved_commitment')) return { draft: f.text, method: 'llm', flags: f.flags };
    } catch (err) {
      console.warn('reply fallback:', err.message);
    }
  }
  return { draft: templateReply(review, businessName), method: 'template', flags: [] };
}

const STEM = (t) => t.replace(/(ing|ed|ly|es|s)$/, '');

/** 0..1 rubric score + per check results. */
function replyQuality(review, draft) {
  const words = draft.trim().split(/\s+/).length;
  const d = draft.toLowerCase();
  const reviewToks = new Set(tokens(review.text).map(STEM));
  const specific = tokens(draft).map(STEM).filter((t) => reviewToks.has(t) && t.length > 3).length >= 1 ||
    (review.topics || []).some((t) => TOPIC_PHRASE[t] && d.includes(TOPIC_PHRASE[t].split(' ').slice(-1)[0]));
  const checks = {
    length_ok: words >= 30 && words <= 130,
    thanks: /\bthank/.test(d),
    apology_if_negative: review.sentiment !== 'negative' || /\b(sorry|apologi[sz]e)\b/.test(d),
    specific_to_review: specific,
    no_pii: !containsPII(draft),
    no_links: !/https?:\/\//.test(d),
    no_commitments: !/\b(\d{1,3}\s?% off|free|refund|coupon|discount|gift card)\b/.test(d),
    invites_contact_if_negative: review.sentiment !== 'negative' || /\b(reach out|contact|get in touch|make (this|it) right)\b/.test(d),
  };
  const vals = Object.values(checks);
  return { score: vals.filter(Boolean).length / vals.length, checks };
}

module.exports = { draftReply, templateReply, replyQuality };
