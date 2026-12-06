ALTER TABLE contacts ADD COLUMN instagram_igsid TEXT;
CREATE INDEX idx_contacts_igsid ON contacts(instagram_igsid);
