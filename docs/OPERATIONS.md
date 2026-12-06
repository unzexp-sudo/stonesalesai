# Operations runbook

## Daily checks

1. **Overview** — new companies vs target, verification/qualification counts, pending approvals, open alerts and failed jobs.
2. **Agents** — failed runs, escalations, token usage, hourly limits.
3. **Inbox** — unreviewed drafts, unmatched inbound alerts, opt-outs.
4. **Integrations** — any status other than tested/operational is a blocker for that channel.
5. **Approvals** — formal quotes, exceptional discounts, outreach, merges, conversation escalations.
6. **Backups** — verify the latest backup and retention.

## Alert triage

- `integration.error` / `message.failed`: inspect provider credentials, status and last error; do not blindly retry external sends. Confirm whether the provider accepted the message before resending.
- `job.dead`: inspect the job payload and retry only if the operation is idempotent and no external side effect is uncertain.
- `agent.failed` / `agent.escalation`: open the run detail and decisions. Fix missing evidence/catalogue/approval rather than bypassing policy.
- `inbound.unmatched`: identify the sender and link/create the CRM contact; do not reply to an unlinked sender.
- `email.bounce` / `email.complaint`: contact is suppressed. Do not remove suppression without a documented business/legal decision.
- `document.extraction_failed` / `needs_review`: upload a text-based version or complete OCR externally; approve only after human review with a note.

## Incident: stop outbound immediately

1. **Settings → Policies & emergency → Pause all outbound**.
2. Stop the affected channel.
3. Revoke the integration if credentials may be compromised.
4. Pause affected campaigns.
5. Inspect `policy_decisions`, `messages`, `outreach`, `audit_log`.
6. Do not clear the pause until cause and remediation are documented.

## Credential rotation

- Update credentials in **Integrations**; status resets to configured and must be re-tested.
- Revoke API keys in **Settings → Users → API keys**.
- Revoke sessions via the user's password reset (`/api/auth/revoke-sessions` is available) or suspend the user.
- Integration secrets are encrypted with `var/master.key` or `STONE_MASTER_KEY`. There is no in-place master-key rotation tool; plan a migration if rotating (re-encrypt secrets and update all references).

## Delivery troubleshooting

- Verify SPF/DKIM/DMARC at the DNS level.
- Check provider suppression/bounce state; the local suppression list is not a substitute for provider reputation systems.
- Check `messages.error`, `delivery_status`, `policy_decisions`, and the provider console.
- WhatsApp template/service-window errors require Meta-side template approval; do not bypass by sending free text.

## Database

- Never copy the live `.sqlite` file while writes are occurring; use `npm run backup`.
- WAL uses `stone.sqlite-wal`/`-shm`; stop the server before manual file moves.
- Run `node scripts/integrity.js` after restores/upgrades.
- Restore only with the server stopped and after a fresh safety backup.

## Incident escalation

For suspected prompt injection, data exposure, unauthorised external action, fraudulent inbound message, or pricing leakage:

1. Pause the relevant channel and agent.
2. Preserve logs, audit rows, messages and documents.
3. Notify the owner/security lead.
4. Do not delete records; append remediation notes.
5. Rotate credentials if exposure is possible.
