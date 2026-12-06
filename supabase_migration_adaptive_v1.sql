-- ============================================================================
-- ASMAE SCHOOL (v2.2) — Phase 2-A Idempotent Supabase SQL Migration
-- Purpose:
--   1. Create dedicated `public.adaptive_traces` table for Adaptive Learning Engine logs.
--   2. Add `policy_version` and `policy_snapshot` columns to `public.sessions`.
--   3. Create indexes for fast queries by child, objective, composite key, session, and turn.
-- Note: Safe to run multiple times (idempotent via IF NOT EXISTS).
-- ============================================================================

BEGIN;

-- 1. Create dedicated `public.adaptive_traces` table
CREATE TABLE IF NOT EXISTS public.adaptive_traces (
  trace_id TEXT PRIMARY KEY,
  turn_id TEXT NOT NULL,
  observation_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  child_id TEXT NOT NULL,
  child_alias TEXT NOT NULL,
  activity_id TEXT NOT NULL,
  variation TEXT NOT NULL,
  step_id INTEGER NOT NULL,
  objective_id TEXT NOT NULL,
  composite_key TEXT NOT NULL,
  policy_version TEXT NOT NULL DEFAULT 'POLICY-v1.0-DEFAULT',
  policy_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  observed_behavior TEXT NOT NULL,
  communication_channels JSONB NOT NULL DEFAULT '[]'::jsonb,
  primary_communication_channel TEXT NOT NULL,
  response_independence TEXT NOT NULL,
  support_types JSONB NOT NULL DEFAULT '[]'::jsonb,
  primary_support_type TEXT NOT NULL,
  child_requests JSONB NOT NULL DEFAULT '[]'::jsonb,
  sensory_context JSONB NOT NULL DEFAULT '[]'::jsonb,
  evidence_record JSONB NOT NULL DEFAULT '{}'::jsonb,
  suggested_objective_achieved BOOLEAN NOT NULL DEFAULT false,
  objective_achieved BOOLEAN NOT NULL DEFAULT false,
  teacher_overrode_achievement BOOLEAN NOT NULL DEFAULT false,
  triggered_rule_id TEXT NOT NULL,
  secondary_rule_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  recommended_ui_supports JSONB NOT NULL DEFAULT '[]'::jsonb,
  recommended_linguistic_strategy TEXT,
  rule_based_reason TEXT NOT NULL,
  teacher_decision TEXT NOT NULL DEFAULT 'pending',
  applied_ui_supports JSONB NOT NULL DEFAULT '[]'::jsonb,
  applied_linguistic_strategy TEXT,
  displayed_prompt_text TEXT NOT NULL,
  prompt_source TEXT NOT NULL,
  linguistic_change_note TEXT,
  parent_turn_id TEXT,
  next_turn_outcome TEXT NOT NULL DEFAULT 'pending',
  wait_elapsed_sec INTEGER NOT NULL DEFAULT 0,
  reference_wait_time_sec INTEGER NOT NULL DEFAULT 10,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Ensure any newly added columns exist if the table was created earlier
ALTER TABLE public.adaptive_traces
  ADD COLUMN IF NOT EXISTS secondary_rule_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS policy_version TEXT NOT NULL DEFAULT 'POLICY-v1.0-DEFAULT',
  ADD COLUMN IF NOT EXISTS policy_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS parent_turn_id TEXT,
  ADD COLUMN IF NOT EXISTS next_turn_outcome TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS teacher_overrode_achievement BOOLEAN NOT NULL DEFAULT false;

-- 2. Add policy tracking columns to `public.sessions`
ALTER TABLE public.sessions
  ADD COLUMN IF NOT EXISTS policy_version TEXT DEFAULT 'POLICY-v1.0-DEFAULT',
  ADD COLUMN IF NOT EXISTS policy_snapshot JSONB DEFAULT '{}'::jsonb;

-- 3. Create idempotent indexes for research & runtime queries
CREATE INDEX IF NOT EXISTS idx_adaptive_traces_child_id
  ON public.adaptive_traces (child_id);

CREATE INDEX IF NOT EXISTS idx_adaptive_traces_objective_id
  ON public.adaptive_traces (objective_id);

CREATE INDEX IF NOT EXISTS idx_adaptive_traces_composite_key
  ON public.adaptive_traces (composite_key);

CREATE INDEX IF NOT EXISTS idx_adaptive_traces_session_id
  ON public.adaptive_traces (session_id);

CREATE INDEX IF NOT EXISTS idx_adaptive_traces_turn_id
  ON public.adaptive_traces (turn_id);

CREATE INDEX IF NOT EXISTS idx_adaptive_traces_parent_turn_id
  ON public.adaptive_traces (parent_turn_id);

CREATE INDEX IF NOT EXISTS idx_adaptive_traces_child_objective
  ON public.adaptive_traces (child_id, objective_id, created_at DESC);

COMMIT;
