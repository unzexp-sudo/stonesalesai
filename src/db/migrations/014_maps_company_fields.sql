ALTER TABLE companies ADD COLUMN phone TEXT;
ALTER TABLE companies ADD COLUMN maps_url TEXT;
ALTER TABLE companies ADD COLUMN rating REAL;
ALTER TABLE companies ADD COLUMN review_count INTEGER;
ALTER TABLE companies ADD COLUMN google_place_id TEXT;
CREATE INDEX idx_companies_place_id ON companies(google_place_id);

UPDATE integrations
SET capabilities_json = '["search.web","search.maps"]',
    notes = 'Choose Serper.dev (recommended low-cost Google Search + Maps), Brave, Google CSE, SerpAPI or Bing. Serper provides both organic web and Google Maps keyword discovery. No provider is connected until the owner supplies a key and a real test passes.'
WHERE key = 'search';

UPDATE integrations
SET notes = 'Licensed shipment/trade data only. A Serper search key does NOT belong here and does not provide company-level import records. Upload licensed CSV data or configure a trade-data subscription.'
WHERE key = 'trade_data';
