-- Stone Intelligence AI — initial schema.
-- All timestamps are ISO-8601 UTC strings. Money is stored in integer minor units.
PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','manager','sales','analyst','viewer')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  ip TEXT,
  user_agent TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expiry ON sessions(expires_at);

CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('admin','manager','sales','analyst','viewer')),
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  expires_at TEXT,
  revoked_at TEXT
);

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  actor_name TEXT,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  before_json TEXT,
  after_json TEXT,
  ip TEXT,
  request_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_created ON audit_log(created_at DESC);
CREATE INDEX idx_audit_entity ON audit_log(entity_type, entity_id);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

CREATE TABLE integrations (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'not_configured'
    CHECK (status IN ('not_configured','awaiting_credentials','awaiting_approval','awaiting_subscription','configured','connected','tested','operational','error','disabled')),
  enabled INTEGER NOT NULL DEFAULT 0,
  config_json TEXT NOT NULL DEFAULT '{}',
  secrets_enc TEXT,
  last_tested_at TEXT,
  last_test_ok INTEGER,
  last_error TEXT,
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  required_permissions_json TEXT NOT NULL DEFAULT '[]',
  docs_url TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE markets (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  currency TEXT NOT NULL,
  languages_json TEXT NOT NULL,
  timezone TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 50,
  config_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE country_policies (
  id TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES markets(code),
  channel TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','disabled')),
  requires_consent INTEGER NOT NULL DEFAULT 1,
  requires_optin INTEGER NOT NULL DEFAULT 1,
  lawful_basis TEXT,
  quiet_hours_json TEXT NOT NULL DEFAULT '{}',
  daily_cap INTEGER NOT NULL DEFAULT 10,
  review_status TEXT NOT NULL DEFAULT 'draft',
  notes TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (country_code, channel)
);

CREATE TABLE channel_policies (
  channel TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  automation_level TEXT NOT NULL DEFAULT 'human_assisted'
    CHECK (automation_level IN ('disabled','human_assisted','approval_required','autonomous')),
  requires_optin INTEGER NOT NULL DEFAULT 1,
  requires_template INTEGER NOT NULL DEFAULT 0,
  response_window_hours INTEGER,
  daily_cap INTEGER NOT NULL DEFAULT 10,
  hourly_cap INTEGER NOT NULL DEFAULT 5,
  max_followups INTEGER NOT NULL DEFAULT 3,
  followup_days_json TEXT NOT NULL DEFAULT '[3,7,14]',
  notes TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE consent_records (
  id TEXT PRIMARY KEY,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('granted','withdrawn','unknown')),
  basis TEXT,
  source TEXT,
  evidence TEXT,
  captured_at TEXT NOT NULL,
  expires_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_consent_contact ON consent_records(contact_id, channel, captured_at DESC);

CREATE TABLE suppressions (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('contact','company','email','domain','phone','global')),
  value TEXT NOT NULL,
  reason TEXT NOT NULL,
  source TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT
);
CREATE INDEX idx_suppressions_lookup ON suppressions(scope, value, active);

CREATE TABLE campaigns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','paused','stopped','complete')),
  countries_json TEXT NOT NULL DEFAULT '[]',
  channels_json TEXT NOT NULL DEFAULT '[]',
  daily_limit INTEGER NOT NULL DEFAULT 25,
  per_country_json TEXT NOT NULL DEFAULT '{}',
  followup_json TEXT NOT NULL DEFAULT '{"days":[3,7,14]}',
  target_daily INTEGER NOT NULL DEFAULT 25,
  require_approval INTEGER NOT NULL DEFAULT 1,
  starts_at TEXT,
  ends_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  trading_name TEXT,
  country_code TEXT NOT NULL,
  city TEXT,
  address TEXT,
  website TEXT,
  domain TEXT,
  category TEXT,
  business_type TEXT,
  description TEXT,
  size_band TEXT,
  employees_estimate INTEGER,
  revenue_estimate_cents INTEGER,
  revenue_currency TEXT,
  verification_status TEXT NOT NULL DEFAULT 'unverified'
    CHECK (verification_status IN ('unverified','pending','verified','failed')),
  verification_notes TEXT,
  evidence_confidence REAL NOT NULL DEFAULT 0,
  qualification_status TEXT NOT NULL DEFAULT 'unqualified'
    CHECK (qualification_status IN ('unqualified','qualifying','qualified','disqualified')),
  lead_score INTEGER NOT NULL DEFAULT 0,
  score_confidence REAL NOT NULL DEFAULT 0,
  score_breakdown_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked','archived')),
  source_type TEXT,
  source_url TEXT,
  assigned_to TEXT REFERENCES users(id),
  tags_json TEXT NOT NULL DEFAULT '[]',
  last_researched_at TEXT,
  next_research_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX idx_companies_country ON companies(country_code);
CREATE INDEX idx_companies_domain ON companies(domain);
CREATE INDEX idx_companies_name ON companies(normalized_name);
CREATE INDEX idx_companies_score ON companies(lead_score DESC);
CREATE INDEX idx_companies_status ON companies(status);

CREATE TABLE company_aliases (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  alias TEXT NOT NULL,
  normalized_alias TEXT NOT NULL,
  source TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_aliases_normalized ON company_aliases(normalized_alias);

CREATE TABLE sources (
  id TEXT PRIMARY KEY,
  url TEXT,
  title TEXT,
  publisher TEXT,
  source_type TEXT NOT NULL,
  retrieved_at TEXT NOT NULL,
  content_hash TEXT,
  excerpt TEXT,
  reliability TEXT NOT NULL DEFAULT 'medium' CHECK (reliability IN ('high','medium','low')),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_sources_url ON sources(url);

CREATE TABLE evidence (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  contact_id TEXT,
  entity_type TEXT NOT NULL DEFAULT 'company',
  entity_id TEXT,
  claim_type TEXT NOT NULL,
  claim TEXT NOT NULL,
  classification TEXT NOT NULL DEFAULT 'inferred' CHECK (classification IN ('confirmed','inferred','unknown')),
  confidence REAL NOT NULL DEFAULT 0.5,
  source_id TEXT REFERENCES sources(id),
  observed_at TEXT NOT NULL,
  created_by_agent TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_evidence_company ON evidence(company_id, claim_type);

CREATE TABLE contacts (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  position TEXT,
  department TEXT,
  role_type TEXT NOT NULL DEFAULT 'other'
    CHECK (role_type IN ('owner','procurement','management','sales','technical','other')),
  email TEXT,
  phone TEXT,
  whatsapp TEXT,
  linkedin_url TEXT,
  instagram TEXT,
  language TEXT,
  timezone TEXT,
  country_code TEXT,
  source_url TEXT,
  classification TEXT NOT NULL DEFAULT 'inferred' CHECK (classification IN ('confirmed','inferred','unknown')),
  confidence REAL NOT NULL DEFAULT 0.5,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','unsuitable','do_not_contact','bounced')),
  is_primary INTEGER NOT NULL DEFAULT 0,
  opt_out_at TEXT,
  last_contacted_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_contacts_company ON contacts(company_id);
CREATE INDEX idx_contacts_email ON contacts(email);
CREATE INDEX idx_contacts_phone ON contacts(phone);

CREATE TABLE contact_evidence (
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL REFERENCES evidence(id) ON DELETE CASCADE,
  PRIMARY KEY (contact_id, evidence_id)
);

CREATE TABLE research_runs (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  agent_run_id TEXT,
  agent_key TEXT NOT NULL,
  status TEXT NOT NULL,
  query TEXT,
  findings_json TEXT NOT NULL DEFAULT '{}',
  sources_count INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  error TEXT
);

CREATE TABLE import_records (
  id TEXT PRIMARY KEY,
  company_id TEXT REFERENCES companies(id) ON DELETE CASCADE,
  market_code TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'company' CHECK (scope IN ('company','market')),
  product_description TEXT,
  hs_code TEXT,
  origin_country TEXT,
  exporter_name TEXT,
  import_date TEXT,
  shipment_frequency TEXT,
  quantity REAL,
  quantity_unit TEXT,
  value_cents INTEGER,
  currency TEXT,
  source_id TEXT REFERENCES sources(id),
  classification TEXT NOT NULL DEFAULT 'confirmed' CHECK (classification IN ('confirmed','inferred','unknown')),
  confidence REAL NOT NULL DEFAULT 0.6,
  data_coverage TEXT,
  notes TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_import_company ON import_records(company_id);
CREATE INDEX idx_import_market ON import_records(market_code, hs_code);

CREATE TABLE market_trade_stats (
  id TEXT PRIMARY KEY,
  market_code TEXT NOT NULL REFERENCES markets(code),
  hs_code TEXT,
  product_description TEXT,
  period TEXT NOT NULL,
  value_cents INTEGER,
  currency TEXT,
  quantity REAL,
  quantity_unit TEXT,
  source_id TEXT REFERENCES sources(id),
  created_at TEXT NOT NULL
);

CREATE TABLE scoring_weights (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  max_points INTEGER NOT NULL,
  description TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE lead_scores (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  total INTEGER NOT NULL,
  breakdown_json TEXT NOT NULL,
  evidence_confidence REAL NOT NULL,
  weights_version TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE pipeline_stages (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  is_terminal INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  color TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE opportunities (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  stage_key TEXT NOT NULL REFERENCES pipeline_stages(key),
  value_cents INTEGER,
  currency TEXT,
  requirements TEXT,
  next_action TEXT,
  next_action_at TEXT,
  probability INTEGER,
  owner_user_id TEXT REFERENCES users(id),
  source TEXT,
  lost_reason TEXT,
  won_at TEXT,
  lost_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_opps_stage ON opportunities(stage_key);
CREATE INDEX idx_opps_company ON opportunities(company_id);

CREATE TABLE opportunity_contacts (
  opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  role TEXT,
  PRIMARY KEY (opportunity_id, contact_id)
);

CREATE TABLE activities (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  company_id TEXT,
  contact_id TEXT,
  opportunity_id TEXT,
  type TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  summary TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_activities_entity ON activities(entity_type, entity_id, occurred_at DESC);
CREATE INDEX idx_activities_company ON activities(company_id, occurred_at DESC);

CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  channel TEXT NOT NULL,
  external_thread_id TEXT,
  subject TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','pending','closed','snoozed')),
  language TEXT,
  assigned_to TEXT REFERENCES users(id),
  ai_enabled INTEGER NOT NULL DEFAULT 1,
  last_inbound_at TEXT,
  last_outbound_at TEXT,
  last_message_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (channel, external_thread_id)
);
CREATE INDEX idx_conversations_status ON conversations(status, last_message_at DESC);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('inbound','outbound')),
  external_id TEXT,
  idempotency_key TEXT UNIQUE,
  from_address TEXT,
  to_address TEXT,
  subject TEXT,
  body TEXT,
  body_html TEXT,
  original_language TEXT,
  translated_body TEXT,
  status TEXT NOT NULL,
  delivery_status TEXT,
  read_status TEXT,
  error TEXT,
  sent_at TEXT,
  received_at TEXT,
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_messages_conversation ON messages(conversation_id, created_at);

CREATE TABLE message_attachments (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  document_id TEXT,
  filename TEXT,
  mime TEXT,
  size_bytes INTEGER,
  external_url TEXT
);

CREATE TABLE channel_accounts (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  name TEXT NOT NULL,
  integration_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unconfigured',
  config_json TEXT NOT NULL DEFAULT '{}',
  daily_limit INTEGER NOT NULL DEFAULT 20,
  sent_today INTEGER NOT NULL DEFAULT 0,
  day_key TEXT,
  last_sent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  channel TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en',
  country_code TEXT,
  subject TEXT,
  body TEXT NOT NULL,
  variables_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','archived')),
  version INTEGER NOT NULL DEFAULT 1,
  approved_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE policy_decisions (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  channel TEXT,
  country_code TEXT,
  contact_id TEXT,
  company_id TEXT,
  allowed INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  reasons_json TEXT NOT NULL DEFAULT '[]',
  rule_version TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_policy_decisions_created ON policy_decisions(created_at DESC);

CREATE TABLE outreach (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  campaign_id TEXT REFERENCES campaigns(id) ON DELETE SET NULL,
  channel TEXT NOT NULL,
  template_id TEXT REFERENCES templates(id),
  conversation_id TEXT,
  message_id TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','pending_approval','queued','scheduled','sent','failed','cancelled','blocked')),
  scheduled_at TEXT,
  sent_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  policy_decision_id TEXT REFERENCES policy_decisions(id),
  approved_by TEXT,
  approved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_outreach_due ON outreach(status, scheduled_at);
CREATE INDEX idx_outreach_contact ON outreach(contact_id, created_at DESC);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  requested_by_agent TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','expired')),
  reason TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  decided_by TEXT,
  decided_at TEXT,
  notes TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_approvals_status ON approvals(status, created_at DESC);

CREATE TABLE agent_definitions (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  max_runs_per_hour INTEGER NOT NULL DEFAULT 60,
  max_tool_calls INTEGER NOT NULL DEFAULT 12,
  timeout_ms INTEGER NOT NULL DEFAULT 120000,
  allowed_tools_json TEXT NOT NULL DEFAULT '[]',
  config_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE agent_runs (
  id TEXT PRIMARY KEY,
  agent_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running','completed','failed','blocked')),
  trigger TEXT NOT NULL,
  input_json TEXT NOT NULL DEFAULT '{}',
  output_json TEXT,
  error TEXT,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  cost_micros INTEGER NOT NULL DEFAULT 0,
  retries INTEGER NOT NULL DEFAULT 0,
  parent_run_id TEXT,
  timeout_ms INTEGER,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  created_by TEXT
);
CREATE INDEX idx_agent_runs_agent ON agent_runs(agent_key, started_at DESC);

CREATE TABLE agent_decisions (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  agent_key TEXT NOT NULL,
  decision TEXT NOT NULL,
  rationale TEXT,
  confidence REAL,
  entity_type TEXT,
  entity_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','running','completed','failed','dead','cancelled')),
  priority INTEGER NOT NULL DEFAULT 50,
  run_after TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  locked_at TEXT,
  locked_by TEXT,
  last_error TEXT,
  idempotency_key TEXT UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_jobs_due ON jobs(status, run_after, priority);

CREATE TABLE outbox_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processing','processed','failed','dead')),
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TEXT NOT NULL,
  processed_at TEXT,
  error TEXT,
  idempotency_key TEXT UNIQUE,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_outbox_due ON outbox_events(status, available_at);

CREATE TABLE webhook_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  external_id TEXT,
  signature_valid INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received','processed','failed','ignored')),
  error TEXT,
  received_at TEXT NOT NULL,
  processed_at TEXT,
  UNIQUE (provider, external_id)
);

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'uploaded'
    CHECK (status IN ('uploaded','extracting','extracted','needs_review','approved','rejected','failed')),
  version INTEGER NOT NULL DEFAULT 1,
  supersedes_id TEXT REFERENCES documents(id),
  doc_type TEXT NOT NULL DEFAULT 'other'
    CHECK (doc_type IN ('catalogue','price_list','company_info','technical','terms','other')),
  confidentiality TEXT NOT NULL DEFAULT 'internal'
    CHECK (confidentiality IN ('public','internal','confidential','restricted')),
  language TEXT,
  uploaded_by TEXT,
  approved_by TEXT,
  approved_at TEXT,
  extracted_text TEXT,
  extraction_meta_json TEXT NOT NULL DEFAULT '{}',
  extraction_confidence REAL NOT NULL DEFAULT 0,
  is_current INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX idx_documents_current ON documents(is_current, doc_type);
CREATE INDEX idx_documents_sha ON documents(sha256);

CREATE TABLE document_chunks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  content TEXT NOT NULL,
  tokens INTEGER NOT NULL,
  hash TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_chunks_doc ON document_chunks(document_id);

CREATE VIRTUAL TABLE document_fts USING fts5(
  document_id UNINDEXED,
  chunk_id UNINDEXED,
  title,
  content,
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TABLE document_conflicts (
  id TEXT PRIMARY KEY,
  field TEXT NOT NULL,
  document_a_id TEXT REFERENCES documents(id),
  document_b_id TEXT REFERENCES documents(id),
  values_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','ignored')),
  resolution TEXT,
  resolved_by TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE products (
  id TEXT PRIMARY KEY,
  sku TEXT,
  name TEXT NOT NULL,
  category TEXT,
  description TEXT,
  specs_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','archived')),
  source_document_id TEXT REFERENCES documents(id),
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_products_status ON products(status);

CREATE TABLE product_specs (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  unit TEXT,
  source_document_id TEXT REFERENCES documents(id),
  confidence REAL NOT NULL DEFAULT 0.5,
  created_at TEXT NOT NULL
);

CREATE TABLE price_lists (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  valid_from TEXT,
  valid_to TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','archived')),
  document_id TEXT REFERENCES documents(id),
  customer_company_id TEXT REFERENCES companies(id),
  notes TEXT,
  approved_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE prices (
  id TEXT PRIMARY KEY,
  price_list_id TEXT NOT NULL REFERENCES price_lists(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  min_quantity REAL NOT NULL DEFAULT 1,
  unit_price_cents INTEGER NOT NULL,
  internal_cost_cents INTEGER,
  floor_price_cents INTEGER,
  max_discount_pct REAL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','archived')),
  valid_from TEXT,
  valid_to TEXT,
  source_document_id TEXT REFERENCES documents(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_prices_lookup ON prices(price_list_id, product_id, min_quantity);

CREATE TABLE quotations (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  company_id TEXT NOT NULL REFERENCES companies(id),
  contact_id TEXT REFERENCES contacts(id),
  opportunity_id TEXT REFERENCES opportunities(id),
  currency TEXT NOT NULL,
  incoterm TEXT,
  validity_date TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','pending_approval','approved','sent','accepted','rejected','expired','cancelled')),
  subtotal_cents INTEGER NOT NULL DEFAULT 0,
  discount_cents INTEGER NOT NULL DEFAULT 0,
  total_cents INTEGER NOT NULL DEFAULT 0,
  internal_cost_cents INTEGER,
  notes TEXT,
  terms TEXT,
  approval_id TEXT REFERENCES approvals(id),
  created_by TEXT,
  approved_by TEXT,
  approved_at TEXT,
  sent_at TEXT,
  public_token TEXT UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE quotation_items (
  id TEXT PRIMARY KEY,
  quotation_id TEXT NOT NULL REFERENCES quotations(id) ON DELETE CASCADE,
  product_id TEXT REFERENCES products(id),
  description TEXT NOT NULL,
  quantity REAL NOT NULL,
  unit_price_cents INTEGER NOT NULL,
  discount_pct REAL NOT NULL DEFAULT 0,
  line_total_cents INTEGER NOT NULL,
  internal_cost_cents INTEGER,
  source_price_id TEXT REFERENCES prices(id)
);

CREATE TABLE learning_outcomes (
  id TEXT PRIMARY KEY,
  company_id TEXT,
  contact_id TEXT,
  opportunity_id TEXT,
  country_code TEXT,
  company_type TEXT,
  channel TEXT,
  language TEXT,
  lead_score INTEGER,
  evidence_confidence REAL,
  outcome TEXT NOT NULL,
  reason TEXT,
  value_cents INTEGER,
  currency TEXT,
  margin_cents INTEGER,
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE recommendations (
  id TEXT PRIMARY KEY,
  area TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '{}',
  confidence REAL,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','accepted','dismissed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE alerts (
  id TEXT PRIMARY KEY,
  severity TEXT NOT NULL CHECK (severity IN ('info','warning','critical')),
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
  created_at TEXT NOT NULL,
  acknowledged_by TEXT,
  acknowledged_at TEXT,
  resolved_at TEXT
);
CREATE INDEX idx_alerts_status ON alerts(status, created_at DESC);

CREATE TABLE system_state (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

CREATE TABLE backup_runs (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT,
  status TEXT NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL
);
