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

    // 1. Fetch authorized sites first (strictly tenant + Demo Org scoped)
    const [sitesRes, locRes, techRes, teamsRes, cvRes, lvRes] = await Promise.all([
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
    ]);

    const sites = sitesRes.data ?? [];
    const siteIds = sites.map((s: any) => s.id);

    // 2. Fetch cleaning_logs (recent 250) and site_cleaning_rules strictly for authorized siteIds
    let logs: any[] = [];
    let rules: any[] = [];
    if (siteIds.length > 0) {
      const [logsRes, rulesRes] = await Promise.all([
        service
          .from("cleaning_logs")
          .select(
            "*, sites(name, cleaning_cycle_days, last_cleaned_on), profiles!cleaning_logs_performed_by_fkey(id, full_name, username)"
          )
          .in("site_id", siteIds)
          .order("performed_at", { ascending: false })
          .limit(250),
        service.from("site_cleaning_rules").select("*").in("site_id", siteIds),
      ]);
      logs = logsRes.data ?? [];
      rules = rulesRes.data ?? [];
    }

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
