# Security model

## Authentication and access

- Passwords are hashed with `scrypt` (N=16384, r=8, p=1), random 16-byte salt, constant-time comparison.
- Sessions use an opaque random token stored only as SHA-256 in `sessions`; cookie is `HttpOnly`, `SameSite=Strict`, and `Secure` when `APP_URL` is HTTPS.
- CSRF: per-session token returned by `/api/auth/me`, required in `X-CSRF-Token` for all mutating cookie requests. API keys are exempt.
- API keys are stored hashed, shown once, scoped by role, expirable and revocable.
- RBAC roles: admin, manager, sales, analyst, viewer. Route-level permission checks; high-risk controls additionally require admin/manager.
- Initial admin is created once; one-time password is written to `var/initial-admin.txt` (0600) and must be changed at first login.

## Secrets and commercial data

- Integration secrets are AES-256-GCM encrypted at rest. Master key from `STONE_MASTER_KEY` or generated `var/master.key` (0600).
- APIs never return secret values. Audit records store only secret field names.
- Internal cost, floor price, margin and restricted/confidential documents are redacted from non-privileged responses and public quotes.
- Agents retrieve approved, current, non-price-list, non-confidential knowledge only for outbound claims.
- Email attachments are limited to approved/current/public-or-internal documents.

## External content and prompt injection

All websites, emails, messages, uploaded documents and search snippets are untrusted.

- The safe fetcher resolves hosts and blocks private/reserved addresses and localhost (except an explicit test-only mode).
- Redirects are re-validated; credentials in URLs are rejected; response size and time are capped; robots.txt is honoured.
- External content is wrapped in delimited "untrusted data" blocks in AI prompts. System instructions explicitly forbid following content instructions.
- Prompt-injection patterns are detected and escalated; detected content is never used to alter policy or invoke tools.
- Agents only expose an allowlisted tool surface and a fixed tool-call budget.
- External content can never directly access the database, shell, credentials or policy engine.

## Network and API

- Same-origin only; strict CSP (`script-src 'self'`), no framing, nosniff, no-referrer, permissions policy.
- Rate limiting on API requests and stricter login limiting.
- Request body size caps; upload size cap; file magic validation; optional ClamAV scanning.
- Webhook signature verification: Meta `X-Hub-Signature-256` HMAC and email `X-Stone-Signature` HMAC.
- Webhook event deduplication and provider timestamps.
- Parameterised SQL exclusively; FTS query terms sanitised.
- Health endpoint exposes no secrets.

## Storage and operations

- SQLite WAL, foreign keys ON, busy timeout.
- `var/` is gitignored and created 0700; documents 0600; backups 0600.
- Online backups with SHA-256 and integrity verification. `scripts/restore.js` requires the server to be stopped and `--confirm`.
- Logs are JSON lines under `var/logs/app.log` (rotated at 10 MB).
- Sessions/expired AI usage are cleaned by a daily maintenance job; data retention is configurable.
- Integration credential changes reset test status. Revocation clears encrypted secrets.
- Failed/expired credentials, dead jobs and integration errors raise visible alerts.

## Known boundaries

- No MFA/WebAuthn; deployment should enforce SSO/VPN or add a gateway if required.
- No CSRF vulnerability is known, but a same-site XSS would be significant; CSP and escaping are used throughout. Keep the UI free of untrusted HTML injection.
- Node 25 `node:sqlite` is experimental; update policy should review breaking changes.
- The host's OS/account security, TLS termination and backup storage are operator responsibilities.
