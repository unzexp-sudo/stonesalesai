UPDATE markets
SET config_json = json_set(config_json, '$.cities', json('["Jakarta","Surabaya","Bandung","Medan"]')), updated_at = CURRENT_TIMESTAMP
WHERE code = 'ID' AND json_extract(config_json, '$.cities') IS NULL;

UPDATE markets
SET config_json = json_set(config_json, '$.cities', json('["Mumbai","Delhi","Bengaluru","Hyderabad","Pune"]')), updated_at = CURRENT_TIMESTAMP
WHERE code = 'IN' AND json_extract(config_json, '$.cities') IS NULL;
