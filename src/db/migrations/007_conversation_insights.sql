CREATE TABLE conversation_insights (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id TEXT,
  intent TEXT NOT NULL,
  language TEXT,
  confidence REAL,
  requires_human INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_insights_intent ON conversation_insights(intent, created_at DESC);
