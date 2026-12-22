-- ============================================================================
-- Migration 0036: RLS InitPlan Performance Optimization (Optional Additive)
-- ============================================================================
-- Preserves 100% of Migration 0035's multi-tenant, client, and Demo Org
-- security boundaries while wrapping auth/profile helpers in scalar subselects
-- `(SELECT ...)` so PostgreSQL evaluates them ONCE per query (InitPlan) rather
-- than once per row, and removes the redundant self-join on public.sites.
-- Safe to run anytime in Supabase SQL Editor.
-- ============================================================================

BEGIN;

-- Optimize public.sites SELECT: evaluate auth/org/role helpers ONCE per query
-- instead of invoking nested SECURITY DEFINER functions per row.
DROP POLICY IF EXISTS sites_select ON public.sites;
CREATE POLICY sites_select ON public.sites
  FOR SELECT TO authenticated
  USING (
    (
      (
        org_id = 'd0000000-0000-4000-a000-000000000001'::uuid
        AND (SELECT public.current_org()) = 'd0000000-0000-4000-a000-000000000001'::uuid
      )
      OR (
        org_id IS DISTINCT FROM 'd0000000-0000-4000-a000-000000000001'::uuid
        AND (SELECT public.current_org()) IS DISTINCT FROM 'd0000000-0000-4000-a000-000000000001'::uuid
      )
    )
    AND (
      (SELECT public.is_super_admin())
      OR (
        (SELECT public.current_role()) <> 'client'
        AND (SELECT public.current_org()) IS NOT NULL
        AND org_id = (SELECT public.current_org())
      )
      OR (
        (SELECT public.current_org()) IS NOT NULL
        AND client_org_id = (SELECT public.current_org())
      )
      OR client_id = (SELECT auth.uid())
      OR (
        (SELECT public.current_role()) = 'client'
        AND cleaning_location_id IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM public.cleaning_locations cl
          WHERE cl.id = sites.cleaning_location_id
            AND cl.approver_client_id = (SELECT auth.uid())
        )
      )
    )
  );

-- Optimize cleaning_logs, cleaning_visits, inverters, telemetry, string_telemetry
-- to rely on sites_select's fast InitPlan evaluation rather than per-row SECURITY DEFINER calls.
DROP POLICY IF EXISTS cln_select ON public.cleaning_logs;
CREATE POLICY cln_select ON public.cleaning_logs
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.sites s WHERE s.id = cleaning_logs.site_id
    )
  );

DROP POLICY IF EXISTS inv_select ON public.inverters;
CREATE POLICY inv_select ON public.inverters
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.sites s WHERE s.id = inverters.site_id
    )
  );

DROP POLICY IF EXISTS str_select ON public.strings;
CREATE POLICY str_select ON public.strings
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.inverters i WHERE i.id = strings.inverter_id
    )
  );

DROP POLICY IF EXISTS tel_select ON public.telemetry;
CREATE POLICY tel_select ON public.telemetry
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.inverters i WHERE i.id = telemetry.inverter_id
    )
  );

DROP POLICY IF EXISTS str_tel_select ON public.string_telemetry;
CREATE POLICY str_tel_select ON public.string_telemetry
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.strings str WHERE str.id = string_telemetry.string_id
    )
  );

DROP POLICY IF EXISTS inv_daily_tel_select ON public.inverter_daily_telemetry;
CREATE POLICY inv_daily_tel_select ON public.inverter_daily_telemetry
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.sites s WHERE s.id = inverter_daily_telemetry.site_id
    )
  );

COMMIT;
