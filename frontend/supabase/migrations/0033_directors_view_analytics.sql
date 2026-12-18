-- Migration 0033: Director's View Historical Analytics Infrastructure
-- 1. Daily per-inverter telemetry rollup table (sub-50ms historical queries across months/FY)
--    Explicitly distinguishes active generation, actual zero generation, offline intervals, and missing telemetry.
-- 2. Automatic AFTER INSERT trigger on public.telemetry to keep rollups permanently in sync.
-- 3. Historical team_id snapshot column on public.cleaning_logs for immutable team attribution.

CREATE TABLE IF NOT EXISTS public.inverter_daily_telemetry (
  inverter_id uuid NOT NULL REFERENCES public.inverters(id) ON DELETE CASCADE,
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  date_ist date NOT NULL,
  generation_kwh numeric NOT NULL DEFAULT 0,
  peak_ac_power_kw numeric NOT NULL DEFAULT 0,
  avg_ac_power_kw numeric NOT NULL DEFAULT 0,
  sample_count integer NOT NULL DEFAULT 0,
  online_samples integer NOT NULL DEFAULT 0,
  offline_samples integer NOT NULL DEFAULT 0,
  max_temp_c numeric,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (inverter_id, date_ist)
);

CREATE INDEX IF NOT EXISTS idx_inv_daily_tel_site_date
  ON public.inverter_daily_telemetry (site_id, date_ist DESC);

CREATE INDEX IF NOT EXISTS idx_inv_daily_tel_date
  ON public.inverter_daily_telemetry (date_ist DESC);

ALTER TABLE public.inverter_daily_telemetry ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow authenticated read inverter_daily_telemetry" ON public.inverter_daily_telemetry;
CREATE POLICY "Allow authenticated read inverter_daily_telemetry"
  ON public.inverter_daily_telemetry
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.sites s
      JOIN public.profiles p ON p.id = auth.uid()
      WHERE s.id = inverter_daily_telemetry.site_id
        AND (
          p.role = 'super_admin'
          OR s.org_id = p.org_id
          OR s.client_id = p.id
          OR s.client_org_id = p.org_id
        )
    )
  );

-- Preserve immutable team attribution on cleaning_logs even if technician team assignments change later
ALTER TABLE public.cleaning_logs
  ADD COLUMN IF NOT EXISTS team_id uuid REFERENCES public.technician_teams(id) ON DELETE SET NULL;

UPDATE public.cleaning_logs cl
SET team_id = cv.assigned_team_id
FROM public.cleaning_visits cv
WHERE cl.cleaning_visit_id = cv.id
  AND cl.team_id IS NULL
  AND cv.assigned_team_id IS NOT NULL;

-- Real-time AFTER INSERT trigger on public.telemetry to maintain inverter_daily_telemetry incrementally
CREATE OR REPLACE FUNCTION public.trg_sync_inverter_daily_telemetry()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_site_id uuid;
  v_date_ist date;
  v_gen numeric;
  v_pac numeric;
  v_is_online integer;
  v_is_offline integer;
