# LOCALPulse

**Review intelligence for local businesses.** Owners ask *"why are customers angry this month?"* and get a grounded answer that cites the actual reviews, an agent drafts replies they approve, and recurring problems become tasks. Built multi tenant, privacy first and hardened against prompt injection.

**Live:** https://local-pulse-2026.vercel.app/ · Landing page, early access form, owner dashboard, customer feedback links.

## What's inside (AI platform, Dec 2026)

| Area | What it does | Where |
|---|---|---|
| **Hybrid RAG chatbot** | Query understanding (time window, sentiment intent, topics) → optional **HyDE** → **BM25** + **pgvector HNSW** dense search → **Reciprocal Rank Fusion** → **reranker** (local / Cohere / Jina / LLM) → answer as JSON claims with **verified citations** (unsupported claims dropped) | `backend/services/rag/` |
| **Agent layer** | Triage agent drafts replies, flags recurring issues, creates tasks. 5 allowlisted tools, schema checked, tenant bound server side, budgets, deterministic security preflight. **Human approval** state machine: pending → approved → posted | `backend/services/agent/`, `routes/ai.js` |
| **MCP server** | Exposes ask/search/tasks/propose_reply to MCP clients, running with the owner's own RLS identity. No approve/post tool | `backend/mcp/server.js` |
| **Eval harness** | 200 labelled reviews, 25 + 12 held out retrieval queries, citation, reply rubric, security, PII and cost evals. Gated in CI on every PR | `evals/` |
| **AI security** | Indirect prompt injection case study (naive vs hardened), input sanitising + scoring, spotlighting, privilege separation, tool allowlists, output filtering, canary. garak + PyRIT configs | `security/` |
| **Governance** | PII redaction before storage/embedding/model, per tenant isolation (RLS with FORCE), append only audit log of every LLM call, model card, NIST AI RMF risk register, retention policy + job | `governance/`, `services/governance/` |
| **LLMOps** | Model router (small vs strong), per tenant semantic cache, cost per tenant dashboard, Langfuse tracing | `backend/services/llm/`, `routes/ops.js` |
| **Fine tuning** | LoRA DistilRoBERTa sentiment classifier, compare vs GPT-4o on accuracy, latency, cost; served for the app | `finetune/` |
| **Ship** | Dockerfile, GKE manifests (HPA, managed cert, Workload Identity, retention CronJob), CI, deploy and red team workflows | `deploy/`, `.github/workflows/` |
| **Founder funnel** | Landing page with early access form → admin leads view; Sign in with Google; QR feedback links that feed RAG | `frontend/` |

```mermaid
flowchart LR
  G[Google / Yelp] --> I[Ingest]
  F[QR feedback form] --> I
  C[CSV import] --> I
  I -->|PII redact, injection score, classify, embed| DB[(Postgres + pgvector\nRLS per tenant)]
  Q[Owner question] --> QU[Query understanding + HyDE]
  QU --> BM[BM25] & HN[HNSW dense]
  BM & HN --> RRF[RRF fusion] --> RR[Reranker] --> GEN[Answer with citations]
  GEN --> V[Citation verifier] --> OF[Output filter] --> A[Answer]
  DB --> BM & HN
  AG[Review agent] -->|allowlisted tools| DB
  AG --> D[Reply drafts: pending] -->|human approves| P[Posted]
  GW[LLM gateway: router, cache, audit, Langfuse] -.- GEN & AG & I
```

### Key results
<!-- EVALS:START -->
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

<!-- EVALS:END -->

HNSW on pgvector 0.6 (20k × 384 dim vectors, m=16, ef_construction=64, 100 queries vs exact scan):

| ef_search | recall@10 | ms/query |
|---|---|---|
| 10 | 0.922 | 0.56 |
| 40 | 0.997 | 0.85 |
| 64 (default) | 0.999 | 0.82 |
| 100 | 1.000 | 1.13 |
| exact scan | 1.000 | 14.84 |

