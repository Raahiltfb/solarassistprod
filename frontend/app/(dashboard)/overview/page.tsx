import { createClient, createServiceClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Building2,
  CheckCircle2,
  Cpu,
  ShieldAlert,
  SprayCan,
  Sun,
  Users,
  WifiOff,
  Wrench,
  Zap,
} from "lucide-react";
import { getSiteStatus, getInverterStatus } from "@/lib/status-utils";
import { PerformanceAnalyticsSection } from "@/components/performance-analytics-section";
import { getTodayIST } from "@/lib/cleaning-schedule-sync";
import { DEMO_ORG_ID } from "@/lib/demo-seed";
import { kWh, formatDate, formatDateTime } from "@/lib/utils";

export const dynamic = "force-dynamic";

function toIstDateStr(isoStr?: string | null): string {
  if (!isoStr) return "";
  const d = new Date(isoStr);
  if (isNaN(d.getTime())) return String(isoStr).slice(0, 10);
  const ist = new Date(d.getTime() + 5.5 * 3600_000);
  return ist.toISOString().slice(0, 10);
}

export default async function FleetOverviewPage() {
  const sb = await createClient();
  const serviceClient = createServiceClient();

  const {
    data: { user },
  } = await sb.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: profile } = await serviceClient
    .from("profiles")
    .select("id, full_name, role, org_id")
    .eq("id", user.id)
    .single();

  const isDemoOrg = profile?.org_id === DEMO_ORG_ID;
  const todayIst = getTodayIST(); // YYYY-MM-DD in IST
  const currentMonth = todayIst.slice(0, 7); // YYYY-MM
  const monthStartIst = `${currentMonth}-01T00:00:00+05:30`;
  const todayEndIst = `${todayIst}T23:59:59+05:30`;
  const monthLabel = new Date(`${currentMonth}-01T00:00:00Z`).toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
  });

  // Scope queries cleanly so demo data never pollutes production Director's View
  let sitesQ = serviceClient
    .from("sites")
    .select("id, name, capacity_kwp, location, last_cleaned_on, next_cleaning_date, cleaning_cycle_days, service_tier, org_id")
    .order("name");
  let teamsQ = serviceClient
    .from("technician_teams")
    .select("id, name, color_code, is_active, org_id, technician_team_members(technician_id, profiles(id, full_name))")
    .order("name");
  let techsQ = serviceClient
    .from("profiles")
    .select("id, full_name, username, role, org_id")
    .in("role", ["technician", "senior_technician"])
    .order("full_name");

  if (isDemoOrg) {
    sitesQ = sitesQ.eq("org_id", DEMO_ORG_ID);
    teamsQ = teamsQ.eq("org_id", DEMO_ORG_ID);
    techsQ = techsQ.eq("org_id", DEMO_ORG_ID);
  } else {
    sitesQ = sitesQ.neq("org_id", DEMO_ORG_ID);
    teamsQ = teamsQ.or(`org_id.is.null,org_id.neq.${DEMO_ORG_ID}`);
    techsQ = techsQ.or(`org_id.is.null,org_id.neq.${DEMO_ORG_ID}`);
  }

  const [sitesRes, teamsRes, techsRes] = await Promise.all([sitesQ, teamsQ, techsQ]);
  const sites = sitesRes.data ?? [];
  const teams = teamsRes.data ?? [];
  const allTechnicians = techsRes.data ?? [];
  const siteIds = sites.map((s) => s.id);
  const siteById = new Map(sites.map((s) => [s.id, s]));

  // Fetch all operational records scoped to these sites
  const [
    invertersRes,
    openTicketsRes,
    openAlertsRes,
    monthCleaningLogsRes,
    monthCleaningVisitsRes,
    monthWorkOrdersRes,
  ] = siteIds.length > 0
    ? await Promise.all([
        serviceClient
          .from("inverters")
          .select("id, site_id, serial_number, model, capacity_kw, oem, status, last_seen_at")
          .in("site_id", siteIds),
        serviceClient
          .from("tickets")
          .select("id, site_id, title, status, priority, created_at, request_source, troubleshooting_stage")
          .in("site_id", siteIds)
          .not("status", "in", "(resolved,closed)")
          .order("created_at", { ascending: false }),
        serviceClient
          .from("alerts")
          .select("id, site_id, inverter_id, code, title, severity, triggered_at, oem")
          .in("site_id", siteIds)
          .eq("status", "open")
          .order("triggered_at", { ascending: false }),
        serviceClient
          .from("cleaning_logs")
          .select("id, site_id, performed_by, performed_at, attempt_status, is_cycle_complete, cleaning_visit_id, work_order_id")
          .in("site_id", siteIds)
          .gte("performed_at", monthStartIst)
          .lte("performed_at", todayEndIst)
          .order("performed_at", { ascending: false }),
        serviceClient
          .from("cleaning_visits")
          .select("id, site_id, team_id, scheduled_date, target_due_date, status, cycle_period")
          .in("site_id", siteIds)
          .eq("cycle_period", currentMonth),
        serviceClient
          .from("work_orders")
          .select("id, site_id, technician_id, team_id, type, status, scheduled_date, completed_at, title")
          .in("site_id", siteIds)
          .gte("created_at", monthStartIst),
      ])
    : [{ data: [] }, { data: [] }, { data: [] }, { data: [] }, { data: [] }, { data: [] }];

  const inverters = invertersRes.data ?? [];
  const openTickets = openTicketsRes.data ?? [];
  const openAlerts = openAlertsRes.data ?? [];
  const monthCleaningLogs = monthCleaningLogsRes.data ?? [];
  const monthCleaningVisits = monthCleaningVisitsRes.data ?? [];
  const monthWorkOrders = monthWorkOrdersRes.data ?? [];

  // Latest telemetry + current-month generation across all fleet inverters
  const inverterIds = inverters.map((i) => i.id);
  let latestTelemetry: any[] = [];
  let monthGenerationKwh = 0;

  if (inverterIds.length > 0) {
    const latestRes = await serviceClient.rpc("get_latest_telemetry", { inverter_ids: inverterIds });
    latestTelemetry = latestRes.data ?? [];

    // Batched monthly telemetry RPC for accurate month-to-date generation
    const batchSize = 25;
    const batches: string[][] = [];
    for (let i = 0; i < inverterIds.length; i += batchSize) {
      batches.push(inverterIds.slice(i, i + batchSize));
    }
    const monthlyResults = await Promise.all(
      batches.map((ids) =>
        serviceClient.rpc("get_monthly_telemetry", {
          p_inverter_ids: ids,
          p_start_date: monthStartIst,
          p_end_date: todayEndIst,
        })
      )
    );
    for (const res of monthlyResults) {
      for (const row of res.data ?? []) {
        monthGenerationKwh += Number(row.daily_generation_kwh || 0);
      }
    }
  }

  const latestTelemetryMap = new Map<string, any>();
  for (const t of latestTelemetry) {
    latestTelemetryMap.set(t.inverter_id, t);
  }

  // =========================================================================
  // 1. CAPACITY & GENERATION METRICS
  // =========================================================================
  const totalCapacityKwp = sites.reduce((s, site) => s + Number(site.capacity_kwp || 0), 0);
  const monitoredSites = sites.filter((s) => s.service_tier !== "cleaning_only");
  const cleaningOnlySites = sites.filter((s) => s.service_tier === "cleaning_only");
  const monitoredCapacityKwp = monitoredSites.reduce((s, site) => s + Number(site.capacity_kwp || 0), 0);

  let livePowerKw = 0;
  let todayGenKwh = 0;
  let lifetimeGenKwh = 0;
  const siteTodayGenMap = new Map<string, { genKwh: number; powerKw: number }>();

  for (const inv of inverters) {
    const tel = latestTelemetryMap.get(inv.id);
    if (!tel) continue;
    const pac = Number(tel.ac_power_kw || 0);
    const eToday = Number(tel.daily_generation_kwh || 0);
    const eTotal = Number(tel.total_generation_kwh || tel.energy_kwh || 0);
    livePowerKw += pac;
    todayGenKwh += eToday;
    lifetimeGenKwh += eTotal;
    const cur = siteTodayGenMap.get(inv.site_id) || { genKwh: 0, powerKw: 0 };
    cur.genKwh += eToday;
    cur.powerKw += pac;
    siteTodayGenMap.set(inv.site_id, cur);
  }

  const fleetSpecificYieldToday = monitoredCapacityKwp > 0 ? todayGenKwh / monitoredCapacityKwp : 0;

  // =========================================================================
  // 2. INVERTER & SITE STATUSES + AVAILABILITY
  // =========================================================================
  let invOnline = 0;
  let invStandby = 0;
  let invFault = 0;
  let invOffline = 0;

  for (const inv of inverters) {
    const st = getInverterStatus(inv, latestTelemetryMap.get(inv.id));
    if (st === "ONLINE") invOnline++;
    else if (st === "STANDBY") invStandby++;
    else if (st === "FAULT") invFault++;
    else invOffline++;
  }

  const communicatingInverters = invOnline + invStandby + invFault;
  const fleetAvailabilityPct =
    inverters.length > 0 ? Number(((communicatingInverters / inverters.length) * 100).toFixed(1)) : 100;

  let sitesOnline = 0;
  let sitesPartialOrAttention = 0;
  let sitesOffline = 0;
  const offlineOrAttentionSiteList: Array<{
    id: string;
    name: string;
    capacity_kwp: number;
    status: string;
    openAlerts: number;
    openTickets: number;
  }> = [];

  for (const site of monitoredSites) {
    const siteInvs = inverters.filter((inv) => inv.site_id === site.id);
    const st = getSiteStatus(siteInvs, latestTelemetryMap, undefined, site.service_tier);
    const siteAlerts = openAlerts.filter((a) => a.site_id === site.id).length;
    const siteTickets = openTickets.filter((t) => t.site_id === site.id).length;

    if (st === "OFFLINE") {
      sitesOffline++;
      offlineOrAttentionSiteList.push({
        id: site.id,
        name: site.name,
        capacity_kwp: Number(site.capacity_kwp || 0),
        status: "OFFLINE",
        openAlerts: siteAlerts,
        openTickets: siteTickets,
      });
    } else if (st === "PARTIALLY ONLINE" || siteAlerts > 0 || siteTickets > 0) {
      sitesPartialOrAttention++;
      offlineOrAttentionSiteList.push({
        id: site.id,
        name: site.name,
        capacity_kwp: Number(site.capacity_kwp || 0),
        status: st === "PARTIALLY ONLINE" ? "PARTIAL" : "ALERT",
        openAlerts: siteAlerts,
        openTickets: siteTickets,
      });
    } else {
      sitesOnline++;
    }
  }

  // =========================================================================
  // 3. CLEANING METRICS (DONE TODAY, MONTH, MISSED, kW CLEANED TODAY / MONTH)
  // =========================================================================
  const completedMonthLogs = monthCleaningLogs.filter(
    (l: any) => l.attempt_status !== "attempted_not_completed"
  );
  const attemptedNotDoneMonthLogs = monthCleaningLogs.filter(
    (l: any) => l.attempt_status === "attempted_not_completed"
  );

  // Deduplicate by (site_id + IST date) so duplicate logs on the same day never double-count kW cleaned
  const uniqueTodayCleanedSiteIds = new Set<string>();
  const uniqueMonthCleanedEvents = new Map<string, string>(); // key: siteId:YYYY-MM-DD -> siteId

  for (const log of completedMonthLogs) {
    const dStr = toIstDateStr(log.performed_at);
    if (!dStr) continue;
    if (dStr === todayIst) {
      uniqueTodayCleanedSiteIds.add(log.site_id);
    }
    uniqueMonthCleanedEvents.set(`${log.site_id}:${dStr}`, log.site_id);
  }

  let kwCleanedToday = 0;
  for (const sid of uniqueTodayCleanedSiteIds) {
    kwCleanedToday += Number(siteById.get(sid)?.capacity_kwp || 0);
  }

  let kwCleanedThisMonth = 0;
  for (const sid of uniqueMonthCleanedEvents.values()) {
    kwCleanedThisMonth += Number(siteById.get(sid)?.capacity_kwp || 0);
  }

  // Missed & Overdue Cleanings across all sites
  let overdueSitesCount = 0;
  let totalMissedCleanings = 0;
  const todayMidnightMs = new Date(`${todayIst}T00:00:00Z`).getTime();

  for (const site of sites) {
    const cycleDays = Number(site.cleaning_cycle_days || 15);
    if (site.last_cleaned_on) {
      const lastMs = new Date(`${String(site.last_cleaned_on).slice(0, 10)}T00:00:00Z`).getTime();
      const daysSince = Math.floor((todayMidnightMs - lastMs) / 86400_000);
      if (daysSince > cycleDays) {
        overdueSitesCount++;
        totalMissedCleanings += Math.max(1, Math.floor((daysSince - 1) / cycleDays));
      }
    } else if (site.next_cleaning_date && site.next_cleaning_date < todayIst) {
      overdueSitesCount++;
      totalMissedCleanings += 1;
    }
  }

  const scheduledVisitsMonthTotal = monthCleaningVisits.length;
  const scheduledVisitsCompleted = monthCleaningVisits.filter(
    (v: any) => v.status === "completed" || v.status === "acknowledged"
  ).length;
  const scheduledVisitsPending = monthCleaningVisits.filter(
    (v: any) => !["completed", "acknowledged", "cancelled"].includes(v.status)
  ).length;

  // =========================================================================
  // 4. TECHNICIAN & TEAM PERFORMANCE / SUCCESS RATE
  // =========================================================================
  // Map visit_id -> team_id and tech_id -> team(s)
  const visitToTeamMap = new Map<string, string>();
  for (const v of monthCleaningVisits) {
    if (v.team_id) visitToTeamMap.set(v.id, v.team_id);
  }

  const techToTeamNames = new Map<string, string[]>();
  const teamToMemberIds = new Map<string, string[]>();
  for (const team of teams) {
    const memberIds: string[] = [];
    for (const m of team.technician_team_members || []) {
      if (m.technician_id) {
        memberIds.push(m.technician_id);
        const list = techToTeamNames.get(m.technician_id) || [];
        list.push(team.name);
        techToTeamNames.set(m.technician_id, list);
      }
    }
    teamToMemberIds.set(team.id, memberIds);
  }

  // Credit cleaning logs to the performing tech AND teammates on the same scheduled team visit
  type TechStats = {
    id: string;
    name: string;
    role: string;
    teams: string;
    cleaningsCompleted: number;
    attemptedNotDone: number;
    kwCleaned: number;
    missedScheduled: number;
    techVisitsLogged: number;
    successRatePct: number | null;
  };

  const techStatsMap = new Map<string, TechStats>();
  for (const t of allTechnicians) {
    techStatsMap.set(t.id, {
      id: t.id,
      name: t.full_name || t.username || "Technician",
      role: t.role,
      teams: (techToTeamNames.get(t.id) || []).join(", ") || "Unassigned",
      cleaningsCompleted: 0,
      attemptedNotDone: 0,
      kwCleaned: 0,
      missedScheduled: 0,
      techVisitsLogged: 0,
      successRatePct: null,
    });
  }

  // Track unique site:date credited per tech to avoid double counting
  const creditedTechEvents = new Set<string>();
  for (const log of monthCleaningLogs) {
    const dStr = toIstDateStr(log.performed_at);
    const cap = Number(siteById.get(log.site_id)?.capacity_kwp || 0);
    const teamId = log.cleaning_visit_id ? visitToTeamMap.get(log.cleaning_visit_id) : null;
    const targetTechIds = new Set<string>();
    if (log.performed_by) targetTechIds.add(log.performed_by);
    if (teamId) {
      for (const mid of teamToMemberIds.get(teamId) || []) {
        targetTechIds.add(mid);
      }
    }

    for (const tid of targetTechIds) {
      const st = techStatsMap.get(tid);
      if (!st) continue;
      const evKey = `${tid}:${log.site_id}:${dStr}`;
      if (creditedTechEvents.has(evKey)) continue;
      creditedTechEvents.add(evKey);

      if (log.attempt_status === "attempted_not_completed") {
        st.attemptedNotDone++;
      } else {
        st.cleaningsCompleted++;
        st.kwCleaned += cap;
      }
    }
  }

  // Count past-due uncompleted scheduled visits per team member
  for (const v of monthCleaningVisits) {
    const sched = v.scheduled_date || v.target_due_date;
    const isPastUncompleted =
      sched && sched < todayIst && !["completed", "acknowledged", "cancelled"].includes(v.status);
    if (isPastUncompleted && v.team_id) {
      for (const mid of teamToMemberIds.get(v.team_id) || []) {
        const st = techStatsMap.get(mid);
        if (st) st.missedScheduled++;
      }
    }
  }

  // Count technical visits logged this month
  const technicalVisitsThisMonth = monthWorkOrders.filter(
    (wo: any) => wo.type !== "cleaning" && wo.status === "completed"
  );
  for (const wo of technicalVisitsThisMonth) {
    if (wo.technician_id && techStatsMap.has(wo.technician_id)) {
      techStatsMap.get(wo.technician_id)!.techVisitsLogged++;
    }
  }

  const techLeaderboard = Array.from(techStatsMap.values())
    .map((st) => {
      const totalHandled = st.cleaningsCompleted + st.attemptedNotDone + st.missedScheduled;
      const successRatePct =
        totalHandled > 0 ? Math.round((st.cleaningsCompleted / totalHandled) * 100) : null;
      return { ...st, successRatePct };
    })
    .sort((a, b) => {
      if (b.cleaningsCompleted + b.techVisitsLogged !== a.cleaningsCompleted + a.techVisitsLogged) {
        return b.cleaningsCompleted + b.techVisitsLogged - (a.cleaningsCompleted + a.techVisitsLogged);
      }
      return b.kwCleaned - a.kwCleaned;
    });

  // =========================================================================
  // 5. ISSUES & FAULTS BREAKDOWN
  // =========================================================================
  const p1OpenTickets = openTickets.filter((t: any) => t.priority === "p1").length;
  const p2OpenTickets = openTickets.filter((t: any) => t.priority === "p2").length;
  const clientRequestsOpen = openTickets.filter((t: any) => t.request_source === "client_portal").length;
  const criticalOrHighAlerts = openAlerts.filter(
    (a: any) => a.severity === "critical" || a.severity === "high"
  ).length;
  const stringAnomalyAlerts = openAlerts.filter((a: any) =>
    String(a.code || "").toUpperCase().includes("STRING")
  ).length;

  // =========================================================================
  // 6. SITE GENERATION LEADERBOARD (TODAY)
  // =========================================================================
  const siteGenLeaderboard = monitoredSites
    .map((s) => {
      const cap = Number(s.capacity_kwp || 0);
      const gen = siteTodayGenMap.get(s.id)?.genKwh || 0;
      const power = siteTodayGenMap.get(s.id)?.powerKw || 0;
      const sy = cap > 0 ? gen / cap : 0;
      const invs = inverters.filter((i) => i.site_id === s.id);
      const status = getSiteStatus(invs, latestTelemetryMap, undefined, s.service_tier);
      return {
        id: s.id,
        name: s.name,
        capacity_kwp: cap,
        genKwh: gen,
        powerKw: power,
        specificYield: sy,
        status,
      };
    })
    .sort((a, b) => b.specificYield - a.specificYield);

  return (
    <div className="space-y-6 pb-12" data-testid="fleet-overview-page">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b pb-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-foreground flex items-center gap-2.5">
            <Activity className="h-7 w-7 text-primary" />
            <span>Director&apos;s View</span>
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
            Live fleet capacity, availability, cleaning execution, technician performance, faults, and generation for {monthLabel}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="font-mono text-xs px-3 py-1 bg-card">
            {sites.length} Sites · {(totalCapacityKwp / 1000).toFixed(2)} MWp
          </Badge>
          <Badge
            variant="outline"
            className={`font-mono text-xs px-3 py-1 ${
              fleetAvailabilityPct >= 95
                ? "text-emerald-700 bg-emerald-500/10 border-emerald-500/30 dark:text-emerald-400"
                : "text-amber-700 bg-amber-500/10 border-amber-500/30 dark:text-amber-400"
            }`}
          >
            {fleetAvailabilityPct}% Availability
          </Badge>
          <Button asChild size="sm" variant="outline" className="text-xs h-7">
            <Link href="/reports">Reports</Link>
          </Button>
        </div>
      </div>

      {/* SECTION 1: TOP EXECUTIVE OPERATIONAL KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        <Card className="shadow-sm border">
          <CardContent className="p-4 space-y-1">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center justify-between">
              <span>Fleet Capacity</span>
              <Building2 className="h-3.5 w-3.5 text-primary" />
            </div>
            <div className="text-2xl font-bold font-mono text-foreground">
              {(totalCapacityKwp / 1000).toFixed(2)} <span className="text-xs font-sans font-normal text-muted-foreground">MWp</span>
            </div>
            <div className="text-[11px] text-muted-foreground">
              {totalCapacityKwp.toLocaleString(undefined, { maximumFractionDigits: 0 })} kWp · {monitoredSites.length} monitored, {cleaningOnlySites.length} cleaning-only
            </div>
          </CardContent>
        </Card>

        <Card className="shadow-sm border">
          <CardContent className="p-4 space-y-1">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center justify-between">
              <span>Availability</span>
              <Activity className="h-3.5 w-3.5 text-emerald-600" />
            </div>
            <div className="text-2xl font-bold font-mono text-emerald-600 dark:text-emerald-400">
              {fleetAvailabilityPct}%
            </div>
            <div className="text-[11px] text-muted-foreground">
              {communicatingInverters}/{inverters.length} inverters online ({invOffline} offline)
            </div>
          </CardContent>
        </Card>

        <Card className="shadow-sm border">
          <CardContent className="p-4 space-y-1">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center justify-between">
              <span>Today&apos;s Gen</span>
              <Sun className="h-3.5 w-3.5 text-amber-500" />
            </div>
            <div className="text-2xl font-bold font-mono text-foreground">
              {kWh(todayGenKwh)}
            </div>
            <div className="text-[11px] text-muted-foreground">
              Live: <strong>{livePowerKw.toFixed(1)} kW</strong> · Yield: {fleetSpecificYieldToday.toFixed(2)}
            </div>
          </CardContent>
        </Card>

        <Card className="shadow-sm border">
          <CardContent className="p-4 space-y-1">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center justify-between">
              <span>Month Gen</span>
              <Zap className="h-3.5 w-3.5 text-primary" />
            </div>
            <div className="text-2xl font-bold font-mono text-foreground">
              {(monthGenerationKwh / 1000).toFixed(1)} <span className="text-xs font-sans font-normal text-muted-foreground">MWh</span>
            </div>
            <div className="text-[11px] text-muted-foreground">
              {monthLabel} · Lifetime {(lifetimeGenKwh / 1000).toFixed(0)} MWh
            </div>
          </CardContent>
        </Card>

        <Card className="shadow-sm border">
          <CardContent className="p-4 space-y-1">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center justify-between">
              <span>kW Cleaned Today</span>
              <SprayCan className="h-3.5 w-3.5 text-emerald-600" />
            </div>
            <div className="text-2xl font-bold font-mono text-emerald-600 dark:text-emerald-400">
              {kwCleanedToday.toLocaleString(undefined, { maximumFractionDigits: 1 })} <span className="text-xs font-sans font-normal text-muted-foreground">kWp</span>
            </div>
            <div className="text-[11px] text-muted-foreground">
              {uniqueTodayCleanedSiteIds.size} site{uniqueTodayCleanedSiteIds.size === 1 ? "" : "s"} cleaned today
            </div>
          </CardContent>
        </Card>

        <Card className="shadow-sm border">
          <CardContent className="p-4 space-y-1">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center justify-between">
              <span>kW Cleaned (Month)</span>
              <CheckCircle2 className="h-3.5 w-3.5 text-primary" />
            </div>
            <div className="text-2xl font-bold font-mono text-foreground">
              {kwCleanedThisMonth.toLocaleString(undefined, { maximumFractionDigits: 0 })} <span className="text-xs font-sans font-normal text-muted-foreground">kWp</span>
            </div>
            <div className="text-[11px] text-muted-foreground">
              {uniqueMonthCleanedEvents.size} cleanings done · {totalMissedCleanings} missed
            </div>
          </CardContent>
        </Card>
      </div>

      {/* SECTION 2: CLEANING OPERATIONS & ISSUES / FAULTS */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Cleaning Execution Breakdown */}
        <Card className="shadow-sm border">
          <CardHeader className="pb-3 border-b flex flex-row items-center justify-between">
            <div>
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <SprayCan className="h-4 w-4 text-primary" />
                Cleaning Execution ({monthLabel})
              </CardTitle>
              <CardDescription className="text-xs">
                Cleanings completed, kW washed, missed cycles, and remaining schedule
              </CardDescription>
            </div>
            <Button asChild variant="outline" size="sm" className="text-xs h-7">
              <Link href="/cleaning">Cleaning Hub <ArrowRight className="h-3 w-3 ml-1" /></Link>
            </Button>
          </CardHeader>
          <CardContent className="pt-4 space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
              <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
                <div className="text-xl font-bold font-mono text-emerald-700 dark:text-emerald-400">
                  {uniqueMonthCleanedEvents.size}
                </div>
                <div className="text-[11px] text-muted-foreground mt-0.5">Done (Month)</div>
              </div>
              <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/20">
                <div className="text-xl font-bold font-mono text-rose-700 dark:text-rose-400">
                  {totalMissedCleanings}
                </div>
                <div className="text-[11px] text-muted-foreground mt-0.5">Missed Cycles</div>
              </div>
              <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/20">
                <div className="text-xl font-bold font-mono text-amber-700 dark:text-amber-400">
                  {overdueSitesCount}
                </div>
                <div className="text-[11px] text-muted-foreground mt-0.5">Sites Overdue</div>
              </div>
              <div className="p-3 rounded-lg bg-muted/60 border">
                <div className="text-xl font-bold font-mono text-foreground">
                  {attemptedNotDoneMonthLogs.length}
                </div>
                <div className="text-[11px] text-muted-foreground mt-0.5">Attempted / Blocked</div>
              </div>
            </div>

            <div className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Monthly Planner Completion</span>
                <span className="font-mono font-semibold">
                  {scheduledVisitsCompleted} / {scheduledVisitsMonthTotal} scheduled ({scheduledVisitsPending} pending)
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                <div
                  className="h-full bg-emerald-600 rounded-full"
                  style={{
                    width: `${
                      scheduledVisitsMonthTotal > 0
                        ? Math.min(100, Math.round((scheduledVisitsCompleted / scheduledVisitsMonthTotal) * 100))
                        : 0
                    }%`,
                  }}
                />
              </div>
              <div className="flex flex-wrap justify-between gap-2 pt-1 text-[11px] text-muted-foreground">
                <span>Today: <strong className="text-foreground">{uniqueTodayCleanedSiteIds.size} sites ({kwCleanedToday.toFixed(1)} kWp)</strong></span>
                <span>Month Total: <strong className="text-foreground">{kwCleanedThisMonth.toFixed(0)} kWp</strong></span>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Issues & Faults */}
        <Card className="shadow-sm border">
          <CardHeader className="pb-3 border-b flex flex-row items-center justify-between">
            <div>
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-rose-600" />
                Active Issues &amp; Faults
              </CardTitle>
              <CardDescription className="text-xs">
                Open OEM alarms, string faults, active tickets, and technical visits
              </CardDescription>
            </div>
            <Button asChild variant="outline" size="sm" className="text-xs h-7">
              <Link href="/diagnostics">Tech Intel <ArrowRight className="h-3 w-3 ml-1" /></Link>
            </Button>
          </CardHeader>
          <CardContent className="pt-4 space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
              <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/20">
                <div className="text-xl font-bold font-mono text-rose-700 dark:text-rose-400">
                  {openAlerts.length}
                </div>
                <div className="text-[11px] text-muted-foreground mt-0.5">Open Alerts</div>
              </div>
              <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/20">
                <div className="text-xl font-bold font-mono text-amber-700 dark:text-amber-400">
                  {openTickets.length}
                </div>
                <div className="text-[11px] text-muted-foreground mt-0.5">Open Tickets</div>
              </div>
              <div className="p-3 rounded-lg bg-indigo-500/10 border border-indigo-500/20">
                <div className="text-xl font-bold font-mono text-indigo-700 dark:text-indigo-400">
                  {stringAnomalyAlerts}
                </div>
                <div className="text-[11px] text-muted-foreground mt-0.5">String Faults</div>
              </div>
              <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
                <div className="text-xl font-bold font-mono text-emerald-700 dark:text-emerald-400">
                  {technicalVisitsThisMonth.length}
                </div>
                <div className="text-[11px] text-muted-foreground mt-0.5">Tech Visits (Mo)</div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs border-t pt-3">
              <div className="flex flex-wrap gap-3 text-muted-foreground">
                <span>P1 Critical: <strong className="text-rose-600">{p1OpenTickets}</strong></span>
                <span>P2 High: <strong className="text-amber-600">{p2OpenTickets}</strong></span>
                <span>Critical/High Alerts: <strong className="text-foreground">{criticalOrHighAlerts}</strong></span>
                <span>Client Requests: <strong className="text-foreground">{clientRequestsOpen}</strong></span>
              </div>
              <Link href="/tickets" className="text-primary hover:underline font-medium">
                View All Tickets
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* SECTION 3: SITE STATUSES & INVERTER STATUSES */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Inverter Statuses */}
        <Card className="shadow-sm border">
          <CardHeader className="pb-3 border-b">
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <Cpu className="h-4 w-4 text-primary" />
              Inverter Statuses ({inverters.length} Total)
            </CardTitle>
            <CardDescription className="text-xs">
              Real-time communication &amp; operational state across all monitored inverters
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4 space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
              <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
                <div className="text-xl font-bold font-mono text-emerald-700 dark:text-emerald-400">{invOnline}</div>
                <div className="text-[11px] text-muted-foreground mt-0.5">Online</div>
              </div>
              <div className="p-3 rounded-lg bg-slate-500/10 border border-slate-500/20">
                <div className="text-xl font-bold font-mono text-slate-700 dark:text-slate-300">{invStandby}</div>
                <div className="text-[11px] text-muted-foreground mt-0.5">Standby</div>
              </div>
              <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/20">
                <div className="text-xl font-bold font-mono text-amber-700 dark:text-amber-400">{invFault}</div>
                <div className="text-[11px] text-muted-foreground mt-0.5">Fault</div>
              </div>
              <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/20">
                <div className="text-xl font-bold font-mono text-rose-700 dark:text-rose-400">{invOffline}</div>
                <div className="text-[11px] text-muted-foreground mt-0.5">Offline</div>
              </div>
            </div>

            {inverters.length > 0 && (
              <div className="h-3 w-full rounded-full bg-muted overflow-hidden flex">
                {invOnline > 0 && (
                  <div
                    className="bg-emerald-500 h-full"
                    style={{ width: `${(invOnline / inverters.length) * 100}%` }}
                    title={`Online: ${invOnline}`}
                  />
                )}
                {invStandby > 0 && (
                  <div
                    className="bg-slate-400 h-full"
                    style={{ width: `${(invStandby / inverters.length) * 100}%` }}
                    title={`Standby: ${invStandby}`}
                  />
                )}
                {invFault > 0 && (
                  <div
                    className="bg-amber-500 h-full"
                    style={{ width: `${(invFault / inverters.length) * 100}%` }}
                    title={`Fault: ${invFault}`}
                  />
                )}
                {invOffline > 0 && (
                  <div
                    className="bg-rose-500 h-full"
                    style={{ width: `${(invOffline / inverters.length) * 100}%` }}
                    title={`Offline: ${invOffline}`}
                  />
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Site Statuses */}
        <Card className="shadow-sm border">
          <CardHeader className="pb-3 border-b flex flex-row items-center justify-between">
            <div>
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <Building2 className="h-4 w-4 text-primary" />
                Site Statuses ({sites.length} Total)
              </CardTitle>
              <CardDescription className="text-xs">
                Monitored plant health and cleaning-only portfolio count
              </CardDescription>
            </div>
            <Button asChild variant="outline" size="sm" className="text-xs h-7">
              <Link href="/sites">All Sites <ArrowRight className="h-3 w-3 ml-1" /></Link>
            </Button>
          </CardHeader>
          <CardContent className="pt-4 space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
              <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
                <div className="text-xl font-bold font-mono text-emerald-700 dark:text-emerald-400">{sitesOnline}</div>
                <div className="text-[11px] text-muted-foreground mt-0.5">Healthy Online</div>
              </div>
              <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/20">
                <div className="text-xl font-bold font-mono text-amber-700 dark:text-amber-400">{sitesPartialOrAttention}</div>
                <div className="text-[11px] text-muted-foreground mt-0.5">Needs Attention</div>
              </div>
              <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/20">
                <div className="text-xl font-bold font-mono text-rose-700 dark:text-rose-400">{sitesOffline}</div>
                <div className="text-[11px] text-muted-foreground mt-0.5">Offline</div>
              </div>
              <div className="p-3 rounded-lg bg-muted/60 border">
                <div className="text-xl font-bold font-mono text-foreground">{cleaningOnlySites.length}</div>
                <div className="text-[11px] text-muted-foreground mt-0.5">Cleaning-Only</div>
              </div>
            </div>

            {offlineOrAttentionSiteList.length > 0 && (
              <div className="border-t pt-3 space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Sites Requiring Attention ({offlineOrAttentionSiteList.length})
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                  {offlineOrAttentionSiteList.slice(0, 14).map((s) => (
                    <Link key={s.id} href={`/sites/${s.id}`}>
                      <Badge
                        variant="outline"
                        className={`text-[11px] hover:opacity-80 cursor-pointer ${
                          s.status === "OFFLINE"
                            ? "border-rose-400 text-rose-700 bg-rose-500/10 dark:text-rose-400"
                            : "border-amber-400 text-amber-700 bg-amber-500/10 dark:text-amber-400"
                        }`}
                      >
                        {s.status === "OFFLINE" && <WifiOff className="h-3 w-3 mr-1" />}
                        {s.name}
                      </Badge>
                    </Link>
                  ))}
                  {offlineOrAttentionSiteList.length > 14 && (
                    <Badge variant="secondary" className="text-[11px]">
                      +{offlineOrAttentionSiteList.length - 14} more
                    </Badge>
                  )}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* SECTION 4: TECHNICIANS & SUCCESS RATE */}
      <Card className="shadow-sm border overflow-hidden">
        <CardHeader className="pb-3 border-b flex flex-row items-center justify-between">
          <div>
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <Users className="h-4 w-4 text-primary" />
              Technician Performance &amp; Success Rate ({monthLabel})
            </CardTitle>
            <CardDescription className="text-xs">
              Cleanings completed, kW washed, attempted/missed visits, technical visits logged, and completion success rate
            </CardDescription>
          </div>
          <Badge variant="outline" className="font-mono text-xs">
            {allTechnicians.length} Technicians · {teams.filter((t: any) => t.is_active).length} Active Teams
          </Badge>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table className="text-xs">
            <TableHeader className="bg-muted/40">
              <TableRow>
                <TableHead>Technician</TableHead>
                <TableHead>Team</TableHead>
                <TableHead className="text-right">Cleanings Done</TableHead>
                <TableHead className="text-right">kW Cleaned (Month)</TableHead>
                <TableHead className="text-right">Attempted / Blocked</TableHead>
                <TableHead className="text-right">Missed Scheduled</TableHead>
                <TableHead className="text-right">Tech Visits</TableHead>
                <TableHead className="text-right">Success Rate</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {techLeaderboard.map((t) => (
                <TableRow key={t.id}>
                  <TableCell className="font-medium">
                    <div>{t.name}</div>
                    <div className="text-[10px] text-muted-foreground capitalize">
                      {t.role.replace("_", " ")}
                    </div>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{t.teams}</TableCell>
                  <TableCell className="text-right font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                    {t.cleaningsCompleted}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {t.kwCleaned.toLocaleString(undefined, { maximumFractionDigits: 1 })} kWp
                  </TableCell>
                  <TableCell className="text-right font-mono text-amber-600">
                    {t.attemptedNotDone}
                  </TableCell>
                  <TableCell className="text-right font-mono text-rose-600">
                    {t.missedScheduled}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {t.techVisitsLogged}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {t.successRatePct !== null ? (
                      <Badge
                        variant="outline"
                        className={`text-[11px] font-mono ${
                          t.successRatePct >= 85
                            ? "border-emerald-400 text-emerald-700 bg-emerald-500/10 dark:text-emerald-400"
                            : t.successRatePct >= 60
                            ? "border-amber-400 text-amber-700 bg-amber-500/10 dark:text-amber-400"
                            : "border-rose-400 text-rose-700 bg-rose-500/10 dark:text-rose-400"
                        }`}
                      >
                        {t.successRatePct}%
                      </Badge>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {techLeaderboard.length === 0 && (
                <TableRow>
                  <TableCell colSpan={8} className="text-center py-6 text-muted-foreground">
                    No technicians found.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* SECTION 5: GENERATION ANALYTICS & SITE GENERATION TABLE */}
      <Card className="shadow-sm border">
        <CardHeader className="pb-2 border-b">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <Sun className="h-4 w-4 text-amber-500" />
            Fleet Generation &amp; Specific Yield Trend
          </CardTitle>
          <CardDescription className="text-xs">
            Real inverter telemetry aggregated across all {monitoredSites.length} monitored sites ({(monitoredCapacityKwp / 1000).toFixed(2)} MWp)
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4">
          <PerformanceAnalyticsSection
            isPortfolio={true}
            siteIds={monitoredSites.map((s) => s.id)}
            initialInverterIds={inverterIds}
            initialTotalCapacity={monitoredCapacityKwp}
          />
        </CardContent>
      </Card>

      {/* Today's Generation by Site */}
      <Card className="shadow-sm border overflow-hidden">
        <CardHeader className="pb-3 border-b">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <Zap className="h-4 w-4 text-primary" />
            Today&apos;s Generation by Site (Ranked by Specific Yield)
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto max-h-[420px]">
          <Table className="text-xs">
            <TableHeader className="bg-muted/40 sticky top-0">
              <TableRow>
                <TableHead>Site</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Capacity</TableHead>
                <TableHead className="text-right">Live Power</TableHead>
                <TableHead className="text-right">Today&apos;s Gen</TableHead>
                <TableHead className="text-right">Specific Yield</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {siteGenLeaderboard.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="font-medium">
                    <Link href={`/sites/${s.id}`} className="text-primary hover:underline">
                      {s.name}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        s.status === "ONLINE"
                          ? "success"
                          : s.status === "OFFLINE"
                          ? "destructive"
                          : "secondary"
                      }
                      className="text-[10px]"
                    >
                      {s.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right font-mono">{s.capacity_kwp.toFixed(1)} kWp</TableCell>
                  <TableCell className="text-right font-mono">{s.powerKw.toFixed(2)} kW</TableCell>
                  <TableCell className="text-right font-mono font-semibold">{kWh(s.genKwh)}</TableCell>
                  <TableCell className="text-right font-mono">{s.specificYield.toFixed(2)} kWh/kWp</TableCell>
                </TableRow>
              ))}
              {siteGenLeaderboard.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="text-center py-6 text-muted-foreground">
                    No monitored sites found.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
