# Implementation inventory

## 1. Inspection performed

The workspace `/Users/harshjani/Downloads/Stone Sales AI` was **empty** at inspection time. There was no existing repository, framework, database, configuration, service account, credential file, catalogue, price list or integration supplied.

Host capabilities verified:

| Capability | Finding | Reuse decision |
|---|---|---|
| Node.js | v25.5.0 | Primary runtime |
| `node:sqlite` | Available (experimental warning), SQLite 3.51.2, FTS5 available | Primary database and full-text search |
| `node:http`, `node:test`, `fetch`, `WebSocket`, `crypto` | Available | HTTP server, tests, integrations, cryptography |
| npm | Present, but no project dependencies | Not used; zero third-party runtime packages |
| pnpm/yarn | Absent | Not used |
| `unzip` | `/usr/bin/unzip` | DOCX/XLSX/PPTX extraction |
| `pdftotext`, `qpdf`, OCR (tesseract) | Absent | In-process PDF text extraction; OCR marked unavailable |
| Python | 3.9.6, no relevant document libraries | Not used by the application |
| ClamAV | Not installed | Malware scan adapter marks "unavailable"; file signature checks still run |
| Search/API/model/email/messaging credentials | None supplied | Integrations remain awaiting credentials |
| Product catalogue/price list/company documents | None supplied | Knowledge base is empty until owner uploads |
| Trade/import datasets | None supplied | Only owner-uploaded licensed CSV data or a configured provider can supply company-level records |

## 2. Stack decision

Because there was no owner-supplied application stack, and because the specification forbids introducing a new dependency "simply because it is convenient", the implementation uses **only the environment's existing runtime**:

- Node.js 25 (`node:http`, `node:sqlite`, `node:crypto`, `node:test`, global `fetch`).
- Vanilla HTML/CSS/ES modules in `public/`.
- No `package.json` dependencies. No package installation step.
- SQLite single-file database under `var/`.
- In-process worker and durable job/outbox tables instead of an external queue.
- Native document extraction plus host `unzip` for Office Open XML.

This avoids new frameworks, databases, hosting providers, AI agents frameworks, automation platforms or development environments. If the owner later supplies a different existing stack, adapters and the composition root (`src/app.js`) are the intended seams; the domain and policy modules are deliberately transport-agnostic.

## 3. Reused / configured / developed / external

### Reused existing environment capabilities
- Node runtime, SQLite, filesystem, OS networking, `unzip`.
- Browser rendering of the operator console (no external CDN).

### Configured by owner (no code change)
- Target offering scope (seeded with floor tiles and aluminium building systems; editable in Settings → Portfolio). This is not a product catalogue and contains no invented specifications or prices.
- Nine initial markets; additional markets can be added in Settings → Policies.
- Scoring weights and pipeline stages.
- Country/channel policies, caps, quiet hours, approvals.
- Organisation details, research targets, retention, cooldown.
- Integrations and encrypted credentials.
- AI provider/model (optional).

### Developed in this build
- Full database schema and migrations (companies, contacts, evidence, imports, scoring, CRM, conversations, messages, outreach, approvals, documents, products, pricing, quotes, agents, jobs, outbox, audit, alerts).
- Central orchestrator with 12 agents and tool allowlist.
- Evidence-first scoring and qualification.
- Independent policy engine and emergency controls.
- Document ingestion, native PDF/Office extraction, FTS5 retrieval, facts/conflicts.
- Pricing and quote workflow with internal-cost redaction and approval.
- SMTP/IMAP, WhatsApp/Instagram and human-assisted LinkedIn workflows.
- Signed webhooks, deduplication, delivery statuses, opt-out and suppression.
- Operator console and public quote/unsubscribe pages.
- Tests, backup/integrity/restore scripts and operational documentation.

### External dependencies requiring owner action (Milestone B)
| Dependency | Needed for | Current state |
|---|---|---|
| Permitted search API (Serper/Brave/Google CSE/SerpAPI/Bing) | Automated discovery, Google Maps keyword discovery and market research | Awaiting credentials |
| AI model endpoint/key | AI-assisted classification, drafting, translation | Awaiting credentials; deterministic fallback active |
| SMTP account/domain | Email sending | Awaiting credentials and SPF/DKIM/DMARC setup |
| IMAP account **or** signed email webhook | Inbound email | Awaiting credentials/webhook secret |
| Meta WhatsApp Business Cloud API approval | WhatsApp | Awaiting business verification, phone ID, token, templates, app secret |
| Meta Instagram Messaging permissions | Instagram | Awaiting professional account, app review, token, app secret |
| LinkedIn | Human-assisted workflow only | No automated messaging; manual workflow available |
| Licensed trade data provider or export | Company-level import intelligence | Awaiting subscription/upload |
| ClamAV | Host malware scanning | Not installed; optional |
| OCR | Scanned PDFs/images | Not installed; flagged for human review |
| Legal/compliance review | Country/channel activation | All seeded policies are drafts |

## 4. What is deliberately not seeded

No products, prices, companies, contacts, import records, communications, evidence or credentials are seeded. The UI states empty states honestly. Test fixtures use synthetic values and local test endpoints only.

## 5. Technical constraints

- `node:sqlite` is experimental in Node 25; pin Node 25 in deployment and review release notes before upgrading.
- The app is single-process by design. One worker per database is the safe deployment; multiple processes can share SQLite through WAL but this build intentionally uses one worker.
- Background work is in-process. If the process stops, queued jobs remain durable and resume on restart.
- OCR and licensed trade data are environmental/data dependencies, not code mocks.
