ALTER TABLE client_ai_insights
  ADD COLUMN source_hash text;

CREATE INDEX client_ai_insights_cache_idx
  ON client_ai_insights(coach_id, client_id, source_hash, created_at DESC);
