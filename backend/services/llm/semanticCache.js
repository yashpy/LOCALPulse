// Per tenant semantic cache for RAG answers.
// Key = embedding of the normalised question; a hit needs cosine >= 0.95,
// same business, same purpose AND same corpus_version (any new review
// changes the version, so cached answers never go stale silently).
// Tenant isolation: rows are RLS protected and every lookup filters on
// business_id, so one tenant can never be served another tenant's answer.

const THRESHOLD = Number(process.env.SEMANTIC_CACHE_THRESHOLD || 0.95);
const TTL_HOURS = Number(process.env.SEMANTIC_CACHE_TTL_HOURS || 24);

const toVec = (v) => `[${v.join(',')}]`;

async function lookup(db, user, { businessId, purpose, embedding, corpusVersion }) {
  if (process.env.SEMANTIC_CACHE === 'off') return null;
  const { rows } = await db.tenantQuery(
    user,
    `SELECT response, 1 - (embedding <=> $1::vector) AS sim
       FROM semantic_cache
      WHERE business_id = $2 AND purpose = $3 AND corpus_version = $4 AND expires_at > now()
      ORDER BY embedding <=> $1::vector
      LIMIT 1`,
    [toVec(embedding), businessId, purpose, corpusVersion]
  );
  if (rows[0] && Number(rows[0].sim) >= THRESHOLD) return { ...rows[0].response, cache: { hit: true, similarity: Number(rows[0].sim) } };
  return null;
}

async function store(db, user, { businessId, purpose, queryText, embedding, corpusVersion, response }) {
  if (process.env.SEMANTIC_CACHE === 'off') return;
  await db.tenantQuery(
    user,
    `INSERT INTO semantic_cache (business_id, purpose, query_text, embedding, corpus_version, response, expires_at)
     VALUES ($1,$2,$3,$4::vector,$5,$6, now() + make_interval(hours => $7))`,
    [businessId, purpose, queryText.slice(0, 500), toVec(embedding), corpusVersion, JSON.stringify(response), TTL_HOURS]
  );
}

module.exports = { lookup, store, THRESHOLD };
