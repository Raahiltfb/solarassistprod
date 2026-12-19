-- Migration 0034: Fast per-string recent telemetry RPC for Fleet & Site Technical Intelligence
-- Eliminates PostgREST's 1,000-row cap truncation across large fleets so EVERY string gets full
-- multi-interval history (>= 4 intervals / 60+ mins) for disconnect and underperformance detection.

CREATE OR REPLACE FUNCTION public.get_recent_string_telemetry(
  p_string_ids uuid[],
  p_per_string integer DEFAULT 16,
  p_since timestamptz DEFAULT (now() - interval '36 hours')
)
RETURNS TABLE (
  string_id uuid,
  "timestamp" timestamptz,
  voltage_v numeric,
  current_a numeric,
  power_kw numeric,
  status text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    st.string_id,
    st."timestamp",
    st.voltage_v,
    st.current_a,
    st.power_kw,
    st.status
  FROM unnest(p_string_ids) AS u(sid)
  CROSS JOIN LATERAL (
    SELECT
      t.string_id,
      t."timestamp",
      t.voltage_v,
      t.current_a,
      t.power_kw,
      t.status
    FROM public.string_telemetry t
    WHERE t.string_id = u.sid
      AND t."timestamp" >= p_since
    ORDER BY t."timestamp" DESC
    LIMIT LEAST(GREATEST(p_per_string, 1), 100)
  ) st;
$$;

GRANT EXECUTE ON FUNCTION public.get_recent_string_telemetry(uuid[], integer, timestamptz) TO authenticated, service_role;
