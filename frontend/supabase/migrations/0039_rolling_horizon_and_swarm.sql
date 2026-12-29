-- SolarAssist Migration 0039: 7-Day Rolling Horizon, Soft Commitment Windows & All-Crew Swarm Days
-- Additive, backward-compatible columns on public.cleaning_visits and public.cleaning_locations.

BEGIN;

ALTER TABLE public.cleaning_visits
  ADD COLUMN IF NOT EXISTS window_start_date date,
  ADD COLUMN IF NOT EXISTS window_end_date date,
  ADD COLUMN IF NOT EXISTS requires_all_region_teams boolean NOT NULL DEFAULT false;

ALTER TABLE public.cleaning_locations
  ADD COLUMN IF NOT EXISTS requires_all_region_teams boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_cleaning_visits_soft_window
  ON public.cleaning_visits(window_start_date, window_end_date)
  WHERE window_start_date IS NOT NULL OR window_end_date IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_cleaning_visits_swarm
  ON public.cleaning_visits(requires_all_region_teams)
  WHERE requires_all_region_teams = true;

COMMIT;

NOTIFY pgrst, 'reload schema';
