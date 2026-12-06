import { now, id, json } from '../util/ids.js';

const MARKETS = [
  ['ID', 'Indonesia', 'IDR', ['id', 'en'], 'Asia/Jakarta', 90, { region: 'Southeast Asia', cities: ['Jakarta', 'Surabaya', 'Bandung', 'Medan'], notes: 'Local-language first; distributor and project channels common. Compliance draft requires review.' }],
  ['VN', 'Vietnam', 'VND', ['vi', 'en'], 'Asia/Ho_Chi_Minh', 90, { region: 'Southeast Asia', notes: 'Relationship-led buying; local-language materials preferred. Compliance draft requires review.' }],
  ['TH', 'Thailand', 'THB', ['th', 'en'], 'Asia/Bangkok', 80, { region: 'Southeast Asia', notes: 'Local distributor relationships and site visits matter. Compliance draft requires review.' }],
  ['MY', 'Malaysia', 'MYR', ['ms', 'en', 'zh'], 'Asia/Kuala_Lumpur', 80, { region: 'Southeast Asia', notes: 'English and Chinese business communication common. Compliance draft requires review.' }],
  ['SG', 'Singapore', 'SGD', ['en', 'zh', 'ms'], 'Asia/Singapore', 75, { region: 'Southeast Asia', notes: 'Regional trading and procurement hub. Compliance draft requires review.' }],
  ['PH', 'Philippines', 'PHP', ['en', 'fil'], 'Asia/Manila', 70, { region: 'Southeast Asia', notes: 'English widely used in B2B. Compliance draft requires review.' }],
  ['KH', 'Cambodia', 'KHR', ['km', 'en'], 'Asia/Phnom_Penh', 60, { region: 'Southeast Asia', notes: 'Relationship-led; verify counterparties carefully. Compliance draft requires review.' }],
  ['IN', 'India', 'INR', ['en', 'hi'], 'Asia/Kolkata', 85, { region: 'South Asia', cities: ['Mumbai', 'Delhi', 'Bengaluru', 'Hyderabad', 'Pune'], notes: 'Large, price-sensitive market; importer and distributor channels. Compliance draft requires review.' }],
  ['AU', 'Australia', 'AUD', ['en'], 'Australia/Sydney', 70, { region: 'Oceania', notes: 'English-language B2B; strong importer/distributor ecosystem. Compliance draft requires review.' }],
];

const CHANNELS = ['email', 'whatsapp', 'instagram', 'linkedin'];

const PIPELINE = [
  ['discovered', 'Discovered', 10, 0],
  ['researching', 'Researching', 20, 0],
  ['verified', 'Verified', 30, 0],
  ['qualified', 'Qualified', 40, 0],
  ['contact_eligible', 'Contact Eligible', 50, 0],
  ['contacted', 'Contacted', 60, 0],
  ['responded', 'Responded', 70, 0],
  ['interested', 'Interested', 80, 0],
  ['catalogue_sent', 'Catalogue Sent', 90, 0],
  ['requirements_collected', 'Product Requirements Collected', 100, 0],
  ['sample_requested', 'Sample Requested', 110, 0],
  ['quotation_requested', 'Quotation Requested', 120, 0],
  ['quotation_sent', 'Quotation Sent', 130, 0],
  ['negotiating', 'Negotiating', 140, 0],
  ['won', 'Won', 150, 1],
  ['lost', 'Lost', 160, 1],
  ['nurture', 'Nurture', 170, 0],
  ['do_not_contact', 'Do Not Contact', 180, 1],
];

const WEIGHTS = [
  ['purchasing_activity', 'Evidence of relevant purchasing activity', 20, 'Company-specific, relevant import or purchasing evidence. National statistics never count.'],
  ['sourcing_behaviour', 'Evidence of relevant sourcing behaviour', 15, 'Company-specific sourcing from China or comparable origins, or explicit importer behaviour.'],
  ['catalogue_relevance', 'Relevance to target product scope and approved catalogue', 15, 'Fit to the owner\'s configured target offerings and approved catalogue products. Evidence confidence is kept separate.'],
  ['purchasing_capacity', 'Purchasing capacity indicators', 15, 'Company-specific values, frequency, scale, branches, projects or other credible capacity evidence.'],
  ['commercial_relevance', 'Wholesale, distribution or commercial relevance', 10, 'Importer, distributor, wholesaler, trader, retailer, processor, contractor or developer fit.'],
  ['scale_credibility', 'Company scale and credibility', 10, 'Verification status and corroborating credible sources.'],
  ['decision_maker', 'Decision-maker identification', 10, 'A relevant named person with role evidence.'],
  ['contact_quality', 'Contact information quality', 5, 'Verified, usable contact details with a permitted route.'],
];

