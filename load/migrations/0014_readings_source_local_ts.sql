-- The device's own wall-clock time for readings whose source gives no zone
-- (FreeStyle Libre CSV "Device Timestamp"). ts is derived from it with the
-- zone picked at upload, which can differ between uploads; this column is
-- what the source said, and is how a re-upload finds the rows it replaces
-- (extract/libre/import.ts).
-- NULL for every source that sends real instants.
ALTER TABLE timeseries.readings ADD COLUMN IF NOT EXISTS source_local_ts TIMESTAMP;

CREATE INDEX IF NOT EXISTS readings_source_local_ts_idx
  ON timeseries.readings (user_id, source_provider, source_local_ts)
  WHERE source_local_ts IS NOT NULL;
