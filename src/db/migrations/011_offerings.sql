CREATE TABLE offerings (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  keywords_json TEXT NOT NULL DEFAULT '[]',
  pitch_angle TEXT,
  priority INTEGER NOT NULL DEFAULT 50,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE company_offering_fit (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  offering_id TEXT NOT NULL REFERENCES offerings(id) ON DELETE CASCADE,
  fit TEXT NOT NULL CHECK (fit IN ('strong','possible','unknown','none')),
  confidence REAL NOT NULL DEFAULT 0,
  evidence_json TEXT NOT NULL DEFAULT '{}',
  evaluated_at TEXT NOT NULL,
  UNIQUE (company_id, offering_id)
);
CREATE INDEX idx_company_offering_fit ON company_offering_fit(company_id, fit);

ALTER TABLE sales_strategies ADD COLUMN offerings_json TEXT NOT NULL DEFAULT '[]';
