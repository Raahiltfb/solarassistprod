-- ============================================================================
-- Migration 0035: Comprehensive Pre-Launch Security Hardening (FINAL)
-- ============================================================================
-- IMPORTANT DEPLOYMENT & SAFETY NOTES:
--   * DO NOT apply to production before completing the staging verification
--     matrix and deploying the compatible frontend build first.
--   * DEPLOYMENT ORDER:
--       1. Deploy the updated Next.js frontend FIRST (adds /api/storage/media
--          authorized signed-URL proxy, updates all photo uploaders to write
--          org-prefixed paths, and rewrites legacy + new solar-uploads URLs
--          to short-lived signed URLs).
--       2. Apply this migration to Staging and run the staging security &
--          compatibility test matrix.
--       3. Apply this migration to Production during a maintenance window.
--   * TRANSACTIONAL & NON-DESTRUCTIVE:
--       - Executes atomically inside BEGIN ... COMMIT.
--       - Drops NO business tables, deletes NO business rows, truncates
--         nothing, and does NOT modify OEM credentials, pg_cron jobs, or
--         the poll-oem Edge Function.
--   * OPERATIONS THAT CANNOT BE AUTOMATICALLY ROLLED BACK AFTER COMMIT:
--       1. Dropping exec_sql, exec_sql_query, exec_query, and
--          test_telemetry_analytics is permanent unless manually recreated
--          (intentionally irreversible P0 remediation).
--       2. Setting storage.buckets.public = false on 'solar-uploads' stops
--          all anonymous /storage/v1/object/public/solar-uploads/* requests
--          immediately upon commit. Rolling back requires manually setting
--          public = true and recreating legacy storage policies.
--
-- SUMMARY OF REMEDIATIONS (Verified against live pg_class, pg_proc,
-- pg_trigger, pg_policies, storage.buckets, and application call sites):
--   1. Drops arbitrary-SQL execution RPCs (exec_sql, exec_sql_query,
--      exec_query) and debug RPC (test_telemetry_analytics).
--   2. Introduces public.is_trusted_service_caller() and
--      public.is_same_demo_boundary(uuid) so NO function or trigger ever
--      treats a missing auth.uid() (which also occurs for anon) as authorized.
--   3. Preserves EXACT return types, argument types, and defaults on all 6
--      telemetry RPCs (get_recent_string_telemetry, get_string_30d_baselines,
--      get_string_7d_shadow_dips, get_telemetry_analytics,
--      get_latest_telemetry, get_monthly_telemetry) while enforcing strict
--      tenant + client + Demo Org isolation inside every function body,
--      fixing search_path = public, revoking PUBLIC/anon EXECUTE, and
--      locking mutation RPCs (backfill_inverter_daily_telemetry,
--      refresh_string_30d_baselines) strictly to service_role.
--   4. Hardens all 40 public tables: dynamically drops all legacy PERMISSIVE
--      policies to prevent PostgreSQL OR-policy bypasses, enables RLS on all
--      40 tables (including sync_runs without disrupting poll-oem service_role
--      distributed locking), upgrades isolate_demo_org_profiles to ALL cmds,
--      and recreates clean, workflow-verified TO authenticated policies.
--   5. Enforces future-proof JSONB whitelist BEFORE UPDATE triggers on
--      cleaning_visits, cleaning_visit_items, work_orders, and sites;
--      explicitly attaches trg_work_orders_role_guards to public.work_orders;
--      hardens profiles privilege-column guard and ticket/work-order triggers
--      to use is_trusted_service_caller().
--   6. Makes storage bucket 'solar-uploads' PRIVATE (public = false) with a
--      10 MB size ceiling, strict raster-image MIME allowlist, deterministic
--      sweep of all legacy storage policies, and strict org-prefixed
--      storage.objects RLS policies (blocking anonymous access, cross-org
--      access, bucket enumeration, and technician/client overwrites/deletes).
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. P0 EMERGENCY: Drop Arbitrary SQL Execution & Debug RPCs (CVSS 10.0)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.exec_sql(text);
DROP FUNCTION IF EXISTS public.exec_sql_query(text);
DROP FUNCTION IF EXISTS public.exec_query(text);
DROP FUNCTION IF EXISTS public.test_telemetry_analytics(uuid[], timestamptz, timestamptz, numeric);

-- ----------------------------------------------------------------------------
-- 2. Trusted Caller, Demo Boundary, and Authoritative Site Access Helpers
-- ----------------------------------------------------------------------------

-- 2a. Explicit trusted service-caller check:
--     Returns TRUE ONLY for Supabase service_role PostgREST JWTs OR direct
--     postgres/supabase_admin sessions (e.g. migrations, pg_cron, triggers).
--     NEVER returns TRUE for anon or authenticated PostgREST callers!
CREATE OR REPLACE FUNCTION public.is_trusted_service_caller()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    COALESCE(auth.role(), '') = 'service_role'
    OR (
      session_user IN ('postgres', 'supabase_admin', 'service_role')
      AND COALESCE(auth.role(), '') NOT IN ('anon', 'authenticated')
    );
$$;

REVOKE ALL ON FUNCTION public.is_trusted_service_caller() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_trusted_service_caller() TO authenticated, service_role;

-- 2b. Symmetric Demo Org boundary wall:
--     Demo Org ('d0000000-0000-4000-a000-000000000001') can NEVER access
--     production data, and production users (including super_admin and
--     org_id-NULL clients) can NEVER cross into Demo Org data.
CREATE OR REPLACE FUNCTION public.is_same_demo_boundary(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.is_trusted_service_caller()
    OR (
      auth.uid() IS NOT NULL
      AND (
        (
          p_org_id = 'd0000000-0000-4000-a000-000000000001'::uuid
          AND public.current_org() = 'd0000000-0000-4000-a000-000000000001'::uuid
        )
        OR (
          p_org_id IS DISTINCT FROM 'd0000000-0000-4000-a000-000000000001'::uuid
          AND public.current_org() IS DISTINCT FROM 'd0000000-0000-4000-a000-000000000001'::uuid
        )
      )
    );
$$;

REVOKE ALL ON FUNCTION public.is_same_demo_boundary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_same_demo_boundary(uuid) TO authenticated, service_role;

-- 2c. Authoritative site access helper (EPC orgs, client orgs, individual
--     client_id owners, society approver clients, Demo Org wall, super_admin)
CREATE OR REPLACE FUNCTION public.can_access_site(p_site_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.is_trusted_service_caller()
    OR (
      auth.uid() IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM public.sites s
        WHERE s.id = p_site_id
          AND public.is_same_demo_boundary(s.org_id)
          AND (
            public.is_super_admin()
            OR (
              public.current_role() <> 'client'
              AND public.current_org() IS NOT NULL
              AND s.org_id = public.current_org()
            )
            OR (
              public.current_org() IS NOT NULL
              AND s.client_org_id = public.current_org()
            )
            OR s.client_id = auth.uid()
            OR (
              public.current_role() = 'client'
              AND s.cleaning_location_id IS NOT NULL
              AND EXISTS (
                SELECT 1
                FROM public.cleaning_locations cl
                WHERE cl.id = s.cleaning_location_id
                  AND cl.approver_client_id = auth.uid()
              )
            )
          )
      )
    );
$$;

REVOKE ALL ON FUNCTION public.can_access_site(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_site(uuid) TO authenticated, service_role;

-- 2d. Tighten EXECUTE grants on existing auth helper functions (revoke PUBLIC/anon)
REVOKE ALL ON FUNCTION public.current_org() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_org() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public."current_role"() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public."current_role"() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_super_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_super_admin() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_senior_technician() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_senior_technician() TO authenticated, service_role;

-- Harden search_path on existing trigger functions that lacked a fixed search_path
ALTER FUNCTION public.trg_update_site_cleaning_state() SET search_path = public;
ALTER FUNCTION public.protect_site_org_id() SET search_path = public;

-- Revoke unnecessary PUBLIC/anon direct EXECUTE on trigger functions
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.protect_site_org_id() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_auto_assign_senior_technician() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_block_auto_junior_technical_wo() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_enforce_technician_wo_immutability() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_enforce_ticket_role_guards() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_enforce_work_order_role_guards() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_sync_inverter_daily_telemetry() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_update_site_cleaning_state() FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3. P0 EMERGENCY: Tenant-Scoped Telemetry RPCs & Exact Signature Preservation
-- ----------------------------------------------------------------------------

-- 3a. Lock administrative/mutation telemetry RPCs strictly to service_role ONLY
REVOKE ALL ON FUNCTION public.backfill_inverter_daily_telemetry(uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.backfill_inverter_daily_telemetry(uuid, timestamptz, timestamptz) TO service_role;

REVOKE ALL ON FUNCTION public.refresh_string_30d_baselines(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_string_30d_baselines(uuid[]) TO service_role;

-- 3b. get_recent_string_telemetry — exact live signature & defaults preserved
CREATE OR REPLACE FUNCTION public.get_recent_string_telemetry(
  p_string_ids uuid[],
  p_per_string integer DEFAULT 16,
  p_since timestamptz DEFAULT (now() - '36:00:00'::interval)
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
  FROM (
    SELECT str.id
    FROM public.strings str
    JOIN public.inverters i ON i.id = str.inverter_id
    WHERE str.id = ANY(p_string_ids)
      AND public.can_access_site(i.site_id)
  ) AS authorized_s
  CROSS JOIN LATERAL (
    SELECT
      t.string_id,
      t."timestamp",
      t.voltage_v,
      t.current_a,
      t.power_kw,
      t.status
    FROM public.string_telemetry t
    WHERE t.string_id = authorized_s.id
      AND t."timestamp" >= p_since
    ORDER BY t."timestamp" DESC
    LIMIT LEAST(GREATEST(COALESCE(p_per_string, 16), 1), 100)
  ) AS st;
$$;

REVOKE ALL ON FUNCTION public.get_recent_string_telemetry(uuid[], integer, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_recent_string_telemetry(uuid[], integer, timestamptz) TO authenticated, service_role;

-- 3c. get_string_30d_baselines — exact live return type (active_samples integer)
--     and median baseline math preserved, with explicit can_access_site() guard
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
    JOIN public.strings str ON str.id = st.string_id
    JOIN public.inverters i ON i.id = str.inverter_id
    WHERE st.string_id = ANY(p_string_ids)
      AND st.timestamp >= (now() - interval '30 days')
      AND COALESCE(st.current_a, 0) > 0.2
      AND public.can_access_site(i.site_id)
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

REVOKE ALL ON FUNCTION public.get_string_30d_baselines(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_string_30d_baselines(uuid[]) TO authenticated, service_role;

-- 3d. get_string_7d_shadow_dips — exact live signature & logic preserved,
--     explicit can_access_site() guard in authorized_input CTE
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
  WITH authorized_input AS (
    SELECT s.id AS string_id, s.inverter_id
    FROM public.strings s
    JOIN public.inverters i ON i.id = s.inverter_id
    WHERE s.id = ANY(p_string_ids)
      AND public.can_access_site(i.site_id)
  ),
  target_invs AS (
    SELECT DISTINCT inverter_id
    FROM authorized_input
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
    INNER JOIN authorized_input ai ON ai.string_id = rp.string_id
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

REVOKE ALL ON FUNCTION public.get_string_7d_shadow_dips(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_string_7d_shadow_dips(uuid[]) TO authenticated, service_role;

-- 3e. get_telemetry_analytics — exact live signature & return type preserved,
--     explicit can_access_site() filter + fixed search_path = public
CREATE OR REPLACE FUNCTION public.get_telemetry_analytics(
  p_inverter_ids uuid[],
  p_range text,
  p_start_date timestamptz,
  p_end_date timestamptz,
  p_total_capacity numeric DEFAULT 1.0
)
RETURNS TABLE (
  "timestamp" text,
  power numeric,
  generation numeric,
  specific_yield numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_capacity numeric;
  v_authorized_ids uuid[];
BEGIN
  v_capacity := COALESCE(NULLIF(p_total_capacity, 0), 1.0);

  SELECT array_agg(i.id)
  INTO v_authorized_ids
  FROM public.inverters i
  WHERE i.id = ANY(p_inverter_ids)
    AND public.can_access_site(i.site_id);

  IF v_authorized_ids IS NULL OR cardinality(v_authorized_ids) = 0 THEN
    RETURN;
  END IF;

  IF p_range = 'today' THEN
    RETURN QUERY
    WITH inv_bucket AS (
      SELECT
        date_trunc('hour', t.timestamp) +
        (floor(extract(minute FROM t.timestamp) / 15) * 15 || ' minutes')::interval AS b_time,
        t.inverter_id,
        AVG(t.ac_power_kw) AS inv_power,
        MAX(t.daily_generation_kwh) AS inv_gen
      FROM public.telemetry t
      WHERE t.inverter_id = ANY(v_authorized_ids)
        AND t.timestamp >= p_start_date
        AND t.timestamp <= p_end_date
      GROUP BY 1, 2
    ),
    site_bucket AS (
      SELECT
        to_char(b_time, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS b_time_str,
        COALESCE(SUM(inv_power), 0) AS site_power,
        COALESCE(SUM(inv_gen), 0) AS site_gen
      FROM inv_bucket
      GROUP BY 1
    )
    SELECT
      b_time_str AS "timestamp",
      ROUND(site_power::numeric, 2) AS power,
      ROUND(site_gen::numeric, 2) AS generation,
      ROUND((site_gen / v_capacity)::numeric, 2) AS specific_yield
    FROM site_bucket
    ORDER BY b_time_str ASC;

  ELSIF p_range = 'week' OR p_range = 'month' THEN
    RETURN QUERY
    WITH inv_daily AS (
      SELECT
        to_char(t.timestamp, 'YYYY-MM-DD') AS day_str,
        t.inverter_id,
        MAX(t.daily_generation_kwh) AS max_gen
      FROM public.telemetry t
      WHERE t.inverter_id = ANY(v_authorized_ids)
        AND t.timestamp >= p_start_date
        AND t.timestamp <= p_end_date
      GROUP BY 1, 2
    ),
    day_summary AS (
      SELECT
        day_str,
        COALESCE(SUM(max_gen), 0) AS day_gen
      FROM inv_daily
      GROUP BY 1
    )
    SELECT
      (d.day_str || 'T12:00:00Z') AS "timestamp",
      0::numeric AS power,
      ROUND(d.day_gen::numeric, 1) AS generation,
      ROUND((d.day_gen / v_capacity)::numeric, 2) AS specific_yield
    FROM day_summary d
    ORDER BY d.day_str ASC;

  ELSE -- 'year' or 'lifetime'
    RETURN QUERY
    WITH inv_daily AS (
      SELECT
        to_char(t.timestamp, 'YYYY-MM') AS month_str,
        to_char(t.timestamp, 'YYYY-MM-DD') AS day_str,
        t.inverter_id,
        MAX(t.daily_generation_kwh) AS max_gen
      FROM public.telemetry t
      WHERE t.inverter_id = ANY(v_authorized_ids)
        AND t.timestamp >= p_start_date
        AND t.timestamp <= p_end_date
      GROUP BY 1, 2, 3
    ),
    month_summary AS (
      SELECT
        month_str,
        COALESCE(SUM(max_gen), 0) AS month_gen
      FROM inv_daily
      GROUP BY 1
    )
    SELECT
      (m.month_str || '-01T12:00:00Z') AS "timestamp",
      0::numeric AS power,
      ROUND(m.month_gen::numeric, 1) AS generation,
      ROUND((m.month_gen / v_capacity)::numeric, 2) AS specific_yield
    FROM month_summary m
    ORDER BY m.month_str ASC;

  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.get_telemetry_analytics(uuid[], text, timestamptz, timestamptz, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_telemetry_analytics(uuid[], text, timestamptz, timestamptz, numeric) TO authenticated, service_role;

-- 3f. get_latest_telemetry — exact live signature & return type, SECURITY INVOKER
--     + explicit can_access_site() defense-in-depth in body + fixed search_path
CREATE OR REPLACE FUNCTION public.get_latest_telemetry(inverter_ids uuid[])
RETURNS SETOF public.telemetry
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT t.*
  FROM (
    SELECT i.id
    FROM public.inverters i
    WHERE i.id = ANY(inverter_ids)
      AND public.can_access_site(i.site_id)
  ) AS inv
  CROSS JOIN LATERAL (
    SELECT *
    FROM public.telemetry
    WHERE inverter_id = inv.id
    ORDER BY timestamp DESC
    LIMIT 1
  ) t;
$$;

REVOKE ALL ON FUNCTION public.get_latest_telemetry(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_latest_telemetry(uuid[]) TO authenticated, service_role;

-- 3g. get_monthly_telemetry — exact live signature & return type, SECURITY INVOKER
--     + explicit can_access_site() defense-in-depth in body + fixed search_path
CREATE OR REPLACE FUNCTION public.get_monthly_telemetry(
  p_inverter_ids uuid[],
  p_start_date timestamptz,
  p_end_date timestamptz
)
RETURNS TABLE (
  day date,
  inverter_id uuid,
  daily_generation_kwh numeric,
  peak_ac_power_kw numeric,
  avg_ac_power_kw numeric,
  sample_count bigint
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH authorized_invs AS (
    SELECT i.id
    FROM public.inverters i
    WHERE i.id = ANY(p_inverter_ids)
      AND public.can_access_site(i.site_id)
  )
  SELECT
    DATE(t.timestamp AT TIME ZONE 'Asia/Kolkata') AS day,
    t.inverter_id,
    COALESCE(
      NULLIF(MAX(t.daily_generation_kwh), 0),
      NULLIF(MAX(t.total_generation_kwh) - MIN(t.total_generation_kwh), 0),
      MAX(t.daily_generation_kwh),
      0
    ) AS daily_generation_kwh,
    MAX(t.ac_power_kw) AS peak_ac_power_kw,
    AVG(t.ac_power_kw) AS avg_ac_power_kw,
    COUNT(*) AS sample_count
  FROM public.telemetry t
  INNER JOIN authorized_invs ai ON ai.id = t.inverter_id
  WHERE t.timestamp >= p_start_date
    AND t.timestamp <= p_end_date
  GROUP BY DATE(t.timestamp AT TIME ZONE 'Asia/Kolkata'), t.inverter_id
  ORDER BY day ASC;
$$;

REVOKE ALL ON FUNCTION public.get_monthly_telemetry(uuid[], timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_monthly_telemetry(uuid[], timestamptz, timestamptz) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 4. Deterministic Sweep of ALL Leftover PERMISSIVE Policies on All 40 Tables
-- ----------------------------------------------------------------------------
-- Eliminates every legacy, Studio-created, or TO public PERMISSIVE policy
-- across all 40 public tables so PostgreSQL cannot OR-combine an old policy
-- with the hardened policies below.
-- Existing RESTRICTIVE isolate_demo_org_* policies are preserved (and
-- isolate_demo_org_profiles is upgraded from SELECT-only to ALL below).
DO $$
DECLARE
  pol record;
  v_tables text[] := ARRAY[
    'organizations',
    'profiles',
    'sites',
    'inverters',
    'strings',
    'telemetry',
    'string_telemetry',
    'inverter_daily_telemetry',
    'alerts',
    'tickets',
    'ticket_activity',
    'ticket_attachments',
    'maintenance_remarks',
    'work_orders',
    'cleaning_locations',
    'cleaning_logs',
    'cleaning_plans',
    'cleaning_plan_assignments',
    'cleaning_visits',
    'cleaning_visit_items',
    'site_cleaning_rules',
    'technician_teams',
    'technician_team_members',
    'daily_routes',
    'route_stops',
    'work_order_notifications',
    'user_notifications',
    'client_notice_reads',
    'uploads',
    'oem_integrations',
    'oem_station_mappings',
    'meters',
    'meter_readings',
    'contracts',
    'sla_policies',
    'billing_invoices',
    'inventory_items',
    'inventory_transactions',
    'monthly_report_records',
    'sync_runs'
  ];
BEGIN
  FOR pol IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND permissive = 'PERMISSIVE'
      AND tablename = ANY(v_tables)
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I;', pol.policyname, pol.schemaname, pol.tablename);
  END LOOP;
END;
$$;

-- Ensure RLS is enabled on ALL 40 public tables (including sync_runs!)
-- Note: service_role bypasses RLS automatically in Supabase, so poll-oem
-- distributed locking, heartbeats, and run tracking on sync_runs are preserved.
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inverters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.strings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telemetry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.string_telemetry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inverter_daily_telemetry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ticket_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ticket_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.maintenance_remarks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cleaning_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cleaning_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cleaning_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cleaning_plan_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cleaning_visits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cleaning_visit_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_cleaning_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.technician_teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.technician_team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.route_stops ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_order_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_notice_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.oem_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.oem_station_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meter_readings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sla_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monthly_report_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_runs ENABLE ROW LEVEL SECURITY;

-- Upgrade isolate_demo_org_profiles from SELECT-only to ALL commands
DROP POLICY IF EXISTS isolate_demo_org_profiles ON public.profiles;
CREATE POLICY isolate_demo_org_profiles ON public.profiles
  AS RESTRICTIVE
  FOR ALL TO authenticated
  USING (id = auth.uid() OR public.is_same_demo_boundary(org_id))
  WITH CHECK (id = auth.uid() OR public.is_same_demo_boundary(org_id));

-- ----------------------------------------------------------------------------
-- 5. Recreate Complete, Workflow-Verified TO authenticated Policies (40 Tables)
-- ----------------------------------------------------------------------------

-- 5.1 organizations
CREATE POLICY org_select ON public.organizations
  FOR SELECT TO authenticated
  USING (
    public.is_same_demo_boundary(id)
    AND (
      public.is_super_admin()
      OR id = public.current_org()
      OR EXISTS (
        SELECT 1 FROM public.sites s
        WHERE s.org_id = organizations.id
          AND public.can_access_site(s.id)
      )
    )
  );

CREATE POLICY org_manage ON public.organizations
  FOR ALL TO authenticated
  USING (public.is_super_admin() AND public.is_same_demo_boundary(id))
  WITH CHECK (public.is_super_admin() AND public.is_same_demo_boundary(id));

-- 5.2 profiles (supports org_id-NULL individual clients & approvers safely)
CREATE POLICY profile_self_select ON public.profiles
  FOR SELECT TO authenticated
  USING (
    id = auth.uid()
    OR (
      public.is_same_demo_boundary(org_id)
      AND (
        public.is_super_admin()
        OR (
          public.current_role() <> 'client'
          AND public.current_org() IS NOT NULL
          AND org_id = public.current_org()
        )
        OR (
          public.current_role() IN ('epc_admin', 'senior_technician')
          AND role = 'client'
          AND (
            EXISTS (
              SELECT 1 FROM public.sites s
              WHERE s.client_id = profiles.id
                AND s.org_id = public.current_org()
                AND public.is_same_demo_boundary(s.org_id)
            )
            OR EXISTS (
              SELECT 1 FROM public.cleaning_locations cl
              WHERE cl.approver_client_id = profiles.id
                AND cl.org_id = public.current_org()
                AND public.is_same_demo_boundary(cl.org_id)
            )
          )
        )
      )
    )
  );

CREATE POLICY profile_admin_insert ON public.profiles
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (
        public.current_role() = 'epc_admin'
        AND role IN ('senior_technician', 'technician', 'client')
        AND (
          (public.current_org() IS NOT NULL AND org_id = public.current_org())
          OR (
            role = 'client'
            AND org_id IS NULL
            AND public.current_org() IS DISTINCT FROM 'd0000000-0000-4000-a000-000000000001'::uuid
          )
        )
      )
    )
  );

CREATE POLICY profile_self_update ON public.profiles
  FOR UPDATE TO authenticated
  USING (
    id = auth.uid()
    OR (public.is_super_admin() AND public.is_same_demo_boundary(org_id))
  )
  WITH CHECK (
    id = auth.uid()
    OR (public.is_super_admin() AND public.is_same_demo_boundary(org_id))
  );

-- 5.3 sites (tech update limited strictly to last_cleaned_on via trigger below)
CREATE POLICY sites_select ON public.sites
  FOR SELECT TO authenticated
  USING (public.can_access_site(id));

CREATE POLICY sites_manage ON public.sites
  FOR ALL TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  )
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  );

CREATE POLICY sites_tech_update ON public.sites
  FOR UPDATE TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND org_id = public.current_org()
    AND public.current_role() = 'technician'
  )
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND org_id = public.current_org()
    AND public.current_role() = 'technician'
  );

-- 5.4 inverters
CREATE POLICY inv_select ON public.inverters
  FOR SELECT TO authenticated
  USING (public.can_access_site(site_id));

CREATE POLICY inv_manage ON public.inverters
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = inverters.site_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (s.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = inverters.site_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (s.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  );

-- 5.5 strings
CREATE POLICY str_select ON public.strings
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.inverters i
      WHERE i.id = strings.inverter_id AND public.can_access_site(i.site_id)
    )
  );

CREATE POLICY str_manage ON public.strings
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.inverters i
      JOIN public.sites s ON s.id = i.site_id
      WHERE i.id = strings.inverter_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (s.org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.inverters i
      JOIN public.sites s ON s.id = i.site_id
      WHERE i.id = strings.inverter_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (s.org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
        )
    )
  );

-- 5.6 telemetry (read-only for authorized site users; writes strictly service_role)
CREATE POLICY tel_select ON public.telemetry
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.inverters i
      WHERE i.id = telemetry.inverter_id AND public.can_access_site(i.site_id)
    )
  );

-- 5.7 string_telemetry (read-only for authorized site users; writes strictly service_role)
CREATE POLICY str_tel_select ON public.string_telemetry
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.strings str
      JOIN public.inverters i ON i.id = str.inverter_id
      WHERE str.id = string_telemetry.string_id AND public.can_access_site(i.site_id)
    )
  );

-- 5.8 inverter_daily_telemetry (read-only for authorized site users; Demo wall enforced)
CREATE POLICY inv_daily_tel_select ON public.inverter_daily_telemetry
  FOR SELECT TO authenticated
  USING (public.can_access_site(site_id));

-- 5.9 alerts
CREATE POLICY alert_select ON public.alerts
  FOR SELECT TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (public.current_role() <> 'client' AND org_id = public.current_org())
      OR (site_id IS NOT NULL AND public.can_access_site(site_id))
    )
  );

CREATE POLICY alert_manage ON public.alerts
  FOR UPDATE TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
    )
  )
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
    )
  );

-- 5.10 tickets
CREATE POLICY ticket_select ON public.tickets
  FOR SELECT TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
      OR (
        org_id = public.current_org()
        AND public.current_role() = 'technician'
        AND (
          delegated_technician_id = auth.uid()
          OR assignee_id = auth.uid()
          OR EXISTS (
            SELECT 1 FROM public.work_orders wo
            WHERE wo.ticket_id = tickets.id AND wo.technician_id = auth.uid()
          )
        )
      )
      OR (
        public.current_role() = 'client'
        AND site_id IS NOT NULL
        AND public.can_access_site(site_id)
      )
    )
  );

CREATE POLICY ticket_insert ON public.tickets
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (
        org_id = public.current_org()
        AND public.current_role() IN ('epc_admin', 'senior_technician')
        AND (
          site_id IS NULL
          OR EXISTS (
            SELECT 1 FROM public.sites s
            WHERE s.id = tickets.site_id AND s.org_id = public.current_org()
          )
        )
      )
    )
  );

CREATE POLICY ticket_update ON public.tickets
  FOR UPDATE TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
      OR (
        org_id = public.current_org()
        AND public.current_role() = 'technician'
        AND (
          delegated_technician_id = auth.uid()
          OR EXISTS (
            SELECT 1 FROM public.work_orders wo
            WHERE wo.ticket_id = tickets.id AND wo.technician_id = auth.uid()
          )
        )
      )
    )
  )
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
      OR (
        org_id = public.current_org()
        AND public.current_role() = 'technician'
        AND (
          delegated_technician_id = auth.uid()
          OR EXISTS (
            SELECT 1 FROM public.work_orders wo
            WHERE wo.ticket_id = tickets.id AND wo.technician_id = auth.uid()
          )
        )
      )
    )
  );

CREATE POLICY ticket_delete ON public.tickets
  FOR DELETE TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  );

-- 5.11 ticket_activity
CREATE POLICY ticket_activity_select ON public.ticket_activity
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.tickets t
      WHERE t.id = ticket_activity.ticket_id
        AND public.is_same_demo_boundary(t.org_id)
        AND (
          public.is_super_admin()
          OR (t.org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
          OR (
            t.org_id = public.current_org()
            AND public.current_role() = 'technician'
            AND (
              t.delegated_technician_id = auth.uid()
              OR t.assignee_id = auth.uid()
              OR EXISTS (
                SELECT 1 FROM public.work_orders wo
                WHERE wo.ticket_id = t.id AND wo.technician_id = auth.uid()
              )
            )
          )
        )
    )
  );

CREATE POLICY ticket_activity_insert ON public.ticket_activity
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.tickets t
      WHERE t.id = ticket_activity.ticket_id
        AND public.is_same_demo_boundary(t.org_id)
        AND (
          public.is_super_admin()
          OR (t.org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
          OR (
            t.org_id = public.current_org()
            AND public.current_role() = 'technician'
            AND (
              t.delegated_technician_id = auth.uid()
              OR EXISTS (
                SELECT 1 FROM public.work_orders wo
                WHERE wo.ticket_id = t.id AND wo.technician_id = auth.uid()
              )
            )
          )
        )
    )
  );

-- 5.12 ticket_attachments (previously had RLS enabled with ZERO policies)
CREATE POLICY ticket_attachments_select ON public.ticket_attachments
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.tickets t
      WHERE t.id = ticket_attachments.ticket_id
        AND public.is_same_demo_boundary(t.org_id)
        AND (
          public.is_super_admin()
          OR (t.org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
          OR (
            t.org_id = public.current_org()
            AND public.current_role() = 'technician'
            AND (
              t.delegated_technician_id = auth.uid()
              OR t.assignee_id = auth.uid()
              OR EXISTS (
                SELECT 1 FROM public.work_orders wo
                WHERE wo.ticket_id = t.id AND wo.technician_id = auth.uid()
              )
            )
          )
          OR (
            public.current_role() = 'client'
            AND t.site_id IS NOT NULL
            AND public.can_access_site(t.site_id)
          )
        )
    )
  );

CREATE POLICY ticket_attachments_insert ON public.ticket_attachments
  FOR INSERT TO authenticated
  WITH CHECK (
    (uploaded_by IS NULL OR uploaded_by = auth.uid() OR public.is_super_admin())
    AND EXISTS (
      SELECT 1 FROM public.tickets t
      WHERE t.id = ticket_attachments.ticket_id
        AND public.is_same_demo_boundary(t.org_id)
        AND (
          public.is_super_admin()
          OR (t.org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
          OR (
            t.org_id = public.current_org()
            AND public.current_role() = 'technician'
            AND (
              t.delegated_technician_id = auth.uid()
              OR EXISTS (
                SELECT 1 FROM public.work_orders wo
                WHERE wo.ticket_id = t.id AND wo.technician_id = auth.uid()
              )
            )
          )
        )
    )
  );

CREATE POLICY ticket_attachments_delete ON public.ticket_attachments
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.tickets t
      WHERE t.id = ticket_attachments.ticket_id
        AND public.is_same_demo_boundary(t.org_id)
        AND (
          public.is_super_admin()
          OR (t.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  );

-- 5.13 maintenance_remarks
CREATE POLICY remark_select ON public.maintenance_remarks
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.tickets t
      WHERE t.id = maintenance_remarks.ticket_id
        AND public.is_same_demo_boundary(t.org_id)
        AND (
          public.is_super_admin()
          OR (t.org_id = public.current_org() AND public.current_role() <> 'client')
        )
    )
  );

CREATE POLICY remark_insert ON public.maintenance_remarks
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.tickets t
      WHERE t.id = maintenance_remarks.ticket_id
        AND public.is_same_demo_boundary(t.org_id)
        AND (
          public.is_super_admin()
          OR (
            author_id = auth.uid()
            AND t.org_id = public.current_org()
            AND public.current_role() IN ('epc_admin', 'senior_technician', 'technician')
          )
        )
    )
  );

-- 5.14 work_orders (role & delegation guards reinforced by Section 6 triggers)
CREATE POLICY wo_select ON public.work_orders
  FOR SELECT TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
      OR (
        org_id = public.current_org()
        AND public.current_role() = 'technician'
        AND (
          technician_id = auth.uid()
          OR team_id IN (
            SELECT tm.team_id FROM public.technician_team_members tm
            WHERE tm.technician_id = auth.uid()
          )
        )
      )
      OR (
        public.current_role() = 'client'
        AND site_id IS NOT NULL
        AND public.can_access_site(site_id)
      )
    )
  );

CREATE POLICY wo_insert ON public.work_orders
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
      OR (
        org_id = public.current_org()
        AND public.current_role() = 'senior_technician'
        AND type <> 'cleaning'::public.work_order_type
      )
    )
  );

CREATE POLICY wo_update ON public.work_orders
  FOR UPDATE TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
      OR (
        org_id = public.current_org()
        AND public.current_role() = 'senior_technician'
        AND type <> 'cleaning'::public.work_order_type
      )
      OR (
        org_id = public.current_org()
        AND public.current_role() = 'technician'
        AND (
          technician_id = auth.uid()
          OR team_id IN (
            SELECT tm.team_id FROM public.technician_team_members tm
            WHERE tm.technician_id = auth.uid()
          )
        )
      )
    )
  )
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
      OR (
        org_id = public.current_org()
        AND public.current_role() = 'senior_technician'
        AND type <> 'cleaning'::public.work_order_type
      )
      OR (
        org_id = public.current_org()
        AND public.current_role() = 'technician'
        AND (
          technician_id = auth.uid()
          OR team_id IN (
            SELECT tm.team_id FROM public.technician_team_members tm
            WHERE tm.technician_id = auth.uid()
          )
        )
      )
    )
  );

CREATE POLICY wo_delete ON public.work_orders
  FOR DELETE TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  );

-- 5.15 cleaning_locations
CREATE POLICY cl_loc_select ON public.cleaning_locations
  FOR SELECT TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (public.current_role() <> 'client' AND org_id = public.current_org())
      OR approver_client_id = auth.uid()
      OR EXISTS (
        SELECT 1 FROM public.sites s
        WHERE s.cleaning_location_id = cleaning_locations.id
          AND public.can_access_site(s.id)
      )
    )
  );

CREATE POLICY cl_loc_all ON public.cleaning_locations
  FOR ALL TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  )
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  );

-- 5.16 cleaning_logs
CREATE POLICY cln_select ON public.cleaning_logs
  FOR SELECT TO authenticated
  USING (public.can_access_site(site_id));

CREATE POLICY cln_insert ON public.cleaning_logs
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = cleaning_logs.site_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (
            s.org_id = public.current_org()
            AND public.current_role() IN ('epc_admin', 'senior_technician', 'technician')
          )
        )
    )
  );

CREATE POLICY cln_manage_admin ON public.cleaning_logs
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = cleaning_logs.site_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (s.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = cleaning_logs.site_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (s.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  );

CREATE POLICY cln_delete_admin ON public.cleaning_logs
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = cleaning_logs.site_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (s.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  );

-- 5.17 cleaning_plans
CREATE POLICY plans_select ON public.cleaning_plans
  FOR SELECT TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() <> 'client')
    )
  );

CREATE POLICY plans_manage ON public.cleaning_plans
  FOR ALL TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  )
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  );

-- 5.18 cleaning_plan_assignments
CREATE POLICY plan_assignments_select ON public.cleaning_plan_assignments
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.cleaning_plans p
      WHERE p.id = cleaning_plan_assignments.plan_id
        AND public.is_same_demo_boundary(p.org_id)
        AND (
          public.is_super_admin()
          OR (p.org_id = public.current_org() AND public.current_role() <> 'client')
        )
    )
  );

CREATE POLICY plan_assignments_manage ON public.cleaning_plan_assignments
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.cleaning_plans p
      WHERE p.id = cleaning_plan_assignments.plan_id
        AND public.is_same_demo_boundary(p.org_id)
        AND (
          public.is_super_admin()
          OR (p.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.cleaning_plans p
      WHERE p.id = cleaning_plan_assignments.plan_id
        AND public.is_same_demo_boundary(p.org_id)
        AND (
          public.is_super_admin()
          OR (p.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  );

-- 5.19 cleaning_visits (strict assignment scope + JSONB whitelist trigger in Sec 6)
CREATE POLICY visits_select ON public.cleaning_visits
  FOR SELECT TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() <> 'client')
      OR (site_id IS NOT NULL AND public.can_access_site(site_id))
      OR (
        cleaning_location_id IS NOT NULL
        AND public.current_role() = 'client'
        AND EXISTS (
          SELECT 1 FROM public.sites s
          WHERE s.cleaning_location_id = cleaning_visits.cleaning_location_id
            AND public.can_access_site(s.id)
        )
      )
    )
  );

CREATE POLICY visits_manage_admin ON public.cleaning_visits
  FOR ALL TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  )
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  );

CREATE POLICY visits_update_tech ON public.cleaning_visits
  FOR UPDATE TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND org_id = public.current_org()
    AND public.current_role() = 'technician'
    AND (
      assigned_technician_id = auth.uid()
      OR assigned_team_id IN (
        SELECT tm.team_id
        FROM public.technician_team_members tm
        WHERE tm.technician_id = auth.uid()
      )
    )
  )
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND org_id = public.current_org()
    AND public.current_role() = 'technician'
    AND (
      assigned_technician_id = auth.uid()
      OR assigned_team_id IN (
        SELECT tm.team_id
        FROM public.technician_team_members tm
        WHERE tm.technician_id = auth.uid()
      )
    )
  );

-- 5.20 cleaning_visit_items (fixes legacy broad tech DELETE/UPDATE across org!)
CREATE POLICY cvi_select ON public.cleaning_visit_items
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.cleaning_visits v
      WHERE v.id = cleaning_visit_items.cleaning_visit_id
        AND public.is_same_demo_boundary(v.org_id)
        AND (
          public.is_super_admin()
          OR (v.org_id = public.current_org() AND public.current_role() <> 'client')
          OR (cleaning_visit_items.site_id IS NOT NULL AND public.can_access_site(cleaning_visit_items.site_id))
        )
    )
  );

CREATE POLICY cvi_manage_admin ON public.cleaning_visit_items
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.cleaning_visits v
      WHERE v.id = cleaning_visit_items.cleaning_visit_id
        AND public.is_same_demo_boundary(v.org_id)
        AND (
          public.is_super_admin()
          OR (v.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.cleaning_visits v
      WHERE v.id = cleaning_visit_items.cleaning_visit_id
        AND public.is_same_demo_boundary(v.org_id)
        AND (
          public.is_super_admin()
          OR (v.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  );

CREATE POLICY cvi_update_tech ON public.cleaning_visit_items
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.cleaning_visits v
      WHERE v.id = cleaning_visit_items.cleaning_visit_id
        AND public.is_same_demo_boundary(v.org_id)
        AND v.org_id = public.current_org()
        AND public.current_role() = 'technician'
        AND (
          v.assigned_technician_id = auth.uid()
          OR v.assigned_team_id IN (
            SELECT tm.team_id
            FROM public.technician_team_members tm
            WHERE tm.technician_id = auth.uid()
          )
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.cleaning_visits v
      WHERE v.id = cleaning_visit_items.cleaning_visit_id
        AND public.is_same_demo_boundary(v.org_id)
        AND v.org_id = public.current_org()
        AND public.current_role() = 'technician'
        AND (
          v.assigned_technician_id = auth.uid()
          OR v.assigned_team_id IN (
            SELECT tm.team_id
            FROM public.technician_team_members tm
            WHERE tm.technician_id = auth.uid()
          )
        )
    )
  );

-- 5.21 site_cleaning_rules
CREATE POLICY rules_select ON public.site_cleaning_rules
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = site_cleaning_rules.site_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (s.org_id = public.current_org() AND public.current_role() <> 'client')
        )
    )
  );

CREATE POLICY rules_manage ON public.site_cleaning_rules
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = site_cleaning_rules.site_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (s.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = site_cleaning_rules.site_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (s.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  );

-- 5.22 technician_teams
CREATE POLICY teams_select ON public.technician_teams
  FOR SELECT TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() <> 'client')
    )
  );

CREATE POLICY teams_manage ON public.technician_teams
  FOR ALL TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  )
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  );

-- 5.23 technician_team_members (blocks self-joining & cross-org membership)
CREATE POLICY team_members_select ON public.technician_team_members
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.technician_teams t
      WHERE t.id = technician_team_members.team_id
        AND public.is_same_demo_boundary(t.org_id)
        AND (
          public.is_super_admin()
          OR (t.org_id = public.current_org() AND public.current_role() <> 'client')
        )
    )
  );

CREATE POLICY team_members_manage ON public.technician_team_members
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.technician_teams t
      WHERE t.id = technician_team_members.team_id
        AND public.is_same_demo_boundary(t.org_id)
        AND (
          public.is_super_admin()
          OR (t.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.technician_teams t
      JOIN public.profiles tp ON tp.id = technician_team_members.technician_id
      WHERE t.id = technician_team_members.team_id
        AND tp.org_id = t.org_id
        AND public.is_same_demo_boundary(t.org_id)
        AND (
          public.is_super_admin()
          OR (t.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  );

-- 5.24 daily_routes
CREATE POLICY routes_select ON public.daily_routes
  FOR SELECT TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() <> 'client')
    )
  );

CREATE POLICY routes_manage ON public.daily_routes
  FOR ALL TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
    )
  )
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
    )
  );

-- 5.25 route_stops
CREATE POLICY stops_select ON public.route_stops
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.daily_routes r
      WHERE r.id = route_stops.route_id
        AND public.is_same_demo_boundary(r.org_id)
        AND (
          public.is_super_admin()
          OR (r.org_id = public.current_org() AND public.current_role() <> 'client')
        )
    )
  );

CREATE POLICY stops_manage ON public.route_stops
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.daily_routes r
      WHERE r.id = route_stops.route_id
        AND public.is_same_demo_boundary(r.org_id)
        AND (
          public.is_super_admin()
          OR (r.org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.daily_routes r
      WHERE r.id = route_stops.route_id
        AND public.is_same_demo_boundary(r.org_id)
        AND (
          public.is_super_admin()
          OR (r.org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
        )
    )
  );

-- 5.26 work_order_notifications
CREATE POLICY notif_select ON public.work_order_notifications
  FOR SELECT TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
    )
  );

CREATE POLICY notif_manage ON public.work_order_notifications
  FOR ALL TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  )
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  );

-- 5.27 user_notifications (blocks cross-org recipient_id spoofing)
CREATE POLICY user_notifications_select ON public.user_notifications
  FOR SELECT TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (public.is_super_admin() OR recipient_id = auth.uid())
  );

CREATE POLICY user_notifications_update ON public.user_notifications
  FOR UPDATE TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (public.is_super_admin() OR recipient_id = auth.uid())
  )
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (public.is_super_admin() OR recipient_id = auth.uid())
  );

CREATE POLICY user_notifications_insert ON public.user_notifications
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (
        org_id = public.current_org()
        AND public.current_role() IN ('epc_admin', 'senior_technician', 'technician')
        AND EXISTS (
          SELECT 1 FROM public.profiles r
          WHERE r.id = user_notifications.recipient_id
            AND public.is_same_demo_boundary(r.org_id)
            AND (
              r.org_id = public.current_org()
              OR r.role = 'super_admin'
              OR (
                r.role = 'client'
                AND EXISTS (
                  SELECT 1 FROM public.sites s
                  WHERE s.client_id = r.id
                    AND s.org_id = public.current_org()
                )
              )
            )
        )
      )
    )
  );

-- 5.28 client_notice_reads (closes cross-org epc_admin leak)
CREATE POLICY cnr_select ON public.client_notice_reads
  FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR (
      public.is_super_admin()
      AND EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = client_notice_reads.user_id
          AND public.is_same_demo_boundary(p.org_id)
      )
    )
    OR (
      public.current_role() = 'epc_admin'
      AND EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = client_notice_reads.user_id
          AND public.is_same_demo_boundary(p.org_id)
          AND (
            p.org_id = public.current_org()
            OR EXISTS (
              SELECT 1 FROM public.sites s
              WHERE s.client_id = p.id
                AND s.org_id = public.current_org()
                AND public.is_same_demo_boundary(s.org_id)
            )
            OR EXISTS (
              SELECT 1 FROM public.cleaning_locations cl
              WHERE cl.approver_client_id = p.id
                AND cl.org_id = public.current_org()
                AND public.is_same_demo_boundary(cl.org_id)
            )
          )
      )
    )
  );

CREATE POLICY cnr_manage ON public.client_notice_reads
  FOR ALL TO authenticated
  USING (
    user_id = auth.uid()
    OR (
      public.is_super_admin()
      AND EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = client_notice_reads.user_id
          AND public.is_same_demo_boundary(p.org_id)
      )
    )
  )
  WITH CHECK (
    user_id = auth.uid()
    OR (
      public.is_super_admin()
      AND EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = client_notice_reads.user_id
          AND public.is_same_demo_boundary(p.org_id)
      )
    )
  );

-- 5.29 uploads
CREATE POLICY uploads_select ON public.uploads
  FOR SELECT TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() <> 'client')
    )
  );

CREATE POLICY uploads_insert ON public.uploads
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (uploaded_by IS NULL OR uploaded_by = auth.uid() OR public.is_super_admin())
    AND (
      public.is_super_admin()
      OR (
        org_id = public.current_org()
        AND public.current_role() IN ('epc_admin', 'senior_technician', 'technician')
      )
    )
  );

CREATE POLICY uploads_delete_admin ON public.uploads
  FOR DELETE TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  );

-- 5.30 oem_integrations (stores OEM API credentials — strictly admin/super_admin!)
CREATE POLICY oem_all ON public.oem_integrations
  FOR ALL TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  )
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  );

-- 5.31 oem_station_mappings
CREATE POLICY oem_station_mappings_select ON public.oem_station_mappings
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = oem_station_mappings.site_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (s.org_id = public.current_org() AND public.current_role() <> 'client')
        )
    )
  );

CREATE POLICY oem_station_mappings_manage ON public.oem_station_mappings
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = oem_station_mappings.site_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (s.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = oem_station_mappings.site_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (s.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  );

-- 5.32 meters
CREATE POLICY meters_select ON public.meters
  FOR SELECT TO authenticated
  USING (public.can_access_site(site_id));

CREATE POLICY meters_manage ON public.meters
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = meters.site_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (s.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = meters.site_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (s.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  );

-- 5.33 meter_readings
CREATE POLICY meter_readings_select ON public.meter_readings
  FOR SELECT TO authenticated
  USING (public.can_access_site(site_id));

CREATE POLICY meter_readings_manage ON public.meter_readings
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = meter_readings.site_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (
            s.org_id = public.current_org()
            AND public.current_role() IN ('epc_admin', 'senior_technician', 'technician')
          )
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = meter_readings.site_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (
            s.org_id = public.current_org()
            AND public.current_role() IN ('epc_admin', 'senior_technician', 'technician')
          )
        )
    )
  );

-- 5.34 contracts
CREATE POLICY contracts_select ON public.contracts
  FOR SELECT TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
      OR (public.current_org() IS NOT NULL AND client_org_id = public.current_org())
      OR (site_id IS NOT NULL AND public.can_access_site(site_id))
    )
  );

CREATE POLICY contracts_manage ON public.contracts
  FOR ALL TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  )
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  );

-- 5.35 sla_policies
CREATE POLICY sla_policies_select ON public.sla_policies
  FOR SELECT TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
    )
  );

CREATE POLICY sla_policies_manage ON public.sla_policies
  FOR ALL TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  )
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  );

-- 5.36 billing_invoices
CREATE POLICY invoices_select ON public.billing_invoices
  FOR SELECT TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
      OR (site_id IS NOT NULL AND public.current_role() = 'client' AND public.can_access_site(site_id))
    )
  );

CREATE POLICY invoices_manage ON public.billing_invoices
  FOR ALL TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  )
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  );

-- 5.37 inventory_items
CREATE POLICY inv_items_select ON public.inventory_items
  FOR SELECT TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
    )
  );

CREATE POLICY inv_items_manage ON public.inventory_items
  FOR ALL TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  )
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  );

-- 5.38 inventory_transactions
CREATE POLICY inv_tx_select ON public.inventory_transactions
  FOR SELECT TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() IN ('epc_admin', 'senior_technician'))
    )
  );

CREATE POLICY inv_tx_manage ON public.inventory_transactions
  FOR ALL TO authenticated
  USING (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  )
  WITH CHECK (
    public.is_same_demo_boundary(org_id)
    AND (
      public.is_super_admin()
      OR (org_id = public.current_org() AND public.current_role() = 'epc_admin')
    )
  );

-- 5.39 monthly_report_records
CREATE POLICY monthly_report_records_select ON public.monthly_report_records
  FOR SELECT TO authenticated
  USING (public.can_access_site(site_id));

CREATE POLICY monthly_report_records_manage ON public.monthly_report_records
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = monthly_report_records.site_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (s.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = monthly_report_records.site_id
        AND public.is_same_demo_boundary(s.org_id)
        AND (
          public.is_super_admin()
          OR (s.org_id = public.current_org() AND public.current_role() = 'epc_admin')
        )
    )
  );

-- 5.40 sync_runs (read-only for ops admins & senior techs; writes strictly service_role)
-- Note: service_role bypasses RLS automatically in Supabase, preserving poll-oem
-- distributed locking, lease heartbeats, and sync_runs tracking with zero disruption.
CREATE POLICY sync_runs_read_authenticated ON public.sync_runs
  FOR SELECT TO authenticated
  USING (
    public.is_super_admin()
    OR public.current_role() IN ('epc_admin', 'senior_technician')
  );

-- ----------------------------------------------------------------------------
-- 6. Privilege & Whitelist Column-Immutability Triggers
-- ----------------------------------------------------------------------------

-- 6a. public.profiles: block self-privilege escalation (role / org_id guard)
CREATE OR REPLACE FUNCTION public.trg_guard_profile_privilege_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Allow ONLY trusted service callers (service_role / postgres migrations)
  IF public.is_trusted_service_caller() THEN
    RETURN NEW;
  END IF;

  -- Super admins may modify role/org_id ONLY within their Demo Org boundary
  IF auth.uid() IS NOT NULL AND public.is_super_admin() THEN
    IF NOT public.is_same_demo_boundary(OLD.org_id) OR NOT public.is_same_demo_boundary(NEW.org_id) THEN
      RAISE EXCEPTION 'Forbidden: cannot modify profiles across Demo Org boundary';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'Forbidden: role cannot be modified directly';
  END IF;

  IF NEW.org_id IS DISTINCT FROM OLD.org_id THEN
    RAISE EXCEPTION 'Forbidden: org_id cannot be modified directly';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_guard_profile_privilege_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_profiles_guard_privilege_columns ON public.profiles;
CREATE TRIGGER trg_profiles_guard_privilege_columns
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_guard_profile_privilege_columns();

-- 6b. public.cleaning_visits: FUTURE-PROOF JSONB WHITELIST guard
--     Technicians may ONLY modify the 5 explicit field-execution columns:
--       status, started_at, completed_at, execution_log_id, updated_at.
--     ALL other existing AND future columns remain strictly immutable!
CREATE OR REPLACE FUNCTION public.trg_enforce_cleaning_visits_tech_guards()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role public.user_role;
  v_allowed_fields constant text[] := ARRAY[
    'status',
    'started_at',
    'completed_at',
    'execution_log_id',
    'updated_at'
  ];
BEGIN
  IF public.is_trusted_service_caller() THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Forbidden: authentication required to update cleaning_visits';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();

  -- Admins & Super Admins retain full scheduling/management capability
  IF v_role IN ('super_admin', 'epc_admin') THEN
    RETURN NEW;
  END IF;

  -- Senior Technicians remain strictly read-only on cleaning schedules/visits
  IF v_role = 'senior_technician' THEN
    RAISE EXCEPTION 'Forbidden: Senior Technicians have read-only access to cleaning schedules and visits.';
  END IF;

  IF v_role = 'technician' THEN
    -- Whitelist enforcement: every column outside v_allowed_fields MUST be identical
    IF (to_jsonb(NEW) - v_allowed_fields) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed_fields) THEN
      RAISE EXCEPTION 'Forbidden: technicians may only update execution fields (status, started_at, completed_at, execution_log_id, updated_at) on cleaning_visits';
    END IF;

    -- Restrict technician status transitions strictly to field execution states
    IF NEW.status IS DISTINCT FROM OLD.status
       AND NEW.status::text NOT IN ('en_route', 'in_progress', 'completed', 'missed')
    THEN
      RAISE EXCEPTION 'Forbidden: technicians may only transition cleaning_visits to execution states (en_route, in_progress, completed, missed)';
    END IF;

    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Forbidden: insufficient role to update cleaning_visits';
END;
$$;

REVOKE ALL ON FUNCTION public.trg_enforce_cleaning_visits_tech_guards() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_cleaning_visits_tech_guards ON public.cleaning_visits;
CREATE TRIGGER trg_cleaning_visits_tech_guards
  BEFORE UPDATE ON public.cleaning_visits
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_enforce_cleaning_visits_tech_guards();

-- 6c. public.cleaning_visit_items: FUTURE-PROOF JSONB WHITELIST guard
--     Technicians may ONLY update checklist execution fields on assigned visits.
CREATE OR REPLACE FUNCTION public.trg_enforce_cleaning_visit_items_tech_guards()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role public.user_role;
  v_allowed_fields constant text[] := ARRAY[
    'status',
    'notes',
    'completed_at',
    'before_photo_url',
    'after_photo_url',
    'updated_at'
  ];
BEGIN
  IF public.is_trusted_service_caller() THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Forbidden: authentication required to update cleaning_visit_items';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();

  IF v_role IN ('super_admin', 'epc_admin') THEN
    RETURN NEW;
  END IF;

  IF v_role = 'senior_technician' THEN
    RAISE EXCEPTION 'Forbidden: Senior Technicians have read-only access to cleaning schedules and visits.';
  END IF;

  IF v_role = 'technician' THEN
    IF (to_jsonb(NEW) - v_allowed_fields) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed_fields) THEN
      RAISE EXCEPTION 'Forbidden: technicians may only update execution fields on cleaning_visit_items';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Forbidden: insufficient role to update cleaning_visit_items';
END;
$$;

REVOKE ALL ON FUNCTION public.trg_enforce_cleaning_visit_items_tech_guards() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_cleaning_visit_items_tech_guards ON public.cleaning_visit_items;
CREATE TRIGGER trg_cleaning_visit_items_tech_guards
  BEFORE UPDATE ON public.cleaning_visit_items
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_enforce_cleaning_visit_items_tech_guards();

-- 6d. public.work_orders: Senior Tech read-only on cleaning + JSONB WHITELIST
--     for technicians + EXPLICIT trigger binding on public.work_orders!
CREATE OR REPLACE FUNCTION public.trg_enforce_work_order_role_guards()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role public.user_role;
  v_allowed_tech_fields constant text[] := ARRAY[
    'status',
    'check_in_at',
    'check_in_lat',
    'check_in_lng',
    'completed_at',
    'updated_at',
    'accepted_at',
    'submitted_for_review_at',
    'execution_findings',
    'measurements_json',
    'equipment_observations',
    'incomplete_reason',
    'follow_up_recommendation',
    'evidence_photos'
  ];
BEGIN
  IF public.is_trusted_service_caller() THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Forbidden: authentication required to modify work_orders';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();

  -- Senior Technician has strictly READ-ONLY access to cleaning work orders,
  -- while retaining full delegation & review authority on technical work orders.
  IF v_role = 'senior_technician'
     AND (NEW.type = 'cleaning' OR (TG_OP = 'UPDATE' AND OLD.type = 'cleaning'))
  THEN
    RAISE EXCEPTION 'Senior Technicians have read-only access to cleaning schedules and visits.';
  END IF;

  IF v_role = 'technician' THEN
    IF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION 'Site technicians cannot create work orders directly.';
    END IF;

    IF NEW.technician_id IS DISTINCT FROM OLD.technician_id THEN
      RAISE EXCEPTION 'Site technicians cannot reassign work orders.';
    END IF;

    -- Whitelist enforcement: blocks modification of delegation, senior review,
    -- verification, scheduling, ownership, and any future administrative columns.
    IF (to_jsonb(NEW) - v_allowed_tech_fields) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed_tech_fields) THEN
      RAISE EXCEPTION 'Forbidden: technicians may only update field execution columns on work_orders';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_enforce_work_order_role_guards() FROM PUBLIC, anon, authenticated;

-- Explicitly bind trg_enforce_work_order_role_guards() to public.work_orders
DROP TRIGGER IF EXISTS trg_work_orders_role_guards ON public.work_orders;
CREATE TRIGGER trg_work_orders_role_guards
  BEFORE INSERT OR UPDATE ON public.work_orders
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_enforce_work_order_role_guards();

-- Harden trg_block_auto_junior_technical_wo() to use is_trusted_service_caller()
CREATE OR REPLACE FUNCTION public.trg_block_auto_junior_technical_wo()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tech_role public.user_role;
BEGIN
  IF TG_OP = 'INSERT'
     AND public.is_trusted_service_caller()
     AND NEW.type <> 'cleaning'
     AND NEW.delegated_by IS NULL
     AND NEW.created_by IS NULL
     AND NEW.technician_id IS NOT NULL
  THEN
    SELECT role INTO v_tech_role FROM public.profiles WHERE id = NEW.technician_id;
    IF v_tech_role = 'technician' THEN
      NEW.technician_id := NULL;
      NEW.status := 'draft';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_block_auto_junior_technical_wo() FROM PUBLIC, anon, authenticated;

-- 6e. public.tickets: harden trg_enforce_ticket_role_guards() so it uses
--     is_trusted_service_caller() instead of auth.uid() IS NOT NULL
CREATE OR REPLACE FUNCTION public.trg_enforce_ticket_role_guards()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role public.user_role;
  v_has_physical_wo boolean;
BEGIN
  IF NOT public.is_trusted_service_caller() THEN
    IF auth.uid() IS NULL THEN
      RAISE EXCEPTION 'Forbidden: authentication required to modify tickets';
    END IF;

    SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();

    -- Junior/site technicians CANNOT resolve/close technical issues, nor modify
    -- ownership, delegation, priority, or tenant scoping.
    IF v_role = 'technician' THEN
      IF NEW.status IN ('resolved', 'closed') AND OLD.status IS DISTINCT FROM NEW.status THEN
        RAISE EXCEPTION 'Junior technicians cannot resolve or close technical issues; Senior Technician review is required.';
      END IF;
      IF NEW.troubleshooting_stage IN ('resolved', 'closed') AND OLD.troubleshooting_stage IS DISTINCT FROM NEW.troubleshooting_stage THEN
        RAISE EXCEPTION 'Junior technicians cannot mark technical issues resolved or closed.';
      END IF;
      IF NEW.senior_owner_id IS DISTINCT FROM OLD.senior_owner_id
         OR NEW.delegated_technician_id IS DISTINCT FROM OLD.delegated_technician_id
         OR NEW.priority IS DISTINCT FROM OLD.priority
         OR NEW.org_id IS DISTINCT FROM OLD.org_id
         OR NEW.site_id IS DISTINCT FROM OLD.site_id
         OR NEW.delegated_by IS DISTINCT FROM OLD.delegated_by
      THEN
        RAISE EXCEPTION 'Junior technicians cannot modify ticket ownership, delegation, or priority.';
      END IF;
    END IF;
  END IF;

  -- Prevent false physical-resolution claims without a completed physical WO or evidence
  IF NEW.resolution_mode = 'physically_resolved' AND OLD.resolution_mode IS DISTINCT FROM 'physically_resolved' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.work_orders wo
      WHERE wo.ticket_id = NEW.id
        AND wo.type <> 'cleaning'
        AND wo.status = 'completed'
    ) INTO v_has_physical_wo;

    IF NOT v_has_physical_wo AND NEW.after_photo_url IS NULL AND NEW.before_photo_url IS NULL THEN
      RAISE EXCEPTION 'Cannot mark issue as physically resolved without a completed physical site visit or physical evidence.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_enforce_ticket_role_guards() FROM PUBLIC, anon, authenticated;

-- 6f. public.sites: restrict technician updates strictly to last_cleaned_on
--     (preserves offline-sync.ts & locations checklist while protecting all site config)
CREATE OR REPLACE FUNCTION public.trg_enforce_sites_tech_guards()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role public.user_role;
  v_allowed_fields constant text[] := ARRAY['last_cleaned_on'];
BEGIN
  IF public.is_trusted_service_caller() THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Forbidden: authentication required to update sites';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();

  IF v_role IN ('super_admin', 'epc_admin') THEN
    RETURN NEW;
  END IF;

  IF v_role = 'technician' THEN
    IF (to_jsonb(NEW) - v_allowed_fields) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed_fields) THEN
      RAISE EXCEPTION 'Forbidden: technicians may only update last_cleaned_on on sites';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Forbidden: insufficient role to update sites';
END;
$$;

REVOKE ALL ON FUNCTION public.trg_enforce_sites_tech_guards() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_sites_tech_guards ON public.sites;
CREATE TRIGGER trg_sites_tech_guards
  BEFORE UPDATE ON public.sites
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_enforce_sites_tech_guards();

-- ----------------------------------------------------------------------------
-- 7. P1: Private Storage Bucket & Org-Isolated storage.objects Policies
-- ----------------------------------------------------------------------------
-- Makes 'solar-uploads' PRIVATE (public = false) so NO anonymous caller can
-- access or download operational photos via public bucket URLs.
-- Authorized reads for both new org-prefixed uploads and historical uploads
-- are mediated through the authenticated /api/storage/media signed-URL route
-- (5-minute signed URLs with strict org + site/record ownership verification).
UPDATE storage.buckets
SET
  public = false,
  file_size_limit = 10485760,
  allowed_mime_types = ARRAY[
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
    'image/heic',
    'image/heif'
  ]
WHERE id = 'solar-uploads';

-- Deterministically drop ALL existing policies on storage.objects referencing solar-uploads
DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND (
        COALESCE(qual, '') ILIKE '%solar-uploads%'
        OR COALESCE(with_check, '') ILIKE '%solar-uploads%'
        OR policyname ILIKE '%solar%'
        OR policyname ILIKE '%cleaning photo%'
        OR policyname = 'Authenticated users can upload photos'
      )
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON storage.objects;', pol.policyname);
  END LOOP;
END;
$$;

-- 7a. INSERT: Only operational staff uploading strictly inside their org's prefix:
--     <org_id>/(cleaning|tickets|work-orders)/<filename> (blocks traversal & clients)
CREATE POLICY solar_uploads_staff_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'solar-uploads'
    AND position('..' in name) = 0
    AND public.current_role() IN ('super_admin', 'epc_admin', 'senior_technician', 'technician')
    AND array_length(storage.foldername(name), 1) = 2
    AND (storage.foldername(name))[2] IN ('cleaning', 'tickets', 'work-orders')
    AND (
      (
        public.current_org() IS NOT NULL
        AND (storage.foldername(name))[1] = public.current_org()::text
      )
      OR (
        public.is_super_admin()
        AND (storage.foldername(name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND EXISTS (
          SELECT 1 FROM public.organizations o
          WHERE o.id::text = (storage.foldername(name))[1]
            AND public.is_same_demo_boundary(o.id)
        )
      )
    )
  );

-- 7b. SELECT: Only operational staff reading objects strictly within their own
--     <org_id>/... namespace (clients have NO direct storage.objects SELECT;
--     clients ONLY retrieve site-authorized photos via /api/storage/media).
CREATE POLICY solar_uploads_staff_select ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'solar-uploads'
    AND position('..' in name) = 0
    AND public.current_role() IN ('super_admin', 'epc_admin', 'senior_technician', 'technician')
    AND array_length(storage.foldername(name), 1) >= 2
    AND (
      (
        public.current_org() IS NOT NULL
        AND (storage.foldername(name))[1] = public.current_org()::text
      )
      OR (
        public.is_super_admin()
        AND (storage.foldername(name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND EXISTS (
          SELECT 1 FROM public.organizations o
          WHERE o.id::text = (storage.foldername(name))[1]
            AND public.is_same_demo_boundary(o.id)
        )
      )
    )
  );

-- 7c. UPDATE: Strictly epc_admin (own org) or super_admin (within Demo boundary)
CREATE POLICY solar_uploads_admin_update ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id = 'solar-uploads'
    AND position('..' in name) = 0
    AND public.current_role() IN ('super_admin', 'epc_admin')
    AND array_length(storage.foldername(name), 1) >= 2
    AND (
      (
        public.current_org() IS NOT NULL
        AND (storage.foldername(name))[1] = public.current_org()::text
      )
      OR (
        public.is_super_admin()
        AND (storage.foldername(name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND EXISTS (
          SELECT 1 FROM public.organizations o
          WHERE o.id::text = (storage.foldername(name))[1]
            AND public.is_same_demo_boundary(o.id)
        )
      )
    )
  )
  WITH CHECK (
    bucket_id = 'solar-uploads'
    AND position('..' in name) = 0
    AND public.current_role() IN ('super_admin', 'epc_admin')
    AND array_length(storage.foldername(name), 1) = 2
    AND (storage.foldername(name))[2] IN ('cleaning', 'tickets', 'work-orders')
    AND (
      (
        public.current_org() IS NOT NULL
        AND (storage.foldername(name))[1] = public.current_org()::text
      )
      OR (
        public.is_super_admin()
        AND (storage.foldername(name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND EXISTS (
          SELECT 1 FROM public.organizations o
          WHERE o.id::text = (storage.foldername(name))[1]
            AND public.is_same_demo_boundary(o.id)
        )
      )
    )
  );

-- 7d. DELETE: Strictly epc_admin (own org) or super_admin (within Demo boundary)
CREATE POLICY solar_uploads_admin_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'solar-uploads'
    AND position('..' in name) = 0
    AND public.current_role() IN ('super_admin', 'epc_admin')
    AND array_length(storage.foldername(name), 1) >= 2
    AND (
      (
        public.current_org() IS NOT NULL
        AND (storage.foldername(name))[1] = public.current_org()::text
      )
      OR (
        public.is_super_admin()
        AND (storage.foldername(name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND EXISTS (
          SELECT 1 FROM public.organizations o
          WHERE o.id::text = (storage.foldername(name))[1]
            AND public.is_same_demo_boundary(o.id)
        )
      )
    )
  );

COMMIT;
