// Okapi BM25 (k1 = 1.2, b = 0.75) over a tenant's review corpus.
// Per tenant corpora are small (hundreds to low thousands of reviews), so
// an in memory index built per request over RLS scoped rows is fast and
// guarantees no cross tenant leakage. At larger scale swap for ParadeDB
// pg_search (BM25 inside Postgres) without changing the fusion code.
const { tokens } = require('../llm/localEmbed');

const stem = (t) => t.replace(/(ing|ed|ly|es|s)$/, '');

class BM25 {
  constructor(docs, { k1 = 1.2, b = 0.75 } = {}) {
    this.k1 = k1;
    this.b = b;
    this.docs = docs.map((d) => {
      const toks = tokens(d.text).map(stem);
      const tf = new Map();
      toks.forEach((t) => tf.set(t, (tf.get(t) || 0) + 1));
      return { id: d.id, len: toks.length, tf };
    });
    this.N = this.docs.length;
    this.avgdl = this.docs.reduce((s, d) => s + d.len, 0) / (this.N || 1);
    this.df = new Map();
    for (const d of this.docs) for (const t of d.tf.keys()) this.df.set(t, (this.df.get(t) || 0) + 1);
  }

  idf(t) {
    const n = this.df.get(t) || 0;
    return Math.log(1 + (this.N - n + 0.5) / (n + 0.5));
  }

  search(query, k = 20) {
    const q = [...new Set(tokens(query).map(stem))];
    const scored = this.docs.map((d) => {
      let s = 0;
      for (const t of q) {
        const f = d.tf.get(t);
        if (!f) continue;
        s += this.idf(t) * ((f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + (this.b * d.len) / this.avgdl)));
      }
      return { id: d.id, score: s };
    });
    return scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, k);
  }
}

module.exports = { BM25 };
