-- SolarAssist Migration 0038: Adaptive Cleaning Scheduler, Structured Site DNA, Crew Pods & Standby Auto-Pivot
-- Additive, backward-compatible migration for algorithmic time-budgeted VRP scheduling,
-- zero-domino spillover buffers, T-24h pre-flight confirmation, and GPS duration self-calibration.

BEGIN;

-- 1. Structured operational constraints & friction tracking on public.cleaning_locations
ALTER TABLE public.cleaning_locations
  ADD COLUMN IF NOT EXISTS has_sprinklers boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS dry_clean_approved boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS equipment_staged boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_standby_eligible boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS estimated_wash_mins integer,
  ADD COLUMN IF NOT EXISTS setup_overhead_mins integer NOT NULL DEFAULT 35,
  ADD COLUMN IF NOT EXISTS corridor_tag text,
  ADD COLUMN IF NOT EXISTS gate_contact_name text,
  ADD COLUMN IF NOT EXISTS gate_contact_phone text,
  ADD COLUMN IF NOT EXISTS gate_rejection_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_gate_rejection_weekday integer;

-- 2. Structured operational constraints & friction tracking on public.sites
ALTER TABLE public.sites
  ADD COLUMN IF NOT EXISTS has_sprinklers boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS dry_clean_approved boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS equipment_staged boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_standby_eligible boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS estimated_wash_mins integer,
  ADD COLUMN IF NOT EXISTS setup_overhead_mins integer NOT NULL DEFAULT 35,
  ADD COLUMN IF NOT EXISTS corridor_tag text,
  ADD COLUMN IF NOT EXISTS gate_contact_name text,
  ADD COLUMN IF NOT EXISTS gate_contact_phone text,
  ADD COLUMN IF NOT EXISTS gate_rejection_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_gate_rejection_weekday integer;

CREATE INDEX IF NOT EXISTS idx_sites_corridor_tag ON public.sites(corridor_tag) WHERE corridor_tag IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sites_standby_eligible ON public.sites(is_standby_eligible) WHERE is_standby_eligible = true;
CREATE INDEX IF NOT EXISTS idx_cleaning_locations_corridor_tag ON public.cleaning_locations(corridor_tag) WHERE corridor_tag IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cleaning_locations_standby ON public.cleaning_locations(is_standby_eligible) WHERE is_standby_eligible = true;

-- 3. Crew Pod Isolation & Shift Capacity on public.technician_teams
ALTER TABLE public.technician_teams
  ADD COLUMN IF NOT EXISTS team_pod_type text NOT NULL DEFAULT 'core_amc',
  ADD COLUMN IF NOT EXISTS daily_shift_mins integer NOT NULL DEFAULT 420,
  ADD COLUMN IF NOT EXISTS buffer_reserve_pct numeric(4,2) NOT NULL DEFAULT 0.15;

DO $$ BEGIN
  ALTER TABLE public.technician_teams
    ADD CONSTRAINT check_technician_teams_pod_type
    CHECK (team_pod_type IN ('core_amc', 'heavy_ci', 'trial_overflow', 'pune_regional'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_technician_teams_pod_type ON public.technician_teams(team_pod_type);

-- Auto-tag any existing Pune teams as pune_regional without overwriting customized values
UPDATE public.technician_teams
SET team_pod_type = 'pune_regional'
WHERE team_pod_type = 'core_amc'
  AND (
    lower(name) LIKE '%pune%'
    OR lower(name) LIKE '%pcmc%'
    OR lower(coalesce(base_address, '')) LIKE '%pune%'
  );

-- 4. Pre-Flight Confirmation, Trial Flag & Standby Reroute Lineage on public.cleaning_visits
ALTER TABLE public.cleaning_visits
  ADD COLUMN IF NOT EXISTS pre_visit_confirmed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS pre_visit_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS is_trial_one_off boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS rerouted_from_visit_id uuid REFERENCES public.cleaning_visits(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_cleaning_visits_preflight
  ON public.cleaning_visits(scheduled_date, pre_visit_confirmed)
  WHERE scheduled_date IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_cleaning_visits_rerouted_from
  ON public.cleaning_visits(rerouted_from_visit_id)
  WHERE rerouted_from_visit_id IS NOT NULL;

COMMIT;

NOTIFY pgrst, 'reload schema';
