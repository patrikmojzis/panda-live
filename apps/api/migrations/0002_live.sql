CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS live_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'stopped', 'failed')),
  title text,
  started_at timestamptz NOT NULL DEFAULT now(),
  stopped_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS live_sessions_user_started_idx
  ON live_sessions (user_id, started_at DESC);

CREATE TABLE IF NOT EXISTS live_transcript_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES live_sessions(id) ON DELETE CASCADE,
  sequence bigserial NOT NULL,
  type text NOT NULL CHECK (type IN ('transcript.segment', 'system.notice')),
  speaker_label text,
  text text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS live_transcript_events_session_sequence_idx
  ON live_transcript_events (session_id, sequence);

CREATE TABLE IF NOT EXISTS live_gateway_bindings (
  user_id text PRIMARY KEY,
  gateway_url text NOT NULL,
  client_id text NOT NULL,
  client_secret_ciphertext text NOT NULL,
  event_type text NOT NULL DEFAULT 'meeting.transcript',
  delivery text NOT NULL DEFAULT 'wake' CHECK (delivery IN ('queue', 'wake')),
  text_max_bytes integer NOT NULL DEFAULT 65536 CHECK (text_max_bytes > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
