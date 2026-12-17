CREATE TABLE coach_team_members (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,
  coach_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  permissions text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','SUSPENDED','REMOVED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (user_id <> coach_id)
);
CREATE INDEX coach_team_owner_idx ON coach_team_members(coach_id);
