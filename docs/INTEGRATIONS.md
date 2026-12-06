# Integration registry and activation requirements

The registry is the authoritative record of external dependencies. Status values are:
`not_configured`, `awaiting_credentials`, `awaiting_approval`, `awaiting_subscription`, `configured`, `connected`, `tested`, `operational`, `error`, `disabled`.

Seeded status at first boot is `awaiting_credentials` for all external services except the human-assisted LinkedIn workflow (`connected`). **No mock integration is used in production.**

Configure integrations in **Integrations → Configure**. Credentials are AES-256-GCM encrypted with a master key from `STONE_MASTER_KEY` or `var/master.key` (0600). The API never returns secret values. A configured integration is not operational until a real test succeeds and status becomes `tested`; a real successful send may promote it to `operational`.

## 1. Web search (`search`)

- **Used by**: market research, company discovery.
- **Providers supported**: Serper.dev (recommended; Google web + Google Maps), Brave Search API, Google Programmable Search, SerpAPI, Bing Web Search.
- **Config**: `{ "provider": "serper|brave|google|serpapi|bing", "baseUrl": "optional override", "gl": "id", "hl": "id", "cx": "..." }` (`cx` only for Google).
- **Secrets**: `{ "apiKey": "..." }`.
- **Serper**: uses `POST https://google.serper.dev/search` for organic results and `POST https://google.serper.dev/maps` for local keyword discovery. A Serper key is a search credential and is **not** a licensed trade dataset.
- **Google Maps**: available only when Serper is selected. Maps discovery uses country/city/language context and stores place ID, address, phone, website, category and rating on the company record. It does not provide decision-makers, emails or import records.
- **Permissions/term requirements**: a permitted search API and compliance with provider terms. Do not scrape search engines.
- **Limits**: max 20 results per query; no bulk pagination.
- **Failure**: status `error`, visible alert; agents return a gap rather than inventing results.
- **Test**: performs a real organic query and, for Serper, a small Maps query against the provider. This consumes provider credits.

## 2. AI gateway (`ai_gateway`)

- **Used by**: optional classification, extraction, translation, drafting and strategy.
- **Providers**: any OpenAI-compatible endpoint, Anthropic Messages API.
- **Config**: `{ "provider": "openai|anthropic", "baseUrl": "...", "model": "...", "temperature": 0.2, "maxTokens": 1200 }`.
- **Secrets**: `{ "apiKey": "..." }`.
- **No key**: deterministic evidence engine used, recorded in `ai_calls` as `fallback`. The UI labels this honestly; it is not claimed as an AI model call.
- **Data**: prompts can contain public web text and approved internal knowledge. Treat provider data-processing terms as an owner decision.
- **Failure**: one retry on 429/5xx, then agent falls back to deterministic logic where possible.
- **Test**: a minimal model completion.

## 3. Outbound email SMTP (`smtp`)

- **Used by**: approved outbound email and quote/reply delivery.
- **Config**: `{ "host": "...", "port": 587, "secure": false, "requireTLS": true, "fromEmail": "...", "fromName": "...", "replyTo": "...", "ehloName": "..." }`.
- **Secrets**: `{ "username": "...", "password": "..." }`.
- **Requires**: owner-approved sender account, SPF/DKIM/DMARC authentication, compliant footer and opt-out handling.
- **Supports**: STARTTLS/SMTPS, AUTH LOGIN, plain-text and multipart approved-document attachments, List-Unsubscribe headers.
- **Failure**: no automatic retries of external sends; message and outreach marked failed, alert raised.
- **Test**: real connection + EHLO + STARTTLS + AUTH (no mail sent).

## 4. Inbound email IMAP (`imap`)

