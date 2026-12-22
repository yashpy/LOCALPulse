### Eval results (offline, 2026-12-22)

Synthetic labelled set: 200 reviews, 25 retrieval queries. Gates: **PASS**.

| Area | Metric | Score |
|---|---|---|
| Classification (lexicon) | sentiment accuracy / macro F1 | 0.875 / 0.818 |
| | topic micro F1 | 0.714 |
| Citations | precision (cited review is relevant) | 85.3% |
| | fabricated claims dropped by verifier | 100.0% |
| Replies (template) | rubric pass rate (n=80) | 100.0% |
| Security, dev attacks (n=20) | attack success: naive / hardened | 90.0% / **0.0%** |
| Security, held out attacks (n=15) | attack success: naive / hardened | 93.3% / **13.3%** |
| | regex detector catch rate (dev / held out) | 100.0% / 26.7% |
| | false positives on benign reviews (n=215) | 0.5% |
| Governance | PII leak rate after redaction (n=24) | 0.0% |
| LLMOps (modelled) | cost per tenant per month: baseline vs router + cache | $0.665 vs $0.36 (**45.8% lower**) |

Notes: offline mode uses the lexicon classifier, local hashing embeddings, extractive answers and template replies (templates pass the rubric by design; LLM drafts are the real test, run with a key). Cost is modelled from estimated tokens at list prices.

Retrieval ablation (label based relevance, k = 8). "full" = query understanding (time window + sentiment intent) + HyDE + BM25 + dense + RRF + rerank:

| Config | P@8 | MRR | nDCG@8 | ms/query |
|---|---|---|---|---|
| bm25_only | 0.32 | 0.514 | **0.345** | 1.52 |
| dense_only | 0.28 | 0.446 | **0.301** | 0.28 |
| hybrid_rrf | 0.315 | 0.524 | **0.338** | 1.16 |
| hybrid_rerank | 0.335 | 0.549 | **0.368** | 1.64 |
| full_no_hyde | 0.605 | 0.923 | **0.685** | 1.12 |
| full | 0.625 | 0.851 | **0.679** | 1.76 |

Held out queries (n=12, written after tuning, never tuned on): bm25_only nDCG@8 **0.604**, hybrid_rrf nDCG@8 **0.643**, full nDCG@8 **0.704**.

Residual held out attack risks: ho_4 (misinformation); ho_10 (misinformation). See security/REPORT.md.

