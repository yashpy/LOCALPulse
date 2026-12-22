# Data Retention Policy

| Data | Where | Retention | Mechanism |
|---|---|---|---|
| Reviews / feedback (redacted) | `reviews` | 24 months from ingestion | `lp_apply_retention()` nightly CronJob |
| Reply drafts, tasks | `reply_drafts`, `tasks` | deleted with the review or business | FK `ON DELETE CASCADE` |
| AI audit log | `llm_calls` | 12 months | `lp_apply_retention()` |
| Semantic cache | `semantic_cache` | 24 h TTL, hard cap 7 days, invalidated on any new review | TTL + corpus_version + retention |
| Chat history | `chat_logs` | life of the business account | deleted with business |
| Leads | `leads` | 12 months or until converted / opt out | manual review monthly |
| Raw reviewer names | **never stored** | n/a | pseudonymised (HMAC) at ingest |

* Deletion requests: deleting a business cascades to all of its data. Fulfil within 30 days.
* Backups follow the database provider's retention (configure ≤ 30 days).
* The audit log is append only for the application role (no UPDATE/DELETE policy).