const AGENT_MAX_TOOL_CALLS = {
  market_research: 30,
  company_discovery: 80,
  company_verification: 30,
  import_intelligence: 20,
  decision_maker_discovery: 80,
  buyer_qualification: 30,
  lead_scoring: 10,
  duplicate_detection: 30,
  sales_strategy: 30,
  outreach: 30,
  conversation_intelligence: 30,
  followup_intelligence: 100,
};

const AGENTS = [
  ['market_research', 'Market Research', 'Researches target-market conditions, buyer segments and market-specific sales context using only available sources. Records gaps rather than inventing facts.', ['search.web', 'market.profile', 'market.brief.save', 'knowledge.search', 'offerings.list', 'analytics.performance'], { requiresSearch: false }],
  ['company_discovery', 'Company Discovery', 'Finds genuinely new candidate companies from permitted configured sources, imports or operator submissions, and deduplicates before creating records.', ['research.capacity', 'campaigns.get', 'market.profile', 'search.web', 'search.maps', 'companies.lookup', 'companies.create', 'evidence.record', 'offerings.list', 'opportunities.create'], { requiresSearch: false }],
  ['company_verification', 'Company Verification', 'Verifies legal/trading identity, website credibility and active-business signals from public sources. Marks confidence and sources.', ['companies.get', 'companies.verify', 'companies.update', 'web.fetch', 'dns.lookup', 'evidence.record', 'contacts.list', 'knowledge.search'], {}],
  ['import_intelligence', 'Import Intelligence', 'Collects company-level trade evidence from licensed/uploaded datasets and clearly distinguishes it from market-level statistics.', ['companies.get', 'imports.list', 'trade.lookup', 'evidence.record', 'analytics.performance'], { requiresTradeData: false }],
  ['decision_maker_discovery', 'Decision-Maker Discovery', 'Finds commercially relevant named people from public company pages and verified sources, with evidence and confidence.', ['companies.get', 'web.fetch', 'contacts.list', 'contacts.create', 'evidence.record'], {}],
  ['buyer_qualification', 'Buyer Qualification', 'Assesses whether a company plausibly buys the owner catalogue, based on evidence and commercial fit. Never invents requirements.', ['companies.get', 'evidence.list', 'imports.list', 'knowledge.status', 'knowledge.products', 'offerings.list', 'offerings.evaluate', 'scoring.compute', 'scoring.qualify'], {}],
  ['lead_scoring', 'Lead Scoring', 'Applies the configurable, transparent 100-point score and keeps evidence confidence separate.', ['companies.get', 'scoring.compute', 'scoring.weights', 'evidence.list', 'imports.list', 'offerings.evaluate'], {}],
  ['duplicate_detection', 'Duplicate Detection', 'Detects duplicate companies, aliases, subsidiaries and contacts using deterministic matching and reviewable confidence.', ['companies.get', 'companies.duplicates', 'companies.lookup', 'companies.merge', 'contacts.lookup', 'approvals.request'], {}],
  ['sales_strategy', 'Sales Strategy', 'Builds a company-specific approach using verified evidence, approved catalogue knowledge and market context.', ['companies.get', 'evidence.list', 'contacts.list', 'knowledge.search', 'knowledge.status', 'knowledge.products', 'offerings.list', 'offerings.evaluate', 'policy.matrix', 'strategy.get', 'strategy.save'], {}],
  ['outreach', 'Outreach', 'Prepares personalised permitted messages and submits them to the independent policy engine before any external action.', ['companies.get', 'contacts.list', 'knowledge.status', 'knowledge.products', 'offerings.list', 'offerings.evaluate', 'strategy.get', 'outreach.draft', 'policy.check', 'approvals.request', 'tasks.create'], {}],
  ['conversation_intelligence', 'Conversation Intelligence', 'Classifies inbound replies, retrieves verified answers, drafts responses and escalates commercial commitments for approval.', ['companies.get', 'contacts.list', 'conversations.get', 'conversations.translateMessage', 'conversations.recordInsight', 'crm.advanceStage', 'knowledge.search', 'knowledge.status', 'knowledge.products', 'offerings.list', 'messages.draft', 'messages.send', 'policy.check', 'approvals.request', 'tasks.create'], {}],
  ['followup_intelligence', 'Follow-up Intelligence', 'Manages due follow-ups, stops cadences on replies/opt-outs, and analyses outcomes without changing policy or pricing limits.', ['outreach.due', 'outreach.followupCandidates', 'companies.get', 'contacts.list', 'knowledge.products', 'offerings.list', 'offerings.evaluate', 'strategy.get', 'outreach.draft', 'policy.check', 'analytics.performance', 'tasks.create'], {}],
];

