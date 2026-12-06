ALTER TABLE messages ADD COLUMN updated_at TEXT;
ALTER TABLE outbox_events ADD COLUMN updated_at TEXT;
UPDATE messages SET updated_at = created_at WHERE updated_at IS NULL;
UPDATE outbox_events SET updated_at = created_at WHERE updated_at IS NULL;
