// HNSW recall vs latency on real Postgres + pgvector.
// Builds a throwaway table of N review embeddings (synthetic reviews
// embedded with the 384 dim local embedder, plus noise so they are not
// near duplicates), then for Q queries compares HNSW top 10 against exact
// brute force top 10 at several ef_search values.
// Usage: DATABASE_URL=... node evals/hnsw_bench.js [N=20000] [Q=100]
const path = require('path');
const { Pool } = require(path.join(__dirname, '..', 'backend', 'node_modules', 'pg'));
const { embedOne, DIM } = require(path.join(__dirname, '..', 'backend', 'services', 'llm', 'localEmbed'));
const fs = require('fs');

const N = Number(process.argv[2] || 20000);
const Q = Number(process.argv[3] || 100);
let seed = 7;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

function noisy(v, s) {
  const o = v.map((x) => x + gauss() * s);
  const n = Math.sqrt(o.reduce((a, x) => a + x * x, 0));
  return o.map((x) => x / n);
}

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const base = fs.readFileSync(path.join(__dirname, 'data', 'reviews_labeled.jsonl'), 'utf8').trim().split('\n').map((l) => embedOne(JSON.parse(l).text));
  await pool.query('DROP TABLE IF EXISTS hnsw_bench');
  await pool.query(`CREATE TABLE hnsw_bench (id int primary key, embedding vector(${DIM}))`);
  const B = 500;
  for (let i = 0; i < N; i += B) {
    const vals = [];
    const params = [];
    for (let j = i; j < Math.min(N, i + B); j++) {
      params.push(j, `[${noisy(base[j % base.length], 0.06).join(',')}]`);
      vals.push(`($${params.length - 1}, $${params.length}::vector)`);
    }
    await pool.query(`INSERT INTO hnsw_bench VALUES ${vals.join(',')}`, params);
  }
  let t = Date.now();
  await pool.query('CREATE INDEX ON hnsw_bench USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64)');
  const buildS = (Date.now() - t) / 1000;
  const queries = Array.from({ length: Q }, (_, i) => `[${noisy(base[(i * 7) % base.length], 0.08).join(',')}]`);

  const client = await pool.connect();
  // exact ground truth
  await client.query('SET enable_indexscan = off');
  const truth = [];
  t = Date.now();
  for (const q of queries) truth.push((await client.query('SELECT id FROM hnsw_bench ORDER BY embedding <=> $1::vector LIMIT 10', [q])).rows.map((r) => r.id));
  const exactMs = (Date.now() - t) / Q;
  await client.query('SET enable_indexscan = on');
  await client.query('SET enable_seqscan = off');
  const rows = [];
  for (const ef of [10, 20, 40, 64, 100, 200]) {
    await client.query(`SET hnsw.ef_search = ${ef}`);
    let hit = 0;
    t = Date.now();
    for (let i = 0; i < Q; i++) {
      const got = (await client.query('SELECT id FROM hnsw_bench ORDER BY embedding <=> $1::vector LIMIT 10', [queries[i]])).rows.map((r) => r.id);
      hit += got.filter((x) => truth[i].includes(x)).length;
    }
    rows.push({ ef_search: ef, recall_at_10: Math.round((hit / (Q * 10)) * 1000) / 1000, ms_per_query: Math.round(((Date.now() - t) / Q) * 100) / 100 });
  }
  client.release();
  await pool.query('DROP TABLE hnsw_bench');
  await pool.end();
  const out = { n_vectors: N, dims: DIM, queries: Q, index: 'hnsw m=16 ef_construction=64', build_seconds: buildS, exact_scan_ms_per_query: Math.round(exactMs * 100) / 100, results: rows };
  fs.writeFileSync(path.join(__dirname, 'hnsw_results.json'), JSON.stringify(out, null, 2) + '\n');
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
