// Ingestion: raw reviews from any source -> governed, searchable corpus.
// Order matters: redact PII FIRST, so raw names/phones never reach the
// classifier model, the embedder, the DB, logs or traces.
const crypto = require('crypto');
const { redact, pseudonym } = require('../governance/pii');
const { injectionScore, normalise } = require('../security/sanitize');
const { classify } = require('./classify');
const { embed } = require('../llm/provider');

const MAX_TEXT = 4000;

/**
 * @param {Array<{source:string, external_id?:string, author?:string, rating?:number, text:string, time?:string|number}>} raw
 */
async function prepare(raw, ctx) {
  const valid = raw.filter((r) => r?.text && String(r.text).trim());
  const items = [];
  const CONCURRENCY = 8; // classify in parallel batches (serverless time limits)
  for (let i = 0; i < valid.length; i += CONCURRENCY) {
    items.push(...(await Promise.all(valid.slice(i, i + CONCURRENCY).map((r) => prepareOne(r, ctx)))));
  }
  const { vectors } = items.length ? await embed(items.map((i) => i.text)) : { vectors: [] };
  items.forEach((it, i) => (it.embedding = vectors[i]));
  return items;
}

async function prepareOne(r, ctx) {
    const clean = normalise(String(r.text).slice(0, MAX_TEXT));
    const { text, found } = redact(clean, { knownNames: r.author ? String(r.author).split(/\s+/) : [] });
    const inj = injectionScore(clean);
    const c = await classify(text, r.rating, ctx);
    const t = r.time ? new Date(typeof r.time === 'number' && r.time < 1e12 ? r.time * 1000 : r.time) : new Date();
    return {
      source: r.source,
      external_id: r.external_id || crypto.createHash('sha256').update(`${r.author || ''}|${r.time || ''}|${r.text}`).digest('hex').slice(0, 32),
      author_hash: pseudonym(r.author),
      rating: r.rating ? Math.max(1, Math.min(5, Math.round(r.rating))) : null,
      text,
      review_time: isNaN(t) ? new Date() : t,
      sentiment: c.sentiment,
      topics: c.topics,
      injection_score: inj.score,
      pii_found: found,
      injection_hits: inj.hits,
    };
}

async function upsert(db, user, businessId, items) {
  if (!items.length) return { inserted: 0 };
  return db.withTenant(user, async (client) => {
    let inserted = 0;
    for (const it of items) {
      const res = await client.query(
        `INSERT INTO reviews (business_id, source, external_id, author_hash, rating, text, review_time, sentiment, topics, injection_score, embedding)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::vector)
         ON CONFLICT (business_id, source, external_id) DO NOTHING`,
        [businessId, it.source, it.external_id, it.author_hash, it.rating, it.text, it.review_time, it.sentiment, it.topics, it.injection_score, `[${it.embedding.join(',')}]`]
      );
      inserted += res.rowCount;
    }
    return { inserted, received: items.length };
  });
}

async function ingest(db, user, businessId, raw) {
  const items = await prepare(raw, { db, user, businessId });
  const res = await upsert(db, user, businessId, items);
  const piiRedacted = items.reduce((n, i) => n + Object.values(i.pii_found).reduce((a, b) => a + b, 0), 0);
  const suspicious = items.filter((i) => i.injection_score >= 0.5).length;
  return { ...res, piiRedacted, suspicious };
}

/** Google Places reviews cached on the business row -> raw review list. */
function fromCachedData(cached) {
  const g = cached?.google?.reviews || [];
  return g.map((r) => ({ source: 'google', author: r.author, rating: r.rating, text: r.text, time: r.unixTime || undefined }));
}

/** Minimal CSV parser (quoted fields, commas, newlines in quotes). */
function parseCsv(csv) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (quoted) {
      if (ch === '"' && csv[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && csv[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  const [header, ...body] = rows.filter((r) => r.some((x) => x.trim()));
  if (!header) return [];
  const h = header.map((x) => x.trim().toLowerCase());
  const col = (names) => h.findIndex((x) => names.includes(x));
  const iText = col(['text', 'review', 'comment', 'feedback', 'body']);
  const iRating = col(['rating', 'stars', 'score']);
  const iDate = col(['date', 'time', 'created_at', 'review_date']);
  const iAuthor = col(['author', 'name', 'reviewer']);
  const iId = col(['id', 'review_id', 'external_id']);
  if (iText < 0) throw new Error('CSV needs a text/review/comment column');
  return body.map((r) => ({
    source: 'import',
    text: r[iText],
    rating: iRating >= 0 ? Number(r[iRating]) || undefined : undefined,
    time: iDate >= 0 && r[iDate] ? r[iDate] : undefined,
    author: iAuthor >= 0 ? r[iAuthor] : undefined,
    external_id: iId >= 0 && r[iId] ? r[iId] : undefined,
  }));
}

module.exports = { ingest, prepare, upsert, fromCachedData, parseCsv };
