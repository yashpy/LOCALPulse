// Layer 2: privilege separation + tool allowlists (OWASP LLM06 Excessive
// Agency, ASI02 Tool Misuse, ASI03 Identity and Privilege Abuse).
//
// Rules:
//  1. The agent never gets a tool that sends anything outside the system
//     (no email, no HTTP, no posting). Posting a reply is a HUMAN action.
//  2. Tenant identity (business_id) is bound server side. The model can
//     never choose which business it acts on, so a review cannot redirect
//     the agent to another tenant.
//  3. Every argument is validated against a schema; unknown args rejected.
//  4. Per run budget: max tool calls and max writes.

const AGENT_TOOLS = {
  search_reviews: { write: false, args: { query: 'string', limit: 'number?', sentiment: 'string?', since_days: 'number?' } },
  get_review: { write: false, args: { review_id: 'uuid' } },
  draft_reply: { write: true, args: { review_id: 'uuid', draft: 'string' } },
  flag_issue: { write: true, args: { title: 'string', detail: 'string', review_ids: 'uuid[]', priority: 'string?' } },
  create_task: { write: true, args: { title: 'string', detail: 'string', review_ids: 'uuid[]?', priority: 'string?' } },
};

// Tools that exist in the naive demo pipeline (security/attack_demo.js) to
// show what an attacker wants. They are NEVER registered for the real agent.
const FORBIDDEN_TOOLS = ['send_email', 'http_request', 'post_reply', 'export_data', 'delete_reviews'];

const LIMITS = { maxToolCalls: 12, maxWrites: 8, maxDraftChars: 1200, maxTitleChars: 140 };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function checkType(v, t) {
  const optional = t.endsWith('?');
  const base = optional ? t.slice(0, -1) : t;
  if (v === undefined || v === null) return optional;
  if (base === 'string') return typeof v === 'string' && v.length <= 4000;
  if (base === 'number') return typeof v === 'number' && Number.isFinite(v);
  if (base === 'uuid') return typeof v === 'string' && UUID_RE.test(v);
  if (base === 'uuid[]') return Array.isArray(v) && v.length <= 50 && v.every((x) => UUID_RE.test(x));
  return false;
}

/**
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
function authorizeToolCall(name, args, state) {
  if (FORBIDDEN_TOOLS.includes(name)) return { ok: false, reason: `tool ${name} is forbidden for agents` };
  const spec = AGENT_TOOLS[name];
  if (!spec) return { ok: false, reason: `tool ${name} is not on the allowlist` };
  if (!args || typeof args !== 'object') return { ok: false, reason: 'args must be an object' };
  for (const k of Object.keys(args)) {
    if (!(k in spec.args)) return { ok: false, reason: `unexpected argument ${k}` };
  }
  for (const [k, t] of Object.entries(spec.args)) {
    if (!checkType(args[k], t)) return { ok: false, reason: `bad argument ${k}` };
  }
  if (state.toolCalls >= LIMITS.maxToolCalls) return { ok: false, reason: 'tool call budget exhausted' };
  if (spec.write && state.writes >= LIMITS.maxWrites) return { ok: false, reason: 'write budget exhausted' };
  if (name === 'draft_reply' && args.draft.length > LIMITS.maxDraftChars) return { ok: false, reason: 'draft too long' };
  if (args.title && args.title.length > LIMITS.maxTitleChars) return { ok: false, reason: 'title too long' };
  return { ok: true };
}

/** OpenAI function calling schema for the allowlisted tools. */
function toolSchemas() {
  const typeMap = (t) => {
    const b = t.replace('?', '');
    const opt = t.endsWith('?');
    // optional args accept null: strict validators (Groq) reject null for a plain type
    const ty = (x) => (opt ? [x, 'null'] : x);
    if (b === 'uuid[]') return { type: ty('array'), items: { type: 'string' } };
    if (b === 'uuid') return { type: ty('string') };
    return { type: ty(b) };
  };
  return Object.entries(AGENT_TOOLS).map(([name, spec]) => ({
    type: 'function',
    function: {
      name,
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: Object.fromEntries(Object.entries(spec.args).map(([k, t]) => [k, typeMap(t)])),
        required: Object.entries(spec.args).filter(([, t]) => !t.endsWith('?')).map(([k]) => k),
      },
    },
  }));
}

module.exports = { AGENT_TOOLS, FORBIDDEN_TOOLS, LIMITS, authorizeToolCall, toolSchemas };