const OFFERINGS = [
  ['off_floor_tiles', 'floor_tiles', 'Floor tiles', 'Owner-supplied target category: floor tiles. The actual tile products, specifications, sizes, finishes and prices must come from the owner catalogue.', ['floor tile', 'floor tiles', 'tile', 'tiles', 'tiling', 'flooring', 'floor covering'], 'Lead with the owner-approved floor tile range and the buyer\'s project or resale requirements. Ask about applications, formats, quantities and destination before offering any specific product or price.', 90],
  ['off_aluminium_building_systems', 'aluminium_building_systems', 'Aluminium building systems', 'Owner-supplied target category: aluminium building systems. The actual systems, profiles, specifications and prices must come from the owner catalogue.', ['aluminium', 'aluminum', 'facade', 'facades', 'curtain wall', 'window', 'windows', 'door', 'doors', 'glazing', 'profile', 'profiles', 'building systems', 'aluminium systems', 'aluminum systems'], 'Lead with the owner-approved aluminium building systems and the buyer\'s façade, window, door or project requirements. Ask about project type, technical requirements and volumes before offering specifications or prices.', 90],
];

const INTEGRATIONS = [
  ['search', 'Web Search Provider', 'research', ['Serper.dev Google Search + Maps (recommended)', 'Brave Search API', 'Google Programmable Search', 'SerpAPI', 'Bing Web Search'], 'search.web', 'Choose Serper.dev (recommended low-cost Google Search + Maps), Brave, Google CSE, SerpAPI or Bing. Serper provides both organic web and Google Maps keyword discovery. No provider is connected until the owner supplies a key and a real test passes.'],
  ['ai_gateway', 'AI Model Gateway', 'ai', ['OpenAI-compatible endpoint', 'Anthropic Messages API', 'DeepSeek API'], 'ai.complete', 'Optional. Without credentials the deterministic evidence engine is used and labelled as such.'],
  ['smtp', 'Outbound Email (SMTP)', 'email', ['SMTP host', 'port', 'username', 'password/app password', 'verified From address'], 'email.send', 'Real SMTP transport. Requires owner-supplied account and authentication (SPF/DKIM/DMARC) before activation.'],
  ['email_webhook', 'Inbound Email Webhook', 'email', ['Signed webhook from owner email provider'], 'email.receive', 'Optional provider webhook. Requires an HMAC secret supplied by the owner.'],
  ['imap', 'Inbound Email (IMAP)', 'email', ['IMAP host', 'port', 'username', 'password/app password'], 'email.receive', 'Polls a mailbox for replies. Alternative: signed inbound webhook.'],
  ['whatsapp', 'WhatsApp Business Cloud API', 'messaging', ['Meta app', 'WABA ID', 'phone number ID', 'permanent access token', 'app secret', 'approved templates'], 'whatsapp.send', 'Official Cloud API only. Requires Meta business verification, phone number and template approval.'],
  ['instagram', 'Instagram Messaging API', 'messaging', ['Meta app', 'Instagram professional account ID', 'access token', 'app secret'], 'instagram.send', 'Official Messaging API only. No scraping, mass DMs or unauthorised automation.'],
  ['linkedin', 'LinkedIn Human-Assisted Workflow', 'messaging', ['No automated messaging API'], 'linkedin.assist', 'Human-assisted only. Creates tasks and logs manually sent messages; never automates connection requests or DMs.'],
  ['trade_data', 'Licensed Trade Data', 'research', ['ImportGenius / Panjiva / Volza or other licensed provider', 'API key or scheduled export'], 'trade.lookup', 'Licensed shipment/trade data only. A Serper search key does NOT belong here and does not provide company-level import records. Upload licensed CSV exports or configure a provider.'],
  ['malware_scan', 'Malware Scanning', 'security', ['ClamAV clamscan on host (optional)'], 'files.scan', 'Optional host scanner. Uploads are validated and quarantined for review when scanning is unavailable.'],
];

