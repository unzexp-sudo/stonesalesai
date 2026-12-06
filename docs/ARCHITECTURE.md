# Architecture

## 1. Runtime topology

```
Browser (vanilla SPA)
    │ HTTPS / JSON + CSRF session
    ▼
Node 25 HTTP server (src/http/server.js)
    │
    ├── routes/ (JSON API, auth, RBAC, policy checks)
    ├── domain/ (CRM, knowledge, pricing, messaging, outreach)
    ├── agents/ (orchestrator + 12 agents, tool allowlist)
    ├── policy/ (independent outbound decision engine)
    ├── integrations/ (search, safe HTTP, SMTP/IMAP, Meta, registry)
    ├── ingest/ (PDF/Office/text extraction, malware scan)
    └── jobs/ (SQLite queue + transactional outbox + in-process worker)
             │
             ▼
       SQLite (WAL, FTS5, foreign keys)
       var/stone.sqlite + uploads + backups + logs + master.key
```

The server is the composition root (`src/app.js`). It opens and migrates SQLite, seeds configuration, creates the bootstrap admin if needed, loads agent handlers, starts the worker (unless disabled in tests) and serves HTTP.

## 2. Source of truth

`var/stone.sqlite` is the single source of truth. Every agent and route works against the same database. There is no secondary local CRM, in-memory business store or per-agent state. External data is stored with sources and evidence.

Key invariants:

- IDs are stable text IDs (`cmp_`, `con_`, `opp_`, etc.).
- Timestamps are UTC ISO-8601 strings.
- Money is integer minor units plus ISO currency.
- External claims have a classification (`confirmed`, `inferred`, `unknown`), confidence, source reference and observation time.
- National import statistics are stored in `market_trade_stats` and can never be attached to a company as shipment evidence.
- Internal costs/floor prices are redacted from non-commercial API responses and public quotes.

## 3. Data model (major tables)

| Area | Tables |
|---|---|
| Security | `users`, `sessions`, `api_keys`, `audit_log` |
| Configuration | `settings`, `system_state`, `markets`, `pipeline_stages`, `scoring_weights` |
| Integrations | `integrations`, `webhook_events`, `ai_calls` |
| Companies | `companies`, `company_aliases`, `sources`, `evidence`, `research_runs`, `offerings`, `company_offering_fit`; company records also carry Maps place ID, phone, maps URL, rating and review count |
| Contacts | `contacts`, `contact_evidence`, `consent_records`, `suppressions` |
| Trade | `import_records`, `market_trade_stats` |
| Scoring | `lead_scores` |
| CRM | `opportunities`, `opportunity_contacts`, `activities`, `stage_history`, `tasks` |
| Messaging | `conversations`, `messages`, `message_attachments`, `conversation_insights` |
| Outreach | `campaigns`, `campaign_companies`, `outreach`, `templates`, `policy_decisions`, `approvals` |
| Knowledge | `documents`, `document_chunks`, `document_fts` (FTS5), `document_facts`, `document_conflicts` |
| Commercial | `products`, `product_specs`, `price_lists`, `prices`, `quotations`, `quotation_items`, `quote_events` |
| Agents | `agent_definitions`, `agent_runs`, `agent_decisions`, `agent_escalations`, `sales_strategies`, `market_briefs` |
| Automation | `jobs`, `outbox_events` |
| Learning/ops | `learning_outcomes`, `recommendations`, `alerts`, `backup_runs` |

Migrations are ordered SQL files in `src/db/migrations/`, applied transactionally and recorded in `schema_migrations`. `PRAGMA foreign_keys = ON`, WAL and a 5-second busy timeout are set on every connection.

## 4. Agents and orchestration

`src/agents/orchestrator.js` runs every agent with:

- The DB-backed agent definition (enabled flag, hourly run cap, tool-call cap, timeout).
- A per-agent allowlist of tools. `buildTools()` exposes only those tools and increments a call budget.
- Structured input/output JSON, run record, token usage, decisions, escalations and error records.
- Optional AI gateway calls. Without a configured model, all agents use deterministic/evidence-based logic; this is recorded as a fallback call.

The twelve agents are exactly the specified specialist roles:

1. Market Research
2. Company Discovery
3. Company Verification
4. Import Intelligence
5. Decision-Maker Discovery
6. Buyer Qualification
7. Lead Scoring
8. Duplicate Detection
9. Sales Strategy
10. Outreach
11. Conversation Intelligence
12. Follow-up Intelligence

