export const dynamic = "force-dynamic";
export const revalidate = 0;

import { createClient, createServiceClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AlertTriangle, CheckCircle2, Clock, SprayCan, ArrowRight, Building2 } from "lucide-react";
import { getSiteStatus } from "@/lib/status-utils";
import { formatDate } from "@/lib/utils";
import { KpiCard } from "@/components/kpi-card";
import { analyzeStringAnomalies, isNonDispatchAnomaly, StringAnomaly } from "@/lib/string-anomaly-engine";

import { FleetStatusBanner } from "@/components/command-center/fleet-status-banner";
import {
  NeedsAttentionQueue,
  DashboardStringIssue,
  DashboardCleaningIssue,
} from "@/components/command-center/needs-attention-queue";
import { TodaysOperationsTracker } from "@/components/command-center/todays-operations-tracker";
import { FleetActivityFeed } from "@/components/command-center/fleet-activity-feed";
import { FleetSiteMatrix } from "@/components/command-center/fleet-site-matrix";
import { ClientVisitRequestsPanel } from "@/components/client-visit-requests-panel";
import { computeSiteCleaningOverdue } from "@/lib/cleaning-schedule-sync";
import { PerformanceAnalyticsSection } from "@/components/performance-analytics-section";

export default async function DashboardPage() {
  const sb = await createClient();

  const {
    data: { user },
  } = await sb.auth.getUser();

  if (!user) {
    return null;
  }

  const { data: profile } = await sb
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .single();

  if (!profile) {
    return null;
  }

  if (profile.org_id === "d0000000-0000-4000-a000-000000000001") {
    const { ensureFreshDemoTelemetry } = await import("@/lib/demo-seed");
    await ensureFreshDemoTelemetry(createServiceClient()).catch(() => {});
  }

  if (profile.role === "client") {
    redirect("/client");
  }

  if (profile.role === "senior_technician") {
    redirect("/senior-technician");
  }

  // =========================================================
  // TECHNICIAN DASHBOARD (Keep simple technician execution view)
  // =========================================================
  if (profile.role === "technician") {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const [sitesRes, completedTodayRes] = await Promise.all([
      sb.from("sites").select("*").order("name"),
      sb.from("cleaning_logs")
        .select("id", { count: "exact", head: true })
        .gte("performed_at", startOfToday.toISOString()),
    ]);

    const siteList = sitesRes.data ?? [];
    const completedToday = completedTodayRes.count ?? 0;
    const now = Date.now();

    const enrichedSites = siteList.map((site) => {
      const lastCleaned = site.last_cleaned_on
        ? new Date(site.last_cleaned_on).getTime()
        : 0;

      const daysSinceClean =
        lastCleaned > 0 ? Math.floor((now - lastCleaned) / 86400_000) : 999;
      const overdueDays = daysSinceClean - site.cleaning_cycle_days;

      let priority = "normal";
      if (Number(site.capacity_kwp) >= 5000 || overdueDays >= 5) {
        priority = "high";
      } else if (overdueDays >= 0) {
        priority = "medium";
      }

      return {
        ...site,
        daysSinceClean,
        overdueDays,
        priority,
      };
    });

    const overdueSites = enrichedSites.filter((s) => s.overdueDays >= 0);
    const upcomingSites = enrichedSites.filter(
      (s) => s.overdueDays < 0 && s.overdueDays >= -3
    );

    return (
      <div className="space-y-6" data-testid="dashboard-page">
        <div>
          <h1 className="text-3xl font-display font-semibold tracking-tight">
            Hello, {profile.full_name || "Technician"}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Role: Solar Assist Operations Technician
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <KpiCard
            label="Overdue Sites"
            value={overdueSites.length}
            sub="Requires immediate cleaning"
            icon={AlertTriangle}
            accent={overdueSites.length > 0 ? "destructive" : "success"}
          />
          <KpiCard
            label="Completed Today"
            value={completedToday}
            sub="Logs submitted"
            icon={CheckCircle2}
            accent="success"
          />
          <KpiCard
            label="Upcoming Cycle"
            value={upcomingSites.length}
            sub="Next 3 days"
            icon={Clock}
          />
        </div>

        {overdueSites.length > 0 && (
          <div className="space-y-3">
            <h3 className="font-semibold text-base text-destructive flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4" /> Overdue Sites ({overdueSites.length})
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {overdueSites.map((site) => (
                <Card key={site.id} className="overflow-hidden hover:shadow-md transition-shadow">
                  <CardHeader className="pb-2 border-b flex flex-row items-center justify-between">
                    <div>
                      <CardTitle className="text-base font-semibold">{site.name}</CardTitle>
                      <p className="text-xs text-muted-foreground">{site.location}</p>
                    </div>
                    <Badge variant="destructive">
                      {site.overdueDays === 0 ? "Due Today" : `${site.overdueDays}d Overdue`}
                    </Badge>
                  </CardHeader>
                  <CardContent className="pt-3 space-y-2 text-xs">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Capacity:</span>
                      <span className="font-mono font-medium">{Number(site.capacity_kwp).toLocaleString()} kWp</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Last Cleaned:</span>
                      <span>{site.last_cleaned_on ? formatDate(site.last_cleaned_on) : "Never"}</span>
                    </div>
                    <div className="pt-2 border-t flex justify-end">
                      <Link href={`/technician/cleaning?site_id=${site.id}`}>
                        <Button size="sm" className="text-[11px] h-7 gap-1">
                          Log Cleaning <SprayCan className="h-3 w-3" />
                        </Button>
                      </Link>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          </div>
        )}

        <div className="space-y-3">
          <h3 className="font-semibold text-base">All Assigned Sites</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {enrichedSites.map((site) => (
              <Card key={site.id} className="overflow-hidden hover:shadow-md transition-shadow">
                <CardHeader className="pb-2 border-b flex flex-row items-center justify-between">
                  <div>
                    <CardTitle className="text-base font-semibold">{site.name}</CardTitle>
                    <p className="text-xs text-muted-foreground">{site.location}</p>
                  </div>
                  <Badge variant={site.priority === "high" ? "destructive" : site.priority === "medium" ? "warning" : "secondary"}>
                    {site.priority === "high" ? "High Priority" : site.priority === "medium" ? "Medium" : "Normal"}
                  </Badge>
                </CardHeader>
                <CardContent className="pt-3 space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Capacity:</span>
                    <span className="font-mono font-medium">{Number(site.capacity_kwp).toLocaleString()} kWp</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Last Cleaned:</span>
                    <span>{site.last_cleaned_on ? formatDate(site.last_cleaned_on) : "Never"}</span>
                  </div>
                  <div className="pt-2 border-t flex justify-end">
                    <Link href={`/technician/cleaning?site_id=${site.id}`}>
                      <Button variant="outline" size="sm" className="text-[11px] h-7 gap-1">
                        Log Cleaning
                      </Button>
                    </Link>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // =========================================================
  // SOLARASSIST OPERATIONS COMMAND CENTER (Admin / EPC / Coordinator)
  // =========================================================
  const DEMO_ORG_UUID = "d0000000-0000-4000-a000-000000000001";
  const isDemoOrg = profile.org_id === DEMO_ORG_UUID;
  const isSuperAdmin = profile.role === "super_admin";
  const svc = createServiceClient();
  const scopeOrg = <T,>(q: T, col = "org_id"): T => {
    const qb = q as any;
    if (isDemoOrg) return qb.eq(col, DEMO_ORG_UUID) as T;
    if (isSuperAdmin) return qb.neq(col, DEMO_ORG_UUID) as T;
    if (profile.org_id) return qb.eq(col, profile.org_id) as T;
    return qb.eq(col, "00000000-0000-0000-0000-000000000000") as T;
  };

  const todayStr = new Date().toISOString().split("T")[0];
  const currentDate = new Date();
  const currentCyclePeriod = `${currentDate.getFullYear()}-${String(currentDate.getMonth() + 1).padStart(2, "0")}`;

  // 1. Fetch authorized sites & org-scoped operational tables in parallel
  const [
    sitesRes,
    ticketsRes,
    workOrdersRes,
    dailyRoutesRes,
    techniciansRes,
    alertsRes,
    syncRunsRes,
    canonicalVisitsRes,
  ] = await Promise.all([
    scopeOrg(
      svc
        .from("sites")
        .select(
          "id, org_id, name, location, latitude, longitude, capacity_kwp, commissioned_on, cleaning_cycle_days, last_cleaned_on, next_cleaning_date, cleaning_schedule_type, cleaning_schedule_notes, client_id, client_org_id, grid_tariff_inr_per_kwh, status, timezone, service_tier, created_at"
        )
        .order("name")
    ),
    scopeOrg(
      svc
        .from("tickets")
        .select("*, sites(name), alerts:alerts!tickets_alert_id_fkey(id, code, title)")
        .in("status", ["open", "investigating", "scheduled", "in_progress", "reopened"])
        .order("priority", { ascending: true })
        .order("created_at", { ascending: false })
        .limit(100)
    ),
    scopeOrg(
      svc
        .from("work_orders")
        .select("*, sites(name, last_cleaned_on), profiles!work_orders_technician_id_fkey(full_name)")
        .in("status", ["draft", "scheduled", "en_route", "in_progress"])
        .order("created_at", { ascending: false })
        .limit(100)
    ),
    scopeOrg(
      svc
        .from("daily_routes")
        .select("*, profiles!daily_routes_technician_id_fkey(full_name, base_address), route_stops(*, work_orders(*, sites(name)))")
        .eq("date", todayStr)
    ),
    scopeOrg(svc.from("profiles").select("*").eq("role", "technician").order("full_name")),
    scopeOrg(
      svc
        .from("alerts")
        .select("*, sites(name)")
        .in("status", ["open", "acknowledged"])
        .order("triggered_at", { ascending: false })
        .limit(200)
    ),
    svc
      .from("sync_runs")
      .select("*")
      .neq("trigger_source", "distributed_lock")
      .order("started_at", { ascending: false })
      .limit(10),
    scopeOrg(
      svc
        .from("cleaning_visits")
        .select("*, sites(name)")
        .eq("cycle_period", currentCyclePeriod)
    ),
  ]);

  const sites = sitesRes.data ?? [];
  const authorizedSiteIds = sites.map((s) => s.id);
  const [invertersRes, cleaningLogsRes] = authorizedSiteIds.length > 0
    ? await Promise.all([
        svc
          .from("inverters")
          .select("id, site_id, oem, oem_device_id, model, serial_number, capacity_kw, string_count, status, last_seen_at, installed_on")
          .in("site_id", authorizedSiteIds),
        svc
          .from("cleaning_logs")
          .select("*, sites(name)")
          .in("site_id", authorizedSiteIds)
          .order("performed_at", { ascending: false })
          .limit(10),
      ])
    : [{ data: [] }, { data: [] }];

  const inverters = invertersRes.data ?? [];
  const tickets = ticketsRes.data ?? [];
  const workOrders = workOrdersRes.data ?? [];
  const dailyRoutes = dailyRoutesRes.data ?? [];
  const technicians = techniciansRes.data ?? [];
  const alerts = alertsRes.data ?? [];
  const cleaningLogs = cleaningLogsRes.data ?? [];
  // Only a run that actually executed and errored counts as a sync failure.
  // "Skipped: another run in progress" rows are overlap guards, not failures; "running" rows are in flight.
  const latestSyncRun =
    (syncRunsRes.data ?? []).find(
      (r: any) =>
        r.trigger_source !== "distributed_lock" &&
        r.oem !== "system_lock" &&
        r.status !== "running" &&
        !(r.error_message || "").startsWith("Skipped")
    ) ?? null;
  const canonicalVisits = canonicalVisitsRes.data ?? [];

  // Fetch telemetry snapshots per inverter + fleet string metadata & telemetry for Technical Intelligence
  const monitoredSites = sites.filter((s) => s.service_tier !== "cleaning_only");
  const monitoredSiteIds = new Set(monitoredSites.map((s) => s.id));
  const monitoredInverters = inverters.filter((i) => monitoredSiteIds.has(i.site_id));
  const inverterIds = inverters.map((i) => i.id);
  const monitoredInverterIds = monitoredInverters.map((i) => i.id);

  async function fetchStringsChunked(invIds: string[]): Promise<any[]> {
    if (invIds.length === 0) return [];
    const CHUNK = 50;
    const chunks: string[][] = [];
    for (let i = 0; i < invIds.length; i += CHUNK) {
      chunks.push(invIds.slice(i, i + CHUNK));
    }
    const results = await Promise.all(
      chunks.map(async (c) => {
        const { data } = await svc
          .from("strings")
          .select("*")
          .in("inverter_id", c);
        return data ?? [];
      })
    );
    return results.flat();
  }

  const [latestTelsRes, allStrings] = await Promise.all([
    inverterIds.length > 0
      ? svc.rpc("get_latest_telemetry", { inverter_ids: inverterIds })
      : Promise.resolve({ data: [] }),
    fetchStringsChunked(monitoredInverterIds),
  ]);

  // Fetch bounded recent string telemetry via indexed LATERAL RPC with a 60s per-org server cache
  // (poll-oem runs every 15m, so caching avoids redundant 400-string DB scans during peak afternoon traffic)
  const allStringIds = allStrings.map((s) => s.id);
  const dashStrCacheKey = isDemoOrg ? "demo" : isSuperAdmin ? "super" : (profile.org_id || "none");
  const gDash = globalThis as unknown as {
    __dashStringTelCache?: Map<string, { ts: number; rows: any[] }>;
  };
  if (!gDash.__dashStringTelCache) gDash.__dashStringTelCache = new Map();
  const cachedDashStr = gDash.__dashStringTelCache.get(dashStrCacheKey);
  const fleetStringTelemetry: any[] = [];

  if (cachedDashStr && Date.now() - cachedDashStr.ts < 60_000) {
    fleetStringTelemetry.push(...cachedDashStr.rows);
  } else if (allStringIds.length > 0) {
    const sinceIso = new Date(Date.now() - 36 * 3600_000).toISOString();
    const PER_STRING = 8;
    const MAX_PER_CHUNK = 100;
    const strChunks: string[][] = [];
    for (let i = 0; i < allStringIds.length; i += MAX_PER_CHUNK) {
      strChunks.push(allStringIds.slice(i, i + MAX_PER_CHUNK));
    }
    // Run in gentle waves of 2 to avoid saturating Postgres connections during 4:00-4:30 PM IST syncs
    for (let i = 0; i < strChunks.length; i += 2) {
      const wave = strChunks.slice(i, i + 2);
      const rpcWaves = await Promise.all(
        wave.map(async (ids) => {
          const { data } = await svc.rpc("get_recent_string_telemetry", {
            p_string_ids: ids,
            p_per_string: PER_STRING,
            p_since: sinceIso,
          });
          return (data ?? []) as any[];
        })
      );
      for (const rows of rpcWaves) fleetStringTelemetry.push(...rows);
    }
    gDash.__dashStringTelCache.set(dashStrCacheKey, { ts: Date.now(), rows: fleetStringTelemetry });
  }

  const latestTelemetry: any[] = latestTelsRes.data ?? [];

  // Telemetry lookup maps
  const latestTelemetryMap = new Map<string, any>();
  const latestTimestampMap = new Map<string, string>();
  for (const t of latestTelemetry) {
    latestTelemetryMap.set(t.inverter_id, t);
    latestTimestampMap.set(t.inverter_id, t.timestamp);
  }

  // Calculate live power & energy metrics
  let currentPowerKw = 0;
  let todayEnergyKwh = 0;
  for (const inv of inverters) {
    const tel = latestTelemetryMap.get(inv.id);
    if (tel) {
      currentPowerKw += Number(tel.ac_power_kw || 0);
      todayEnergyKwh += Number(tel.daily_generation_kwh || 0);
    }
  }

  // Filter and auto-resolve alerts whose telemetry confirms healthy normal operation
  const autoResolvedAlertIds: string[] = [];
  const activeAlerts = alerts.filter((a) => {
    // If the alert is marked resolved in database, exclude it
    if (a.status === "resolved" || a.status === "closed") {
      return false;
    }

    // Check Growatt / OEM string warnings where live telemetry confirms healthy operation
    const invId = a.inverter_id || inverters.find((i) => i.site_id === a.site_id)?.id;
    if (invId && (a.oem === "growatt" || a.code?.startsWith("GROWATT_") || a.alarm_code === "500")) {
      const tel = latestTelemetryMap.get(invId);
      if (tel) {
        const warnCode = Number(tel.metrics?.warn_code ?? 0);
        const faultType = Number(tel.metrics?.fault_type ?? 0);
        const strFault = Number(tel.metrics?.str_fault ?? 0);
        const isGenerating = Number(tel.ac_power_kw ?? 0) > 0.2;
        // If warnCode is 0, strFault is 0, faultType is 0, and inverter is generating normally, the warning has auto-resolved
        if (warnCode === 0 && faultType === 0 && strFault === 0 && isGenerating) {
          autoResolvedAlertIds.push(a.id);
          return false;
        }
      }
    }
    return true;
  });

  if (autoResolvedAlertIds.length > 0) {
    try {
      const serviceClient = createServiceClient();
      await serviceClient
        .from("alerts")
        .update({ status: "resolved", resolved_at: new Date().toISOString() })
        .in("id", autoResolvedAlertIds);
    } catch (err) {
      console.error("Failed to auto-resolve healthy alerts in database:", err);
    }
  }

  // Site health & status breakdown
  const siteInvertersMap = new Map<string, typeof inverters>();
  for (const inv of inverters) {
    const list = siteInvertersMap.get(inv.site_id) ?? [];
    list.push(inv);
    siteInvertersMap.set(inv.site_id, list);
  }

  let fullOfflineSites = 0;
  let partialOfflineSites = 0;

  const offlineSitesList: any[] = [];

  for (const site of monitoredSites) {
    const siteInvs = siteInvertersMap.get(site.id) ?? [];
    const status = getSiteStatus(siteInvs, latestTelemetryMap, undefined, site.service_tier);

    const offlineInvsCount = siteInvs.filter((i) => {
      const st = getSiteStatus([i], latestTelemetryMap);
      return st === "OFFLINE";
    }).length;

    if (status === "OFFLINE" || status === "PARTIALLY ONLINE" || offlineInvsCount > 0) {
      const isPartial = status === "PARTIALLY ONLINE" || (status !== "OFFLINE" && offlineInvsCount < siteInvs.length);
      if (isPartial) {
        partialOfflineSites++;
      } else {
        fullOfflineSites++;
      }

      offlineSitesList.push({
        ...site,
        status,
        offlineInvertersCount: offlineInvsCount || (status === "OFFLINE" ? siteInvs.length || 1 : 1),
        totalInvertersCount: siteInvs.length || 1,
        isPartialOutage: isPartial,
      });
    }
  }

  const offlineInverters = monitoredInverters.filter((i) => getSiteStatus([i], latestTelemetryMap) === "OFFLINE").length;

  // =========================================================
  // LIVE STRING ISSUES (Aligned with Technical Intelligence)
  // =========================================================
  const telemetryStringAnomalies: StringAnomaly[] = analyzeStringAnomalies(
    fleetStringTelemetry,
    allStrings,
    monitoredInverters,
    monitoredSites,
    [],
    [],
    { inverterTelemetryMap: latestTelemetryMap }
  );

  // Merge verified DB string deviation alerts (exact same guard as Technical Intelligence)
  const existingStringKeys = new Set(
    telemetryStringAnomalies.map((a) => `${a.site_id}:${a.inverter_id}:${a.string_index}`)
  );
  const dbStringAnomalies: StringAnomaly[] = [];
  for (const alt of activeAlerts) {
    const isStrDev =
      alt.code === "STRING_PERFORMANCE_DEVIATION" ||
      alt.code === "STRING_ANOMALY" ||
      Boolean(alt.metrics?.actual_current && alt.metrics?.string_index);
    if (!isStrDev) continue;
    if (
      !alt.metrics ||
      Number(alt.metrics.actual_current || 0) <= 0 ||
      Number(alt.metrics.expected_current || 0) <= 0 ||
      !alt.metrics.string_index
    ) {
      continue;
    }
    const invObj =
      monitoredInverters.find((i) => i.id === alt.inverter_id) ||
      monitoredInverters.find((i) => i.site_id === alt.site_id);
    const strIdx = Number(alt.metrics.string_index || 1);
    const matchedString = allStrings.find(
      (s) => s.inverter_id === invObj?.id && s.string_index === strIdx
    );
    if (!matchedString && !alt.device_id) continue;
    const key = `${alt.site_id}:${invObj?.id || "site"}:${strIdx}`;
    if (existingStringKeys.has(key)) continue;

    const siteObj = monitoredSites.find((s) => s.id === alt.site_id);
    dbStringAnomalies.push({
      id: `alert-${alt.id}`,
      string_id: matchedString?.id || alt.device_id,
      string_index: strIdx,
      inverter_id: invObj?.id || alt.inverter_id || "",
      inverter_name: invObj?.serial_number ? `SN: ${invObj.serial_number}` : "Main Inverter",
      site_id: alt.site_id,
      site_name: siteObj?.name || alt.sites?.name || "Site",
      type: "sustained_underperformance",
      severity: alt.severity === "critical" ? "critical" : alt.severity === "high" ? "high" : "medium",
      action_recommendation: alt.ticket_id ? "NOTIFY" : "CREATE_SERVICE_REQUEST",
      actual_current_a: Number(alt.metrics.actual_current || 0),
      benchmark_current_a: Number(alt.metrics.expected_current || 0),
      historical_current_a: Number(alt.metrics.historical_current || 0),
      expected_current_a: Number(alt.metrics.expected_current || 0),
      actual_voltage_v: Number(alt.metrics.voltage || 0),
      benchmark_voltage_v: Number(alt.metrics.voltage || 0),
      historical_voltage_v: Number(alt.metrics.voltage || 0),
      expected_voltage_v: Number(alt.metrics.voltage || 0),
      deviation_abs_a: Number(alt.metrics.deviation_abs || 0),
      deviation_pct: Number(alt.metrics.deviation_pct || -25),
      historical_deviation_pct: Number(alt.metrics.historical_deviation_pct || 0),
      voltage_deviation_pct: 0,
      duration_mins: 60,
      first_detected_at: alt.triggered_at,
      last_detected_at: alt.triggered_at,
      benchmark_methodology: "Peer String Deviation Baseline",
      peer_strings_included: [1, 2],
      peer_strings_excluded: [],
      estimated_loss_kwh: Number(alt.estimated_impact_kwh || 10.5),
      estimated_loss_inr: Math.round(Number(alt.estimated_impact_kwh || 10.5) * 7.5),
      status: "active",
      linked_ticket_id: alt.ticket_id || null,
      explanation_notes: alt.description || alt.title || "String performance deviation detected.",
      recommended_action: alt.recommended_action || "Inspect string connectors and shading.",
    });
    existingStringKeys.add(key);
  }

  // Keep only active actionable string-level anomalies (exclude non-dispatch curtailment/recurring shadows/overvoltage)
  const activeStringAnomalies = [...telemetryStringAnomalies, ...dbStringAnomalies].filter(
    (a) =>
      a.status === "active" &&
      a.type !== "inverter_offline" &&
      !isNonDispatchAnomaly(a.type)
  );

  // Group string anomalies by site for Command Center
  const stringIssuesBySite = new Map<string, StringAnomaly[]>();
  for (const anomaly of activeStringAnomalies) {
    const list = stringIssuesBySite.get(anomaly.site_id) ?? [];
    list.push(anomaly);
    stringIssuesBySite.set(anomaly.site_id, list);
  }

  const stringIssuesList: DashboardStringIssue[] = Array.from(stringIssuesBySite.entries())
    .map(([siteId, list]) => {
      const disconnected = list.filter((a) => a.type === "string_disconnected");
      const underperforming = list.filter((a) => a.type !== "string_disconnected");
      const dailyLossInr = list.reduce((sum, a) => sum + Number(a.estimated_loss_inr || 0), 0);
      const dailyLossKwh = list.reduce((sum, a) => sum + Number(a.estimated_loss_kwh || 0), 0);
      const primary = disconnected[0] || list[0];
      const topSummary =
        primary.type === "string_disconnected"
          ? `String ${primary.string_index} disconnected (${primary.actual_current_a.toFixed(1)}A vs ${primary.benchmark_current_a.toFixed(1)}A peer)`
          : `String ${primary.string_index} at ${primary.deviation_pct.toFixed(0)}% vs peer (${primary.actual_current_a.toFixed(1)}A vs ${primary.benchmark_current_a.toFixed(1)}A)`;
      const latestDetected = list.reduce(
        (latest, a) =>
          new Date(a.last_detected_at).getTime() > new Date(latest).getTime()
            ? a.last_detected_at
            : latest,
        list[0].last_detected_at
      );

      return {
        siteId,
        siteName: primary.site_name,
        flaggedStringsCount: list.length,
        disconnectedCount: disconnected.length,
        underperformingCount: underperforming.length,
        dailyLossInr,
        dailyLossKwh,
        topSummary,
        detectedAt: latestDetected,
      };
    })
    .sort((a, b) => {
      if (b.disconnectedCount !== a.disconnectedCount) return b.disconnectedCount - a.disconnectedCount;
      return b.dailyLossInr - a.dailyLossInr;
    });

  const stringIssueSitesCount = stringIssuesList.length;
  const flaggedStringsCount = activeStringAnomalies.length;
  const stringDailyLossInr = stringIssuesList.reduce((sum, s) => sum + s.dailyLossInr, 0);

  function isConnectivityTicket(t: any) {
    return (
      t.ticket_type === "connectivity" ||
      Boolean(t.title?.includes("[Internet/WiFi Down]")) ||
      Boolean(t.description?.includes("[Root Cause Classification]: INTERNET OUTAGE"))
    );
  }

  const INTERNET_ALARM_RE = /internet|network|communicat|wi-?fi|datalogger|gprs|lan\b|1D4C2/i;
  const offlineSiteIdSet = new Set(offlineSitesList.map((s) => s.id));
  const stringIssueSiteIdSet = new Set(stringIssuesList.map((s) => s.siteId));

  const openTickets = tickets.filter(
    (t) => t.status !== "resolved" && t.status !== "closed" && !isConnectivityTicket(t)
  );

  // Count distinct sites with unresolved non-string, non-offline-internet alerts not already linked to an open ticket
  const otherAlertSites = new Set<string>();
  for (const a of activeAlerts) {
    if (a.status !== "open" && a.status !== "acknowledged") continue;
    if (tickets.some((t) => t.alert_id === a.id && t.status !== "resolved" && t.status !== "closed")) {
      continue;
    }
    const isStrDev =
      a.code === "STRING_PERFORMANCE_DEVIATION" ||
      a.code === "STRING_ANOMALY" ||
      Boolean(a.metrics?.actual_current && a.metrics?.string_index);
    if (isStrDev) continue;
    if (
      a.site_id &&
      offlineSiteIdSet.has(a.site_id) &&
      INTERNET_ALARM_RE.test(`${a.code} ${a.title} ${a.alarm_code || ""}`)
    ) {
      continue;
    }
    otherAlertSites.add(a.site_id || a.id);
  }
  const otherAlertsCount = otherAlertSites.size;

  // Today's work orders (scheduled, en_route, in_progress, completed)
  const todayWorkOrders = workOrders.filter((wo) => wo.scheduled_date === todayStr);

  // =========================================================
  // ACCURATE OVERDUE CLEANING CALCULATION
  // A site is only overdue if:
  //   1) It has a real last_cleaned_on AND its due date (next_cleaning_date or last_cleaned_on + cycle) < today, OR
  //   2) It has an active uncompleted cleaning_visits row with scheduled_date < today.
  // Never-cleaned sites with no scheduled visit are NOT marked overdue.
  // =========================================================
  const now = new Date();
  const next7Days = new Date(now.getTime() + 7 * 86400_000).toISOString().split("T")[0];

  const overdueVisitBySite = new Map<string, any>();
  for (const visit of canonicalVisits) {
    if (
      visit.site_id &&
      visit.scheduled_date &&
      visit.scheduled_date < todayStr &&
      !["completed", "acknowledged", "cancelled"].includes(visit.status)
    ) {
      const existing = overdueVisitBySite.get(visit.site_id);
      if (!existing || visit.scheduled_date < existing.scheduled_date) {
        overdueVisitBySite.set(visit.site_id, visit);
      }
    }
  }

  let cleaningsDueThisWeek = 0;
  const cleaningIssuesList: DashboardCleaningIssue[] = [];

  for (const site of sites) {
    const overdueVisit = overdueVisitBySite.get(site.id);
    let dueDate: string | null = null;
    let reason = "";

    if (site.last_cleaned_on) {
      if (site.next_cleaning_date) {
        dueDate = site.next_cleaning_date;
      } else if (site.cleaning_cycle_days) {
        const lastCleanedDate = new Date(site.last_cleaned_on);
        dueDate = new Date(lastCleanedDate.getTime() + site.cleaning_cycle_days * 86400_000)
          .toISOString()
          .split("T")[0];
      }
      reason = `${site.cleaning_cycle_days || 15}-day cleaning cycle exceeded`;
    }

    if (overdueVisit && (!dueDate || overdueVisit.scheduled_date < dueDate)) {
      dueDate = overdueVisit.scheduled_date;
      reason = `Scheduled visit (${overdueVisit.scheduled_date}) not completed`;
    }

    if (dueDate) {
      if (dueDate < todayStr) {
        const overdueMetrics = computeSiteCleaningOverdue(site, { todayStr });
        const daysOverdue = Math.max(
          1,
          Math.floor((new Date(todayStr).getTime() - new Date(dueDate).getTime()) / 86400_000)
        );
        const cycleDays = overdueMetrics.cycleDays;
        const missedCleanings =
          overdueMetrics.missedCleanings > 0
            ? overdueMetrics.missedCleanings
            : Math.floor((daysOverdue - 1) / cycleDays) + 1;
        cleaningIssuesList.push({
          siteId: site.id,
          siteName: site.name,
          daysOverdue,
          missedCleanings,
          cycleDays,
          dueDate,
          lastCleanedOn: site.last_cleaned_on || null,
          reason,
        });
      } else if (dueDate <= next7Days) {
        cleaningsDueThisWeek++;
      }
    }
  }

  cleaningIssuesList.sort((a, b) => b.daysOverdue - a.daysOverdue);
  const overdueCleanings = cleaningIssuesList.length;

  const monthlyCleaningsCompleted = canonicalVisits.filter(
    (v) => v.status === "completed" || v.status === "acknowledged"
  ).length;
  const monthlyCleaningsTotal = canonicalVisits.length;

  // Enrich sites for Matrix component
  const enrichedMatrixSites = sites.map((site) => {
    const siteInvs = siteInvertersMap.get(site.id) ?? [];
    let sPower = 0;
    let sEnergy = 0;
    for (const inv of siteInvs) {
      const tel = latestTelemetryMap.get(inv.id);
      if (tel) {
        sPower += Number(tel.ac_power_kw || 0);
        sEnergy += Number(tel.daily_generation_kwh || 0);
      }
    }

    const openCount = tickets.filter(
      (t) => t.site_id === site.id && t.status !== "resolved" && t.status !== "closed" && !isConnectivityTicket(t)
    ).length;

    return {
      ...site,
      currentPowerKw: sPower,
      todayEnergyKwh: sEnergy,
      openTicketsCount: openCount,
    };
  });

  const unassignedWorkOrdersCount = workOrders.filter(
    (wo) =>
      !wo.technician_id &&
      wo.status !== "completed" &&
      wo.status !== "cancelled" &&
      !tickets.some((t) => t.id === wo.ticket_id && t.status !== "resolved")
  ).length;

  const overdueStandaloneWoCount = workOrders.filter(
    (wo) =>
      wo.technician_id &&
      wo.scheduled_date &&
      wo.scheduled_date < todayStr &&
      wo.status !== "completed" &&
      wo.status !== "cancelled" &&
      !tickets.some((t) => t.id === wo.ticket_id && t.status !== "resolved")
  ).length;

  const pendingFieldJobsCount = unassignedWorkOrdersCount + overdueStandaloneWoCount;

  const totalActionItems =
    overdueCleanings +
    fullOfflineSites +
    partialOfflineSites +
    stringIssueSitesCount +
    openTickets.length +
    otherAlertsCount +
    pendingFieldJobsCount;

  return (
    <div className="space-y-8 pb-12" data-testid="dashboard-page">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl lg:text-4xl font-display font-bold tracking-tight text-foreground flex items-center gap-3">
            <span>Operations Command Center</span>
            {totalActionItems > 0 && (
              <Badge variant="destructive" className="text-xs font-mono font-bold uppercase tracking-wider">
                {totalActionItems} {totalActionItems === 1 ? "Action Item" : "Action Items"}
              </Badge>
            )}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Immediate daily overview of Cleanings, Offline Sites, String Issues, and Other Operational Faults.
          </p>
        </div>
      </div>

      {/* Client Technician / Visit Requests (Direct from Client Portal) */}
      <ClientVisitRequestsPanel />

      {/* 1. Fleet Executive Status Banner & 4 Core Pillar Cards */}
      <FleetStatusBanner
        totalSites={sites.length}
        monitoredSitesCount={monitoredSites.length}
        overdueCleanings={overdueCleanings}
        cleaningsDueThisWeek={cleaningsDueThisWeek}
        monthlyCleaningsCompleted={monthlyCleaningsCompleted}
        monthlyCleaningsTotal={monthlyCleaningsTotal}
        offlineSites={fullOfflineSites}
        partialOfflineSites={partialOfflineSites}
        offlineInverters={offlineInverters}
        totalInverters={monitoredInverters.length}
        stringIssueSitesCount={stringIssueSitesCount}
        flaggedStringsCount={flaggedStringsCount}
        stringDailyLossInr={stringDailyLossInr}
        openTicketsCount={openTickets.length}
        otherAlertsCount={otherAlertsCount}
        unassignedJobsCount={pendingFieldJobsCount}
      />

      {/* 2. Needs Attention Deduplicated Incident Queue (Organized by the 4 Pillars) */}
      <NeedsAttentionQueue
        tickets={tickets}
        workOrders={workOrders}
        offlineSites={offlineSitesList}
        alerts={activeAlerts}
        stringIssues={stringIssuesList}
        cleaningIssues={cleaningIssuesList}
        latestSyncRun={latestSyncRun}
      />

      {/* 3. Field Operations & Technician Dispatch Tracker */}
      <TodaysOperationsTracker
        dailyRoutes={dailyRoutes}
        technicians={technicians}
        todayWorkOrders={todayWorkOrders}
      />

      {/* 4. Concise Operational Cleaning Summary Card */}
      {(() => {
        const canonicalUnscheduled = canonicalVisits.filter((v) => v.status === "unscheduled").length;
        const canonicalPlanned = canonicalVisits.filter((v) => v.status === "planned" || v.status === "approved").length;
        const canonicalPublished = canonicalVisits.filter((v) => v.status === "published").length;
        const canonicalInProgress = canonicalVisits.filter((v) => v.status === "en_route" || v.status === "in_progress").length;
        const canonicalCompleted = canonicalVisits.filter((v) => v.status === "completed" || v.status === "acknowledged").length;

        return (
          <Card className="border shadow-sm bg-gradient-to-r from-card via-card to-amber-500/5">
            <CardContent className="p-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="h-12 w-12 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                    <SprayCan className="h-6 w-6" />
                  </div>
                  <div className="space-y-0.5">
                    <div className="text-lg font-bold text-foreground">
                      Monthly Cleaning Cycle ({currentCyclePeriod}): {canonicalCompleted} Completed · {canonicalPublished + canonicalInProgress} Published/Active · {canonicalPlanned} Planned
                      {canonicalUnscheduled > 0 && (
                        <span className="text-destructive font-semibold ml-2">
                          · {canonicalUnscheduled} Unscheduled Bottleneck(s)
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Canonical fleet-wide cleaning schedule, capacity bottlenecks, and execution state.
                    </p>
                  </div>
                </div>

                <Button asChild variant="default" size="sm" className="text-xs h-9 gap-1.5">
                  <Link href="/cleaning">
                    <span>Manage Cleaning Schedule</span>
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                </Button>
              </div>
            </CardContent>
          </Card>
        );
      })()}

      {/* 6. Recent Operational Activity Feed & Site Grid Matrix */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-1 min-w-0">
          <FleetActivityFeed
            alerts={alerts}
            tickets={tickets}
            workOrders={workOrders}
            cleaningLogs={cleaningLogs}
          />
        </div>

        <div className="lg:col-span-2 min-w-0">
          <FleetSiteMatrix sites={enrichedMatrixSites} inverters={inverters} latestTimestampMap={latestTimestampMap} />
        </div>
      </div>
    </div>
  );
}