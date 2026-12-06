UPDATE scoring_weights
SET label = 'Relevance to target product scope and approved catalogue',
    description = 'Fit to the owner''s configured target offerings and approved catalogue products. Evidence confidence is kept separate.'
WHERE key = 'catalogue_relevance';
