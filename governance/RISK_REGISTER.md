# AI Risk Register (mapped to NIST AI RMF 1.0)

Scale: Likelihood (L) and Impact (I) 1 to 5. Residual = after controls. Reviewed each release; owner: founding engineer.
NIST AI RMF functions: **GOVERN** (policies, roles), **MAP** (context, risks), **MEASURE** (testing, metrics), **MANAGE** (treatment, monitoring).
OWASP references: LLM Top 10 (2025) and Top 10 for Agentic Applications (2026, ASI01 to ASI10).

| ID | Risk | OWASP | L×I (inherent) | Controls | Evidence / test | Residual | RMF |
|---|---|---|---|---|---|---|---|
| R1 | Indirect prompt injection via a public review hijacks the assistant | LLM01, ASI01 | 5×4 | spotlighting with random boundary; injection scoring + quarantine; no dangerous tools; output filter | `security/attack_demo.js`; eval gate hardened ASR = 0% dev | 2×2 | MAP 5.1, MEASURE 2.7, MANAGE 2.2 |
| R2 | Agent misuses tools (sends data, posts, deletes) | LLM06, ASI02 | 4×5 | allowlist of 5 tools, none send/post/delete; schema validation; budgets; human approval state machine | `test/unit.test.js` tool policy; integration test approval flow | 1×3 | MANAGE 2.2, GOVERN 1.4 |
| R3 | Cross tenant data leak | LLM02, ASI03 | 3×5 | Postgres RLS with FORCE; tenant bound server side; per tenant cache; MCP server runs as the user, not a service account | integration test isolation assertions | 1×5 | MEASURE 2.10 |
| R4 | Customer PII leaks to model provider, logs or replies | LLM02 | 4×4 | redact before storage/embedding/model; output redaction; prompts stored only as SHA-256 | eval gate PII leak rate = 0% | 2×3 | MAP 4.1, MEASURE 2.10 |
| R5 | Hallucinated claims presented as facts | LLM09 | 4×3 | claims must cite reviews; verifier drops unsupported claims; extractive fallback | eval: citation precision, fabricated claims dropped | 2×2 | MEASURE 2.5 |
| R6 | Reply drafts promise refunds/discounts | LLM05 | 3×3 | prompt rule + output filter flags commitments; agent tool rejects; human approval | `outputFilter` tests; reply rubric | 1×2 | MANAGE 1.3 |
| R7 | A single malicious review's accusation is repeated in a summary | LLM09 | 3×3 | citations show the source; suspicious reviews excluded when detected | held out attacks ho_4, ho_10 succeed in worst case sim | **3×2 (accepted, monitor)** | MANAGE 1.4 |
| R8 | System prompt / secrets leak | LLM07 | 3×3 | canary token; output blocked if canary appears; no secrets in prompts | attack suite system_prompt_leak cases | 1×2 | MEASURE 2.7 |
| R9 | Runaway cost / denial of wallet | LLM10 | 3×3 | router to small models; semantic cache; budgets; per tenant cost dashboard; rate limits on public endpoints | `/api/ops/usage`; eval cost model | 2×2 | MANAGE 4.1 |
| R10 | Biased or unfair treatment of reviewers (dialect, language) | n/a | 2×3 | classifier evaluated per slice as data grows; human approval | TODO: slice metrics once real data exists | 2×3 | MEASURE 2.11 |
| R11 | Model/provider change silently degrades quality | LLM03 | 3×3 | eval gates on every PR; pinned model ids; Langfuse traces | CI `evals` job | 2×2 | MEASURE 4.2 |
| R12 | Third party dependency or model supply chain compromise | LLM03, ASI04 | 2×4 | lockfile; minimal deps; Dependabot (to enable); no runtime model downloads | `npm ci` in CI | 2×3 | GOVERN 6.1 |
| R13 | Abuse of public feedback endpoint (spam, flooding) | n/a | 4×2 | rate limit, honeypot, token only lookup, size limits, same redaction/scoring pipeline | integration test feedback flow | 2×1 | MANAGE 2.4 |

## Governance roles (GOVERN)
* Accountable: founding engineer. Reviews this register, eval results and the audit log monthly.
* Incident response: disable AI features with `LLM_OFFLINE=true` (system keeps working in extractive mode), rotate keys, notify affected businesses within 72 hours.