BEGIN
  SELECT site_id INTO v_site_id FROM public.inverters WHERE id = NEW.inverter_id;
  IF v_site_id IS NULL THEN
    RETURN NEW;
  END IF;

  v_date_ist := (NEW.timestamp AT TIME ZONE 'Asia/Kolkata')::date;
  v_gen := GREATEST(0, COALESCE(NEW.daily_generation_kwh, NEW.energy_kwh, 0));
  v_pac := GREATEST(0, COALESCE(NEW.ac_power_kw, 0));
  v_is_online := CASE
    WHEN COALESCE(NEW.online_status, false) = true OR v_pac > 0.05 OR v_gen > 0 THEN 1
    ELSE 0
  END;
  v_is_offline := CASE
    WHEN v_is_online = 0 THEN 1
    ELSE 0
  END;

  INSERT INTO public.inverter_daily_telemetry (
    inverter_id, site_id, date_ist,
    generation_kwh, peak_ac_power_kw, avg_ac_power_kw,
    sample_count, online_samples, offline_samples, max_temp_c, updated_at
  )
  VALUES (
    NEW.inverter_id, v_site_id, v_date_ist,
    v_gen, v_pac, v_pac,
    1, v_is_online, v_is_offline, NEW.temperature_c, now()
  )
  ON CONFLICT (inverter_id, date_ist) DO UPDATE SET
    generation_kwh = GREATEST(inverter_daily_telemetry.generation_kwh, EXCLUDED.generation_kwh),
    peak_ac_power_kw = GREATEST(inverter_daily_telemetry.peak_ac_power_kw, EXCLUDED.peak_ac_power_kw),
    avg_ac_power_kw = ROUND(
      (
        (inverter_daily_telemetry.avg_ac_power_kw * inverter_daily_telemetry.sample_count + EXCLUDED.avg_ac_power_kw)
        / GREATEST(1, inverter_daily_telemetry.sample_count + 1)
      )::numeric,
      3
    ),
    sample_count = inverter_daily_telemetry.sample_count + 1,
    online_samples = inverter_daily_telemetry.online_samples + EXCLUDED.online_samples,
    offline_samples = inverter_daily_telemetry.offline_samples + EXCLUDED.offline_samples,
    max_temp_c = CASE
      WHEN EXCLUDED.max_temp_c IS NULL THEN inverter_daily_telemetry.max_temp_c
      WHEN inverter_daily_telemetry.max_temp_c IS NULL THEN EXCLUDED.max_temp_c
      ELSE GREATEST(inverter_daily_telemetry.max_temp_c, EXCLUDED.max_temp_c)
    END,
    updated_at = now();

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_telemetry_daily_rollup ON public.telemetry;
CREATE TRIGGER trg_telemetry_daily_rollup
  AFTER INSERT ON public.telemetry
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_sync_inverter_daily_telemetry();

-- Batched historical backfill RPC for 1 inverter over a date window
CREATE OR REPLACE FUNCTION public.backfill_inverter_daily_telemetry(
  p_inverter_id uuid,
  p_start_ts timestamptz DEFAULT '2024-01-01T00:00:00Z'::timestamptz,
  p_end_ts timestamptz DEFAULT now()
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_site_id uuid;
  v_count integer := 0;
BEGIN
  SELECT site_id INTO v_site_id FROM public.inverters WHERE id = p_inverter_id;
  IF v_site_id IS NULL THEN
    RETURN 0;
  END IF;

  INSERT INTO public.inverter_daily_telemetry (
    inverter_id, site_id, date_ist,
    generation_kwh, peak_ac_power_kw, avg_ac_power_kw,
    sample_count, online_samples, offline_samples, max_temp_c, updated_at
  )
  SELECT
    t.inverter_id,
    v_site_id,
    (t.timestamp AT TIME ZONE 'Asia/Kolkata')::date AS date_ist,
    ROUND(MAX(GREATEST(0, COALESCE(t.daily_generation_kwh, t.energy_kwh, 0)))::numeric, 2) AS generation_kwh,
    ROUND(MAX(GREATEST(0, COALESCE(t.ac_power_kw, 0)))::numeric, 2) AS peak_ac_power_kw,
    ROUND(AVG(GREATEST(0, COALESCE(t.ac_power_kw, 0)))::numeric, 3) AS avg_ac_power_kw,
    COUNT(*)::integer AS sample_count,
    COUNT(*) FILTER (WHERE COALESCE(t.online_status, false) = true OR COALESCE(t.ac_power_kw, 0) > 0.05 OR COALESCE(t.daily_generation_kwh, t.energy_kwh, 0) > 0)::integer AS online_samples,
    COUNT(*) FILTER (WHERE COALESCE(t.online_status, false) = false AND COALESCE(t.ac_power_kw, 0) <= 0.05 AND COALESCE(t.daily_generation_kwh, t.energy_kwh, 0) <= 0)::integer AS offline_samples,
    MAX(t.temperature_c) AS max_temp_c,
    now()
  FROM public.telemetry t
  WHERE t.inverter_id = p_inverter_id
    AND t.timestamp >= p_start_ts
    AND t.timestamp <= p_end_ts
  GROUP BY t.inverter_id, (t.timestamp AT TIME ZONE 'Asia/Kolkata')::date
  ON CONFLICT (inverter_id, date_ist) DO UPDATE SET
    generation_kwh = EXCLUDED.generation_kwh,
    peak_ac_power_kw = EXCLUDED.peak_ac_power_kw,
    avg_ac_power_kw = EXCLUDED.avg_ac_power_kw,
    sample_count = EXCLUDED.sample_count,
    online_samples = EXCLUDED.online_samples,
    offline_samples = EXCLUDED.offline_samples,
    max_temp_c = EXCLUDED.max_temp_c,
    updated_at = now();

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