- **Used by**: polling replies from an owner mailbox.
- **Config**: `{ "host": "...", "port": 993, "mailbox": "INBOX", "timeoutMs": 20000 }`.
- **Secrets**: `{ "username": "...", "password": "..." }`.
- **Behaviour**: TLS only, UID SEARCH UNSEEN, fetch full message, MIME decode, match contacts by From address, store unmatched as alerts, mark seen after processing.
- **Failure**: status `error`, alert; poller resumes after credentials are fixed.
- **Test**: real TLS + LOGIN + SELECT.
- **Alternative**: signed email webhook (`email_webhook`) if the provider supports it.

## 5. Inbound email webhook (`email_webhook`)

- **Used by**: provider-delivered inbound email, bounce and complaint events.
- **Config**: `{}`.
- **Secrets**: `{ "secret": "..." }`.
- **Authentication**: `X-Stone-Signature: sha256=<HMAC-SHA256(raw body)>`.
- **Payload**: `{ from, to, subject, text, messageId, inReplyTo, event? }`.
- **Bounces/complaints**: contact marked bounced/do-not-contact; suppression added; alert raised.
- **Failure**: 401 on invalid signature, 503 if unconfigured.

## 6. WhatsApp Business Cloud API (`whatsapp`)

- **Used by**: WhatsApp text/template messaging and inbound webhooks.
- **Config**: `{ "phoneNumberId": "...", "apiVersion": "v23.0", "templateLanguage": "en" }`.
- **Secrets**: `{ "token": "...", "appSecret": "...", "verifyToken": "..." }`.
- **Requires**: Meta business verification, a WhatsApp Business Account, phone number registration, permanent access token, approved message templates, app secret and webhook subscription.
- **Behaviour**: official Cloud API only. Service-window rules enforced by policy. Approved templates required outside the window. Delivery/read statuses processed from webhooks. Opt-in/opt-out recorded.
- **Limitations**: media sending is not implemented in this build; text/template messaging is. Media received is recorded as a message placeholder, not downloaded.
- **Test**: Graph API read of the phone number fields.

## 7. Instagram Messaging (`instagram`)

- **Used by**: official Instagram professional messaging only.
- **Config**: `{ "instagramAccountId": "...", "apiVersion": "v23.0" }`.
- **Secrets**: `{ "token": "...", "appSecret": "...", "verifyToken": "..." }`.
- **Requires**: Meta app review, Instagram professional account, messaging permissions and webhook subscription.
- **Behaviour**: inbound DM webhooks, 24-hour window policy, text replies only, IGSID required for outbound. **Cold DMs by handle are blocked.** No scraping, mass following, mass commenting or unauthorised automation.
- **Test**: Graph API read of the account fields.

## 8. LinkedIn (`linkedin`)

- **Status**: human-assisted workflow, `connected`, no credentials.
- **Behaviour**: the platform prepares research and a suggested message, creates a task, and requires a human to act on LinkedIn. A "Log manually sent message" action records what was actually sent. No connection requests, DMs or scraping are automated.
- **Limitations**: no standard official messaging API for this use case is assumed. Any future API access must be separately approved and implemented.

## 9. Licensed trade data (`trade_data`)

- **Status**: awaiting subscription.
- **Do not use a Serper key here.** Serper is a search API, not shipment data. Use the **Web Search Provider** integration for Serper.
- **Behaviour**: no provider is bundled. Company-level records can be imported from an owner-uploaded licensed CSV (`Research Queue → Import licensed trade CSV`). National statistics can be recorded separately and never attributed to a company.
- **Provider adapter**: the registry documents the requirement; the platform does not self-provision a trade database.

## 10. Malware scanning (`malware_scan`)

- **Status**: awaiting credentials / host install.
- **Behaviour**: uses host `clamscan` if present. Missing scanner marks uploads `unavailable` and pending review; it does not pretend the file was scanned. File magic/extension validation always runs.

## 11. Provider-status honesty rules

- "Configured" only means configuration was saved.
- "Tested" only after a real successful provider test.
- "Operational" only after a successful test/send, whichever path is applicable.
- Errors store the provider message and are visible to administrators.
- The system never reports a failed or unconfigured integration as working.
