// Retrieval stores. Same interface, two backends:
//   PgStore     : production. pgvector HNSW for dense search, RLS scoped
//                 rows for BM25, all inside the tenant's session.
//   MemoryStore : evals/tests. Brute force cosine (exact kNN), which also
//                 gives the ground truth to measure HNSW recall against.
const { cosine } = require('../llm/localEmbed');

const toVec = (v) => `[${v.join(',')}]`;

function inWindow(r, f) {
  const t = new Date(r.review_time).getTime();
  if (f.since && t < new Date(f.since).getTime()) return false;
  if (f.until && t >= new Date(f.until).getTime()) return false;
  if (f.sentiment && r.sentiment !== f.sentiment) return false;
  return true;
}

class MemoryStore {
  constructor(reviews) {
    this.reviews = reviews;
  }
  async corpus(f = {}) {
    return this.reviews.filter((r) => inWindow(r, f));
  }
  async vectorSearch(embedding, k, f = {}) {
    return (await this.corpus(f))
      .map((r) => ({ ...r, score: cosine(embedding, r.embedding) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
  }
  async version() {
    return `${this.reviews.length}`;
  }
}

class PgStore {
  constructor(db, user, businessId) {
    this.db = db;
    this.user = user;
    this.businessId = businessId;
  }
  filterSql(f, params) {
    const where = ['business_id = $1'];
    if (f.since) {
      params.push(f.since);
      where.push(`review_time >= $${params.length}`);
    }
    if (f.until) {
      params.push(f.until);
      where.push(`review_time < $${params.length}`);
    }
    if (f.sentiment) {
      params.push(f.sentiment);
      where.push(`sentiment = $${params.length}`);
    }
    return where.join(' AND ');
  }
  async corpus(f = {}) {
    const params = [this.businessId];
    const where = this.filterSql(f, params);
    const { rows } = await this.db.tenantQuery(
      this.user,
      `SELECT id, source, rating, text, review_time, sentiment, topics, injection_score, embedding::text AS emb
         FROM reviews WHERE ${where} ORDER BY review_time DESC LIMIT 5000`,
      params
    );
    return rows.map(parse);
  }
  async vectorSearch(embedding, k, f = {}) {
    const params = [this.businessId];
    const where = this.filterSql(f, params);
    params.push(toVec(embedding));
    const vi = params.length;
    params.push(k);
    // hnsw.ef_search trades recall for latency; must be >= k.
    const efSearch = Math.max(Number(process.env.HNSW_EF_SEARCH || 64), k);
    return this.db.withTenant(this.user, async (client) => {
      await client.query(`SET LOCAL hnsw.ef_search = ${efSearch}`);
      // iterative scans (pgvector >= 0.8) keep recall when filters are selective
      await client.query('SAVEPOINT lp_iter');
      try {
        await client.query(`SET LOCAL hnsw.iterative_scan = relaxed_order`);
        await client.query('RELEASE SAVEPOINT lp_iter');
      } catch (_) {
        await client.query('ROLLBACK TO SAVEPOINT lp_iter'); // pgvector < 0.8
      }
      const { rows } = await client.query(
        `SELECT id, source, rating, text, review_time, sentiment, topics, injection_score, embedding::text AS emb,
                1 - (embedding <=> $${vi}::vector) AS score
           FROM reviews WHERE ${where} AND embedding IS NOT NULL
          ORDER BY embedding <=> $${vi}::vector LIMIT $${params.length}`,
        params
      );
      return rows.map(parse);
    });
  }
  async version() {
    const { rows } = await this.db.tenantQuery(
      this.user,
      `SELECT count(*)::text || ':' || coalesce(max(ingested_at)::text, '') AS v FROM reviews WHERE business_id = $1`,
      [this.businessId]
    );
    return rows[0].v;
  }
}

function parse(r) {
  const { emb, ...rest } = r;
  return { ...rest, embedding: emb ? JSON.parse(emb) : null, score: r.score !== undefined ? Number(r.score) : undefined };
}

module.exports = { MemoryStore, PgStore };
