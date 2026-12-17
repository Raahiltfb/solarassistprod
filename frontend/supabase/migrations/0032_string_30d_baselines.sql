-- Migration 0032: 30-day rolling active string baselines (I_mpp, V_mpp, P90_current)
-- and 7-day recurring structural shadow lookback RPC for Technical Intelligence.

ALTER TABLE public.strings
  ADD COLUMN IF NOT EXISTS historical_baseline_current_a numeric,
  ADD COLUMN IF NOT EXISTS historical_baseline_voltage_v numeric,
  ADD COLUMN IF NOT EXISTS historical_p90_current_a numeric,
  ADD COLUMN IF NOT EXISTS baseline_updated_at timestamptz;

-- 1. 30-day rolling active baseline RPC (excludes I <= 0.2A intervals so dead strings keep their true baseline)
CREATE OR REPLACE FUNCTION public.get_string_30d_baselines(p_string_ids uuid[])
RETURNS TABLE (
  string_id uuid,
  baseline_current_a numeric,
  p90_current_a numeric,
  max_current_a numeric,
  baseline_voltage_v numeric,
  active_samples integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH recent AS (
    SELECT
      st.string_id,
      COALESCE(st.current_a, 0)::numeric AS current_a,
      COALESCE(st.voltage_v, 0)::numeric AS voltage_v
    FROM public.string_telemetry st
    WHERE st.string_id = ANY(p_string_ids)
      AND st.timestamp >= (now() - interval '30 days')
      AND COALESCE(st.current_a, 0) > 0.2
  )
  SELECT
    r.string_id,
    ROUND(
      COALESCE(
        percentile_cont(0.5) WITHIN GROUP (ORDER BY r.current_a) FILTER (WHERE r.current_a >= 1.5),
        percentile_cont(0.5) WITHIN GROUP (ORDER BY r.current_a)
      )::numeric,
      2
    ) AS baseline_current_a,
    ROUND(
      (percentile_cont(0.9) WITHIN GROUP (ORDER BY r.current_a))::numeric,
      2
    ) AS p90_current_a,
    ROUND(MAX(r.current_a)::numeric, 2) AS max_current_a,
    ROUND(
      COALESCE(
        percentile_cont(0.5) WITHIN GROUP (ORDER BY r.voltage_v) FILTER (WHERE r.current_a >= 1.5 AND r.voltage_v > 50),
        percentile_cont(0.5) WITHIN GROUP (ORDER BY r.voltage_v) FILTER (WHERE r.voltage_v > 50),
        0
      )::numeric,
      1
    ) AS baseline_voltage_v,
    COUNT(*)::integer AS active_samples
  FROM recent r
  GROUP BY r.string_id;
$$;

-- 2. Batched refresher to persist 30-day rolling active baselines on public.strings
CREATE OR REPLACE FUNCTION public.refresh_string_30d_baselines(p_string_ids uuid[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  updated_count integer := 0;
BEGIN
  UPDATE public.strings s
  SET
    historical_baseline_current_a = b.baseline_current_a,
    historical_baseline_voltage_v = b.baseline_voltage_v,
    historical_p90_current_a = b.p90_current_a,
    baseline_updated_at = now()
  FROM public.get_string_30d_baselines(p_string_ids) b
  WHERE s.id = b.string_id;

  GET DIAGNOSTICS updated_count = ROW_COUNT;
  RETURN updated_count;
END;
$$;

-- 3. 7-day recurring shadow dip history RPC:
-- Returns per-(string_id, ist_date) brief (< 45 min) underperformance dips that auto-recovered on that day.
CREATE OR REPLACE FUNCTION public.get_string_7d_shadow_dips(p_string_ids uuid[])
RETURNS TABLE (
  string_id uuid,
  ist_date date,
  mid_ist_minute integer,
  duration_mins integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH target_invs AS (
    SELECT DISTINCT s.inverter_id
    FROM public.strings s
    WHERE s.id = ANY(p_string_ids)
  ),
  inv_strings AS (
    SELECT s.id AS string_id, s.inverter_id
    FROM public.strings s
    INNER JOIN target_invs ti ON ti.inverter_id = s.inverter_id
  ),
  raw_pts AS (
    SELECT
      st.string_id,
      ins.inverter_id,
      st.timestamp,
      (st.timestamp AT TIME ZONE 'Asia/Kolkata')::date AS ist_date,
      (EXTRACT(HOUR FROM (st.timestamp AT TIME ZONE 'Asia/Kolkata'))::int * 60
        + EXTRACT(MINUTE FROM (st.timestamp AT TIME ZONE 'Asia/Kolkata'))::int) AS ist_min,
      COALESCE(st.current_a, 0)::numeric AS current_a,
      COALESCE(st.voltage_v, 0)::numeric AS voltage_v
    FROM public.string_telemetry st
    INNER JOIN inv_strings ins ON ins.string_id = st.string_id
    WHERE st.timestamp >= (now() - interval '7 days')
  ),
  peer_stats AS (
    SELECT
      inverter_id,
      timestamp,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY current_a) FILTER (WHERE current_a > 0.2 AND voltage_v > 50) AS peer_curr,
      COUNT(*) FILTER (WHERE current_a > 0.2 AND voltage_v > 50) AS peer_cnt
    FROM raw_pts
    GROUP BY inverter_id, timestamp
  ),
  flagged AS (
    SELECT
      rp.string_id,
      rp.ist_date,
      rp.ist_min,
      rp.timestamp,
      (
        ps.peer_cnt >= 2
        AND ps.peer_curr >= 2.0
        AND rp.current_a > 0.2
        AND rp.current_a < 6.5
        AND (ps.peer_curr - rp.current_a) >= 1.8
        AND rp.current_a < 0.75 * ps.peer_curr
      ) AS is_dip,
      (
        ps.peer_cnt >= 2
        AND ps.peer_curr >= 2.0
        AND rp.current_a >= 0.80 * ps.peer_curr
      ) AS is_healthy
    FROM raw_pts rp
    INNER JOIN peer_stats ps
      ON ps.inverter_id = rp.inverter_id AND ps.timestamp = rp.timestamp
    WHERE rp.string_id = ANY(p_string_ids)
  ),
  daily_summary AS (
    SELECT
      f.string_id,
      f.ist_date,
      MIN(f.ist_min) FILTER (WHERE f.is_dip) AS first_dip_min,
      MAX(f.ist_min) FILTER (WHERE f.is_dip) AS last_dip_min,
      MAX(f.ist_min) FILTER (WHERE f.is_healthy) AS last_healthy_min,
      COUNT(*) FILTER (WHERE f.is_dip) AS dip_count
    FROM flagged f
    GROUP BY f.string_id, f.ist_date
  )
  SELECT
    ds.string_id,
    ds.ist_date,
    ((ds.first_dip_min + ds.last_dip_min) / 2)::integer AS mid_ist_minute,
    GREATEST(15, (ds.last_dip_min - ds.first_dip_min))::integer AS duration_mins
  FROM daily_summary ds
  WHERE ds.dip_count >= 1
    AND (ds.last_dip_min - ds.first_dip_min) < 45
    AND ds.last_healthy_min > ds.last_dip_min;
$$;
