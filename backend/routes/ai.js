// AI endpoints, all tenant scoped (RLS) and mounted under
// /api/businesses/:id. The business is loaded through RLS first, so a user
// can never reach another tenant's reviews by guessing an id.
const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { PgStore } = require('../services/rag/stores');
const { retrieve } = require('../services/rag/retrieve');
const { answer } = require('../services/rag/answer');
const cache = require('../services/llm/semanticCache');
const { embed } = require('../services/llm/provider');
const { recordLocal } = require('../services/llm/gateway');
const { ingest, fromCachedData, parseCsv } = require('../services/ai/ingest');
const { runAgent } = require('../services/agent/agent');
const { filterOutput } = require('../services/security/outputFilter');

const router = express.Router({ mergeParams: true });
router.use(requireAuth);

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

router.use(
  wrap(async (req, res, next) => {
    if (req.path === '/') return next('router'); // plain CRUD lives in businesses.js
    const { rows } = await db.tenantQuery(req.user, 'SELECT id, name, cached_data, feedback_token FROM businesses WHERE id = $1', [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Not found' });
    req.business = rows[0];
    req.ctx = { db, user: req.user, businessId: rows[0].id };
    next();
  })
);

// ---- Ask: RAG chatbot with citations ----
async function ask(req, question) {
  const store = new PgStore(db, req.user, req.business.id);
  const corpusVersion = await store.version();
  const [qEmb] = (await embed([question.toLowerCase().trim()])).vectors;
  const hit = await cache.lookup(db, req.user, { businessId: req.business.id, purpose: 'answer', embedding: qEmb, corpusVersion });
  if (hit) {
    await recordLocal(req.ctx, 'answer', { cacheHit: true, flags: { similarity: hit.cache.similarity } });
    return hit;
  }
  const ret = await retrieve({ question, store, ctx: req.ctx });
  const out = await answer(ret, req.ctx);
  if (out.meta.method === 'extractive') await recordLocal(req.ctx, 'answer', { model: 'extractive' });
  await cache.store(db, req.user, { businessId: req.business.id, purpose: 'answer', queryText: question, embedding: qEmb, corpusVersion, response: out });
  return { ...out, cache: { hit: false } };
}

router.post(
  '/ask',
  wrap(async (req, res) => {
    const question = String(req.body?.question || '').trim().slice(0, 500);
    if (!question) return res.status(400).json({ error: 'question required' });
    const out = await ask(req, question);
    await db.tenantQuery(req.user, `INSERT INTO chat_logs (business_id, role, content) VALUES ($1,'user',$2), ($1,'assistant',$3)`, [req.business.id, question, out.answer]);
    res.json(out);
  })
);

// Backwards compatible advisor endpoint now answers with RAG + citations.
router.post(
  '/advisor',
  wrap(async (req, res) => {
    const question = String(req.body?.message || 'Give me a summary of how customers feel and the top things to fix').slice(0, 500);
    const out = await ask(req, question);
    await db.tenantQuery(req.user, `INSERT INTO chat_logs (business_id, role, content) VALUES ($1,'user',$2), ($1,'assistant',$3)`, [req.business.id, question, out.answer]);
    res.json({ reply: out.answer, ...out });
  })
);

// ---- Reviews corpus ----
router.get(
  '/reviews',
  wrap(async (req, res) => {
    const sentiment = ['positive', 'neutral', 'negative'].includes(req.query.sentiment) ? req.query.sentiment : null;
    const { rows } = await db.tenantQuery(
      req.user,
      `SELECT r.id, r.source, r.rating, r.text, r.review_time, r.sentiment, r.topics, r.injection_score,
              d.id AS draft_id, d.status AS draft_status
         FROM reviews r LEFT JOIN LATERAL (
           SELECT id, status FROM reply_drafts WHERE review_id = r.id ORDER BY created_at DESC LIMIT 1) d ON true
        WHERE r.business_id = $1 AND ($2::text IS NULL OR r.sentiment = $2)
        ORDER BY r.review_time DESC LIMIT 200`,
      [req.business.id, sentiment]
    );
    const { rows: agg } = await db.tenantQuery(
      req.user,
      `SELECT sentiment, count(*)::int AS n FROM reviews WHERE business_id = $1 AND review_time > now() - interval '30 days' GROUP BY sentiment`,
      [req.business.id]
    );
    res.json({ reviews: rows, last30: Object.fromEntries(agg.map((a) => [a.sentiment || 'unknown', a.n])) });
  })
);

// Pull Google reviews from the cached live data into the corpus.
router.post(
  '/reviews/sync',
  wrap(async (req, res) => {
    const raw = fromCachedData(req.business.cached_data);
    if (!raw.length) return res.status(400).json({ error: 'No cached Google reviews. Click "Refresh live data" first.' });
    res.json(await ingest(db, req.user, req.business.id, raw));
  })
);

// Import reviews/feedback from CSV text or JSON array (max 2000 rows).
router.post(
  '/reviews/import',
  express.text({ type: ['text/csv', 'text/plain'], limit: '2mb' }),
  wrap(async (req, res) => {
    let raw;
    if (typeof req.body === 'string') raw = parseCsv(req.body);
    else if (Array.isArray(req.body?.reviews)) raw = req.body.reviews.map((r) => ({ ...r, source: 'import' }));
    else return res.status(400).json({ error: 'Send text/csv or JSON {reviews:[{text,rating,time}]}' });
    if (raw.length > 2000) return res.status(413).json({ error: 'max 2000 rows per import' });
    res.json(await ingest(db, req.user, req.business.id, raw));
  })
);

// ---- Agent ----
router.post(
  '/agent/run',
  wrap(async (req, res) => {
    const store = new PgStore(db, req.user, req.business.id);
    const out = await runAgent({ db, user: req.user, business: req.business, store, sinceDays: Number(req.body?.sinceDays) || 30 });
    res.json(out);
  })
);

router.get(
  '/drafts',
  wrap(async (req, res) => {
    const { rows } = await db.tenantQuery(
      req.user,
      `SELECT d.*, r.text AS review_text, r.rating, r.sentiment, r.source
         FROM reply_drafts d JOIN reviews r ON r.id = d.review_id
        WHERE d.business_id = $1 ORDER BY (d.status = 'pending') DESC, d.created_at DESC LIMIT 100`,
      [req.business.id]
    );
    res.json({ drafts: rows });
  })
);

// Human in the loop: the ONLY way a draft becomes approved/posted.
router.post(
  '/drafts/:draftId/:action(approve|reject|posted)',
  wrap(async (req, res) => {
    const status = { approve: 'approved', reject: 'rejected', posted: 'posted' }[req.params.action];
    const edited = typeof req.body?.draft === 'string' ? filterOutput(req.body.draft, { allowCommitments: true }).text.slice(0, 1500) : null;
    const { rows } = await db.tenantQuery(
      req.user,
      `UPDATE reply_drafts SET status = $1, draft = COALESCE($2, draft), decided_by = $3, decided_at = now()
        WHERE id = $4 AND business_id = $5
          AND (($1 IN ('approved','rejected') AND status = 'pending') OR ($1 = 'posted' AND status = 'approved'))
        RETURNING *`,
      [status, edited, req.user.id, req.params.draftId, req.business.id]
    );
    if (!rows[0]) return res.status(409).json({ error: 'Draft not found or not in a state that allows this action' });
    res.json({ draft: rows[0] });
  })
);

// ---- Tasks and flags ----
router.get(
  '/tasks',
  wrap(async (req, res) => {
    const { rows } = await db.tenantQuery(req.user, `SELECT * FROM tasks WHERE business_id = $1 ORDER BY (status = 'open') DESC, (priority = 'high') DESC, created_at DESC LIMIT 200`, [req.business.id]);
    res.json({ tasks: rows });
  })
);

router.patch(
  '/tasks/:taskId',
  wrap(async (req, res) => {
    const status = req.body?.status;
    if (!['open', 'done', 'dismissed'].includes(status)) return res.status(400).json({ error: 'bad status' });
    const { rows } = await db.tenantQuery(req.user, `UPDATE tasks SET status = $1 WHERE id = $2 AND business_id = $3 RETURNING *`, [status, req.params.taskId, req.business.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Not found' });
    res.json({ task: rows[0] });
  })
);

router.post(
  '/tasks',
  wrap(async (req, res) => {
    const title = String(req.body?.title || '').trim().slice(0, 140);
    if (!title) return res.status(400).json({ error: 'title required' });
    const { rows } = await db.tenantQuery(req.user, `INSERT INTO tasks (business_id, title, detail, created_by) VALUES ($1,$2,$3,'user') RETURNING *`, [req.business.id, title, String(req.body?.detail || '').slice(0, 1000)]);
    res.status(201).json({ task: rows[0] });
  })
);

// Feedback link for the owner to share (QR code / receipt / table card).
router.get('/feedback-link', (req, res) => {
  const base = process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`;
  res.json({ url: `${base}/feedback.html?t=${req.business.feedback_token}` });
});

module.exports = router;
