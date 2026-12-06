UPDATE offerings
SET keywords_json = '["aluminium","aluminum","facade","facades","curtain wall","window","windows","door","doors","glazing","profile","profiles","building systems","aluminium systems","aluminum systems"]',
    updated_at = CURRENT_TIMESTAMP
WHERE key = 'aluminium_building_systems'
  AND keywords_json NOT LIKE '%building systems%';