Default `ef_search=64` keeps 99.9% recall at roughly 17x less latency than an exact scan. Re-run: `node evals/hnsw_bench.js`.

### Bugs fixed along the way
* **RLS was silently bypassed** when the app connects as the table owner (the default on most hosted Postgres). Migration 002 adds `FORCE ROW LEVEL SECURITY`.
* The original policies cast `current_setting(...)::uuid` directly; on a pooled connection this raised an error instead of returning no rows. Recreated with `NULLIF`.

### Authentication / OAuth
* **Sign in with Google** (OAuth 2.0 / OpenID Connect) via Google Identity Services. The ID token is verified server side (signature, audience, issuer, expiry, `email_verified`) and mapped to an existing account; Google sign in never creates accounts on its own. Set `GOOGLE_CLIENT_ID`.
* Email + password login still works (bcrypt, rate limited).
* Not yet: OAuth to the **Google Business Profile API** to post approved replies directly. That needs Google to approve API access for the project; until then owners click "Approve & copy" and paste.

### Run the new parts
```bash
cd backend && npm install
npm run migrate                 # schema.sql + migrations (needs pgvector)
npm test                        # unit + integration (integration needs DATABASE_URL)
npm run demo-seed               # demo owner + 81 reviews (DEMO_OWNER_PASSWORD=...)
cd .. && node evals/run.js --update-readme
node security/attack_demo.js --heldout
```
Everything runs **without any API key** (local embeddings, extractive answers, template replies, offline agent planner). Add `OPENAI_API_KEY` or `GROQ_API_KEY` to switch on the LLM paths.

---

# Original setup guide

## LOCALPulse (simple build)

Multi-tenant dashboard for Tempe, AZ business owners. An **admin** sees every
business; each **owner** sees only their own — enforced at the database
level with real Postgres Row-Level Security, not just app-side filtering.

Stack: **Node.js/Express** REST API, **PostgreSQL + RLS**, **JWT** auth,
**GPT-4o** for review analytics, live **Yelp** + **Google Places** data,
plain **React (via CDN, no build step)** frontend.

This is a deliberately simple first pass — one owner per business, one
business per owner, no Supabase/Twilio/email/n8n layer yet. Those can be
added later (see "Growing this up" below) without changing the schema.

## 1. Create a Postgres database

Any Postgres 13+ works — local, Docker, Supabase, Neon, Render, etc.

```bash
createdb localpulse
psql localpulse -f backend/db/schema.sql
```

## 2. Configure

```bash
cd backend
cp .env.example .env
```

Fill in:
- `DATABASE_URL` — your Postgres connection string
- `JWT_SECRET` — any long random string
- `ADMIN_EMAIL` / `ADMIN_PASSWORD` — your admin login
- AI advisor — set `AI_PROVIDER` to `openai` or `groq`:
  - `openai`: fill in `OPENAI_API_KEY` (paid, usage-based). `AI_MODEL` defaults to `gpt-4o`.
  - `groq`: fill in `GROQ_API_KEY` (free, no card, from console.groq.com/keys). Models default to `openai/gpt-oss-20b` (small) and `openai/gpt-oss-120b` (strong); Groq retired the Llama 3.x models on Aug 16, 2026. Override with `GROQ_MODEL_SMALL` / `GROQ_MODEL_STRONG`.
- `YELP_API_KEY` — from yelp.com/developers (Fusion API)
- `GOOGLE_PLACES_API_KEY` — from console.cloud.google.com (enable Places API)

Yelp/Google/OpenAI keys are optional to get the app running — endpoints that
need them will just return a clear `{"error": "...API_KEY not configured"}`
instead of crashing.

## 3. Install & run

```bash
npm install
npm run seed    # creates your admin account
npm start        # http://localhost:3000
```

The Express server also serves `frontend/`, so there's nothing separate to run.

## 4. Use it

