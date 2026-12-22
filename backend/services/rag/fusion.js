// Reciprocal Rank Fusion: score(d) = sum over lists of 1 / (k + rank).
// Rank based, so BM25 scores and cosine similarities (different scales)
// combine without any normalisation tuning. k = 60 from Cormack et al. 2009.
function rrf(lists, { k = 60, limit = 50 } = {}) {
  const acc = new Map();
  for (const { name, items } of lists) {
    items.forEach((it, i) => {
      const cur = acc.get(it.id) || { id: it.id, score: 0, ranks: {} };
      cur.score += 1 / (k + i + 1);
      cur.ranks[name] = i + 1;
      acc.set(it.id, cur);
    });
  }
  return [...acc.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

module.exports = { rrf };