Agents do not call each other. They mutate through domain/tool functions and rely on events/jobs for sequencing. The outreach agent never sends directly; it creates drafts and approvals. Conversation replies are drafts unless policy explicitly allows autonomous sending.

## 5. Jobs, outbox and idempotency

- Domain mutations and their outbox events are written in the same SQLite transaction.
- `outbox_events` is claimed atomically and turned into idempotent `jobs`.
- `jobs` are claimed with a single conditional `UPDATE ... RETURNING`; stale running jobs are recovered after 15 minutes.
- Failed jobs retry with exponential backoff up to `max_attempts`, then become `dead` and raise an alert.
- External sends use max one attempt and an idempotency key; the platform does not automatically retry a send that may have reached the provider.
- Inbound webhooks are stored and deduplicated by provider/external hash.
- Channel messages have idempotency keys and external IDs; duplicate delivery cannot create a second message record.

## 5.1 Target offering fit

`offerings` is the owner-controlled category scope. It is deliberately separate from the product catalogue: it contains category names, search keywords and pitch guidance, never specifications or prices. `company_offering_fit` stores the evaluated fit (`strong`, `possible`, `unknown`, `none`), confidence and evidence per company. Discovery searches each active offering, buyer qualification evaluates fit, the 15-point `catalogue_relevance` scoring criterion rewards multi/strong fit over single/possible fit, and sales strategy/outreach select either a multi-category or single-category pitch. Unknown fit is never treated as negative proof.

## 6. Policy enforcement

The policy engine is a backend component, not an agent. Before any send it independently checks:

1. Emergency/global/channel pause states.
2. Channel policy enabled state and automation level.
3. Country/channel policy approval and compliance review state.
4. Company and contact status.
5. Suppression records (contact, company, email, phone, domain).
6. Consent and opt-in requirements, including expiry.
7. Channel route availability.
8. Integration enabled and genuinely tested/operational.
9. Service-window / approved-template rules.
10. Quiet hours in market timezone.
11. Channel/country/campaign/global daily and hourly caps.
12. Cross-channel contact cooldown and follow-up limits.
13. Content checks (confidential cost/margin leakage, body size, email opt-out notice).
14. Human-approval requirements.
15. Any uncertainty defaults to block.

Every decision is persisted in `policy_decisions` with reasons and a rule version. Agents cannot edit policy, pricing limits or approval rules.

## 7. Knowledge and RAG

Uploads are content-hashed, signature-checked, optionally malware-scanned, stored under `var/documents/` and extracted in-process:

- Text/Markdown/CSV/JSON/HTML: direct.
- DOCX/XLSX/PPTX: Office Open XML parsing (via host `unzip`).
- PDF: Flate stream decompression and text operator extraction; low text confidence flagged for review/OCR.
- Images: metadata only; OCR unavailable and flagged.

Chunks (~1,500 chars) are indexed in FTS5. `searchKnowledge()` returns BM25-ranked snippets and excludes unapproved, superseded, confidential or price-list documents for agent retrieval. Facts extracted from documents are pending human review; conflicts across current documents are recorded and surfaced.

## 8. Communication abstraction

All channels converge on `conversations` + `messages`:

- One conversation per contact/channel/external thread; full chronological history.
- Original message body preserved; optional translated body.
- Inbound and outbound delivery/read statuses.
- Opt-out detection, suppression and cadence cancellation.
- Automatic conversation insights (`conversation_insights`) used for dashboard metrics and learning.
- Email attachments only from approved, current, non-confidential documents.

Adapters are official-API based. LinkedIn is human-assisted only. No scraping or unauthorised automation is implemented.

## 9. Frontend

`public/` is a self-contained SPA with hash routing, no CDN or framework. It uses the JSON API with session cookies and a CSRF header. All dynamic values are HTML-escaped. The SPA covers every operational area specified, including mobile-responsive layouts and a dark/amber stone theme.

## 10. Failure and recovery

- All external calls have timeouts.
- Integration failures set status `error`, record the last error and raise admin alerts.
- Stale jobs are requeued; exhausted jobs are visible with retry controls.
- SQLite online backups use the built-in backup API; `verifyBackup()` runs `PRAGMA integrity_check`.
- `npm run backup`, `node scripts/integrity.js`, and `node scripts/restore.js <backup> --confirm` are documented operations.
