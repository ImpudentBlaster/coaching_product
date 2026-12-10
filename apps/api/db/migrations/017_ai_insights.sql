CREATE TABLE coach_ai_settings (
  coach_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  encrypted_api_key bytea NOT NULL,
  encryption_iv bytea NOT NULL,
  encryption_tag bytea NOT NULL,
  model text NOT NULL DEFAULT 'gpt-4o-mini',
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE client_ai_insights (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coach_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  insight text NOT NULL CHECK (length(insight) <= 8000),
  sources jsonb NOT NULL DEFAULT '[]',
  model text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX client_ai_insights_owner_idx ON client_ai_insights(coach_id, client_id, created_at DESC);
