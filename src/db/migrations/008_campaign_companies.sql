CREATE TABLE campaign_companies (
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT 'queued',
  added_at TEXT NOT NULL,
  PRIMARY KEY (campaign_id, company_id)
);
CREATE INDEX idx_campaign_companies ON campaign_companies(campaign_id, state);
