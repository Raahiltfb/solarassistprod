import { NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { DEMO_ORG_ID } from "@/lib/demo-seed";

export const dynamic = "force-dynamic";

const ALLOWED_ROLES = new Set(["senior_technician", "epc_admin", "super_admin"]);

/**
 * Strictly READ-ONLY Cleaning Schedules, Visits & History API for Senior Technicians.
 * Only implements GET — mutations are permanently forbidden for Senior Technicians.
 */
export async function GET() {
  try {
    const sb = await createClient();
    const {
      data: { user },
    } = await sb.auth.getUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const service = createServiceClient();
    const { data: profile } = await service
      .from("profiles")
      .select("id, role, org_id")
      .eq("id", user.id)
      .single();

    if (!profile || !ALLOWED_ROLES.has(profile.role)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const isSuper = profile.role === "super_admin";
    const orgId = profile.org_id;

    let sitesQ = service
      .from("sites")
      .select("id, name, location, capacity_kwp, cleaning_cycle_days, last_cleaned_on, next_cleaning_date, cleaning_schedule_type, cleaning_location_id")
      .order("name");
    let visitsQ = service
      .from("cleaning_visits")
      .select("id, site_id, cleaning_location_id, scheduled_date, status, assigned_team_id, assigned_technician_id, planner_rationale, sites(name), cleaning_locations(name), technician_teams:assigned_team_id(name)")
      .order("scheduled_date", { ascending: false })
      .limit(150);

    if (!isSuper && orgId) {
      sitesQ = sitesQ.eq("org_id", orgId);
      visitsQ = visitsQ.eq("org_id", orgId);
    } else if (orgId !== DEMO_ORG_ID) {
      sitesQ = sitesQ.neq("org_id", DEMO_ORG_ID);
      visitsQ = visitsQ.neq("org_id", DEMO_ORG_ID);
    }

    const [sitesRes, visitsRes] = await Promise.all([sitesQ, visitsQ]);
    const sites = sitesRes.data ?? [];
    const siteIds = sites.map((s: any) => s.id);

    let logs: any[] = [];
    if (siteIds.length > 0) {
      const { data: logsData } = await service
        .from("cleaning_logs")
        .select("id, site_id, performed_at, performed_by, next_due_on, remarks, safety_photo_url, before_photo_url, after_photo_url, damage_observed, damage_type, damage_photo_url, day_number, total_days, is_cycle_complete, sites(name, location)")
        .in("site_id", siteIds)
        .order("performed_at", { ascending: false })
        .limit(200);
      logs = logsData ?? [];
    }

    return NextResponse.json({
      readOnly: true,
      sites,
      visits: visitsRes.data ?? [],
      logs,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to load cleaning overview" }, { status: 500 });
  }
}
