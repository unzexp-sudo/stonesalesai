# Compliance and permission engine

## Important

The seeded country/channel policies are **drafts** and are not legal advice. The owner must obtain jurisdiction-specific legal/compliance review before enabling outreach in any country or on any channel. The platform defaults to blocking.

## Enforcement points

1. **Draft creation** runs the policy engine to surface eligibility problems and create a human approval where required. A draft is never a send.
2. **Send attempt** independently re-runs the policy engine. Approvals do not bypass consent, suppression, caps, opt-out or emergency controls.
3. **Inbound opt-out** immediately cancels pending/scheduled cadence, suppresses the contact/address and records the event.
4. **Reply** cancels pending follow-ups and is treated as an active conversation; cold-outreach cooldowns do not block a genuine reply.
5. **Commercial commitments** (formal quote, exceptional discount, below-floor price) require human approval unless the owner explicitly configures otherwise. Internal cost is a hard block.
6. **Agents** have no tool to change policy, users, integrations, pricing limits or approval rules.

## Checks performed

- Country/channel policy exists, is approved and has an approved compliance review.
- Channel policy is enabled and automation level permits the action.
- Market is enabled.
- Consent/opt-in requirements, latest consent status and expiry.
- Suppression by contact, company, email, phone or domain.
- Contact status/opt-out and company status.
- Channel route exists.
- Integration enabled and tested/operational.
- WhatsApp/Instagram service window and approved Meta templates.
- Quiet hours in the market timezone.
- Daily/hourly caps at channel, country, campaign and global level.
- Cross-channel contact cooldown, initial-contact history and follow-up count.
- Email opt-out notice, message length and confidential commercial content.
- Human approval requirement.
- Unknown channel or missing policy defaults to block.

## Audit

Each decision is stored in `policy_decisions` with allowed/blocked outcome, reasons, country, contact, company, channel, actor and rule version. Human decisions are in `approvals`; all configuration changes are in `audit_log`. The "Policy" UI exposes the decision log.

## Emergency controls

Administrators/managers can:

- Pause **all** outbound (both a setting and system-state flag).
- Stop/resume an individual channel.
- Disable an agent.
- Block a company or contact.
- Pause/resume a campaign.
- Revoke an integration's credentials and access.
- Disable/revoke individual integrations and API sessions.

The backend checks emergency state before every send. UI toggles are not trusted.

## Country profiles

The nine initial markets each have four channel rows (email, WhatsApp, Instagram, LinkedIn). All are seeded draft/disabled. Approving requires the confirmation phrase `APPROVE` in the API and an explicit review note. Additional markets inherit four draft policies and must be reviewed.

## Data-subject requests

The CRM stores consent history, suppressions, opt-outs and message history. Operators can suppress a contact immediately from the UI. A deletion/export workflow should be run under owner legal guidance; the platform's audit trail is append-only and must not be silently rewritten.
