import { NextRequest, NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { DEMO_ORG_ID } from "@/lib/demo-seed";
import { getInverterStatus, getSiteStatus } from "@/lib/status-utils";
import { expectedDailyGeneration } from "@/lib/integrations/solcast";
import {
  computeDelta,
  enumerateDates,
  generateBuckets,
  getBucketKey,
  isoToTzDateStr,
  normalizeTimeZone,
  resolveDateContext,
  type DateRangeWindow,
} from "@/lib/directors-view-dates";
import type {
  CleaningTrendPoint,
  DataGapDisclosure,
  DirectorKpi,
  DirectorsViewPayload,
  FleetTrendPoint,
  InverterHealthRow,
  MaintenanceTrendPoint,
  OperationsCleaningJobRow,
  OperationsMaintenanceJobRow,
  OperationsTicketRow,
  RecurringFaultTrendPoint,
  RecurringIssueRow,
  SiteHealthRow,
  TeamComparisonRow,
  TeamJobDrilldownRow,
  TeamTrendPoint,
  TechnicianComparisonRow,
  TicketTrendPoint,
} from "@/lib/directors-view-types";

export const dynamic = "force-dynamic";

const ALLOWED_ROLES = new Set(["super_admin", "epc_admin", "senior_technician"]);

type DailyTelemetryRow = {
  inverter_id: string;
  site_id: string;
  date_ist: string;
  generation_kwh: number;
  peak_ac_power_kw: number;
  avg_ac_power_kw: number;
  sample_count: number;
  online_samples: number;
  offline_samples: number;
};

async function fetchAllDailyTelemetry(
  service: ReturnType<typeof createServiceClient>,
  siteIds: string[],
  startDate: string,
  endDate: string
): Promise<DailyTelemetryRow[]> {
  if (siteIds.length === 0 || startDate > endDate) return [];
  const PAGE = 1000;
  // Fetch first page with exact count so remaining pages can be fetched in parallel batches of 4
  const first = await service
    .from("inverter_daily_telemetry")
    .select(
      "inverter_id, site_id, date_ist, generation_kwh, peak_ac_power_kw, avg_ac_power_kw, sample_count, online_samples, offline_samples",
      { count: "exact" }
    )
    .in("site_id", siteIds)
    .gte("date_ist", startDate)
    .lte("date_ist", endDate)
    .order("date_ist", { ascending: true })
    .range(0, PAGE - 1);

  if (first.error || !first.data || first.data.length === 0) {
    if (first.error) {
      console.error("[directors-view] daily telemetry fetch error:", first.error.message);
    }
    return [];
  }

  const normalize = (list: any[]): DailyTelemetryRow[] =>
    list.map((r: any) => ({
      inverter_id: r.inverter_id,
      site_id: r.site_id,
      date_ist: String(r.date_ist).slice(0, 10),
      generation_kwh: Number(r.generation_kwh || 0),
      peak_ac_power_kw: Number(r.peak_ac_power_kw || 0),
      avg_ac_power_kw: Number(r.avg_ac_power_kw || 0),
      sample_count: Number(r.sample_count || 0),
      online_samples: Number(r.online_samples || 0),
      offline_samples: Number(r.offline_samples || 0),
    }));

  const rows: DailyTelemetryRow[] = normalize(first.data);
  const totalCount = Math.min(first.count ?? rows.length, 40_000);
  if (rows.length < PAGE || totalCount <= PAGE) return rows;

  const pageStarts: number[] = [];
  for (let offset = PAGE; offset < totalCount; offset += PAGE) {
    pageStarts.push(offset);
  }

  // Fetch remaining pages in small parallel waves of 4 (fast without stressing DB)
  for (let i = 0; i < pageStarts.length; i += 4) {
    const wave = pageStarts.slice(i, i + 4);
    const results = await Promise.all(
      wave.map((offset) =>
        service
          .from("inverter_daily_telemetry")
          .select(
            "inverter_id, site_id, date_ist, generation_kwh, peak_ac_power_kw, avg_ac_power_kw, sample_count, online_samples, offline_samples"
          )
          .in("site_id", siteIds)
          .gte("date_ist", startDate)
          .lte("date_ist", endDate)
          .order("date_ist", { ascending: true })
          .range(offset, offset + PAGE - 1)
      )
    );
    for (const r of results) {
      if (r.data && r.data.length > 0) rows.push(...normalize(r.data));
    }
  }
  return rows;
}

async function fetchAllRows<T>(
  queryBuilder: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>
): Promise<T[]> {
  const PAGE = 1000;
  const out: T[] = [];
  for (let page = 0; page < 20; page++) {
    const from = page * PAGE;
    const { data, error } = await queryBuilder(from, from + PAGE - 1);
    if (error || !data || data.length === 0) break;
    out.push(...data);
    if (data.length < PAGE) break;
  }
  return out;
}

function fmtNum(v: number | null, decimals = 0): string {
  if (v === null || Number.isNaN(v)) return "N/A";
  return v.toLocaleString("en-IN", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function fmtPct(v: number | null): string {
  if (v === null || Number.isNaN(v)) return "N/A";
  return `${v.toFixed(1)}%`;
}

function fmtHours(v: number | null): string {
  if (v === null || Number.isNaN(v)) return "N/A";
  if (v < 1) return `${Math.round(v * 60)}m`;
  if (v < 48) return `${v.toFixed(1)}h`;
  return `${(v / 24).toFixed(1)}d`;
}

function inDateRange(d: string | null | undefined, w: DateRangeWindow): boolean {
  if (!d) return false;
  return d >= w.startDate && d <= w.endDate;
}

function diffHours(startIso?: string | null, endIso?: string | null): number | null {
  if (!startIso || !endIso) return null;
  const s = new Date(startIso).getTime();
  const e = new Date(endIso).getTime();
  if (Number.isNaN(s) || Number.isNaN(e) || e < s) return null;
  const hrs = (e - s) / 3600_000;
  // Filter clearly nonsensical durations (> 365 days)
  if (hrs > 8760) return null;
  return Number(hrs.toFixed(2));
}

function isPreventiveWorkOrder(wo: any): boolean {
  const t = String(wo.type || "").toLowerCase();
  return (t === "maintenance" || t === "inspection") && !wo.ticket_id;
}

function isCorrectiveWorkOrder(wo: any): boolean {
  const t = String(wo.type || "").toLowerCase();
  if (t === "cleaning") return false;
  return t === "alarm_investigation" || Boolean(wo.ticket_id);
}

export async function GET(req: NextRequest) {
  try {
    const sb = await createClient();
    const {
      data: { user },
    } = await sb.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const service = createServiceClient();
    const { data: profile } = await service
      .from("profiles")
      .select("id, full_name, role, org_id")
      .eq("id", user.id)
      .single();

    if (!profile || !ALLOWED_ROLES.has(profile.role)) {
      return NextResponse.json(
        { error: "Access restricted to Directors, Admins, and Senior Technicians." },
        { status: 403 }
      );
    }

    const isDemoOrg = profile.org_id === DEMO_ORG_ID;

    // Fetch org metadata + sites + teams + profiles with strict multi-tenant isolation
    let sitesQ = service
      .from("sites")
      .select(
        "id, org_id, name, location, latitude, longitude, capacity_kwp, commissioned_on, cleaning_cycle_days, last_cleaned_on, next_cleaning_date, service_tier, timezone"
      )
      .order("name");

    let teamsQ = service
      .from("technician_teams")
      .select(
        "id, name, color_code, is_active, org_id, technician_team_members(technician_id)"
      )
      .order("name");

    let profilesQ = service
      .from("profiles")
      .select("id, full_name, username, role, org_id")
      .order("full_name");

    if (isDemoOrg) {
      sitesQ = sitesQ.eq("org_id", DEMO_ORG_ID);
      teamsQ = teamsQ.eq("org_id", DEMO_ORG_ID);
      profilesQ = profilesQ.eq("org_id", DEMO_ORG_ID);
    } else if (profile.role === "super_admin") {
      sitesQ = sitesQ.neq("org_id", DEMO_ORG_ID);
      teamsQ = teamsQ.or(`org_id.is.null,org_id.neq.${DEMO_ORG_ID}`);
      profilesQ = profilesQ.or(`org_id.is.null,org_id.neq.${DEMO_ORG_ID}`);
    } else if (profile.org_id) {
      sitesQ = sitesQ.eq("org_id", profile.org_id);
      teamsQ = teamsQ.eq("org_id", profile.org_id);
      profilesQ = profilesQ.eq("org_id", profile.org_id);
    } else {
      sitesQ = sitesQ.neq("org_id", DEMO_ORG_ID);
      teamsQ = teamsQ.or(`org_id.is.null,org_id.neq.${DEMO_ORG_ID}`);
      profilesQ = profilesQ.or(`org_id.is.null,org_id.neq.${DEMO_ORG_ID}`);
    }

    const [orgRes, sitesRes, teamsRes, profilesRes] = await Promise.all([
      profile.org_id
        ? service.from("organizations").select("id, name").eq("id", profile.org_id).maybeSingle()
        : Promise.resolve({ data: null }),
      sitesQ,
      teamsQ,
      profilesQ,
    ]);

    const sites = (sitesRes.data ?? []) as any[];
    const teams = (teamsRes.data ?? []) as any[];
    const allProfiles = (profilesRes.data ?? []) as any[];
    const siteIds = sites.map((s) => s.id);

    const orgTimezone = normalizeTimeZone(sites.find((s) => s.timezone)?.timezone);

    const sp = req.nextUrl.searchParams;
    const dateCtx = resolveDateContext({
      preset: sp.get("preset"),
      start: sp.get("start"),
      end: sp.get("end"),
      compare: sp.get("compare"),
      timezone: orgTimezone,
    });

    const { current, comparison, granularity, todayStr, timezone } = dateCtx;

    // Overall ISO bounds covering both current & comparison windows for logs & alerts
    const overallStartIso = comparison
      ? comparison.startIso < current.startIso
        ? comparison.startIso
        : current.startIso
      : current.startIso;
    const overallEndIso = comparison
      ? comparison.endIso > current.endIso
        ? comparison.endIso
        : current.endIso
      : current.endIso;

    // Lookups
    const siteById = new Map<string, any>(sites.map((s) => [s.id, s]));
    const profileById = new Map<string, any>(allProfiles.map((p) => [p.id, p]));
    const teamById = new Map<string, any>(teams.map((t) => [t.id, t]));
    const fieldTechnicians = allProfiles.filter(
      (p) => p.role === "technician" || p.role === "senior_technician"
    );

    const teamToMemberIds = new Map<string, string[]>();
    const techToCurrentTeamId = new Map<string, string>();
    for (const t of teams) {
      const mids: string[] = [];
      for (const m of t.technician_team_members || []) {
        if (m.technician_id) {
          mids.push(m.technician_id);
          if (!techToCurrentTeamId.has(m.technician_id)) {
            techToCurrentTeamId.set(m.technician_id, t.id);
          }
        }
      }
      teamToMemberIds.set(t.id, mids);
    }

    const getPersonName = (id: string | null | undefined) => {
      if (!id) return "Unassigned";
      const p = profileById.get(id);
      return p?.full_name || p?.username || "Technician";
    };
    const getTeamName = (id: string | null | undefined) => {
      if (!id) return "Unassigned";
      return teamById.get(id)?.name || "Unassigned";
    };

    // Fetch daily telemetry for current & comparison windows independently so "Same period last year"
    // never fetches the unused months in between!
    const fetchDailyTelemetryForWindows = async (): Promise<DailyTelemetryRow[]> => {
      const curEnd = current.endDate <= todayStr ? current.endDate : todayStr;
      if (!comparison) {
        return fetchAllDailyTelemetry(service, siteIds, current.startDate, curEnd);
      }
      const compEnd = comparison.endDate <= todayStr ? comparison.endDate : todayStr;
      const [curRows, compRows] = await Promise.all([
        fetchAllDailyTelemetry(service, siteIds, current.startDate, curEnd),
        fetchAllDailyTelemetry(service, siteIds, comparison.startDate, compEnd),
      ]);
      const dedup = new Map<string, DailyTelemetryRow>();
      for (const r of [...compRows, ...curRows]) {
        dedup.set(`${r.inverter_id}:${r.date_ist}`, r);
      }
      return Array.from(dedup.values());
    };

    // Parallel operational & telemetry fetches (ZERO raw telemetry full-table scans)
    const [
      invertersRes,
      dailyTelemetryRows,
      earliestTelRes,
      latestTelRes,
      cleaningLogs,
      cleaningVisits,
      workOrders,
      tickets,
      periodAlerts,
      openAlertsRes,
    ] =
      siteIds.length > 0
        ? await Promise.all([
            service
              .from("inverters")
              .select("id, site_id, oem, model, serial_number, capacity_kw, status, last_seen_at, installed_on")
              .in("site_id", siteIds),
            fetchDailyTelemetryForWindows(),
            service
              .from("inverter_daily_telemetry")
              .select("date_ist")
              .in("site_id", siteIds)
              .order("date_ist", { ascending: true })
              .limit(1)
              .maybeSingle(),
            service
              .from("inverter_daily_telemetry")
              .select("date_ist")
              .in("site_id", siteIds)
              .order("date_ist", { ascending: false })
              .limit(1)
              .maybeSingle(),
            fetchAllRows<any>((from, to) =>
              service
                .from("cleaning_logs")
                .select(
                  "id, site_id, performed_by, team_id, performed_at, remarks, work_order_id, cleaning_visit_id, attempt_status, not_done_reason, is_cycle_complete"
                )
                .in("site_id", siteIds)
                .gte("performed_at", overallStartIso)
                .lte("performed_at", overallEndIso)
                .order("performed_at", { ascending: false })
                .range(from, to)
            ),
            fetchAllRows<any>((from, to) =>
              service
                .from("cleaning_visits")
                .select(
                  "id, site_id, cycle_period, target_due_date, scheduled_date, assigned_team_id, assigned_technician_id, status, started_at, completed_at, execution_log_id, created_at"
                )
                .in("site_id", siteIds)
                .order("scheduled_date", { ascending: false })
                .range(from, to)
            ),
            fetchAllRows<any>((from, to) =>
              service
                .from("work_orders")
                .select(
                  "id, site_id, ticket_id, technician_id, team_id, title, type, status, scheduled_date, check_in_at, completed_at, created_at"
                )
                .in("site_id", siteIds)
                .order("created_at", { ascending: false })
                .range(from, to)
            ),
            fetchAllRows<any>((from, to) =>
              service
                .from("tickets")
                .select(
                  "id, site_id, alert_id, inverter_id, title, status, priority, sla_due_at, resolved_at, verified_at, created_at, reopened_count, reopened_at, senior_owner_id, delegated_technician_id, request_source"
                )
                .in("site_id", siteIds)
                .order("created_at", { ascending: false })
                .range(from, to)
            ),
            fetchAllRows<any>((from, to) =>
              service
                .from("alerts")
                .select(
                  "id, site_id, inverter_id, code, title, severity, status, triggered_at, resolved_at, category, requires_technician, ticket_id"
                )
                .in("site_id", siteIds)
                .gte("triggered_at", overallStartIso)
                .lte("triggered_at", overallEndIso)
                .order("triggered_at", { ascending: false })
                .range(from, to)
            ),
            service
              .from("alerts")
              .select(
                "id, site_id, inverter_id, code, title, severity, status, triggered_at, resolved_at, category, requires_technician, ticket_id"
              )
              .in("site_id", siteIds)
              .eq("status", "open"),
          ])
        : [
            { data: [] },
            [],
            { data: null },
            { data: null },
            [],
            [],
            [],
            [],
            [],
            { data: [] },
          ];

    const inverters = (invertersRes.data ?? []) as any[];
    const openAlerts = (openAlertsRes.data ?? []) as any[];
    const inverterIds = inverters.map((i) => i.id);

    // Live latest telemetry for Point-in-Time Fleet Health status
    let latestTelemetry: any[] = [];
    if (inverterIds.length > 0) {
      const latestRes = await service.rpc("get_latest_telemetry", { inverter_ids: inverterIds });
      latestTelemetry = latestRes.data ?? [];
    }
    const latestTelemetryMap = new Map<string, any>(
      latestTelemetry.map((t: any) => [t.inverter_id, t])
    );

    const visitById = new Map<string, any>(cleaningVisits.map((v: any) => [v.id, v]));

    // =========================================================================
    // HELPER: COMPUTE OPERATIONS METRICS FOR ANY WINDOW (Current or Comparison)
    // =========================================================================
    const computeOpsForWindow = (w: DateRangeWindow) => {
      // 1. Cleaning visits scheduled in window
      const scheduledVisits = cleaningVisits.filter((v) => {
        if (v.status === "cancelled") return false;
        const d = String(v.scheduled_date || v.target_due_date || "").slice(0, 10);
        return inDateRange(d, w);
      });

      // 2. Cleaning logs performed in window
      const logsInWindow = cleaningLogs.filter((l) =>
        inDateRange(isoToTzDateStr(l.performed_at, timezone), w)
      );

      // Deduplicate completed cleaning events by (site_id, date) so duplicate logs don't inflate counts or kWp
      const completedUniqueMap = new Map<string, any>();
      let attemptedNotDoneCount = 0;
      for (const l of logsInWindow) {
        const dStr = isoToTzDateStr(l.performed_at, timezone);
        if (l.attempt_status === "attempted_not_completed") {
          attemptedNotDoneCount++;
          continue;
        }
        const key = `${l.site_id}:${dStr}`;
        if (!completedUniqueMap.has(key)) {
          completedUniqueMap.set(key, l);
        }
      }

      const completedCleaningsCount = completedUniqueMap.size;
      let kwCleaned = 0;
      for (const l of completedUniqueMap.values()) {
        kwCleaned += Number(siteById.get(l.site_id)?.capacity_kwp || 0);
      }

      // Scheduled visits completed count (status completed/acknowledged OR matching log on site same day)
      let scheduledVisitsCompleted = 0;
      for (const v of scheduledVisits) {
        const d = String(v.scheduled_date || v.target_due_date || "").slice(0, 10);
        if (
          v.status === "completed" ||
          v.status === "acknowledged" ||
          completedUniqueMap.has(`${v.site_id}:${d}`)
        ) {
          scheduledVisitsCompleted++;
        }
      }

      const cleaningCompletionRatePct =
        scheduledVisits.length > 0
          ? Number(((scheduledVisitsCompleted / scheduledVisits.length) * 100).toFixed(1))
          : null;

      // 3. Preventive & Corrective Maintenance (work_orders where type != 'cleaning')
      const pmScheduled = workOrders.filter((wo) => {
        if (!isPreventiveWorkOrder(wo)) return false;
        const d = String(wo.scheduled_date || isoToTzDateStr(wo.created_at, timezone)).slice(0, 10);
        return inDateRange(d, w);
      });
      const pmCompleted = workOrders.filter((wo) => {
        if (!isPreventiveWorkOrder(wo)) return false;
        if (wo.status !== "completed") return false;
        const d = isoToTzDateStr(wo.completed_at || wo.scheduled_date || wo.created_at, timezone);
        return inDateRange(d, w);
      });

      const correctiveJobs = workOrders.filter((wo) => {
        if (!isCorrectiveWorkOrder(wo)) return false;
        const d = String(wo.scheduled_date || isoToTzDateStr(wo.created_at, timezone)).slice(0, 10);
        return inDateRange(d, w);
      });
      const correctiveCompleted = correctiveJobs.filter((wo) => wo.status === "completed");

      // 4. Tickets raised, resolved, avg resolution time, SLA compliance
      const ticketsRaised = tickets.filter((t) =>
        inDateRange(isoToTzDateStr(t.created_at, timezone), w)
      );
      const ticketsResolved = tickets.filter((t) => {
        const isRes = t.status === "resolved" || t.status === "closed" || Boolean(t.resolved_at);
        if (!isRes) return false;
        const resDate = isoToTzDateStr(t.resolved_at || t.verified_at || t.created_at, timezone);
        return inDateRange(resDate, w);
      });

      const resHoursList: number[] = [];
      let slaEvaluated = 0;
      let slaMet = 0;
      for (const t of ticketsResolved) {
        const resolvedTs = t.resolved_at || t.verified_at;
        const hrs = diffHours(t.created_at, resolvedTs);
        if (hrs !== null) resHoursList.push(hrs);
        if (t.sla_due_at && resolvedTs) {
          slaEvaluated++;
          if (new Date(resolvedTs).getTime() <= new Date(t.sla_due_at).getTime()) {
            slaMet++;
          }
        }
      }
      // Also count tickets raised in window that are still open and already breached SLA
      const nowMs = Date.now();
      for (const t of ticketsRaised) {
        const isOpen = t.status !== "resolved" && t.status !== "closed" && !t.resolved_at;
        if (isOpen && t.sla_due_at && new Date(t.sla_due_at).getTime() < nowMs) {
          slaEvaluated++;
        }
      }

      const avgResolutionHours =
        resHoursList.length > 0
          ? Number((resHoursList.reduce((a, b) => a + b, 0) / resHoursList.length).toFixed(1))
          : null;
      const slaCompliancePct =
        slaEvaluated > 0 ? Number(((slaMet / slaEvaluated) * 100).toFixed(1)) : null;

      // 5. Repeat complaints / recurring issues in window
      const reopenedTickets = ticketsRaised.filter((t) => Number(t.reopened_count || 0) > 0);
      const siteTicketGroups = new Map<string, any[]>();
      for (const t of ticketsRaised) {
        const arr = siteTicketGroups.get(t.site_id) || [];
        arr.push(t);
        siteTicketGroups.set(t.site_id, arr);
      }
      const alertsInWindow = periodAlerts.filter((a) =>
        inDateRange(isoToTzDateStr(a.triggered_at, timezone), w)
      );
      const siteAlertCodeGroups = new Map<string, any[]>();
      for (const a of alertsInWindow) {
        const k = `${a.site_id}::${a.code || a.category || "ALERT"}`;
        const arr = siteAlertCodeGroups.get(k) || [];
        arr.push(a);
        siteAlertCodeGroups.set(k, arr);
      }

      const recurringList: RecurringIssueRow[] = [];
      for (const [sid, list] of siteTicketGroups.entries()) {
        const reopened = list.filter((t) => Number(t.reopened_count || 0) > 0).length;
        if (list.length >= 2 || reopened > 0) {
          recurringList.push({
            siteId: sid,
            siteName: siteById.get(sid)?.name || "Unknown Site",
            category: reopened > 0 ? "Reopened / Repeat Tickets" : "Multiple Tickets in Period",
            occurrences: list.length,
            reopenedTickets: reopened,
            latestAt: list[0]?.created_at || "",
            source: "tickets",
          });
        }
      }
      for (const [key, list] of siteAlertCodeGroups.entries()) {
        if (list.length >= 3) {
          const [sid, code] = key.split("::");
          recurringList.push({
            siteId: sid,
            siteName: siteById.get(sid)?.name || "Unknown Site",
            category: `Recurring Alert: ${code}`,
            occurrences: list.length,
            reopenedTickets: 0,
            latestAt: list[0]?.triggered_at || "",
            source: "alerts",
          });
        }
      }
      recurringList.sort((a, b) => b.occurrences - a.occurrences);

      const recurringCount =
        reopenedTickets.length +
        recurringList.filter((r) => r.source === "tickets" && r.reopenedTickets === 0).length +
        recurringList.filter((r) => r.source === "alerts").length;

      return {
        scheduledVisits,
        scheduledVisitsCompleted,
        completedUniqueMap,
        completedCleaningsCount,
        attemptedNotDoneCount,
        kwCleaned: Number(kwCleaned.toFixed(1)),
        cleaningCompletionRatePct,
        pmScheduled,
        pmCompleted,
        correctiveJobs,
        correctiveCompleted,
        ticketsRaised,
        ticketsResolved,
        avgResolutionHours,
        slaCompliancePct,
        slaEvaluated,
        slaMet,
        recurringList,
        recurringCount,
        logsInWindow,
        alertsInWindow,
      };
    };

    const opsCur = computeOpsForWindow(current);
    const opsComp = comparison ? computeOpsForWindow(comparison) : null;

    // Point-in-time ticket metrics
    const nowMs = Date.now();
    const openTicketsNow = tickets.filter((t) => t.status !== "resolved" && t.status !== "closed");
    const overdueTicketsNow = openTicketsNow.filter(
      (t) => t.sla_due_at && new Date(t.sla_due_at).getTime() < nowMs
    );

    const makeKpi = (
      cfg: Omit<DirectorKpi, "absDelta" | "pctDelta"> & { rawComp?: number | null }
    ): DirectorKpi => {
      const compVal = cfg.metricType === "point_in_time" ? null : cfg.comparisonValue;
      const { absDelta, pctDelta } = computeDelta(cfg.value, compVal);
      return {
        ...cfg,
        comparisonValue: compVal,
        absDelta,
        pctDelta,
      };
    };

    const operationsKpis: DirectorKpi[] = [
      makeKpi({
        key: "cleaning_scheduled",
        label: "Cleanings Scheduled",
        value: opsCur.scheduledVisits.length,
        displayValue: fmtNum(opsCur.scheduledVisits.length),
        sublabel: `${opsCur.scheduledVisitsCompleted} of scheduled completed`,
        metricType: "period",
        comparisonValue: opsComp ? opsComp.scheduledVisits.length : null,
        higherIsBetter: null,
        definition: "Total module cleaning visits scheduled in the Monthly Planner within the selected date range (excluding cancelled).",
        formula: "COUNT(cleaning_visits WHERE status != 'cancelled' AND scheduled_date IN range)",
        source: "cleaning_visits",
        drilldownKey: "cleaning_scheduled",
      }),
      makeKpi({
        key: "cleaning_completed",
        label: "Cleanings Completed",
        value: opsCur.completedCleaningsCount,
        displayValue: fmtNum(opsCur.completedCleaningsCount),
        sublabel: `${fmtNum(opsCur.kwCleaned, 0)} kWp washed · ${opsCur.attemptedNotDoneCount} blocked`,
        metricType: "cumulative",
        comparisonValue: opsComp ? opsComp.completedCleaningsCount : null,
        higherIsBetter: true,
        definition: "Unique site-day module cleanings completed during the selected period (deduplicated per site per day).",
        formula: "COUNT(DISTINCT site_id + IST date FROM cleaning_logs WHERE attempt_status != 'attempted_not_completed')",
        source: "cleaning_logs",
        drilldownKey: "cleaning_completed",
      }),
      makeKpi({
        key: "cleaning_completion_rate",
        label: "Cleaning Completion Rate",
        value: opsCur.cleaningCompletionRatePct,
        displayValue: fmtPct(opsCur.cleaningCompletionRatePct),
        sublabel:
          opsCur.scheduledVisits.length > 0
            ? `${opsCur.scheduledVisitsCompleted}/${opsCur.scheduledVisits.length} planned visits`
            : "No scheduled visits in period",
        unit: "%",
        metricType: "period",
        comparisonValue: opsComp ? opsComp.cleaningCompletionRatePct : null,
        higherIsBetter: true,
        definition: "Percentage of planned cleaning visits in the selected range that reached completed status or had a verified cleaning log.",
        formula: "(Completed Scheduled Visits / Total Scheduled Visits) × 100",
        source: "cleaning_visits + cleaning_logs",
        drilldownKey: "cleaning_scheduled",
        dataGapNote:
          opsCur.scheduledVisits.length === 0
            ? "No planner visits scheduled in this date window; rate shown as N/A rather than 0%."
            : undefined,
      }),
      makeKpi({
        key: "preventive_maintenance",
        label: "Preventive Maintenance",
        value: opsCur.pmCompleted.length,
        displayValue: `${opsCur.pmCompleted.length} / ${opsCur.pmScheduled.length}`,
        sublabel:
          opsCur.pmScheduled.length > 0
            ? `${Math.round((opsCur.pmCompleted.length / opsCur.pmScheduled.length) * 100)}% completed vs scheduled`
            : "No PM jobs scheduled",
        metricType: "period",
        comparisonValue: opsComp ? opsComp.pmCompleted.length : null,
        higherIsBetter: true,
        definition: "Completed vs scheduled preventive maintenance and inspection work orders (non-ticketed).",
        formula: "work_orders WHERE type IN ('maintenance','inspection') AND ticket_id IS NULL",
        source: "work_orders",
        drilldownKey: "maintenance_preventive",
      }),
      makeKpi({
        key: "corrective_maintenance",
        label: "Corrective Maintenance",
        value: opsCur.correctiveJobs.length,
        displayValue: fmtNum(opsCur.correctiveJobs.length),
        sublabel: `${opsCur.correctiveCompleted.length} completed`,
        metricType: "period",
        comparisonValue: opsComp ? opsComp.correctiveJobs.length : null,
        higherIsBetter: false,
        definition: "Fault-driven corrective maintenance work orders (alarm investigations or ticket-linked interventions).",
        formula: "work_orders WHERE type = 'alarm_investigation' OR ticket_id IS NOT NULL",
        source: "work_orders",
        drilldownKey: "maintenance_corrective",
      }),
      makeKpi({
        key: "tickets_raised",
        label: "Tickets Raised",
        value: opsCur.ticketsRaised.length,
        displayValue: fmtNum(opsCur.ticketsRaised.length),
        sublabel: `${opsCur.ticketsRaised.filter((t) => t.priority === "p1").length} P1 critical`,
        metricType: "period",
        comparisonValue: opsComp ? opsComp.ticketsRaised.length : null,
        higherIsBetter: false,
        definition: "Total service tickets created during the selected date range.",
        formula: "COUNT(tickets WHERE created_at IN range)",
        source: "tickets",
        drilldownKey: "tickets_raised",
      }),
      makeKpi({
        key: "tickets_resolved",
        label: "Tickets Resolved",
        value: opsCur.ticketsResolved.length,
        displayValue: fmtNum(opsCur.ticketsResolved.length),
        sublabel: "Closed or resolved in period",
        metricType: "period",
        comparisonValue: opsComp ? opsComp.ticketsResolved.length : null,
        higherIsBetter: true,
        definition: "Total service tickets resolved or closed with resolution timestamp inside the selected range.",
        formula: "COUNT(tickets WHERE resolved_at IN range)",
        source: "tickets",
        drilldownKey: "tickets_resolved",
      }),
      makeKpi({
        key: "tickets_open",
        label: "Open Tickets",
        value: openTicketsNow.length,
        displayValue: fmtNum(openTicketsNow.length),
        sublabel: `${openTicketsNow.filter((t) => t.priority === "p1").length} P1 · ${openTicketsNow.filter((t) => t.priority === "p2").length} P2`,
        metricType: "point_in_time",
        comparisonValue: null,
        higherIsBetter: false,
        definition: "Current active unresolved ticket backlog across all managed sites (point-in-time snapshot; see Ticket Backlog trend for historical levels).",
        formula: "COUNT(tickets WHERE status NOT IN ('resolved','closed'))",
        source: "tickets",
        drilldownKey: "tickets_open",
      }),
      makeKpi({
        key: "tickets_overdue",
        label: "Overdue Tickets",
        value: overdueTicketsNow.length,
        displayValue: fmtNum(overdueTicketsNow.length),
        sublabel: "Past SLA deadline now",
        metricType: "point_in_time",
        comparisonValue: null,
        higherIsBetter: false,
        definition: "Currently open tickets whose SLA due timestamp (sla_due_at) has already elapsed.",
        formula: "COUNT(open tickets WHERE sla_due_at < NOW())",
        source: "tickets",
        drilldownKey: "tickets_overdue",
      }),
      makeKpi({
        key: "avg_resolution_time",
        label: "Avg Resolution Time",
        value: opsCur.avgResolutionHours,
        displayValue: fmtHours(opsCur.avgResolutionHours),
        sublabel: `${opsCur.ticketsResolved.length} resolved tickets`,
        unit: "h",
        metricType: "period",
        comparisonValue: opsComp ? opsComp.avgResolutionHours : null,
        higherIsBetter: false,
        definition: "Mean elapsed hours from ticket creation (created_at) to resolution (resolved_at) for tickets resolved during the selected range.",
        formula: "AVG(resolved_at - created_at) for tickets resolved in period",
        source: "tickets",
        drilldownKey: "tickets_resolved",
      }),
      makeKpi({
        key: "repeat_issues",
        label: "Repeat / Recurring Issues",
        value: opsCur.recurringCount,
        displayValue: fmtNum(opsCur.recurringCount),
        sublabel: `${opsCur.recurringList.length} recurring patterns`,
        metricType: "period",
        comparisonValue: opsComp ? opsComp.recurringCount : null,
        higherIsBetter: false,
        definition: "Reopened tickets plus sites experiencing repeat tickets (2+) or repeated fault alert codes (3+) during the selected period.",
        formula: "Reopened tickets + sites with >=2 tickets or >=3 same-code alerts in range",
        source: "tickets + alerts",
        drilldownKey: "recurring_issues",
      }),
      makeKpi({
        key: "sla_compliance",
        label: "SLA Compliance",
        value: opsCur.slaCompliancePct,
        displayValue: fmtPct(opsCur.slaCompliancePct),
        sublabel:
          opsCur.slaEvaluated > 0
            ? `${opsCur.slaMet}/${opsCur.slaEvaluated} within SLA`
            : "No SLA-tracked tickets in period",
        unit: "%",
        metricType: "period",
        comparisonValue: opsComp ? opsComp.slaCompliancePct : null,
        higherIsBetter: true,
        definition: "Percentage of SLA-tracked tickets resolved on or before sla_due_at (including open tickets raised in period that already breached SLA).",
        formula: "(Tickets Resolved <= sla_due_at / SLA-Evaluated Tickets) × 100",
        source: "tickets",
        drilldownKey: "tickets_raised",
      }),
    ];

    // Operations Historical Trend Buckets
    const buckets = generateBuckets(current.startDate, current.endDate, granularity);

    const cleaningTrend: CleaningTrendPoint[] = buckets.map((b) => {
      const sched = opsCur.scheduledVisits.filter((v) => {
        const d = String(v.scheduled_date || v.target_due_date || "").slice(0, 10);
        return d >= b.startDate && d <= b.endDate;
      });
      const completedKeys = new Set<string>();
      let kw = 0;
      let blocked = 0;
      for (const l of opsCur.logsInWindow) {
        const d = isoToTzDateStr(l.performed_at, timezone);
        if (d < b.startDate || d > b.endDate) continue;
        if (l.attempt_status === "attempted_not_completed") {
          blocked++;
        } else {
          const k = `${l.site_id}:${d}`;
          if (!completedKeys.has(k)) {
            completedKeys.add(k);
            kw += Number(siteById.get(l.site_id)?.capacity_kwp || 0);
          }
        }
      }
      let schedDone = 0;
      for (const v of sched) {
        const d = String(v.scheduled_date || v.target_due_date || "").slice(0, 10);
        if (
          v.status === "completed" ||
          v.status === "acknowledged" ||
          completedKeys.has(`${v.site_id}:${d}`)
        ) {
          schedDone++;
        }
      }
      return {
        bucketKey: b.key,
        label: b.label,
        scheduled: sched.length,
        completed: completedKeys.size,
        attemptedNotDone: blocked,
        completionRatePct:
          sched.length > 0 ? Number(((schedDone / sched.length) * 100).toFixed(1)) : null,
        kwCleaned: Number(kw.toFixed(1)),
      };
    });

    const maintenanceTrend: MaintenanceTrendPoint[] = buckets.map((b) => {
      const pmSched = opsCur.pmScheduled.filter((wo) => {
        const d = String(wo.scheduled_date || isoToTzDateStr(wo.created_at, timezone)).slice(0, 10);
        return d >= b.startDate && d <= b.endDate;
      }).length;
      const pmDone = opsCur.pmCompleted.filter((wo) => {
        const d = isoToTzDateStr(wo.completed_at || wo.scheduled_date || wo.created_at, timezone);
        return d >= b.startDate && d <= b.endDate;
      }).length;
      const corr = opsCur.correctiveJobs.filter((wo) => {
        const d = String(wo.scheduled_date || isoToTzDateStr(wo.created_at, timezone)).slice(0, 10);
        return d >= b.startDate && d <= b.endDate;
      });
      return {
        bucketKey: b.key,
        label: b.label,
        preventiveScheduled: pmSched,
        preventiveCompleted: pmDone,
        correctiveJobs: corr.length,
        correctiveCompleted: corr.filter((w) => w.status === "completed").length,
      };
    });

    const ticketTrend: TicketTrendPoint[] = buckets.map((b) => {
      const raised = opsCur.ticketsRaised.filter((t) => {
        const d = isoToTzDateStr(t.created_at, timezone);
        return d >= b.startDate && d <= b.endDate;
      });
      const resolved = opsCur.ticketsResolved.filter((t) => {
        const d = isoToTzDateStr(t.resolved_at || t.verified_at || t.created_at, timezone);
        return d >= b.startDate && d <= b.endDate;
      });

      // Exact historical backlog at end of bucket using immutable created_at & resolved_at timestamps
      const backlogAtEnd = tickets.filter((t) => {
        const cDate = isoToTzDateStr(t.created_at, timezone);
        if (!cDate || cDate > b.endDate) return false;
        const isClosed = t.status === "resolved" || t.status === "closed" || Boolean(t.resolved_at);
        if (!isClosed) return true;
        const rDate = isoToTzDateStr(t.resolved_at || t.verified_at || t.created_at, timezone);
        return rDate > b.endDate;
      }).length;

      const hrs: number[] = [];
      let sEval = 0;
      let sMet = 0;
      for (const t of resolved) {
        const resolvedTs = t.resolved_at || t.verified_at;
        const h = diffHours(t.created_at, resolvedTs);
        if (h !== null) hrs.push(h);
        if (t.sla_due_at && resolvedTs) {
          sEval++;
          if (new Date(resolvedTs).getTime() <= new Date(t.sla_due_at).getTime()) {
            sMet++;
          }
        }
      }
      return {
        bucketKey: b.key,
        label: b.label,
        raised: raised.length,
        resolved: resolved.length,
        backlogAtEnd,
        avgResolutionHours:
          hrs.length > 0 ? Number((hrs.reduce((a, c) => a + c, 0) / hrs.length).toFixed(1)) : null,
        slaCompliancePct: sEval > 0 ? Number(((sMet / sEval) * 100).toFixed(1)) : null,
      };
    });

    const recurringFaultTrend: RecurringFaultTrendPoint[] = buckets.map((b) => {
      const recT = opsCur.ticketsRaised.filter((t) => {
        const d = isoToTzDateStr(t.created_at, timezone);
        return d >= b.startDate && d <= b.endDate && Number(t.reopened_count || 0) > 0;
      }).length;
      const bAlerts = opsCur.alertsInWindow.filter((a) => {
        const d = isoToTzDateStr(a.triggered_at, timezone);
        return d >= b.startDate && d <= b.endDate;
      });
      // Count alerts belonging to recurring site+code pairs in period
      const codeCounts = new Map<string, number>();
      for (const a of bAlerts) {
        const k = `${a.site_id}::${a.code || a.category || "ALERT"}`;
        codeCounts.set(k, (codeCounts.get(k) || 0) + 1);
      }
      let repeatSiteAlerts = 0;
      for (const cnt of codeCounts.values()) {
        if (cnt >= 2) repeatSiteAlerts += cnt;
      }
      return {
        bucketKey: b.key,
        label: b.label,
        recurringTickets: recT,
        repeatSiteAlerts,
      };
    });

    // Operations Drilldown Rows
    const cleaningJobsDrilldown: OperationsCleaningJobRow[] = [
      ...Array.from(opsCur.completedUniqueMap.values()).map((l: any) => {
        const visit = l.cleaning_visit_id ? visitById.get(l.cleaning_visit_id) : null;
        const resolvedTeamId =
          l.team_id || visit?.assigned_team_id || (l.performed_by ? techToCurrentTeamId.get(l.performed_by) : null);
        return {
          id: l.id,
          recordType: "log" as const,
          siteId: l.site_id,
          siteName: siteById.get(l.site_id)?.name || "Unknown Site",
          capacityKwp: Number(siteById.get(l.site_id)?.capacity_kwp || 0),
          date: isoToTzDateStr(l.performed_at, timezone),
          status: l.attempt_status || "completed",
          technicianName: getPersonName(l.performed_by),
          teamName: getTeamName(resolvedTeamId),
          remarks: l.remarks || null,
        };
      }),
      ...opsCur.logsInWindow
        .filter((l: any) => l.attempt_status === "attempted_not_completed")
        .map((l: any) => ({
          id: l.id,
          recordType: "log" as const,
          siteId: l.site_id,
          siteName: siteById.get(l.site_id)?.name || "Unknown Site",
          capacityKwp: Number(siteById.get(l.site_id)?.capacity_kwp || 0),
          date: isoToTzDateStr(l.performed_at, timezone),
          status: "attempted_not_completed",
          technicianName: getPersonName(l.performed_by),
          teamName: getTeamName(l.team_id || (l.performed_by ? techToCurrentTeamId.get(l.performed_by) : null)),
          remarks: l.not_done_reason || l.remarks || null,
        })),
      ...opsCur.scheduledVisits.map((v: any) => ({
        id: v.id,
        recordType: "scheduled_visit" as const,
        siteId: v.site_id,
        siteName: siteById.get(v.site_id)?.name || "Unknown Site",
        capacityKwp: Number(siteById.get(v.site_id)?.capacity_kwp || 0),
        date: String(v.scheduled_date || v.target_due_date || "").slice(0, 10),
        status: v.status || "planned",
        technicianName: getPersonName(v.assigned_technician_id),
        teamName: getTeamName(v.assigned_team_id),
        remarks: null,
      })),
    ].sort((a, b) => b.date.localeCompare(a.date));

    const maintenanceJobsDrilldown: OperationsMaintenanceJobRow[] = [
      ...opsCur.pmScheduled,
      ...opsCur.correctiveJobs,
    ]
      .filter((wo, idx, arr) => arr.findIndex((x) => x.id === wo.id) === idx)
      .map((wo: any) => ({
        id: wo.id,
        siteId: wo.site_id,
        siteName: siteById.get(wo.site_id)?.name || "Unknown Site",
        title: wo.title || wo.type || "Maintenance Visit",
        category: isCorrectiveWorkOrder(wo) ? ("corrective" as const) : ("preventive" as const),
        rawType: wo.type || "maintenance",
        status: wo.status || "scheduled",
        scheduledDate: wo.scheduled_date || isoToTzDateStr(wo.created_at, timezone),
        completedAt: wo.completed_at || null,
        technicianName: getPersonName(wo.technician_id),
        teamName: getTeamName(wo.team_id),
      }));

    // Ticket drilldown includes tickets raised/resolved in period PLUS currently open tickets
    const ticketDrillMap = new Map<string, any>();
    for (const t of [...opsCur.ticketsRaised, ...opsCur.ticketsResolved, ...openTicketsNow]) {
      ticketDrillMap.set(t.id, t);
    }
    const ticketsDrilldown: OperationsTicketRow[] = Array.from(ticketDrillMap.values())
      .map((t: any) => {
        const isOpen = t.status !== "resolved" && t.status !== "closed";
        const isOverdue = Boolean(isOpen && t.sla_due_at && new Date(t.sla_due_at).getTime() < nowMs);
        const resolvedTs = t.resolved_at || t.verified_at;
        let slaBreached: boolean | null = null;
        if (t.sla_due_at) {
          if (!isOpen && resolvedTs) {
            slaBreached =
              new Date(resolvedTs).getTime() > new Date(t.sla_due_at).getTime();
          } else {
            slaBreached = isOverdue;
          }
        }
        return {
          id: t.id,
          siteId: t.site_id,
          siteName: siteById.get(t.site_id)?.name || "Unknown Site",
          title: t.title || "Service Ticket",
          status: t.status || "open",
          priority: t.priority || "p3",
          createdAt: t.created_at,
          resolvedAt: t.resolved_at || null,
          slaDueAt: t.sla_due_at || null,
          isOverdue,
          slaBreached,
          resolutionHours: !isOpen ? diffHours(t.created_at, resolvedTs) : null,
          reopenedCount: Number(t.reopened_count || 0),
          requestSource: t.request_source || null,
          ownerName: getPersonName(t.delegated_technician_id || t.senior_owner_id),
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    // =========================================================================
    // SECTION 2: FLEET HEALTH (Point-in-Time + Historical Timestamped Rollups)
    // =========================================================================
    const totalInstalledCapacityKwp = sites.reduce((s, x) => s + Number(x.capacity_kwp || 0), 0);
    const invertersBySite = new Map<string, any[]>();
    for (const inv of inverters) {
      const arr = invertersBySite.get(inv.site_id) || [];
      arr.push(inv);
      invertersBySite.set(inv.site_id, arr);
    }

    const monitoredSites = sites.filter(
      (s) => s.service_tier !== "cleaning_only" || (invertersBySite.get(s.id)?.length || 0) > 0
    );
    const monitoredCapacityKwp = monitoredSites.reduce((s, x) => s + Number(x.capacity_kwp || 0), 0);

    // Index daily telemetry by `${inverter_id}:${date_ist}`
    const dailyTelIndex = new Map<string, DailyTelemetryRow>();
    for (const row of dailyTelemetryRows) {
      dailyTelIndex.set(`${row.inverter_id}:${row.date_ist}`, row);
    }

    // Current live point-in-time status per inverter & site
    const invLiveStatusMap = new Map<string, "ONLINE" | "STANDBY" | "FAULT" | "OFFLINE" | "NO GRID">();
    let onlineInvertersNow = 0;
    let offlineInvertersNow = 0;
    for (const inv of inverters) {
      const st = getInverterStatus(inv, latestTelemetryMap.get(inv.id));
      invLiveStatusMap.set(inv.id, st);
      if (st === "OFFLINE") offlineInvertersNow++;
      else onlineInvertersNow++;
    }

    const openAlertsBySite = new Map<string, any[]>();
    for (const a of openAlerts) {
      const arr = openAlertsBySite.get(a.site_id) || [];
      arr.push(a);
      openAlertsBySite.set(a.site_id, arr);
    }
    const openTicketsBySite = new Map<string, any[]>();
    for (const t of openTicketsNow) {
      const arr = openTicketsBySite.get(t.site_id) || [];
      arr.push(t);
      openTicketsBySite.set(t.site_id, arr);
    }
    const periodAlertsBySite = new Map<string, any[]>();
    const periodAlertsByInverter = new Map<string, number>();
    for (const a of opsCur.alertsInWindow) {
      const arr = periodAlertsBySite.get(a.site_id) || [];
      arr.push(a);
      periodAlertsBySite.set(a.site_id, arr);
      if (a.inverter_id) {
        periodAlertsByInverter.set(a.inverter_id, (periodAlertsByInverter.get(a.inverter_id) || 0) + 1);
      }
    }

    // Cap historical evaluation dates at todayStr (never count future dates in a custom range as "missing")
    const effectiveEndDate = current.endDate <= todayStr ? current.endDate : todayStr;
    const evalDates =
      current.startDate <= effectiveEndDate ? enumerateDates(current.startDate, effectiveEndDate) : [];

    // Compute per-site & per-inverter historical health cleanly separating:
    // Active / Online vs Actual Zero Gen vs Offline Equipment vs Missing Telemetry
    const bucketAgg = new Map<
      string,
      {
        reportingInvDays: number;
        onlineInvDays: number;
        offlineInvDays: number;
        actualZeroGenInvDays: number;
        missingInvDays: number;
        actualGenKwh: number;
        expectedGenKwh: number;
        siteReportingDays: number;
        siteUpDays: number;
      }
    >();
    for (const b of buckets) {
      bucketAgg.set(b.key, {
        reportingInvDays: 0,
        onlineInvDays: 0,
        offlineInvDays: 0,
        actualZeroGenInvDays: 0,
        missingInvDays: 0,
        actualGenKwh: 0,
        expectedGenKwh: 0,
        siteReportingDays: 0,
        siteUpDays: 0,
      });
    }

    let fleetTotalExpectedInvDays = 0;
    let fleetReportingInvDays = 0;
    let fleetOnlineInvDays = 0;
    let fleetOfflineInvDays = 0;
    let fleetZeroGenInvDays = 0;
    let fleetMissingInvDays = 0;

    let onlineSitesNow = 0;
    let offlineSitesNow = 0;
    let commFailureSitesCount = 0;
    let genAnomalySitesCount = 0;
    let criticalFaultSitesCount = 0;
    let inspectionRequiredSitesCount = 0;

    const sitesBreakdown: SiteHealthRow[] = [];

    for (const site of monitoredSites) {
      const siteInvs = invertersBySite.get(site.id) || [];
      const liveSiteStatus = getSiteStatus(siteInvs, latestTelemetryMap, undefined, site.service_tier);
      if (liveSiteStatus === "OFFLINE") offlineSitesNow++;
      else if (liveSiteStatus === "ONLINE" || liveSiteStatus === "PARTIALLY ONLINE" || liveSiteStatus === "STANDBY") {
        onlineSitesNow++;
      }

      const siteOpenAlerts = openAlertsBySite.get(site.id) || [];
      const siteOpenTickets = openTicketsBySite.get(site.id) || [];
      const sitePeriodAlerts = periodAlertsBySite.get(site.id) || [];
      const siteLat = Number(site.latitude || 19.07);

      const hasOfflineInv = siteInvs.some((i) => invLiveStatusMap.get(i.id) === "OFFLINE");
      const hasCommAlert = siteOpenAlerts.some((a) =>
        `${a.code || ""} ${a.title || ""} ${a.category || ""}`.toLowerCase().match(/offline|comm|network|disconnect/)
      );
      const hasCommFailure = liveSiteStatus === "OFFLINE" || hasOfflineInv || hasCommAlert;

      const criticalOpenFaults =
        siteOpenAlerts.filter((a) => a.severity === "critical" || a.severity === "high").length +
        siteOpenTickets.filter((t) => t.priority === "p1").length;

      const hasOpenInspectionWo = workOrders.some(
        (wo) =>
          wo.site_id === site.id &&
          wo.type !== "cleaning" &&
          wo.status !== "completed" &&
          wo.status !== "cancelled"
      );
      const requiresInspection =
        hasOpenInspectionWo ||
        siteOpenAlerts.some((a) => a.requires_technician === true) ||
        siteOpenTickets.some((t) => t.request_source === "client_portal");

      // Per-inverter historical evaluation
      const invRows: InverterHealthRow[] = [];
      let sitePeriodGenKwh = 0;
      let siteExpectedGenKwh = 0;
      let siteReportingInvDays = 0;
      let siteOnlineInvDays = 0;
      let siteOfflineInvDays = 0;
      let siteZeroGenInvDays = 0;
      let siteMissingInvDays = 0;

      // Track site-level daily uptime
      const siteDaySeen = new Map<string, { reporting: boolean; anyOnline: boolean; anyOffline: boolean }>();

      for (const inv of siteInvs) {
        const invCap = Number(inv.capacity_kw || 0) || (siteInvs.length > 0 ? Number(site.capacity_kwp || 0) / siteInvs.length : 0);
        const invExpectedDaily = expectedDailyGeneration(invCap, siteLat);
        let invGen = 0;
        let invRepDays = 0;
        let invOnDays = 0;
        let invOffDays = 0;
        let invZeroDays = 0;
        let invMissDays = 0;

        for (const d of evalDates) {
          // Skip dates prior to inverter installation if installed_on is recorded
          if (inv.installed_on && String(inv.installed_on).slice(0, 10) > d) continue;

          fleetTotalExpectedInvDays++;
          const bKey = getBucketKey(d, granularity);
          const bAcc = bucketAgg.get(bKey);
          const row = dailyTelIndex.get(`${inv.id}:${d}`);
          const sDay = siteDaySeen.get(d) || { reporting: false, anyOnline: false, anyOffline: false };

          if (!row || row.sample_count <= 0) {
            // MISSING TELEMETRY — never zero generation, never offline
            invMissDays++;
            siteMissingInvDays++;
            fleetMissingInvDays++;
            if (bAcc) bAcc.missingInvDays++;
          } else {
            invRepDays++;
            siteReportingInvDays++;
            fleetReportingInvDays++;
            sDay.reporting = true;

            if (row.online_samples > 0) {
              invOnDays++;
              siteOnlineInvDays++;
              fleetOnlineInvDays++;
              sDay.anyOnline = true;
              if (row.generation_kwh <= 0.05 && row.peak_ac_power_kw <= 0.05) {
                invZeroDays++;
                siteZeroGenInvDays++;
                fleetZeroGenInvDays++;
                if (bAcc) bAcc.actualZeroGenInvDays++;
              }
            } else {
              // Explicitly recorded offline samples with 0 online samples
              invOffDays++;
              siteOfflineInvDays++;
              fleetOfflineInvDays++;
              sDay.anyOffline = true;
            }

            invGen += row.generation_kwh;
            sitePeriodGenKwh += row.generation_kwh;
            siteExpectedGenKwh += invExpectedDaily;

            if (bAcc) {
              bAcc.reportingInvDays++;
              if (row.online_samples > 0) bAcc.onlineInvDays++;
              else bAcc.offlineInvDays++;
              bAcc.actualGenKwh += row.generation_kwh;
              bAcc.expectedGenKwh += invExpectedDaily;
            }
          }
          siteDaySeen.set(d, sDay);
        }

        invRows.push({
          id: inv.id,
          serialNumber: inv.serial_number || inv.id.slice(0, 8),
          model: inv.model || "Inverter",
          oem: inv.oem || "Unknown",
          capacityKw: Number(invCap.toFixed(1)),
          currentStatus: invLiveStatusMap.get(inv.id) || "OFFLINE",
          lastSeenAt: latestTelemetryMap.get(inv.id)?.timestamp || inv.last_seen_at || null,
          periodGenerationKwh: invRepDays > 0 ? Number(invGen.toFixed(1)) : null,
          reportingDays: invRepDays,
          onlineDays: invOnDays,
          offlineDays: invOffDays,
          actualZeroGenDays: invZeroDays,
          missingTelemetryDays: invMissDays,
          availabilityPct: invRepDays > 0 ? Number(((invOnDays / invRepDays) * 100).toFixed(1)) : null,
          alertCount: periodAlertsByInverter.get(inv.id) || 0,
        });
      }

      let siteRepCalDays = 0;
      let siteUpCalDays = 0;
      let siteOfflineIncidentCalDays = 0;
      for (const [d, st] of siteDaySeen.entries()) {
        const bAcc = bucketAgg.get(getBucketKey(d, granularity));
        if (st.reporting) {
          siteRepCalDays++;
          if (bAcc) bAcc.siteReportingDays++;
          if (st.anyOnline) {
            siteUpCalDays++;
            if (bAcc) bAcc.siteUpDays++;
          }
          if (st.anyOffline) {
            siteOfflineIncidentCalDays++;
          }
        }
      }

      const siteTotalInvDays = siteReportingInvDays + siteMissingInvDays;
      const siteAvailPct =
        siteReportingInvDays > 0
          ? Number(((siteOnlineInvDays / siteReportingInvDays) * 100).toFixed(1))
          : null;
      const siteUptimePct =
        siteRepCalDays > 0 ? Number(((siteUpCalDays / siteRepCalDays) * 100).toFixed(1)) : null;
      const siteCoveragePct =
        siteTotalInvDays > 0
          ? Number(((siteReportingInvDays / siteTotalInvDays) * 100).toFixed(1))
          : null;
      const perfVsExpectedPct =
        siteReportingInvDays > 0 && siteExpectedGenKwh > 0
          ? Number(((sitePeriodGenKwh / siteExpectedGenKwh) * 100).toFixed(1))
          : null;

      const hasGenAnomaly =
        (perfVsExpectedPct !== null && perfVsExpectedPct < 65) ||
        siteZeroGenInvDays > 0 ||
        siteOpenAlerts.some((a) =>
          `${a.code || ""} ${a.category || ""}`.toLowerCase().match(/string|yield|underperform|generation/)
        );

      if (hasCommFailure) commFailureSitesCount++;
      if (hasGenAnomaly) genAnomalySitesCount++;
      if (criticalOpenFaults > 0) criticalFaultSitesCount++;
      if (requiresInspection) inspectionRequiredSitesCount++;

      sitesBreakdown.push({
        siteId: site.id,
        siteName: site.name,
        location: site.location || "",
        serviceTier: site.service_tier || "full_om",
        capacityKwp: Number(site.capacity_kwp || 0),
        inverterCount: siteInvs.length,
        currentStatus: liveSiteStatus,
        hasCommFailure,
        hasGenerationAnomaly: hasGenAnomaly,
        criticalOpenFaults,
        requiresInspection,
        periodGenerationKwh: siteReportingInvDays > 0 ? Number(sitePeriodGenKwh.toFixed(1)) : null,
        expectedGenerationKwh: siteReportingInvDays > 0 ? Number(siteExpectedGenKwh.toFixed(1)) : null,
        performanceVsExpectedPct: perfVsExpectedPct,
        availabilityPct: siteAvailPct,
        uptimePct: siteUptimePct,
        telemetryCoveragePct: siteCoveragePct,
        reportingDays: siteRepCalDays,
        offlineIncidentDays: siteOfflineIncidentCalDays,
        actualZeroGenDays: siteZeroGenInvDays,
        missingTelemetryDays: Math.max(0, evalDates.length - siteRepCalDays),
        faultCountInPeriod: sitePeriodAlerts.length,
        openTicketsCount: siteOpenTickets.length,
        inverters: invRows,
      });
    }

    // Sort sitesBreakdown: critical issues / offline first, then by capacity descending
    sitesBreakdown.sort((a, b) => {
      const scoreA =
        (a.currentStatus === "OFFLINE" ? 100 : 0) +
        a.criticalOpenFaults * 20 +
        (a.hasGenerationAnomaly ? 10 : 0);
      const scoreB =
        (b.currentStatus === "OFFLINE" ? 100 : 0) +
        b.criticalOpenFaults * 20 +
        (b.hasGenerationAnomaly ? 10 : 0);
      if (scoreB !== scoreA) return scoreB - scoreA;
      return b.capacityKwp - a.capacityKwp;
    });

    const criticalExceptions = sitesBreakdown.filter(
      (s) =>
        s.currentStatus === "OFFLINE" ||
        s.criticalOpenFaults > 0 ||
        s.hasCommFailure ||
        s.hasGenerationAnomaly ||
        s.requiresInspection
    );

    const fleetTrends: FleetTrendPoint[] = buckets.map((b) => {
      const acc = bucketAgg.get(b.key)!;
      const totalInvDays = acc.reportingInvDays + acc.missingInvDays;
      return {
        bucketKey: b.key,
        label: b.label,
        inverterAvailabilityPct:
          acc.reportingInvDays > 0
            ? Number(((acc.onlineInvDays / acc.reportingInvDays) * 100).toFixed(1))
            : null,
        siteUptimePct:
          acc.siteReportingDays > 0
            ? Number(((acc.siteUpDays / acc.siteReportingDays) * 100).toFixed(1))
            : null,
        telemetryCoveragePct:
          totalInvDays > 0 ? Number(((acc.reportingInvDays / totalInvDays) * 100).toFixed(1)) : null,
        // STRICT RULE: null when no telemetry recorded in bucket (never 0!)
        actualGenerationKwh: acc.reportingInvDays > 0 ? Number(acc.actualGenKwh.toFixed(1)) : null,
        expectedGenerationKwh:
          acc.reportingInvDays > 0 ? Number(acc.expectedGenKwh.toFixed(1)) : null,
        reportingInverterDays: acc.reportingInvDays,
        onlineInverterDays: acc.onlineInvDays,
        offlineInverterDays: acc.offlineInvDays,
        actualZeroGenInverterDays: acc.actualZeroGenInvDays,
        missingTelemetryInverterDays: acc.missingInvDays,
      };
    });

    // Period Fleet Generation & Availability (with comparison period support!)
    const computeFleetPeriodSummary = (w: DateRangeWindow) => {
      const endCap = w.endDate <= todayStr ? w.endDate : todayStr;
      if (w.startDate > endCap) {
        return { genKwh: null as number | null, availPct: null as number | null, repDays: 0 };
      }
      let gen = 0;
      let rep = 0;
      let on = 0;
      for (const row of dailyTelemetryRows) {
        if (row.date_ist < w.startDate || row.date_ist > endCap) continue;
        if (row.sample_count <= 0) continue;
        rep++;
        if (row.online_samples > 0) on++;
        gen += row.generation_kwh;
      }
      return {
        genKwh: rep > 0 ? Number(gen.toFixed(1)) : null,
        availPct: rep > 0 ? Number(((on / rep) * 100).toFixed(1)) : null,
        repDays: rep,
      };
    };

    const fleetCurSummary = computeFleetPeriodSummary(current);
    const fleetCompSummary = comparison ? computeFleetPeriodSummary(comparison) : null;
    const fleetCoveragePct =
      fleetTotalExpectedInvDays > 0
        ? Number(((fleetReportingInvDays / fleetTotalExpectedInvDays) * 100).toFixed(1))
        : null;

    const fleetHealthKpis: DirectorKpi[] = [
      makeKpi({
        key: "installed_capacity",
        label: "Installed Capacity",
        value: Number((totalInstalledCapacityKwp / 1000).toFixed(2)),
        displayValue: `${(totalInstalledCapacityKwp / 1000).toFixed(2)} MWp`,
        sublabel: `${fmtNum(totalInstalledCapacityKwp, 0)} kWp across ${sites.length} sites`,
        metricType: "point_in_time",
        comparisonValue: null,
        higherIsBetter: null,
        definition: "Total DC installed capacity under Solar Assist management (both full O&M monitored and cleaning-only sites).",
        formula: "SUM(sites.capacity_kwp)",
        source: "sites",
      }),
      makeKpi({
        key: "monitored_capacity",
        label: "Monitored Capacity",
        value: Number((monitoredCapacityKwp / 1000).toFixed(2)),
        displayValue: `${(monitoredCapacityKwp / 1000).toFixed(2)} MWp`,
        sublabel: `${monitoredSites.length} monitored · ${sites.length - monitoredSites.length} cleaning-only`,
        metricType: "point_in_time",
        comparisonValue: null,
        higherIsBetter: null,
        definition: "Installed DC capacity equipped with live OEM telemetry monitoring.",
        formula: "SUM(sites.capacity_kwp WHERE service_tier != 'cleaning_only' OR inverter_count > 0)",
        source: "sites + inverters",
      }),
      makeKpi({
        key: "online_sites",
        label: "Online Sites",
        value: onlineSitesNow,
        displayValue: `${onlineSitesNow} / ${monitoredSites.length}`,
        sublabel: `${monitoredSites.length > 0 ? Math.round((onlineSitesNow / monitoredSites.length) * 100) : 0}% of monitored fleet`,
        metricType: "point_in_time",
        comparisonValue: null,
        higherIsBetter: true,
        definition: "Monitored sites currently communicating (ONLINE, PARTIALLY ONLINE, or night STANDBY).",
        formula: "COUNT(monitored sites WHERE getSiteStatus() != 'OFFLINE')",
        source: "inverters + get_latest_telemetry",
      }),
      makeKpi({
        key: "offline_sites",
        label: "Offline Sites",
        value: offlineSitesNow,
        displayValue: fmtNum(offlineSitesNow),
        sublabel: "Currently not reporting",
        metricType: "point_in_time",
        comparisonValue: null,
        higherIsBetter: false,
        definition: "Monitored sites where all inverters are currently offline or stale beyond threshold.",
        formula: "COUNT(monitored sites WHERE getSiteStatus() = 'OFFLINE')",
        source: "inverters + get_latest_telemetry",
      }),
      makeKpi({
        key: "online_inverters",
        label: "Online Inverters",
        value: onlineInvertersNow,
        displayValue: `${onlineInvertersNow} / ${inverters.length}`,
        sublabel:
          fleetCurSummary.availPct !== null
            ? `Period avail: ${fleetCurSummary.availPct}%`
            : "No period telemetry",
        metricType: "point_in_time",
        comparisonValue: null,
        higherIsBetter: true,
        definition: "Inverters currently online/communicating (live point-in-time). Period availability shown in sublabel is computed from timestamped daily rollups.",
        formula: "COUNT(inverters WHERE getInverterStatus() != 'OFFLINE')",
        source: "inverters + get_latest_telemetry",
      }),
      makeKpi({
        key: "offline_inverters",
        label: "Offline Inverters",
        value: offlineInvertersNow,
        displayValue: fmtNum(offlineInvertersNow),
        sublabel: `${fleetOfflineInvDays} offline inv-days in period`,
        metricType: "point_in_time",
        comparisonValue: null,
        higherIsBetter: false,
        definition: "Inverters currently offline. Historical offline inverter-days exclude missing telemetry days.",
        formula: "COUNT(inverters WHERE getInverterStatus() = 'OFFLINE')",
        source: "inverters + inverter_daily_telemetry",
      }),
      makeKpi({
        key: "period_generation",
        label: "Period Generation",
        value: fleetCurSummary.genKwh !== null ? Number((fleetCurSummary.genKwh / 1000).toFixed(2)) : null,
        displayValue:
          fleetCurSummary.genKwh !== null ? `${(fleetCurSummary.genKwh / 1000).toFixed(2)} MWh` : "No Telemetry",
        sublabel:
          fleetCoveragePct !== null
            ? `${fleetCoveragePct}% telemetry coverage (${fleetMissingInvDays} missing inv-days)`
            : "No telemetry recorded",
        unit: "MWh",
        metricType: "cumulative",
        comparisonValue:
          fleetCompSummary?.genKwh !== null && fleetCompSummary?.genKwh !== undefined
            ? Number((fleetCompSummary.genKwh / 1000).toFixed(2))
            : null,
        higherIsBetter: true,
        definition: "Total energy generated across all reporting inverters in the selected period. Missing telemetry days are explicitly excluded and never counted as zero.",
        formula: "SUM(inverter_daily_telemetry.generation_kwh WHERE sample_count > 0)",
        source: "inverter_daily_telemetry",
        dataGapNote:
          fleetMissingInvDays > 0
            ? `${fleetMissingInvDays} inverter-days have no telemetry records and are excluded (not zeroed).`
            : undefined,
      }),
      makeKpi({
        key: "comm_failure_sites",
        label: "Comm Failure Sites",
        value: commFailureSitesCount,
        displayValue: fmtNum(commFailureSitesCount),
        sublabel: "Offline inverter or comm alert",
        metricType: "point_in_time",
        comparisonValue: null,
        higherIsBetter: false,
        definition: "Monitored sites with at least one offline inverter or an open communication/logger alert.",
        formula: "COUNT(sites WITH >=1 offline inverter OR open comm alert)",
        source: "inverters + alerts",
      }),
      makeKpi({
        key: "gen_anomaly_sites",
        label: "Generation Anomaly Sites",
        value: genAnomalySitesCount,
        displayValue: fmtNum(genAnomalySitesCount),
        sublabel: "Low yield, zero-gen day, or string fault",
        metricType: "period",
        comparisonValue: null,
        higherIsBetter: false,
        definition: "Sites with telemetry coverage showing <65% of clear-sky model yield, an online zero-generation day, or an active string/yield alert.",
        formula: "Sites with actual/expected < 65% (reporting days only) OR online zero-gen OR open string alert",
        source: "inverter_daily_telemetry + alerts",
      }),
      makeKpi({
        key: "critical_fault_sites",
        label: "Critical Fault Sites",
        value: criticalFaultSitesCount,
        displayValue: fmtNum(criticalFaultSitesCount),
        sublabel: `${inspectionRequiredSitesCount} sites require inspection`,
        metricType: "point_in_time",
        comparisonValue: null,
        higherIsBetter: false,
        definition: "Sites with at least one unresolved critical/high alert or open P1 ticket. Sublabel tracks sites requiring physical inspection or technician intervention.",
        formula: "COUNT(DISTINCT site_id WITH open critical/high alert OR open P1 ticket)",
        source: "alerts + tickets + work_orders",
      }),
    ];

    // =========================================================================
    // SECTION 3: TEAM PERFORMANCE (Historical Attribution + Complexity-Weighted)
    // =========================================================================
    const computeTeamMetricsForWindow = (w: DateRangeWindow) => {
      // Scheduled visits in window
      const visitsInW = cleaningVisits.filter((v) => {
        if (v.status === "cancelled") return false;
        const d = String(v.scheduled_date || v.target_due_date || "").slice(0, 10);
        return inDateRange(d, w);
      });
      // Work orders (non-cleaning) scheduled/created in window
      const nonCleanWosInW = workOrders.filter((wo) => {
        if (wo.type === "cleaning" || wo.status === "cancelled") return false;
        const d = String(wo.scheduled_date || isoToTzDateStr(wo.created_at, timezone)).slice(0, 10);
        return inDateRange(d, w);
      });
      const logsInW = cleaningLogs.filter((l) =>
        inDateRange(isoToTzDateStr(l.performed_at, timezone), w)
      );

      // Deduplicated completed cleanings
      const completedCleanKeys = new Map<string, any>();
      const blockedLogs: any[] = [];
      for (const l of logsInW) {
        const d = isoToTzDateStr(l.performed_at, timezone);
        if (l.attempt_status === "attempted_not_completed") {
          blockedLogs.push(l);
        } else {
          const k = `${l.site_id}:${d}`;
          if (!completedCleanKeys.has(k)) completedCleanKeys.set(k, l);
        }
      }

      const completedWosInW = workOrders.filter((wo) => {
        if (wo.type === "cleaning" || wo.status !== "completed") return false;
        const d = isoToTzDateStr(wo.completed_at || wo.scheduled_date || wo.created_at, timezone);
        return inDateRange(d, w);
      });

      const jobsAssigned = visitsInW.length + nonCleanWosInW.length;
      const jobsCompleted = completedCleanKeys.size + completedWosInW.length;

      // Completion rate over assigned jobs (visits completed + assigned non-cleaning WOs completed)
      let assignedCompleted = 0;
      for (const v of visitsInW) {
        const d = String(v.scheduled_date || v.target_due_date || "").slice(0, 10);
        if (
          v.status === "completed" ||
          v.status === "acknowledged" ||
          completedCleanKeys.has(`${v.site_id}:${d}`)
        ) {
          assignedCompleted++;
        }
      }
      for (const wo of nonCleanWosInW) {
        if (wo.status === "completed") assignedCompleted++;
      }
      const completionRatePct =
        jobsAssigned > 0 ? Number(((assignedCompleted / jobsAssigned) * 100).toFixed(1)) : null;

      // Avg time to complete a job (only where start & completion timestamps exist)
      const durations: number[] = [];
      for (const v of visitsInW) {
        const h = diffHours(v.started_at, v.completed_at);
        if (h !== null && h > 0) durations.push(h);
      }
      for (const wo of completedWosInW) {
        const h = diffHours(wo.check_in_at, wo.completed_at);
        if (h !== null && h > 0) durations.push(h);
      }
      const avgCompletionHours =
        durations.length > 0
          ? Number((durations.reduce((a, b) => a + b, 0) / durations.length).toFixed(2))
          : null;

      // First-time resolution rate on resolved tickets in window
      const resTickets = tickets.filter((t) => {
        const isRes = t.status === "resolved" || t.status === "closed" || Boolean(t.resolved_at);
        if (!isRes) return false;
        return inDateRange(isoToTzDateStr(t.resolved_at || t.verified_at || t.created_at, timezone), w);
      });
      const ftrCount = resTickets.filter((t) => Number(t.reopened_count || 0) === 0).length;
      const firstTimeResolutionPct =
        resTickets.length > 0 ? Number(((ftrCount / resTickets.length) * 100).toFixed(1)) : null;

      // Repeat visits: cleaning re-attempts after blocked log + multiple maintenance visits to same site within 7 days
      let repeatVisits = blockedLogs.length;
      const woBySiteDates = new Map<string, string[]>();
      for (const wo of completedWosInW) {
        const d = isoToTzDateStr(wo.completed_at || wo.scheduled_date || wo.created_at, timezone);
        const arr = woBySiteDates.get(wo.site_id) || [];
        arr.push(d);
        woBySiteDates.set(wo.site_id, arr);
      }
      for (const dates of woBySiteDates.values()) {
        dates.sort();
        for (let i = 1; i < dates.length; i++) {
          const diffDays =
            (new Date(`${dates[i]}T00:00:00Z`).getTime() -
              new Date(`${dates[i - 1]}T00:00:00Z`).getTime()) /
            86400_000;
          if (diffDays <= 7) repeatVisits++;
        }
      }

      return {
        visitsInW,
        nonCleanWosInW,
        logsInW,
        completedCleanKeys,
        blockedLogs,
        completedWosInW,
        resTickets,
        jobsAssigned,
        jobsCompleted,
        completionRatePct,
        avgCompletionHours,
        timedJobsCount: durations.length,
        firstTimeResolutionPct,
        repeatVisits,
      };
    };

    const teamCur = computeTeamMetricsForWindow(current);
    const teamComp = comparison ? computeTeamMetricsForWindow(comparison) : null;

    // Point-in-time pending & overdue assignments
    const pendingVisitsNow = cleaningVisits.filter(
      (v) => !["completed", "acknowledged", "cancelled", "missed"].includes(v.status)
    );
    const pendingWosNow = workOrders.filter(
      (wo) => wo.type !== "cleaning" && !["completed", "cancelled"].includes(wo.status)
    );
    const jobsPendingNow = pendingVisitsNow.length + pendingWosNow.length;

    const overdueVisitsNow = pendingVisitsNow.filter((v) => {
      const d = String(v.scheduled_date || v.target_due_date || "").slice(0, 10);
      return Boolean(d && d < todayStr);
    });
    const overdueWosNow = pendingWosNow.filter((wo) => {
      const d = String(wo.scheduled_date || "").slice(0, 10);
      return Boolean(d && d < todayStr);
    });
    const overdueAssignmentsNow = overdueVisitsNow.length + overdueWosNow.length;

    // Build Team-level and Technician-level comparisons + Job Drilldown
    const teamAccMap = new Map<
      string,
      {
        teamId: string;
        teamName: string;
        colorCode: string | null;
        memberIds: string[];
        jobsAssigned: number;
        assignedCompleted: number;
        jobsCompleted: number;
        jobsPending: number;
        overdueAssignments: number;
        cleaningsCompleted: number;
        maintenanceCompleted: number;
        totalKwpServiced: number;
        activeDates: Set<string>;
        durations: number[];
        repeatVisits: number;
        fallbackAttributedCount: number;
      }
    >();

    for (const t of teams) {
      teamAccMap.set(t.id, {
        teamId: t.id,
        teamName: t.name,
        colorCode: t.color_code || null,
        memberIds: teamToMemberIds.get(t.id) || [],
        jobsAssigned: 0,
        assignedCompleted: 0,
        jobsCompleted: 0,
        jobsPending: 0,
        overdueAssignments: 0,
        cleaningsCompleted: 0,
        maintenanceCompleted: 0,
        totalKwpServiced: 0,
        activeDates: new Set<string>(),
        durations: [],
        repeatVisits: 0,
        fallbackAttributedCount: 0,
      });
    }
    const ensureUnassignedTeam = () => {
      if (!teamAccMap.has("unassigned")) {
        teamAccMap.set("unassigned", {
          teamId: "unassigned",
          teamName: "Unassigned / Solo",
          colorCode: "#64748b",
          memberIds: [],
          jobsAssigned: 0,
          assignedCompleted: 0,
          jobsCompleted: 0,
          jobsPending: 0,
          overdueAssignments: 0,
          cleaningsCompleted: 0,
          maintenanceCompleted: 0,
          totalKwpServiced: 0,
          activeDates: new Set<string>(),
          durations: [],
          repeatVisits: 0,
          fallbackAttributedCount: 0,
        });
      }
      return teamAccMap.get("unassigned")!;
    };

    const techAccMap = new Map<
      string,
      {
        technicianId: string;
        name: string;
        role: string;
        teamId: string | null;
        teamName: string;
        jobsAssigned: number;
        assignedCompleted: number;
        jobsCompleted: number;
        jobsPending: number;
        overdueAssignments: number;
        cleaningsCompleted: number;
        cleaningsAttemptedNotDone: number;
        maintenanceCompleted: number;
        totalKwpServiced: number;
        complexityWeightScore: number;
        activeDates: Set<string>;
        durations: number[];
        resolvedTickets: number;
        ftrTickets: number;
        repeatVisits: number;
      }
    >();

    for (const p of fieldTechnicians) {
      const tid = techToCurrentTeamId.get(p.id) || null;
      techAccMap.set(p.id, {
        technicianId: p.id,
        name: p.full_name || p.username || "Technician",
        role: p.role,
        teamId: tid,
        teamName: getTeamName(tid),
        jobsAssigned: 0,
        assignedCompleted: 0,
        jobsCompleted: 0,
        jobsPending: 0,
        overdueAssignments: 0,
        cleaningsCompleted: 0,
        cleaningsAttemptedNotDone: 0,
        maintenanceCompleted: 0,
        totalKwpServiced: 0,
        complexityWeightScore: 0,
        activeDates: new Set<string>(),
        durations: [],
        resolvedTickets: 0,
        ftrTickets: 0,
        repeatVisits: 0,
      });
    }

    const jobsDrilldown: TeamJobDrilldownRow[] = [];

    // 1. Scheduled cleaning visits in period (assigned workload)
    for (const v of teamCur.visitsInW) {
      const d = String(v.scheduled_date || v.target_due_date || "").slice(0, 10);
      const isDone =
        v.status === "completed" ||
        v.status === "acknowledged" ||
        teamCur.completedCleanKeys.has(`${v.site_id}:${d}`);
      const tId = v.assigned_team_id || null;
      const tAcc = tId && teamAccMap.has(tId) ? teamAccMap.get(tId)! : ensureUnassignedTeam();
      tAcc.jobsAssigned++;
      if (isDone) tAcc.assignedCompleted++;
      const dur = diffHours(v.started_at, v.completed_at);
      if (dur !== null && dur > 0) tAcc.durations.push(dur);

      const memberIds =
        v.assigned_technician_id
          ? [v.assigned_technician_id]
          : tId
            ? teamToMemberIds.get(tId) || []
            : [];
      for (const mid of memberIds) {
        const pAcc = techAccMap.get(mid);
        if (!pAcc) continue;
        pAcc.jobsAssigned++;
        if (isDone) pAcc.assignedCompleted++;
        if (dur !== null && dur > 0) pAcc.durations.push(dur);
      }

      if (!isDone) {
        jobsDrilldown.push({
          id: v.id,
          jobKind: "cleaning_visit",
          title: `Scheduled Cleaning: ${siteById.get(v.site_id)?.name || "Site"}`,
          siteId: v.site_id,
          siteName: siteById.get(v.site_id)?.name || "Unknown Site",
          capacityKwp: Number(siteById.get(v.site_id)?.capacity_kwp || 0),
          teamId: tId,
          teamName: getTeamName(tId),
          technicianId: v.assigned_technician_id || null,
          technicianName: getPersonName(v.assigned_technician_id),
          status: v.status || "planned",
          date: d,
          completedAt: v.completed_at || null,
          durationHours: dur,
          isOverdue: Boolean(d && d < todayStr && !["completed", "acknowledged", "cancelled"].includes(v.status)),
          isRepeatVisit: false,
        });
      }
    }

    // 2. Completed cleaning logs in period (immutable team_id -> visit.assigned_team_id -> fallback current team)
    let legacyFallbackCleaningLogs = 0;
    for (const l of teamCur.completedCleanKeys.values()) {
      const d = isoToTzDateStr(l.performed_at, timezone);
      const cap = Number(siteById.get(l.site_id)?.capacity_kwp || 0);
      const visit = l.cleaning_visit_id ? visitById.get(l.cleaning_visit_id) : null;
      let resolvedTeamId: string | null = l.team_id || visit?.assigned_team_id || null;
      let usedFallback = false;
      if (!resolvedTeamId && l.performed_by) {
        resolvedTeamId = techToCurrentTeamId.get(l.performed_by) || null;
        if (resolvedTeamId) {
          usedFallback = true;
          legacyFallbackCleaningLogs++;
        }
      }

      const tAcc =
        resolvedTeamId && teamAccMap.has(resolvedTeamId)
          ? teamAccMap.get(resolvedTeamId)!
          : ensureUnassignedTeam();
      tAcc.jobsCompleted++;
      tAcc.cleaningsCompleted++;
      tAcc.totalKwpServiced += cap;
      tAcc.activeDates.add(d);
      if (usedFallback) tAcc.fallbackAttributedCount++;

      // Credit performing tech + team members if linked to a team visit (dedup per tech)
      const creditTechs = new Set<string>();
      if (l.performed_by) creditTechs.add(l.performed_by);
      if (resolvedTeamId && !usedFallback) {
        for (const mid of teamToMemberIds.get(resolvedTeamId) || []) {
          creditTechs.add(mid);
        }
      }
      // Complexity weight: cleaning normalized by site size (1.0 per 50 kWp, min 0.75)
      const sizeWeight = Math.max(0.75, cap / 50);
      for (const tid of creditTechs) {
        const pAcc = techAccMap.get(tid);
        if (!pAcc) continue;
        pAcc.jobsCompleted++;
        pAcc.cleaningsCompleted++;
        pAcc.totalKwpServiced += cap;
        pAcc.complexityWeightScore += sizeWeight;
        pAcc.activeDates.add(d);
      }

      jobsDrilldown.push({
        id: l.id,
        jobKind: "cleaning_log",
        title: `Module Cleaning: ${siteById.get(l.site_id)?.name || "Site"}`,
        siteId: l.site_id,
        siteName: siteById.get(l.site_id)?.name || "Unknown Site",
        capacityKwp: cap,
        teamId: resolvedTeamId,
        teamName: getTeamName(resolvedTeamId),
        technicianId: l.performed_by || null,
        technicianName: getPersonName(l.performed_by),
        status: "completed",
        date: d,
        completedAt: l.performed_at,
        durationHours: visit ? diffHours(visit.started_at, visit.completed_at) : null,
        isOverdue: false,
        isRepeatVisit: false,
      });
    }

    // Blocked/attempted cleaning logs
    for (const l of teamCur.blockedLogs) {
      const d = isoToTzDateStr(l.performed_at, timezone);
      const visit = l.cleaning_visit_id ? visitById.get(l.cleaning_visit_id) : null;
      const resolvedTeamId =
        l.team_id || visit?.assigned_team_id || (l.performed_by ? techToCurrentTeamId.get(l.performed_by) || null : null);
      const tAcc =
        resolvedTeamId && teamAccMap.has(resolvedTeamId)
          ? teamAccMap.get(resolvedTeamId)!
          : ensureUnassignedTeam();
      tAcc.repeatVisits++;
      if (l.performed_by && techAccMap.has(l.performed_by)) {
        const pAcc = techAccMap.get(l.performed_by)!;
        pAcc.cleaningsAttemptedNotDone++;
        pAcc.repeatVisits++;
        pAcc.activeDates.add(d);
      }
      jobsDrilldown.push({
        id: l.id,
        jobKind: "cleaning_log",
        title: `Cleaning Blocked: ${siteById.get(l.site_id)?.name || "Site"}`,
        siteId: l.site_id,
        siteName: siteById.get(l.site_id)?.name || "Unknown Site",
        capacityKwp: Number(siteById.get(l.site_id)?.capacity_kwp || 0),
        teamId: resolvedTeamId,
        teamName: getTeamName(resolvedTeamId),
        technicianId: l.performed_by || null,
        technicianName: getPersonName(l.performed_by),
        status: "attempted_not_completed",
        date: d,
        completedAt: l.performed_at,
        durationHours: null,
        isOverdue: false,
        isRepeatVisit: true,
      });
    }

    // 3. Maintenance / Technical Work Orders in period
    const allPeriodWos = new Map<string, any>();
    for (const wo of [...teamCur.nonCleanWosInW, ...teamCur.completedWosInW]) {
      allPeriodWos.set(wo.id, wo);
    }
    for (const wo of allPeriodWos.values()) {
      const d = String(wo.scheduled_date || isoToTzDateStr(wo.created_at, timezone)).slice(0, 10);
      const cap = Number(siteById.get(wo.site_id)?.capacity_kwp || 0);
      const resolvedTeamId =
        wo.team_id || (wo.technician_id ? techToCurrentTeamId.get(wo.technician_id) || null : null);
      const tAcc =
        resolvedTeamId && teamAccMap.has(resolvedTeamId)
          ? teamAccMap.get(resolvedTeamId)!
          : ensureUnassignedTeam();
      const dur = diffHours(wo.check_in_at, wo.completed_at);
      const inAssigned = teamCur.nonCleanWosInW.some((x) => x.id === wo.id);
      const isDone = wo.status === "completed";

      if (inAssigned) {
        tAcc.jobsAssigned++;
        if (isDone) tAcc.assignedCompleted++;
      }
      if (isDone) {
        tAcc.jobsCompleted++;
        tAcc.maintenanceCompleted++;
        tAcc.totalKwpServiced += cap;
        tAcc.activeDates.add(isoToTzDateStr(wo.completed_at || wo.created_at, timezone));
        if (dur !== null && dur > 0) tAcc.durations.push(dur);
      }

      if (wo.technician_id && techAccMap.has(wo.technician_id)) {
        const pAcc = techAccMap.get(wo.technician_id)!;
        if (inAssigned) {
          pAcc.jobsAssigned++;
          if (isDone) pAcc.assignedCompleted++;
        }
        if (isDone) {
          pAcc.jobsCompleted++;
          pAcc.maintenanceCompleted++;
          pAcc.totalKwpServiced += cap;
          // Complexity weighting: corrective = 2.0x, preventive/inspection = 1.5x
          const typeMult = isCorrectiveWorkOrder(wo) ? 2.0 : 1.5;
          pAcc.complexityWeightScore += typeMult * Math.max(1, cap / 75);
          pAcc.activeDates.add(isoToTzDateStr(wo.completed_at || wo.created_at, timezone));
          if (dur !== null && dur > 0) pAcc.durations.push(dur);
        }
      }

      jobsDrilldown.push({
        id: wo.id,
        jobKind: "work_order",
        title: wo.title || `${wo.type || "Technical"} Visit`,
        siteId: wo.site_id,
        siteName: siteById.get(wo.site_id)?.name || "Unknown Site",
        capacityKwp: cap,
        teamId: resolvedTeamId,
        teamName: getTeamName(resolvedTeamId),
        technicianId: wo.technician_id || null,
        technicianName: getPersonName(wo.technician_id),
        status: wo.status || "scheduled",
        date: d,
        completedAt: wo.completed_at || null,
        durationHours: dur,
        isOverdue: Boolean(!isDone && wo.scheduled_date && wo.scheduled_date < todayStr),
        isRepeatVisit: false,
      });
    }

    // 4. Ticket FTR per technician
    for (const t of teamCur.resTickets) {
      const ownerId = t.delegated_technician_id || t.senior_owner_id;
      if (ownerId && techAccMap.has(ownerId)) {
        const pAcc = techAccMap.get(ownerId)!;
        pAcc.resolvedTickets++;
        if (Number(t.reopened_count || 0) === 0) pAcc.ftrTickets++;
      }
    }

    // 5. Point-in-time pending & overdue per team and technician
    for (const v of pendingVisitsNow) {
      const d = String(v.scheduled_date || v.target_due_date || "").slice(0, 10);
      const isOd = Boolean(d && d < todayStr);
      const tId = v.assigned_team_id;
      const tAcc = tId && teamAccMap.has(tId) ? teamAccMap.get(tId)! : ensureUnassignedTeam();
      tAcc.jobsPending++;
      if (isOd) tAcc.overdueAssignments++;
      const mids = v.assigned_technician_id
        ? [v.assigned_technician_id]
        : tId
          ? teamToMemberIds.get(tId) || []
          : [];
      for (const mid of mids) {
        const pAcc = techAccMap.get(mid);
        if (!pAcc) continue;
        pAcc.jobsPending++;
        if (isOd) pAcc.overdueAssignments++;
      }
    }
    for (const wo of pendingWosNow) {
      const d = String(wo.scheduled_date || "").slice(0, 10);
      const isOd = Boolean(d && d < todayStr);
      const tId = wo.team_id || (wo.technician_id ? techToCurrentTeamId.get(wo.technician_id) : null);
      const tAcc = tId && teamAccMap.has(tId) ? teamAccMap.get(tId)! : ensureUnassignedTeam();
      tAcc.jobsPending++;
      if (isOd) tAcc.overdueAssignments++;
      if (wo.technician_id && techAccMap.has(wo.technician_id)) {
        const pAcc = techAccMap.get(wo.technician_id)!;
        pAcc.jobsPending++;
        if (isOd) pAcc.overdueAssignments++;
      }
    }

    const teamsComparison: TeamComparisonRow[] = Array.from(teamAccMap.values())
      .filter(
        (t) =>
          t.teamId !== "unassigned" ||
          t.jobsAssigned > 0 ||
          t.jobsCompleted > 0 ||
          t.jobsPending > 0
      )
      .map((t) => {
        const avgSiteSizeKwp =
          t.jobsCompleted > 0 ? Number((t.totalKwpServiced / t.jobsCompleted).toFixed(1)) : null;
        const activeWorkingDays = t.activeDates.size;
        return {
          teamId: t.teamId,
          teamName: t.teamName,
          colorCode: t.colorCode,
          memberCount: t.memberIds.length,
          memberNames: t.memberIds.map((id) => getPersonName(id)),
          jobsAssigned: t.jobsAssigned,
          jobsCompleted: t.jobsCompleted,
          jobsPending: t.jobsPending,
          overdueAssignments: t.overdueAssignments,
          completionRatePct:
            t.jobsAssigned > 0
              ? Number(((t.assignedCompleted / t.jobsAssigned) * 100).toFixed(1))
              : null,
          cleaningsCompleted: t.cleaningsCompleted,
          maintenanceCompleted: t.maintenanceCompleted,
          totalKwpServiced: Number(t.totalKwpServiced.toFixed(1)),
          avgSiteSizeKwp,
          activeWorkingDays,
          kwpPerActiveDay:
            activeWorkingDays > 0
              ? Number((t.totalKwpServiced / activeWorkingDays).toFixed(1))
              : null,
          avgCompletionHours:
            t.durations.length > 0
              ? Number((t.durations.reduce((a, b) => a + b, 0) / t.durations.length).toFixed(2))
              : null,
          repeatVisits: t.repeatVisits,
          attributionNote:
            t.fallbackAttributedCount > 0
              ? `${t.fallbackAttributedCount} legacy unlinked log(s) attributed via current team membership`
              : undefined,
        };
      })
      .sort((a, b) => b.totalKwpServiced - a.totalKwpServiced || b.jobsCompleted - a.jobsCompleted);

    const techniciansComparison: TechnicianComparisonRow[] = Array.from(techAccMap.values())
      .map((p) => {
        const activeWorkingDays = p.activeDates.size;
        return {
          technicianId: p.technicianId,
          name: p.name,
          role: p.role,
          teamId: p.teamId,
          teamName: p.teamName,
          jobsAssigned: p.jobsAssigned,
          jobsCompleted: p.jobsCompleted,
          jobsPending: p.jobsPending,
          overdueAssignments: p.overdueAssignments,
          completionRatePct:
            p.jobsAssigned > 0
              ? Number(((p.assignedCompleted / p.jobsAssigned) * 100).toFixed(1))
              : null,
          cleaningsCompleted: p.cleaningsCompleted,
          cleaningsAttemptedNotDone: p.cleaningsAttemptedNotDone,
          maintenanceCompleted: p.maintenanceCompleted,
          totalKwpServiced: Number(p.totalKwpServiced.toFixed(1)),
          avgSiteSizeKwp:
            p.jobsCompleted > 0 ? Number((p.totalKwpServiced / p.jobsCompleted).toFixed(1)) : null,
          complexityWeightScore: Number(p.complexityWeightScore.toFixed(1)),
          activeWorkingDays,
          kwpPerActiveDay:
            activeWorkingDays > 0
              ? Number((p.totalKwpServiced / activeWorkingDays).toFixed(1))
              : null,
          avgCompletionHours:
            p.durations.length > 0
              ? Number((p.durations.reduce((a, b) => a + b, 0) / p.durations.length).toFixed(2))
              : null,
          firstTimeResolutionPct:
            p.resolvedTickets > 0
              ? Number(((p.ftrTickets / p.resolvedTickets) * 100).toFixed(1))
              : null,
          repeatVisits: p.repeatVisits,
        };
      })
      // Sort by weighted workload score (complexity + capacity), NOT raw job count alone
      .sort(
        (a, b) =>
          b.complexityWeightScore - a.complexityWeightScore ||
          b.totalKwpServiced - a.totalKwpServiced
      );

    const activeTechsInPeriod = techniciansComparison.filter((t) => t.activeWorkingDays > 0).length;
    const totalObservedActiveTechDays = techniciansComparison.reduce(
      (s, t) => s + t.activeWorkingDays,
      0
    );

    const teamTrends: TeamTrendPoint[] = buckets.map((b) => {
      const bVisits = teamCur.visitsInW.filter((v) => {
        const d = String(v.scheduled_date || v.target_due_date || "").slice(0, 10);
        return d >= b.startDate && d <= b.endDate;
      });
      const bWosAssigned = teamCur.nonCleanWosInW.filter((wo) => {
        const d = String(wo.scheduled_date || isoToTzDateStr(wo.created_at, timezone)).slice(0, 10);
        return d >= b.startDate && d <= b.endDate;
      });
      const bCleanDone = Array.from(teamCur.completedCleanKeys.values()).filter((l) => {
        const d = isoToTzDateStr(l.performed_at, timezone);
        return d >= b.startDate && d <= b.endDate;
      }).length;
      const bMaintDone = teamCur.completedWosInW.filter((wo) => {
        const d = isoToTzDateStr(wo.completed_at || wo.scheduled_date || wo.created_at, timezone);
        return d >= b.startDate && d <= b.endDate;
      }).length;
      const assigned = bVisits.length + bWosAssigned.length;
      const assignedDone =
        bVisits.filter((v) => v.status === "completed" || v.status === "acknowledged").length +
        bWosAssigned.filter((w) => w.status === "completed").length;
      return {
        bucketKey: b.key,
        label: b.label,
        jobsAssigned: assigned,
        jobsCompleted: bCleanDone + bMaintDone,
        cleaningsCompleted: bCleanDone,
        maintenanceCompleted: bMaintDone,
        completionRatePct: assigned > 0 ? Number(((assignedDone / assigned) * 100).toFixed(1)) : null,
      };
    });

    jobsDrilldown.sort((a, b) => b.date.localeCompare(a.date));

    const teamPerformanceKpis: DirectorKpi[] = [
      makeKpi({
        key: "active_technicians",
        label: "Active Field Technicians",
        value: fieldTechnicians.length,
        displayValue: fmtNum(fieldTechnicians.length),
        sublabel: `${activeTechsInPeriod} logged field work in period`,
        metricType: "point_in_time",
        comparisonValue: null,
        higherIsBetter: null,
        definition: "Total registered field technicians and senior technicians in the organization, with count who logged work during the selected period.",
        formula: "COUNT(profiles WHERE role IN ('technician','senior_technician'))",
        source: "profiles",
      }),
      makeKpi({
        key: "team_jobs_assigned",
        label: "Jobs Assigned",
        value: teamCur.jobsAssigned,
        displayValue: fmtNum(teamCur.jobsAssigned),
        sublabel: `${teamCur.visitsInW.length} cleaning · ${teamCur.nonCleanWosInW.length} maintenance`,
        metricType: "period",
        comparisonValue: teamComp ? teamComp.jobsAssigned : null,
        higherIsBetter: null,
        definition: "Total cleaning visits and maintenance/inspection work orders scheduled or assigned within the selected range.",
        formula: "cleaning_visits (non-cancelled) + non-cleaning work_orders in period",
        source: "cleaning_visits + work_orders",
      }),
      makeKpi({
        key: "team_jobs_completed",
        label: "Jobs Completed",
        value: teamCur.jobsCompleted,
        displayValue: fmtNum(teamCur.jobsCompleted),
        sublabel: `${teamCur.completedCleanKeys.size} cleaning · ${teamCur.completedWosInW.length} maintenance`,
        metricType: "cumulative",
        comparisonValue: teamComp ? teamComp.jobsCompleted : null,
        higherIsBetter: true,
        definition: "Total unique site-day cleanings and maintenance/technical work orders completed during the selected period.",
        formula: "Unique completed cleaning_logs + completed non-cleaning work_orders",
        source: "cleaning_logs + work_orders",
      }),
      makeKpi({
        key: "team_jobs_pending",
        label: "Jobs Pending",
        value: jobsPendingNow,
        displayValue: fmtNum(jobsPendingNow),
        sublabel: `${pendingVisitsNow.length} cleaning · ${pendingWosNow.length} maintenance`,
        metricType: "point_in_time",
        comparisonValue: null,
        higherIsBetter: false,
        definition: "Current open cleaning visits and maintenance work orders awaiting completion.",
        formula: "Open cleaning_visits + open non-cleaning work_orders",
        source: "cleaning_visits + work_orders",
      }),
      makeKpi({
        key: "team_overdue_assignments",
        label: "Overdue Assignments",
        value: overdueAssignmentsNow,
        displayValue: fmtNum(overdueAssignmentsNow),
        sublabel: `${overdueVisitsNow.length} cleaning · ${overdueWosNow.length} maintenance`,
        metricType: "point_in_time",
        comparisonValue: null,
        higherIsBetter: false,
        definition: "Currently pending cleaning visits and work orders whose scheduled date has already passed.",
        formula: "Pending visits/work orders WHERE scheduled_date < TODAY(IST)",
        source: "cleaning_visits + work_orders",
      }),
      makeKpi({
        key: "team_completion_rate",
        label: "Job Completion Rate",
        value: teamCur.completionRatePct,
        displayValue: fmtPct(teamCur.completionRatePct),
        sublabel:
          teamCur.jobsAssigned > 0
            ? `Across ${teamCur.jobsAssigned} assigned jobs`
            : "No assigned jobs in period",
        unit: "%",
        metricType: "period",
        comparisonValue: teamComp ? teamComp.completionRatePct : null,
        higherIsBetter: true,
        definition: "Percentage of assigned cleaning visits and maintenance work orders in the selected period that reached completed status.",
        formula: "(Completed Assigned Jobs / Total Assigned Jobs) × 100",
        source: "cleaning_visits + work_orders + cleaning_logs",
      }),
      makeKpi({
        key: "avg_job_completion_time",
        label: "Avg Job Completion Time",
        value: teamCur.avgCompletionHours,
        displayValue: fmtHours(teamCur.avgCompletionHours),
        sublabel:
          teamCur.timedJobsCount > 0
            ? `Based on ${teamCur.timedJobsCount} timed job(s)`
            : "No check-in/start timestamps in period",
        unit: "h",
        metricType: "period",
        comparisonValue: teamComp ? teamComp.avgCompletionHours : null,
        higherIsBetter: false,
        definition: "Mean on-site completion duration from visit start/check-in to completion timestamp. Un-timed ad-hoc logs are excluded rather than estimated.",
        formula: "AVG(completed_at - started_at/check_in_at) where both timestamps exist",
        source: "cleaning_visits + work_orders",
        dataGapNote:
          teamCur.timedJobsCount === 0
            ? "Ad-hoc cleaning logs without a started_at/check_in_at timestamp cannot yield duration."
            : undefined,
      }),
      makeKpi({
        key: "first_time_resolution",
        label: "First-Time Resolution",
        value: teamCur.firstTimeResolutionPct,
        displayValue: fmtPct(teamCur.firstTimeResolutionPct),
        sublabel:
          teamCur.resTickets.length > 0
            ? `${teamCur.resTickets.length} resolved ticket(s)`
            : "No resolved tickets in period",
        unit: "%",
        metricType: "period",
        comparisonValue: teamComp ? teamComp.firstTimeResolutionPct : null,
        higherIsBetter: true,
        definition: "Percentage of tickets resolved in the period that were never reopened (reopened_count = 0).",
        formula: "(Resolved Tickets with reopened_count = 0 / Total Resolved Tickets) × 100",
        source: "tickets",
      }),
      makeKpi({
        key: "repeat_visits",
        label: "Repeat Visits",
        value: teamCur.repeatVisits,
        displayValue: fmtNum(teamCur.repeatVisits),
        sublabel: `${teamCur.blockedLogs.length} blocked cleaning attempts`,
        metricType: "period",
        comparisonValue: teamComp ? teamComp.repeatVisits : null,
        higherIsBetter: false,
        definition: "Blocked/attempted cleaning visits requiring return trips plus repeat maintenance visits to the same site within 7 days.",
        formula: "Attempted-not-completed cleaning logs + repeat maintenance visits within 7d",
        source: "cleaning_logs + work_orders",
      }),
      makeKpi({
        key: "team_utilisation",
        label: "Team Utilisation",
        value: null,
        displayValue: "Not Tracked",
        sublabel: `${totalObservedActiveTechDays} active tech-days observed`,
        metricType: "period",
        comparisonValue: null,
        higherIsBetter: null,
        definition: "True utilisation requires daily technician attendance, shift availability, and leave records, which are not yet stored in Supabase.",
        formula: "Requires technician_attendance(technician_id, work_date, available_hours)",
        source: "Schema gap (observed active field days shown)",
        dataGapNote: "Attendance & leave table not present; utilisation is honestly left uncomputed instead of fabricated.",
      }),
    ];

    // =========================================================================
    // HONEST HISTORICAL DATA GAPS & SCHEMA RECOMMENDATIONS
    // =========================================================================
    const dataGaps: DataGapDisclosure[] = [
      {
        id: "attendance_utilisation",
        section: "team_performance",
        title: "Technician Attendance & Shift Availability Not Tracked",
        status: "missing_schema",
        impact: "True Team Utilisation % cannot be computed reliably without denominator (available working days / leave / shift hours).",
        currentBehavior: "Team Utilisation displays 'Not Tracked' and surfaces observed Active Field Days from logged jobs.",
        recommendedSchema: "CREATE TABLE technician_attendance (id uuid PK, org_id uuid, technician_id uuid, work_date date, status text CHECK (status IN ('present','leave','half_day','off')), available_hours numeric);",
      },
      {
        id: "inverter_status_history",
        section: "fleet_health",
        title: "No Dedicated Inverter Status Transition Log",
        status: "partial_history",
        impact: "Exact minute-level historical outage start/end timestamps are inferred from timestamped telemetry rollups and alerts rather than a dedicated state-transition log.",
        currentBehavior: "Historical availability, uptime, and repeated offline incidents use inverter_daily_telemetry (online_samples vs offline_samples) and alerts, strictly separating missing telemetry from offline equipment.",
        recommendedSchema: "CREATE TABLE inverter_status_events (id uuid PK, inverter_id uuid, site_id uuid, status text, started_at timestamptz, ended_at timestamptz, reason text);",
      },
      {
        id: "expected_generation_irradiance",
        section: "fleet_health",
        title: "No On-Site Irradiance / Pyranometer Telemetry",
        status: "model_estimate",
        impact: "Weather-adjusted Performance Ratio (PR) cannot be measured without POA irradiance sensors or archived Solcast irradiance.",
        currentBehavior: "Actual vs Expected generation compares reporting days against a latitude-based clear-sky seasonal capacity model (excluded on missing telemetry days).",
        recommendedSchema: "CREATE TABLE site_daily_irradiance (site_id uuid, date_ist date, poa_kwh_m2 numeric, source text, PRIMARY KEY (site_id, date_ist));",
      },
      {
        id: "legacy_team_attribution",
        section: "historical",
        title: "Historical Cleaning Logs Without Linked Visit Team",
        status: "partial_history",
        impact:
          legacyFallbackCleaningLogs > 0
            ? `${legacyFallbackCleaningLogs} cleaning log(s) in this range predated cleaning_logs.team_id and had no linked cleaning_visit.`
            : "Migration 0033 now snapshots cleaning_logs.team_id on every new cleaning log; older unlinked logs fall back to current technician team membership.",
        currentBehavior: "Uses immutable cleaning_logs.team_id -> cleaning_visits.assigned_team_id -> fallback current team membership (clearly flagged).",
        recommendedSchema: "Already added via migration 0033 (cleaning_logs.team_id); future cleanings snapshot team automatically.",
      },
      {
        id: "job_start_timestamps",
        section: "team_performance",
        title: "Ad-Hoc Cleanings Lack Start Timestamps",
        status: "partial_history",
        impact: "Average job completion time can only be computed for visits/work orders that captured started_at or check_in_at alongside completed_at.",
        currentBehavior: "Computes average completion time strictly across timed jobs and reports the exact timed-job sample size.",
        recommendedSchema: "Capture optional started_at timestamp when opening the cleaning/visit submission form.",
      },
    ];

    const payload: DirectorsViewPayload = {
      meta: {
        preset: dateCtx.preset,
        compare: dateCtx.compare,
        timezone,
        todayStr,
        currentRange: current,
        comparisonRange: comparison,
        granularity,
        refreshedAt: new Date().toISOString(),
        isDemoOrg,
        orgName: orgRes.data?.name || (isDemoOrg ? "Solar Assist Demo" : "Solar Assist Fleet"),
        earliestTelemetryDate: earliestTelRes.data?.date_ist
          ? String(earliestTelRes.data.date_ist).slice(0, 10)
          : null,
        latestTelemetryDate: latestTelRes.data?.date_ist
          ? String(latestTelRes.data.date_ist).slice(0, 10)
          : null,
        dataGaps,
      },
      operations: {
        kpis: operationsKpis,
        cleaningTrend,
        maintenanceTrend,
        ticketTrend,
        recurringFaultTrend,
        drilldown: {
          cleaningJobs: cleaningJobsDrilldown,
          maintenanceJobs: maintenanceJobsDrilldown,
          tickets: ticketsDrilldown,
          recurringIssues: opsCur.recurringList,
        },
      },
      fleetHealth: {
        kpis: fleetHealthKpis,
        trends: fleetTrends,
        dataQualitySummary: {
          totalExpectedInverterDays: fleetTotalExpectedInvDays,
          reportingInverterDays: fleetReportingInvDays,
          onlineInverterDays: fleetOnlineInvDays,
          offlineInverterDays: fleetOfflineInvDays,
          actualZeroGenInverterDays: fleetZeroGenInvDays,
          missingTelemetryInverterDays: fleetMissingInvDays,
          coveragePct: fleetCoveragePct,
        },
        criticalExceptions,
        sitesBreakdown,
      },
      teamPerformance: {
        kpis: teamPerformanceKpis,
        teamsComparison,
        techniciansComparison,
        trends: teamTrends,
        jobsDrilldown,
      },
    };

    return NextResponse.json(payload);
  } catch (err: any) {
    console.error("[directors-view] fatal error:", err);
    return NextResponse.json(
      { error: err?.message || "Failed to load Director's View analytics." },
      { status: 500 }
    );
  }
}
