# Acceptance and verification report

## Status

**Milestone A — complete platform build: achieved in this repository.**
**Milestone B — external operational activation: not claimed.** No third-party accounts, credentials, paid datasets, messaging approvals or legal reviews were supplied.

The system is runnable and tested entirely without external credentials using the environment-native stack, local test HTTP/SMTP endpoints and synthetic fixtures. No test result is reported as a live provider success unless a real provider was used. None were.

## Automated test coverage

Run:

```bash
npm test
```

The suite uses Node's built-in test runner, real SQLite databases, a real ephemeral HTTP server, real SMTP wire protocol against a local fake SMTP server, and a local company website. Mocks are confined to external network boundaries and test fixtures.

| # | Test | What it proves |
|---|---|---|
| 1 | Core workflow | Company creation → live local website verification → named decision-maker extraction → approved catalogue/product/price → company-level import evidence → scoring/qualification → strategy → policy-gated draft → human approval → real SMTP send → signed inbound webhook → conversation analysis → reply draft → approval → real SMTP reply → CRM stage/timeline update |
| 2 | Duplicate detection & merge | Domain/name duplicate 409, contact duplicate 409, approval-gated merge archive |
| 3 | Opt-out, suppression, cross-channel | Contact suppression blocks policy; pending cadence cancelled; cross-channel duplicate/consent checks |
| 4 | Country/emergency/channel controls | Draft country policy blocks; emergency pause blocks; per-channel stop blocks; policy decision recorded |
| 5 | Pricing and quotes | Floor/discount controls, below-cost block, mandatory approval, cost redaction for sales, public quote has no internal cost |
| 6 | Documents/conflicts/OCR | Duplicate upload detection, FTS search, price conflict detection, low-confidence/scanned PDF review gate and forced approval |
| 7 | Failures/webhooks/agents | SMTP failure visible with error state, invalid webhook signature 401, agent timeout recorded with alert |
| 8 | Backup/recovery | Online backup, integrity verification, direct open/integrity check of backup |
| 9 | RBAC/CSRF | Wrong CSRF rejected, viewer write denied, viewer reads allowed |
| 10 | SSRF/file/prompt injection | Private IP rejection, dangerous extension rejection, injection pattern detection |
| 11 | Follow-up automation | D+4 follow-up drafted, no automatic send, cadence stops after reply |
| 12 | Outbox/job runner | Transactional event → queued job → atomic claim → dispatch → completed; exactly-once claim |
| 13 | Market research | No search provider → explicit gaps and escalation, no fabricated market facts |
| 14 | Discovery | Owner-supplied rows deduplicate; no import evidence invented |
| 15 | Agent hourly cap | Second run blocked with 429 after configured limit |
| 16 | MIME/PDF primitives | Base64 MIME decoding and text-based PDF extraction |
| 17 | Approved-document email attachment | Multipart MIME attachment is delivered by the real SMTP adapter |
| 18 | Offering-fit ranking | Multi-category fit scores and ranks above single-category fit; pitches differ |
| 19 | Configurable offering scope API | Owner can add a target offering and evaluate company fit |
| 20 | Serper web + Maps adapter | Serper web results and Maps places normalize correctly; Maps discovery stores phone/place ID |
| 21 | Serper maps discovery | Company discovery creates map-sourced companies with address/phone and source evidence |

Run result at build time: **21 tests passed, 0 failed**.

## Specified acceptance items

| Requirement | Status | Notes |
|---|---|---|
| End-to-end core workflow with real send/receive | **Tested with real SMTP wire protocol and signed HTTP webhook**, local test services | No real third-party provider credentials |
| Duplicate company/contact detection | Tested | |
| Opt-out/suppression | Tested | |
| Cross-channel duplicate prevention | Tested at policy layer | |
| Unsupported channel actions | Blocked by policy | |
| Country-specific restrictions | Tested | Policies are drafts requiring owner review |
| Incorrect/outdated pricing | Floor/validity checks and conflicts | |
| Conflicting documents | Tested | |
| Low-confidence extraction | Tested | OCR unavailable |
| Failed integrations | Tested | |
| Expired credentials | API keys expire; provider credential failures set error | No external credential to expire in tests |
| API rate limits | Implemented/tested for agents; login limiter | |
| Webhook failures | Invalid signature tested; event failure alerts | |
| Agent timeouts | Tested | |
| Emergency outbound shutdown | Tested | |
| Access permissions | Tested | |
| Backup/recovery | Tested | |
| Real external integrations for production acceptance | **Not possible without owner accounts** | Adapters finished; registry honest |

## Known limitations

1. **No live external provider was used.** Search, AI, SMTP/IMAP, WhatsApp, Instagram and trade data remain awaiting owner credentials/approval.
2. **OCR is unavailable.** Scanned PDFs/images are preserved, flagged and not automatically treated as verified text.
3. **PDF extraction is heuristic.** Text-bearing PDFs are supported; complex PDFs may require review.
4. **WhatsApp/Instagram media sending is not implemented.** Text/template WhatsApp and text Instagram (with IGSID) are implemented; received media is recorded as a placeholder.
5. **LinkedIn is intentionally human-assisted.** No automated connections/DMs.
6. **Trade data requires owner upload/subscription.** No licensed dataset is bundled.
7. **Legal/compliance policies are drafts.** The owner must obtain country-specific review; the platform does not provide legal advice.
8. **No MFA.** Deploy behind a VPN/SSO/TLS proxy if required.
9. **Single-process worker.** Do not run multiple workers against one database.
10. **`node:sqlite` experimental.** Pin Node 25 and verify on upgrade.
11. **Document versions:** new versions use the supersedes ID; there is no automated “latest file” inference without it.
12. **Cost tracking:** token usage is recorded when an AI provider reports it; monetary cost is not estimated without configured pricing.

## How to complete Milestone B

1. Supply owner company documents, catalogue and price lists; upload, extract, review and approve.
2. Add products, price lists, floors/costs and approve them.
3. Configure and test each integration with real credentials.
4. Authenticate the sending domain (SPF/DKIM/DMARC) and test deliverability.
5. Complete country/channel compliance reviews and record approvals.
6. Explicitly enable outbound and channels.
7. Run a controlled test campaign to owner-controlled addresses first.
8. Review agent runs, policy decisions and deliverability before increasing volume.
