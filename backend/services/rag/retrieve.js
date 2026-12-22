// Hybrid retrieval pipeline:
//   query understanding (time window, sentiment intent, topics)
//   -> [optional HyDE] -> dense search (HNSW) + sparse search (BM25)
//   -> Reciprocal Rank Fusion -> reranker -> top K with stable [R#] ids
const { embed } = require('../llm/provider');
const { BM25 } = require('./bm25');
const { rrf } = require('./fusion');
const { rerank } = require('./rerank');
const { timeWindow, intentOf, hyde, needsHyde } = require('./queryUnderstanding');

/**
 * @param {{ question: string, store: any, ctx?: any, mode?: 'hybrid'|'dense'|'sparse',
 *           useRerank?: boolean, useHyde?: boolean, topK?: number, now?: Date }} p
 */
async function retrieve(p) {
  const { question, store, ctx } = p;
  const mode = p.mode || 'hybrid';
  const topK = p.topK || 8;
  // p.understand === false disables query understanding (eval ablation).
  const window = p.understand === false ? null : timeWindow(question, p.now);
  const intent = p.understand === false ? { sentiment: null, soft: null, topics: [] } : intentOf(question);
  const filters = { since: window?.since, until: window?.until };
  // Hard sentiment filter only when the question is clearly about one side.
  const sentimentFilter = intent.sentiment ? { ...filters, sentiment: intent.sentiment } : filters;

  let corpus = await store.corpus(sentimentFilter);
  let usedFilters = sentimentFilter;
  if (corpus.length < 3) {
    // Too strict (few labelled rows): relax sentiment, keep the time window.
    corpus = await store.corpus(filters);
    usedFilters = filters;
  }

  const useHyde = p.useHyde ?? needsHyde(question);
  const hydeText = useHyde ? await hyde(question, intent, ctx) : null;
  const denseQuery = hydeText ? `${question}\n${hydeText}` : question;
  const [qEmb] = (await embed([denseQuery])).vectors;

  const lists = [];
  if (mode !== 'sparse') {
    const dense = await store.vectorSearch(qEmb, 40, usedFilters);
    lists.push({ name: 'dense', items: dense });
  }
  if (mode !== 'dense') {
    const bm = new BM25(corpus).search(hydeText ? `${question} ${hydeText}` : question, 40);
    lists.push({ name: 'bm25', items: bm });
  }
  const fused = rrf(lists, { limit: 40 });
  const byId = new Map(corpus.map((r) => [r.id, r]));
  for (const l of lists) for (const it of l.items) if (!byId.has(it.id) && it.text) byId.set(it.id, it);
  const candidates = fused.map((f) => ({ ...byId.get(f.id), fusion: f })).filter((d) => d.text);

  const ranked =
    p.useRerank === false
      ? candidates.slice(0, topK)
      : await rerank(question, candidates.map((c) => ({ ...c, qEmbedding: qEmb })), { intent: { sentiment: intent.soft, topics: intent.topics }, ctx, topK });

  // Aggregate facts over the WHOLE filtered window, not only top K, so
  // "why are customers angry this month" is answered from counts, with the
  // top K reviews as cited evidence.
  const topicCounts = {};
  for (const r of corpus) for (const t of r.topics || []) topicCounts[t] = (topicCounts[t] || 0) + 1;

  return {
    question,
    window,
    intent,
    hyde: hydeText,
    filters: usedFilters,
    stats: { matching: corpus.length, topicCounts },
    results: ranked.map((r, i) => ({ ...r, ref: `R${i + 1}`, qEmbedding: undefined })),
  };
}

module.exports = { retrieve };
