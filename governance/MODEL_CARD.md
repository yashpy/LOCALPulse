# Model Card: LOCALPulse Review Intelligence

**System type:** retrieval augmented generation (RAG) + tool using agent over customer reviews for small businesses.
**Owner:** LOCALPulse (founding engineer: Yadnesh Deshpande). **Version:** 2026.12 (branch `feat/ai-platform-rag-agents-security`).

## Intended use
* Owners and managers of small local businesses (cafes, restaurants, salons) asking questions about their own reviews and feedback.
* Drafting public review replies that a human edits and approves.
* Flagging recurring problems and suggesting operational fixes.

## Out of scope / not intended
* Decisions about individual customers or employees (hiring, firing, discipline, banning a customer).
* Legal, medical, health inspection or financial conclusions.
* Automatic posting of replies or automatic outreach to reviewers. The system has no tool to do either.

## Components
| Component | Default | Alternatives |
|---|---|---|
| Classifier (sentiment, topics) | small routed LLM (gpt-oss-20b (Groq) / claude-haiku-5-5 / gpt-4o-mini) | LoRA fine tuned DistilRoBERTa (`finetune/`), offline lexicon |
| Embeddings | text-embedding-3-small @ 384 dims | local feature hashing (offline) |
| Vector index | pgvector HNSW (m=16, ef_construction=64, ef_search=64) | exact scan |
| Sparse retrieval | Okapi BM25 per tenant | ParadeDB pg_search at scale |
| Reranker | local feature reranker | Cohere Rerank, Jina, LLM rerank |
| Generator | gpt-oss-120b (Groq) / claude-sonnet-5-5 / gpt-4o, JSON claims with citations | extractive answer (offline) |

## Data
* Inputs: public Google reviews for the business, Yelp ratings, private feedback via the business's own link, owner uploaded CSVs.
* All text is PII redacted (names, phones, emails, addresses, cards) **before** storage, embedding or any model call.
* No customer data is used to train models. The LoRA classifier is trained only on the synthetic set in `evals/data` plus public datasets.

## Evaluation
See `evals/RESULTS.md` (regenerated in CI on every PR). Highlights, offline mode, synthetic labelled set:
sentiment accuracy, retrieval nDCG@8 ablation (BM25 vs dense vs hybrid vs full), held out queries, citation precision,
fabricated claim drop rate, reply rubric pass rate, prompt injection attack success (naive vs hardened, dev and held out),
benign false positive rate, PII leak rate, modelled cost per tenant.

## Known limitations
* Eval data is synthetic; real review distributions will differ. Replace with hand labelled real reviews as pilots run.
* The regex injection detector generalises poorly (27% catch rate on held out attacks). Safety relies on structural controls, not detection.
* A single malicious review can still make an accusation ("health department shut them down") that appears in a summary, shown with its citation. Tracked as R7 in the risk register.
* Offline lexicon classifier misreads sarcasm and some phrases ("freezing cold inside" read as food). Use the LLM or fine tuned classifier in production.
* Google Places returns at most 5 reviews per request; coverage grows through the feedback link and CSV import.

## Human oversight
Every reply is a draft until a person approves it; posting is a separate human action. Agents run with an allowlist of 5 tools, a tool call budget and server bound tenant identity. All model calls are logged (`llm_calls`).
