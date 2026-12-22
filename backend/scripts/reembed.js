// Re-embed every review with the current EMBED_PROVIDER (run after changing
// providers or fixing an API key, so all vectors share one space).
// Usage: DATABASE_URL=... EMBED_PROVIDER=openai OPENAI_API_KEY=... node scripts/reembed.js
require('dotenv').config();
const db = require('../db');
const { embed } = require('../services/llm/provider');

async function main() {
  const { rows } = await db.serviceQuery('SELECT id, text FROM reviews ORDER BY ingested_at');
  let done = 0;
  for (let i = 0; i < rows.length; i += 100) {
    const batch = rows.slice(i, i + 100);
    const { vectors, model } = await embed(batch.map((r) => r.text));
    await db.withTenant(db.SERVICE_USER, async (c) => {
      for (let j = 0; j < batch.length; j++) {
        await c.query('UPDATE reviews SET embedding = $1::vector WHERE id = $2', [`[${vectors[j].join(',')}]`, batch[j].id]);
      }
    });
    done += batch.length;
    console.log(`re-embedded ${done}/${rows.length} with ${model}`);
  }
  await db.serviceQuery('DELETE FROM semantic_cache WHERE true');
  await db.pool.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
