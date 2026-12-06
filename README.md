# Stone Intelligence AI

An integrated, AI-operated international B2B export sales and intelligence system for a China-based factory/exporter.

This repository is a **working, dependency-free implementation** of the supplied specification. It runs on the host's existing Node.js 25 runtime and its built-in SQLite database. No framework, package, SaaS subscription, AI provider, search provider or communication provider is bundled or assumed.

## What is implemented

- **Search providers**: Serper.dev (Google web + Google Maps keyword discovery), Brave, Google CSE, SerpAPI and Bing. Serper is the recommended low-cost provider for Maps + organic search.
- **Configurable target offering scope**: the owner can add categories such as floor tiles and aluminium building systems. Discovery searches each category, qualification and scoring evaluate single- versus multi-category fit, and sales strategy/outreach tailor the pitch to what the company actually sells. These are scope categories, never invented product specifications.
- **12 coordinated agents** through a central orchestrator: market research, company discovery, verification, import intelligence, decision-maker discovery, buyer qualification, lead scoring, duplicate detection, sales strategy, outreach, conversation intelligence and follow-up intelligence.
- **Evidence-first CRM**: companies, contacts, evidence ledger, 18-stage pipeline, opportunities, activities, timeline and audit trail.
- **Company knowledge**: document uploads, preservation, hashing/versioning, native extraction for text/CSV/HTML/DOCX/XLSX/PPTX and text-based PDFs, FTS5 search, fact extraction, conflict detection, approval workflow and low-confidence review.
- **Products, price lists and quotations**: approved catalogue products only, multi-currency/volume/customer pricing, internal-cost protection, floors, discounts, validity, approval gates and shareable quotes.
- **Independent compliance engine**: country/channel policy matrix, consent and suppression records, opt-out, quiet hours, caps, duplicate prevention, content checks and approval requirements. External actions are blocked unless the backend policy engine allows them.
- **Communication layer**: SMTP outbound with attachments and unsubscribe headers, IMAP inbound polling, signed email webhook ingestion, WhatsApp Cloud API and Instagram Messaging adapters, and a human-assisted LinkedIn workflow. All channels share one conversation record.
- **Durable automation**: SQLite job queue, transactional outbox, retries, dead-letter alerts, background worker, follow-up cadence, inbound processing and emergency controls.
- **Operator console**: overview, market intelligence, companies, contacts, pipeline, unified inbox, outreach, campaigns, knowledge, pricing/quotes, research queue, learning, agents, approvals, integrations and settings/audit.
- **Security**: scrypt passwords, session/CSRF protection, RBAC, encrypted integration secrets, SSRF protection, file signature validation, optional ClamAV scanning, webhook signature validation, rate limits, audit logs, online backups and recovery verification.
- **Tests**: 16 end-to-end/integration tests using real HTTP, real SQLite, a local fake SMTP server and a local company website. External provider calls use local test endpoints; production integrations remain explicitly unconfigured.

## Quick start

Prerequisites: **Node.js 22.5+** (for built-in `node:sqlite`; `npm start` passes `--experimental-sqlite` for releases where it is still gated). No `npm install` is required.

```bash
cd "Stone Sales AI"
ADMIN_EMAIL=owner@example.com ADMIN_PASSWORD='a-long-initial-password' npm start
# open http://127.0.0.1:4310
```

If `ADMIN_PASSWORD` is omitted, a random one-time password is written to `var/initial-admin.txt` (mode 0600) and must be changed at first login.

Then:

1. Sign in and set a permanent password.
2. Open **Settings → General** and set the organisation name and website.
3. Upload the owner catalogue, price list, company profile and technical documents in **Company Knowledge**. Review and approve them.
4. Add products and approved price lists in **Pricing & Quotes**.
5. Configure integrations in **Integrations** and run each test. Until a real test passes, the integration is not "operational".
6. Complete country/channel compliance review in **Settings → Policies & emergency**.
7. Only then explicitly enable outbound using the confirmation phrase and start campaigns.

**Do not enable outbound or country policies until the owner/compliance reviewer has approved them.** All seeded country/channel policies are drafts. The platform does not provide legal advice.

## Verify

```bash
npm test          # 21 tests, no external credentials required
node scripts/integrity.js
npm run backup
```

## Repository layout

```
server.js                 HTTP server + background worker entrypoint
src/
  config.js               environment and paths
  app.js                  composition root
  auth.js                 sessions, users, roles, CSRF
  db/                     SQLite migrations, seed data, helpers
  domain/                 companies, contacts, CRM, scoring, knowledge, pricing, outreach, messaging
  agents/                 orchestrator, tool allowlist, 12 handlers
  policy/                 independent compliance engine
  integrations/           registry, search, SSRF-safe HTTP, SMTP, IMAP, Meta, tests
  ingest/                 document extraction and malware scan
  jobs/                   durable queue, outbox worker
  http/                   router, security headers, static UI, public pages
  routes/                 JSON API
public/                   dependency-free operator console
tests/                    node:test end-to-end suites
docs/                     architecture, inventory, integrations, security, deployment, acceptance
var/                      runtime data (gitignored): SQLite, uploads, backups, logs, master key
```

## Milestone A vs Milestone B

**Milestone A — complete platform build** is met by this repository: every module is implemented, integrated, migrated, tested and runnable. External services are implemented as real adapters and clearly marked as requiring owner credentials/approval.

**Milestone B — operational activation** requires the owner to supply/approve:

- A permitted search API (Brave, Google CSE, SerpAPI or Bing) for automated discovery.
- An AI provider key/model if AI-assisted drafting is desired; without it the deterministic evidence engine remains active and labelled.
- SMTP/IMAP accounts, or a signed inbound email webhook secret.
- WhatsApp Business Cloud API approval, WABA/phone ID, permanent token, app secret and message templates.
- Instagram professional account, Meta app permissions and access token.
- Licensed trade-data access or owner-uploaded licensed exports.
- Completed country/channel compliance reviews, sender-domain authentication (SPF/DKIM/DMARC), business messaging approvals and legal review.
- The actual product catalogue, price lists, commercial terms and company information.

See [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md), [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), [docs/OPERATIONS.md](docs/OPERATIONS.md), [docs/SECURITY.md](docs/SECURITY.md) and [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md).

## Known environmental limitations

- OCR is not installed. Scanned/image-only PDFs and photographs are preserved and indexed by metadata, flagged for review, and never treated as reliable text.
- The PDF extractor handles text-bearing PDFs with common Flate-compressed content streams; complex PDFs may need human review.
- No licensed trade-data provider or search API is connected by default.
- No external account, permission, approval or legal review is claimed to exist.
