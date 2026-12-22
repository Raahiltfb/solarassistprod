import { NextRequest, NextResponse } from "next/server";
import { applyOrgScope, requireAuth } from "@/lib/security/auth-guard";

export const dynamic = "force-dynamic";

/**
 * Fast, tenant-scoped Cleaning Operations Overview API.
 * Replaces 9 slow browser PostgREST calls (and prevents 0-sites flash/timeouts)
 * while enforcing strict org + Demo Org isolation via requireAuth() + applyOrgScope().
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin", "senior_technician"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;
    const service = ctx.service;

    const now = new Date();
    const defaultCycle = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const rawCycle = req.nextUrl.searchParams.get("cycle_period") || defaultCycle;
    const cyclePeriod = /^\d{4}-\d{2}$/.test(rawCycle) ? rawCycle : defaultCycle;

    // Single parallel wave: all 8 queries run simultaneously (eliminating a serial DB roundtrip)
    // while strictly enforcing org + Demo Org isolation via applyOrgScope() + siteId verification.
    const [sitesRes, locRes, techRes, teamsRes, cvRes, lvRes, logsRes, rulesRes] = await Promise.all([
      applyOrgScope(service.from("sites").select("*").order("name"), ctx),
      applyOrgScope(service.from("cleaning_locations").select("*").order("name"), ctx),
      applyOrgScope(
        service.from("profiles").select("*").eq("role", "technician").order("full_name"),
        ctx
      ),
      applyOrgScope(
        service
          .from("technician_teams")
          .select("*, technician_team_members(technician_id, profiles(id, full_name))")
          .order("name"),
        ctx
      ),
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
          .limit(500),
        ctx
      ),
      applyOrgScope(
        service
          .from("cleaning_logs")
          .select(
            "*, sites!inner(org_id, name, cleaning_cycle_days, last_cleaned_on), profiles!cleaning_logs_performed_by_fkey(id, full_name, username)"
          )
          .order("performed_at", { ascending: false })
          .limit(250),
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

    return NextResponse.json(
      {
        role: ctx.role,
        sites,
        locations: locRes.data ?? [],
        technicians: techRes.data ?? [],
        teams: teamsRes.data ?? [],
        rules,
        canonicalVisits: cvRes.data ?? [],
        logVisits: lvRes.data ?? [],
        logs,
      },
      {
        status: 200,
        headers: { "Cache-Control": "private, no-store" },
      }
    );
  } catch (err) {
    console.error("[api/cleaning/overview GET] Error:", err);
    return NextResponse.json(
      { error: "Failed to load cleaning overview" },
      { status: 500 }
    );
  }
}
