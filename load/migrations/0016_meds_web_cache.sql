-- Cache for public medicine references fetched on demand: FDA drug labels
-- (openFDA) and PubMed searches and abstracts. Keys: "fda:…", "pmq:…", "pm:…".
-- Only drug names and search terms are sent out, never health data.
CREATE TABLE IF NOT EXISTS meds.web_cache (
  key         TEXT PRIMARY KEY,
  data        JSONB NOT NULL,
  fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Labels picked before the single-ingredient fix (combination labels).
DELETE FROM meds.web_cache WHERE key LIKE 'fda:%';
