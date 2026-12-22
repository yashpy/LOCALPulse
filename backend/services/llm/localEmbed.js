// Local, deterministic, zero cost embedder (feature hashing of words,
// word bigrams and char trigrams into 384 dims, L2 normalised).
// Used when no embedding API key is configured, in CI evals, and as the
// semantic cache key space when EMBED_PROVIDER=local. Quality is far below
// a neural embedder but it is honest, reproducible and needs no network.

const DIM = 384;

const STOP = new Set(
  'a an the and or but if of to in on at for with by from is was were are be been it its this that these those i we you they he she my our your their me us them as so too very just not no do did does have has had would could should will can'.split(' ')
);

function tokens(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s']/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !STOP.has(t));
}

function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function stem(t) {
  return t.replace(/(ing|ed|ly|es|s)$/,'');
}

function embedOne(text) {
  const v = new Float32Array(DIM);
  const toks = tokens(text).map(stem);
  const add = (feat, w) => {
    const h = fnv1a(feat);
    v[h % DIM] += (h & 0x80000000 ? -1 : 1) * w;
  };
  toks.forEach((t, i) => {
    add(`w:${t}`, 1.0);
    if (i > 0) add(`b:${toks[i - 1]}_${t}`, 0.5);
    const padded = `#${t}#`;
    for (let j = 0; j + 3 <= padded.length; j++) add(`c:${padded.slice(j, j + 3)}`, 0.25);
  });
  let n = 0;
  for (let i = 0; i < DIM; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  return Array.from(v, (x) => x / n);
}

function cosine(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

module.exports = { embedOne, cosine, tokens, DIM };
