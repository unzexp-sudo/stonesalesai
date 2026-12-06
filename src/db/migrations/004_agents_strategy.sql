CREATE TABLE sales_strategies (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  approach TEXT NOT NULL,
  rationale TEXT,
  evidence_ids_json TEXT NOT NULL DEFAULT '[]',
  contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  channel TEXT,
  language TEXT,
  message_angle TEXT,
  documents_json TEXT NOT NULL DEFAULT '[]',
  next_step TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','superseded')),
  created_by_agent TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_strategies_company ON sales_strategies(company_id, created_at DESC);

CREATE TABLE market_briefs (
  id TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES markets(code),
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  opportunities_json TEXT NOT NULL DEFAULT '[]',
  buyer_segments_json TEXT NOT NULL DEFAULT '[]',
  sources_json TEXT NOT NULL DEFAULT '[]',
  gaps_json TEXT NOT NULL DEFAULT '[]',
  confidence REAL NOT NULL DEFAULT 0.3,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','reviewed','archived')),
  created_by_agent TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE agent_escalations (
  id TEXT PRIMARY KEY,
  agent_key TEXT NOT NULL,
  run_id TEXT,
  company_id TEXT,
  contact_id TEXT,
  severity TEXT NOT NULL DEFAULT 'warning',
  reason TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
  created_at TEXT NOT NULL,
  resolved_by TEXT,
  resolved_at TEXT
);
