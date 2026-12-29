import { NextRequest, NextResponse } from "next/server";
import { applyOrgScope, requireAuth } from "@/lib/security/auth-guard";
import { DEMO_ORG_ID } from "@/lib/demo-seed";

export const dynamic = "force-dynamic";

const IST_OFFSET_MS = 5.5 * 3600_000;

function toIstDateStr(isoStr: string): string {
  return new Date(new Date(isoStr).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * POST /api/cleaning/planner/calibrate-from-logs
 * Backfills true due dates (last_cleaned_on + normal_interval_days) and historical average wash durations
 * from completed cleaning_logs (is_cycle_complete = true) so rolling-horizon schedules avoid Jan 1 pileups.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin"] });
    if (auth.error) return auth.error;
    const { ctx } = auth;
    const service = ctx.service;

    const sitesQ = applyOrgScope(
      service
        .from("sites")
        .select(
          "id, org_id, name, last_cleaned_on, cleaning_cycle_days, cleaning_location_id, has_sprinklers, equipment_staged, setup_overhead_mins, estimated_wash_mins"
        )
        .neq("org_id", DEMO_ORG_ID),
      ctx
    );

    const { data: sites, error: sitesErr } = await sitesQ;
    if (sitesErr) {
      return NextResponse.json({ error: sitesErr.message }, { status: 500 });
    }
    const siteList = sites ?? [];
    if (siteList.length === 0) {
      return NextResponse.json({ success: true, sitesUpdated: 0, durationsCalibrated: 0 });
    }

    const siteIds = siteList.map((s: any) => s.id);

    const [rulesRes, logsRes, visitsRes, wosRes] = await Promise.all([
      service
        .from("site_cleaning_rules")
        .select("site_id, normal_interval_days")
        .in("site_id", siteIds),
      service
        .from("cleaning_logs")
        .select("id, site_id, performed_at, cleaning_visit_id, work_order_id, is_cycle_complete, attempt_status")
        .in("site_id", siteIds)
        .neq("is_cycle_complete", false)
        .neq("attempt_status", "attempted_not_completed")
        .order("performed_at", { ascending: false }),
      service
        .from("cleaning_visits")
        .select("id, started_at, completed_at")
        .in("site_id", siteIds)
        .not("started_at", "is", null),
      service
        .from("work_orders")
        .select("id, check_in_at, completed_at")
        .in("site_id", siteIds)
        .eq("type", "cleaning")
        .not("check_in_at", "is", null),
    ]);

    const ruleMap = new Map<string, number>();
    (rulesRes.data ?? []).forEach((r: any) => {
      if (r.normal_interval_days && r.normal_interval_days > 0) {
        ruleMap.set(r.site_id, r.normal_interval_days);
      }
    });

    const visitStartMap = new Map<string, string>();
    (visitsRes.data ?? []).forEach((v: any) => {
      if (v.id && v.started_at) visitStartMap.set(v.id, v.started_at);
    });

    const woStartMap = new Map<string, string>();
    (wosRes.data ?? []).forEach((w: any) => {
      if (w.id && w.check_in_at) woStartMap.set(w.id, w.check_in_at);
    });

    const latestLogDateBySite = new Map<string, string>();
    const washDurationsBySite = new Map<string, number[]>();
    const washDurationsByLoc = new Map<string, number[]>();
    const siteLookup = new Map<string, any>();
    siteList.forEach((s: any) => siteLookup.set(s.id, s));

    for (const log of logsRes.data ?? []) {
      if (!log.site_id || !log.performed_at) continue;
      const logYmd = toIstDateStr(log.performed_at);
      const prevLatest = latestLogDateBySite.get(log.site_id);
      if (!prevLatest || logYmd > prevLatest) {
        latestLogDateBySite.set(log.site_id, logYmd);
      }

      // Compute historical wash duration if check-in / started_at timestamp exists
      const startIso =
        (log.cleaning_visit_id ? visitStartMap.get(log.cleaning_visit_id) : null) ||
        (log.work_order_id ? woStartMap.get(log.work_order_id) : null);

      if (startIso) {
        const rawMins = Math.round(
          (new Date(log.performed_at).getTime() - new Date(startIso).getTime()) / 60_000
        );
        if (rawMins >= 10 && rawMins <= 720) {
          const clampedTotal = Math.min(480, Math.max(20, rawMins));
          const site = siteLookup.get(log.site_id);
          const setupMins =
            site?.has_sprinklers || site?.equipment_staged
              ? 10
              : (site?.setup_overhead_mins ?? 35);
          const washMins = Math.max(15, clampedTotal - setupMins);

          const sList = washDurationsBySite.get(log.site_id) || [];
          sList.push(washMins);
          washDurationsBySite.set(log.site_id, sList);

          if (site?.cleaning_location_id) {
            const lList = washDurationsByLoc.get(site.cleaning_location_id) || [];
            lList.push(washMins);
            washDurationsByLoc.set(site.cleaning_location_id, lList);
          }
        }
      }
    }

    let sitesUpdated = 0;
    let durationsCalibrated = 0;

    for (const site of siteList) {
      const latestLogDate = latestLogDateBySite.get(site.id);
      const durations = washDurationsBySite.get(site.id);
      const avgWash =
        durations && durations.length > 0
          ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
          : null;

      const patch: Record<string, any> = {};
      if (latestLogDate && (!site.last_cleaned_on || latestLogDate > site.last_cleaned_on)) {
        const intervalDays = ruleMap.get(site.id) || site.cleaning_cycle_days || 15;
        patch.last_cleaned_on = latestLogDate;
        patch.next_cleaning_date = addDays(latestLogDate, intervalDays);
      }
      if (avgWash && avgWash > 0) {
        patch.estimated_wash_mins = avgWash;
        durationsCalibrated++;
      }

      if (Object.keys(patch).length > 0) {
        const { error: updErr } = await service.from("sites").update(patch).eq("id", site.id);
        if (!updErr) sitesUpdated++;
      }
    }

    // Update location group average wash mins where valid historical durations exist
    let locationsCalibrated = 0;
    for (const [locId, durations] of washDurationsByLoc.entries()) {
      if (durations.length === 0) continue;
      const avgWash = Math.round(durations.reduce((a, b) => a + b, 0) / durations.length);
      if (avgWash > 0) {
        const { error: locErr } = await service
          .from("cleaning_locations")
          .update({ estimated_wash_mins: avgWash, updated_at: new Date().toISOString() })
          .eq("id", locId);
        if (!locErr) locationsCalibrated++;
      }
    }

    return NextResponse.json({
      success: true,
      sitesScanned: siteList.length,
      sitesUpdated,
      durationsCalibrated,
      locationsCalibrated,
    });
  } catch (err: any) {
    console.error("[api/cleaning/planner/calibrate-from-logs] Error:", err);
    return NextResponse.json(
      { error: err?.message || "Failed to calibrate schedule from historical logs" },
      { status: 500 }
    );
  }
}