export function seedDatabase(db) {
  const ts = now();
  db.transaction(() => {
    for (const [code, name, currency, languages, timezone, priority, cfg] of MARKETS) {
      db.run(
        `INSERT INTO markets (code, name, currency, languages_json, timezone, enabled, priority, config_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?) ON CONFLICT(code) DO NOTHING`,
        code, name, currency, json(languages), timezone, priority, json(cfg), ts, ts,
      );
    }

    db.run(
      `INSERT OR IGNORE INTO channel_policies
       (channel, enabled, automation_level, requires_optin, requires_template, response_window_hours, daily_cap, hourly_cap, max_followups, followup_days_json, notes, updated_at)
       VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      'email', 'approval_required', 0, 0, null, 20, 5, 3, '[3,7,14]',
      'Draft. Enable only after sender authentication, lawful-basis review and owner sign-off. Suppression and opt-out are always enforced.', ts,
    );
    db.run(
      `INSERT OR IGNORE INTO channel_policies
       (channel, enabled, automation_level, requires_optin, requires_template, response_window_hours, daily_cap, hourly_cap, max_followups, followup_days_json, notes, updated_at)
       VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      'whatsapp', 'approval_required', 1, 1, 24, 10, 3, 2, '[3,7]',
      'Draft. Official Cloud API only. Requires opt-in, approved template outside the service window and Meta approval.', ts,
    );
    db.run(
      `INSERT OR IGNORE INTO channel_policies
       (channel, enabled, automation_level, requires_optin, requires_template, response_window_hours, daily_cap, hourly_cap, max_followups, followup_days_json, notes, updated_at)
       VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      'instagram', 'approval_required', 1, 0, 24, 5, 2, 2, '[3,7]',
      'Draft. Official Messaging API only; no scraping and no unsolicited mass DMs.', ts,
    );
    db.run(
      `INSERT OR IGNORE INTO channel_policies
       (channel, enabled, automation_level, requires_optin, requires_template, response_window_hours, daily_cap, hourly_cap, max_followups, followup_days_json, notes, updated_at)
       VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      'linkedin', 'human_assisted', 0, 0, null, 5, 2, 1, '[7]',
      'Human-assisted only. The platform prepares research and drafts; a person performs permitted actions on LinkedIn.', ts,
    );

    for (const [code] of MARKETS) {
      for (const channel of CHANNELS) {
        db.run(
          `INSERT OR IGNORE INTO country_policies
           (id, country_code, channel, status, requires_consent, requires_optin, lawful_basis, quiet_hours_json, daily_cap, review_status, notes, version, updated_at)
           VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, 'draft', ?, 1, ?)`,
          id('cp'), code, channel,
          channel === 'email' ? 0 : 1,
          channel === 'email' || channel === 'linkedin' ? 0 : 1,
          channel === 'email' ? 'legitimate_interest_pending_review' : 'consent_required_pending_review',
          json({ start: '20:00', end: '08:00', timezone: MARKETS.find((m) => m[0] === code)[4] }),
          channel === 'email' ? 20 : channel === 'whatsapp' ? 10 : 5,
          'DRAFT — not legal advice. Owner/compliance review required before enabling this country/channel.', ts,
        );
      }
    }

    for (const [key, label, sort, terminal] of PIPELINE) {
      db.run(
        `INSERT OR IGNORE INTO pipeline_stages (key, label, sort_order, is_terminal, is_active, color, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
        key, label, sort, terminal, terminal ? '#64748b' : '#2563eb', ts, ts,
      );
    }

    for (const [key, label, points, description] of WEIGHTS) {
      db.run(
        `INSERT OR IGNORE INTO scoring_weights (key, label, max_points, description, updated_at) VALUES (?, ?, ?, ?, ?)`,
        key, label, points, description, ts,
      );
    }

    for (const [key, name, description, tools, cfg] of AGENTS) {
      db.run(
        `INSERT OR IGNORE INTO agent_definitions
         (key, name, description, enabled, max_runs_per_hour, max_tool_calls, timeout_ms, allowed_tools_json, config_json, updated_at)
         VALUES (?, ?, ?, 1, 60, ?, 120000, ?, ?, ?)`,
        key, name, description, AGENT_MAX_TOOL_CALLS[key] || 12, json(tools), json(cfg), ts,
      );
    }

    for (const [offeringId, key, name, description, keywords, pitchAngle, priority] of OFFERINGS) {
      db.run(
        `INSERT INTO offerings (id, key, name, description, keywords_json, pitch_angle, priority, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?) ON CONFLICT(key) DO NOTHING`,
        offeringId, key, name, description, json(keywords), pitchAngle, priority, ts, ts,
      );
    }

    // Tool allowlists are code capabilities and must follow the implementation on upgrade.
    for (const [key, , , tools] of AGENTS) {
      db.run('UPDATE agent_definitions SET allowed_tools_json = ? WHERE key = ?', json(tools), key);
      db.run('UPDATE agent_definitions SET max_tool_calls = ? WHERE key = ? AND max_tool_calls = 12', AGENT_MAX_TOOL_CALLS[key] || 12, key);
    }

    for (const [key, name, category, perms, capability, notes] of INTEGRATIONS) {
      db.run(
        `INSERT OR IGNORE INTO integrations
         (key, name, category, status, enabled, config_json, capabilities_json, required_permissions_json, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, '{}', ?, ?, ?, ?, ?)`,
        key, name, category,
        key === 'linkedin' ? 'connected' : 'awaiting_credentials',
        key === 'linkedin' ? 1 : 0,
        json(key === 'search' ? ['search.web', 'search.maps'] : [capability]), json(perms), notes, ts, ts,
      );
    }

    const initialSettings = {
      'organization.name': '',
      'organization.website': '',
      'organization.country': 'CN',
      'organization.timezone': 'Asia/Shanghai',
      'organization.currency': 'USD',
      'outbound.enabled': false,
      'outbound.emergency_paused': false,
      'outreach.max_daily_global': 50,
      'outreach.require_human_approval': true,
      'outreach.auto_send_after_approval': false,
      'followup.enabled': false,
      'followup.days': [3, 7, 14],
      'research.daily_target_min': 25,
      'research.daily_target_max': 50,
      'research.auto_enabled': false,
      'conversation.auto_reply': false,
      'conversation.human_review_required': true,
      'quotes.require_approval': true,
      'quotes.max_auto_discount_pct': 0,
      'privacy.retention_days': 730,
      'security.session_hours': 12,
      'security.require_mfa': false,
      'setup.completed': false,
      'compliance.reviewed_at': null,
      'scoring.version': '1.0',
      'knowledge.current_approved_only': true,
      'ai.provider': '',
      'ai.model': '',
      'ai.temperature': 0.2,
      'ai.max_tokens': 1200,
      'alerts.email': '',
    };
    for (const [key, value] of Object.entries(initialSettings)) {
      db.run(
        `INSERT INTO settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, NULL)
         ON CONFLICT(key) DO NOTHING`,
        key, json(value), ts,
      );
    }

    for (const [key, value] of Object.entries({
      'outbound.paused': false,
      'outbound.paused_reason': null,
      'channel.disabled': [],
      'agents.disabled': [],
      'integrations.revoked': [],
      'campaigns.paused': [],
      'last_backup_at': null,
      'last_worker_run_at': null,
      'installation_id': id('inst'),
    })) {
      db.run('INSERT OR IGNORE INTO system_state (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, NULL)', key, json(value), ts);
    }
  });
}
