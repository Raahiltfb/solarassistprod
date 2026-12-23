import { applyOrgScope, type AuthContext } from "@/lib/security/auth-guard";

export interface CleaningOverviewPayload {
  cyclePeriod: string;
  role: string;
  sites: any[];
  locations: any[];
  technicians: any[];
  teams: any[];
  rules: any[];
  canonicalVisits: any[];
  logVisits: any[];
  logs: any[];
}

export function getDefaultCyclePeriod(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * Shared single-wave, tenant-scoped Cleaning Operations Overview loader.
 * Used directly by the `/cleaning` Server Component (so SSR renders real data on frame 0
 * with zero skeletons) AND by `/api/cleaning/overview` for background refreshes.
 */
export async function fetchCleaningOverviewData(
  ctx: AuthContext,
  rawCycle?: string | null
): Promise<CleaningOverviewPayload> {
  const defaultCycle = getDefaultCyclePeriod();
  const cyclePeriod =
    rawCycle && /^\d{4}-\d{2}$/.test(rawCycle) ? rawCycle : defaultCycle;
  const service = ctx.service;

  const techBaseQ = service
    .from("profiles")
    .select("id, full_name, username, email, phone, role, org_id, created_at")
    .eq("role", "technician")
    .order("full_name");
  const teamsBaseQ = service
    .from("technician_teams")
    .select("*, technician_team_members(technician_id, profiles(id, full_name))")
    .order("name");

  const techQ =
    ctx.isSuperAdmin && !ctx.isDemoOrg
      ? techBaseQ.or("org_id.is.null,org_id.neq.d0000000-0000-4000-a000-000000000001")
      : applyOrgScope(techBaseQ, ctx);
  const teamsQ =
    ctx.isSuperAdmin && !ctx.isDemoOrg
      ? teamsBaseQ.or("org_id.is.null,org_id.neq.d0000000-0000-4000-a000-000000000001")
      : applyOrgScope(teamsBaseQ, ctx);

  const [sitesRes, locRes, techRes, teamsRes, cvRes, lvRes, logsRes, rulesRes] =
    await Promise.all([
      applyOrgScope(service.from("sites").select("*").order("name"), ctx),
      applyOrgScope(service.from("cleaning_locations").select("*").order("name"), ctx),
      techQ,
      teamsQ,
      applyOrgScope(
        service
          .from("cleaning_visits")
          .select(
            "*, sites(name, last_cleaned_on, cleaning_cycle_days), cleaning_locations(id, name), technician_teams(name)"
          )
          .eq("cycle_period", cyclePeriod)
          .order("target_due_date", { ascending: true }),
        ctx
      ),
      applyOrgScope(
        service
          .from("cleaning_visits")
          .select("id, execution_log_id, assigned_team_id, technician_teams(id, name, color_code)")
          .not("execution_log_id", "is", null)
          .limit(300),
        ctx
      ),
      applyOrgScope(
        service
          .from("cleaning_logs")
          .select(
            "*, sites!inner(org_id, name, cleaning_cycle_days, last_cleaned_on), profiles!cleaning_logs_performed_by_fkey(id, full_name, username)"
          )
          .order("performed_at", { ascending: false })
          .limit(150),
        ctx,
        "sites.org_id"
      ),
      applyOrgScope(
        service.from("site_cleaning_rules").select("*, sites!inner(org_id)"),
        ctx,
        "sites.org_id"
      ),
    ]);

  const sites = sitesRes.data ?? [];
  const authorizedSiteIds = new Set(sites.map((s: any) => s.id));
  const logs = (logsRes.data ?? []).filter((l: any) => authorizedSiteIds.has(l.site_id));
  const rules = (rulesRes.data ?? [])
    .filter((r: any) => authorizedSiteIds.has(r.site_id))
    .map(({ sites: _sites, ...rest }: any) => rest);

  return {
    cyclePeriod,
    role: ctx.role,
    sites,
    locations: locRes.data ?? [],
    technicians: techRes.data ?? [],
    teams: teamsRes.data ?? [],
    rules,
    canonicalVisits: cvRes.data ?? [],
    logVisits: lvRes.data ?? [],
    logs,
  };
}
