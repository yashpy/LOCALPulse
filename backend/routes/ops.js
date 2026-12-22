// LLMOps dashboard data: cost per tenant, cache hit rate, model mix,
// blocked calls. Owners see their own business; admins see everyone.
const express = require('express');
const db = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

router.get(
  '/usage',
  wrap(async (req, res) => {
    const days = Math.min(Number(req.query.days) || 30, 365);
    const { rows: perTenant } = await db.tenantQuery(
      req.user,
      `SELECT b.id AS business_id, b.name,
              count(c.*)::int AS calls,
              coalesce(sum(c.cost_usd),0)::float AS cost_usd,
              coalesce(sum(c.input_tokens + c.output_tokens),0)::int AS tokens,
              coalesce(avg(c.cache_hit::int) FILTER (WHERE c.purpose = 'answer'),0)::float AS answer_cache_hit_rate,
              count(*) FILTER (WHERE c.blocked)::int AS blocked,
              coalesce(percentile_cont(0.95) WITHIN GROUP (ORDER BY c.latency_ms) FILTER (WHERE NOT c.cache_hit),0)::int AS p95_latency_ms
         FROM businesses b
         LEFT JOIN llm_calls c ON c.business_id = b.id AND c.created_at > now() - make_interval(days => $1)
        GROUP BY b.id, b.name ORDER BY cost_usd DESC`,
      [days]
    );
    const { rows: byModel } = await db.tenantQuery(
      req.user,
      `SELECT purpose, model, count(*)::int AS calls, sum(cost_usd)::float AS cost_usd
         FROM llm_calls WHERE created_at > now() - make_interval(days => $1)
        GROUP BY purpose, model ORDER BY cost_usd DESC NULLS LAST`,
      [days]
    );
    res.json({ days, perTenant, byModel });
  })
);

router.get(
  '/audit',
  wrap(async (req, res) => {
    const { rows } = await db.tenantQuery(
      req.user,
      `SELECT id, business_id, purpose, provider, model, input_tokens, output_tokens, cost_usd, latency_ms, cache_hit, blocked, flags, created_at
         FROM llm_calls ORDER BY created_at DESC LIMIT 200`
    );
    res.json({ calls: rows });
  })
);

router.get(
  '/leads',
  requireAdmin,
  wrap(async (req, res) => {
    const { rows } = await db.tenantQuery(req.user, 'SELECT * FROM leads ORDER BY created_at DESC LIMIT 500');
    res.json({ leads: rows });
  })
);

module.exports = router;
