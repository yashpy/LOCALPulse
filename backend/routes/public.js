// Unauthenticated endpoints: customer feedback form + early access leads.
// Hardened: strict rate limits, size limits, token lookup only (no ids),
// all text goes through the same redaction + injection scoring pipeline.
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const db = require('../db');
const { ingest } = require('../services/ai/ingest');

const router = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false });
router.use(limiter);

const TOKEN_RE = /^[a-f0-9]{24}$/;

router.get(
  '/feedback/:token',
  wrap(async (req, res) => {
    if (!TOKEN_RE.test(req.params.token)) return res.status(404).json({ error: 'Not found' });
    const { rows } = await db.serviceQuery('SELECT name FROM businesses WHERE feedback_token = $1', [req.params.token]);
    if (!rows[0]) return res.status(404).json({ error: 'Not found' });
    res.json({ business: { name: rows[0].name } });
  })
);

router.post(
  '/feedback/:token',
  wrap(async (req, res) => {
    if (!TOKEN_RE.test(req.params.token)) return res.status(404).json({ error: 'Not found' });
    const text = String(req.body?.text || '').trim();
    const rating = Number(req.body?.rating);
    if (text.length < 3 || text.length > 2000) return res.status(400).json({ error: 'Feedback must be 3 to 2000 characters' });
    if (!(rating >= 1 && rating <= 5)) return res.status(400).json({ error: 'Rating 1 to 5 required' });
    if (req.body?.website) return res.json({ ok: true }); // honeypot field: bots fill it
    const { rows } = await db.serviceQuery('SELECT id FROM businesses WHERE feedback_token = $1', [req.params.token]);
    if (!rows[0]) return res.status(404).json({ error: 'Not found' });
    await ingest(db, db.SERVICE_USER, rows[0].id, [{ source: 'feedback', text, rating, time: new Date().toISOString() }]);
    res.status(201).json({ ok: true });
  })
);

router.post(
  '/leads',
  wrap(async (req, res) => {
    const b = req.body || {};
    const email = String(b.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Valid email required' });
    const name = String(b.name || '').trim().slice(0, 100);
    const businessName = String(b.businessName || '').trim().slice(0, 150);
    if (!name || !businessName) return res.status(400).json({ error: 'Name and business name required' });
    if (b.website) return res.json({ ok: true });
    await db.serviceQuery(`INSERT INTO leads (name, business_name, email, city, note) VALUES ($1,$2,$3,$4,$5)`, [
      name, businessName, email, String(b.city || '').slice(0, 80), String(b.note || '').slice(0, 1000),
    ]);
    res.status(201).json({ ok: true });
  })
);

module.exports = router;
