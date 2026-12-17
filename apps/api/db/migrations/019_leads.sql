-- Leads: prospects captured through a coach's public lead form or added
-- manually. A lead becomes a client only through the existing invitation flow;
-- no email automation or payment is attached to lead capture.

CREATE TYPE lead_status AS ENUM ('NEW', 'CONTACTED', 'QUALIFIED', 'CONVERTED', 'LOST');

CREATE TABLE lead_forms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coach_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  -- Unguessable identifier used in the public form link.
  public_id text NOT NULL UNIQUE CHECK (public_id ~ '^[A-Za-z0-9_-]{16,64}$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  headline text NOT NULL CHECK (char_length(headline) BETWEEN 2 AND 160),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  ask_phone boolean NOT NULL DEFAULT false,
  ask_goal boolean NOT NULL DEFAULT true,
  confirmation_message text NOT NULL DEFAULT 'Thanks! Your coach will be in touch soon.'
    CHECK (char_length(confirmation_message) BETWEEN 2 AND 500),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lead_forms_coach_created_idx ON lead_forms(coach_id, created_at DESC);

CREATE TABLE leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coach_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  form_id uuid REFERENCES lead_forms(id) ON DELETE RESTRICT,
  source text NOT NULL CHECK (source IN ('FORM', 'MANUAL')),
  full_name text NOT NULL CHECK (char_length(full_name) BETWEEN 2 AND 120),
  email citext NOT NULL CHECK (char_length(email) <= 254),
  phone text CHECK (phone IS NULL OR char_length(phone) BETWEEN 3 AND 40),
  goal text NOT NULL DEFAULT '' CHECK (char_length(goal) <= 1000),
  message text NOT NULL DEFAULT '' CHECK (char_length(message) <= 2000),
  status lead_status NOT NULL DEFAULT 'NEW',
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 4000),
  invitation_id uuid UNIQUE REFERENCES client_invitations(id) ON DELETE RESTRICT,
  status_changed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT leads_source_form CHECK ((source = 'FORM') = (form_id IS NOT NULL)),
  CONSTRAINT leads_converted_invitation CHECK ((status = 'CONVERTED') = (invitation_id IS NOT NULL))
);
CREATE INDEX leads_coach_status_created_idx ON leads(coach_id, status, created_at DESC);
CREATE INDEX leads_form_idx ON leads(form_id) WHERE form_id IS NOT NULL;
-- One open lead per email per coach: repeat submissions update it instead of
-- creating duplicates.
CREATE UNIQUE INDEX leads_open_email_idx ON leads(coach_id, email) WHERE status IN ('NEW', 'CONTACTED', 'QUALIFIED');