1. Go to `http://localhost:3000/login.html`, sign in as admin (the home page `/` is now the public landing page).
2. Click **+ New owner account** — give it an email, temp password, and
   business name/address. That creates the owner's login **and** their
   business row in one step (no invite-email flow in this simple version —
   just hand them the email/password directly, or wire up email later).
3. On a business card, click **Refresh live data** to pull Yelp + Google
   ratings/reviews (first call auto-matches by name+address in Tempe and
   caches the IDs; you can also pin `yelp_id` / `google_place_id` manually
   via **Edit** if the auto-match picks the wrong location).
4. Click **AI advisor** to ask GPT-4o questions about the business's live
   ratings/reviews, or request a general summary.
5. Sign in as an owner (the email/password you created in step 2) to see
   the owner's view — only their own business, same actions minus delete
   and account creation.

## How multi-tenancy actually works

Every `businesses` row has an `owner_id`. On every request, the backend
(`db.js` → `tenantQuery`) sets two Postgres session variables —
`app.current_user_id` and `app.current_role` — inside the same transaction
as the query. Row-Level Security policies in `schema.sql` use those to
filter rows automatically:

- `role = 'admin'` → sees all rows.
- otherwise → sees only rows where `owner_id = current_user_id`.

This means even a bug in the route code (e.g. forgetting a `WHERE owner_id
= ...` clause) can't leak another tenant's data — the database itself won't
return rows the session isn't allowed to see.

## CRUD map

| Action | Route |
|---|---|
| List businesses (tenant-scoped) | `GET /api/businesses` |
| Get one | `GET /api/businesses/:id` |
| Create (admin) | `POST /api/businesses` |
| Update (name/address/yelp id/google id) | `PUT /api/businesses/:id` |
| Delete (admin) | `DELETE /api/businesses/:id` |
| Pull live Yelp+Google data | `POST /api/businesses/:id/refresh` |
| Ask the AI advisor (now RAG + citations) | `POST /api/businesses/:id/advisor` |
| Chat history | `GET /api/businesses/:id/chat` |
| Login | `POST /api/auth/login` |
| Create owner account (admin) | `POST /api/auth/owners` |
| Sign in with Google | `POST /api/auth/google` |
| Ask (RAG + citations) | `POST /api/businesses/:id/ask` |
| Reviews list / sync Google / import CSV | `GET /reviews`, `POST /reviews/sync`, `POST /reviews/import` |
| Run review agent | `POST /api/businesses/:id/agent/run` |
| Reply drafts + approval | `GET /drafts`, `POST /drafts/:draftId/approve\|reject\|posted` |
| Tasks and flags | `GET/POST /tasks`, `PATCH /tasks/:taskId` |
| Feedback link | `GET /api/businesses/:id/feedback-link` |
| Public feedback form | `GET/POST /api/public/feedback/:token` |
| Early access lead | `POST /api/public/leads` |
| AI usage, audit, leads | `GET /api/ops/usage`, `/api/ops/audit`, `/api/ops/leads` (admin) |

## Growing this up

The original README you had describes a richer version of this same idea:
Supabase-hosted Postgres + Auth (so you get invite emails for free), a
public `/request-access.html` flow with admin approval instead of admin
always creating accounts directly, Twilio SMS + SMTP notifications on new
requests, and n8n webhooks. None of that changes the core schema or RLS
model here — it mostly adds a `signup_requests` table and swaps this app's
own JWT auth for Supabase Auth. Happy to layer those in once this simple
version is working end-to-end for you.

## Deploying

`vercel.json` at the repo root routes `/api/*` to the Express app as a
serverless function and serves `frontend/` as static files — same pattern
as before. Push to GitHub, import the repo in Vercel, add the env vars from
`.env.example`, deploy, then run `npm run seed` once against your
production `DATABASE_URL` to create the admin account.

LIVE link: **https://local-pulse-2026.vercel.app/**

**Note: IAM only restricts admin access, please reach out for admin access **
