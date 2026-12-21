import { createClient, createServiceClient } from "@/lib/supabase/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { PerformanceAnalyticsSection } from "@/components/performance-analytics-section";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Zap,
  Activity,
  Building2,
  CheckCircle2,
  AlertCircle,
  ArrowUpRight,
  Coins,
  ShieldCheck,
  MapPin,
  Info,
  Wrench,
  Sun,
  SprayCan,
  Calendar,
  BarChart3,
  Check,
  Clock,
  FileText,
  Camera,
  ChevronRight,
  HelpCircle,
  ExternalLink
} from "lucide-react";
import { calculateClientHealthScore } from "@/lib/client-health-score";
import { calculateFinancialSavings, sanitizeServiceEvents, formatClientServiceRequests, type LocationGovernanceInfo, type ClientInverterIssue } from "@/lib/client-sanitizer";
import { ClientGlobalPopups } from "@/components/client-global-popups";
import { ClientHealthBreakdownModal } from "@/components/client-health-breakdown-modal";
import { ClientServiceRequestsSection } from "@/components/client-service-requests-section";
import { ClientVisitRequestCard } from "@/components/client-visit-request-card";
import { ClientEvidenceViewer } from "@/components/client-evidence-viewer";
import { computeContractCleaningQuota } from "@/lib/contracts/cleaning-quota";
import { getSiteStatus, getInverterStatus } from "@/lib/status-utils";
import { kWh, formatDateTime, formatDate } from "@/lib/utils";
import { resolveSiteCleaning, getTodayIST } from "@/lib/cleaning-schedule-sync";

export default async function ClientPortfolioPage() {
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
    .select("*")
    .eq("id", user.id)
    .single();

  if (!profile) {
    redirect("/login");
  }

  if (profile.org_id === "d0000000-0000-4000-a000-000000000001") {
    const { ensureFreshDemoTelemetry } = await import("@/lib/demo-seed");
    await ensureFreshDemoTelemetry(serviceClient).catch(() => {});
  }

  // Fetch Customer Organization details if assigned
  let customerOrg = null;
  if (profile.org_id) {
    const { data: org } = await serviceClient.from("organizations").select("*").eq("id", profile.org_id).single();
    customerOrg = org;
  }

  // Fetch any Location Groups where this client is the Society Approver (e.g. `majestica` login)
  const { data: approverLocationsRes } = await serviceClient
    .from("cleaning_locations")
    .select("id, name, governance_mode, approver_client_id")
    .eq("approver_client_id", profile.id);
  const approverLocationIds = (approverLocationsRes ?? []).map((l: any) => l.id);

  // Fetch client accessible sites (strictly scoped via tenant rules + society approver locations)
  // Non-client roles are ALSO strictly tenant-scoped so demo/tenant staff never leak cross-org production sites
  let sitesQuery = serviceClient.from("sites").select("*").order("name");
  if (profile.role === "client") {
    const orClauses: string[] = [`client_id.eq.${profile.id}`];
    if (profile.org_id) {
      orClauses.push(`client_org_id.eq.${profile.org_id}`);
    }
    if (approverLocationIds.length > 0) {
      orClauses.push(`cleaning_location_id.in.(${approverLocationIds.join(",")})`);
    }
    sitesQuery = sitesQuery.or(orClauses.join(",")).limit(100);
  } else if (profile.role === "super_admin") {
    sitesQuery = sitesQuery.neq("org_id", "d0000000-0000-4000-a000-000000000001").limit(100);
  } else if (profile.org_id) {
    sitesQuery = sitesQuery.eq("org_id", profile.org_id).limit(100);
  } else {
    redirect("/login");
  }
  const { data: sitesRes } = await sitesQuery;

  const sites = sitesRes ?? [];
  const siteIds = sites.map((s) => s.id);
  const locationIds = Array.from(new Set([
    ...sites.map((s) => s.cleaning_location_id).filter(Boolean),
    ...approverLocationIds,
  ])) as string[];
  const sitesMap = new Map(sites.map((s) => [s.id, s]));

  // Load Location Group governance modes + this user's personal informational notice read receipts
  const locationGovernanceMap = new Map<string, LocationGovernanceInfo>();
  const readReceiptKeys = new Set<string>();
  const [locGovRes, readsRes] = await Promise.all([
    locationIds.length > 0
      ? serviceClient
          .from("cleaning_locations")
          .select("id, name, governance_mode, approver_client_id")
          .in("id", locationIds)
      : Promise.resolve({ data: [] }),
    serviceClient
      .from("client_notice_reads")
      .select("entity_type, entity_id")
      .eq("user_id", profile.id),
  ]);
  for (const loc of locGovRes.data ?? []) {
    locationGovernanceMap.set(loc.id, {
      id: loc.id,
      name: loc.name,
      governance_mode: loc.governance_mode || "consolidated_owner",
      approver_client_id: loc.approver_client_id || null,
    });
  }
  for (const rr of readsRes.data ?? []) {
    readReceiptKeys.add(`${rr.entity_type}:${rr.entity_id}`);
  }

  let inverters: any[] = [];
  let alerts: any[] = [];
  let cleaningLogs: any[] = [];
  let workOrders: any[] = [];
  let tickets: any[] = [];
  let rawVisits: any[] = [];
  let activeContracts: any[] = [];
  let allCycleCleaningLogs: any[] = [];
  let clientVisitRequests: any[] = [];

  const todayStr = getTodayIST();

  if (siteIds.length > 0) {
    let visitsQuery = serviceClient
      .from("cleaning_visits")
      .select("*, sites(name), cleaning_locations(id, name)")
      .gte("scheduled_date", todayStr)
      .in("status", ["published", "planned", "approved", "en_route", "in_progress"])
      .order("scheduled_date", { ascending: true });

    if (locationIds.length > 0) {
      visitsQuery = visitsQuery.or(`site_id.in.(${siteIds.join(",")}),cleaning_location_id.in.(${locationIds.join(",")})`);
    } else {
      visitsQuery = visitsQuery.in("site_id", siteIds);
    }

    const [invRes, altRes, clnRes, woRes, tktRes, visRes, contractsRes, allClnRes, visitReqRes] = await Promise.all([
      serviceClient.from("inverters").select("*").in("site_id", siteIds),
      serviceClient.from("alerts").select("*").in("site_id", siteIds).order("triggered_at", { ascending: false }).limit(100),
      serviceClient.from("cleaning_logs").select("*, sites(name)").in("site_id", siteIds).order("performed_at", { ascending: false }).limit(100),
      serviceClient.from("work_orders").select("*, sites(name, cleaning_location_id), tickets(id, status, title)").in("site_id", siteIds).order("created_at", { ascending: false }).limit(50),
      serviceClient.from("tickets").select("*").in("site_id", siteIds).order("created_at", { ascending: false }).limit(25),
      visitsQuery,
      serviceClient
        .from("contracts")
        .select("id, site_id, contract_type, status, start_date, end_date, contracted_cleanings_count, sites(name)")
        .in("site_id", siteIds)
        .eq("status", "active")
        .order("end_date", { ascending: true }),
      serviceClient
        .from("cleaning_logs")
        .select("id, site_id, performed_at, attempt_status, is_cycle_complete")
        .in("site_id", siteIds),
      serviceClient
        .from("tickets")
        .select("id, site_id, title, description, status, priority, troubleshooting_stage, resolution_mode, requested_visit_type, requested_preferred_date, requester_phone, created_at, resolved_at, sites(name)")
        .in("site_id", siteIds)
        .eq("request_source", "client_portal")
        .order("created_at", { ascending: false })
        .limit(20),
    ]);

    inverters = invRes.data ?? [];
    alerts = altRes.data ?? [];
    cleaningLogs = clnRes.data ?? [];
    workOrders = woRes.data ?? [];
    tickets = tktRes.data ?? [];
    rawVisits = visRes.data ?? [];
    activeContracts = contractsRes.data ?? [];
    allCycleCleaningLogs = allClnRes.data ?? [];
    clientVisitRequests = visitReqRes.data ?? [];
  }

  const contractCleaningQuotas = activeContracts.map((c) => ({
    id: c.id,
    site_id: c.site_id,
    site_name: c.sites?.name || sitesMap.get(c.site_id)?.name || "Solar Installation",
    contract_type: c.contract_type,
    start_date: c.start_date,
    end_date: c.end_date,
    ...computeContractCleaningQuota(c, allCycleCleaningLogs),
  }));

  // Authoritative cleaning resolution per site using resolveSiteCleaning:
  // Hierarchy: 1. Published cleaning_visit -> 2. Cleaning work_order -> 3. sites.next_cleaning_date -> 4. Projected interval
  const siteCleanings = sites.map((s) => ({
    site: s,
    resolution: resolveSiteCleaning(s, {
      visits: rawVisits,
      workOrders,
      todayStr,
    }),
  }));

  // Build upcoming visits list for notifications & schedule display
  // Exclude visits on or before a site's last_cleaned_on (already completed!)
  const upcomingVisits = rawVisits
    .filter((v) => {
      if (!v.scheduled_date) return true;
      const schedYmd = String(v.scheduled_date).slice(0, 10);
      if (v.site_id) {
        const s = sitesMap.get(v.site_id);
        if (s?.last_cleaned_on && String(s.last_cleaned_on).slice(0, 10) >= schedYmd) {
          return false;
        }
      } else if (v.cleaning_location_id) {
        const groupSites = sites.filter((s) => s.cleaning_location_id === v.cleaning_location_id);
        if (
          groupSites.length > 0 &&
          groupSites.every((s) => s.last_cleaned_on && String(s.last_cleaned_on).slice(0, 10) >= schedYmd)
        ) {
          return false;
        }
      }
      return true;
    })
    .map((v) => ({
    id: v.id,
    site_id: v.site_id,
    cleaning_location_id: v.cleaning_location_id || null,
    cleaning_locations: v.cleaning_locations || null,
    scheduled_date: v.scheduled_date,
    status: v.status || "scheduled",
    sites: v.sites || (v.cleaning_locations ? { name: v.cleaning_locations.name } : (sitesMap.get(v.site_id) ? { name: sitesMap.get(v.site_id)!.name } : { name: "Solar Site" })),
    source: "cleaning_visit",
    acknowledged_at: v.acknowledged_at,
    society_approved_at: v.society_approved_at || null,
  }));

  // Also include fallback scheduled cleanings for sites without a published cleaning_visit
  const visitSiteIds = new Set(upcomingVisits.map((v) => v.site_id).filter(Boolean));
  const visitLocationIds = new Set(upcomingVisits.map((v) => v.cleaning_location_id).filter(Boolean));
  for (const sc of siteCleanings) {
    const alreadyCoveredByLocation = sc.site.cleaning_location_id && visitLocationIds.has(sc.site.cleaning_location_id);
    if (sc.resolution.isScheduled && !visitSiteIds.has(sc.site.id) && !alreadyCoveredByLocation && sc.resolution.scheduledDate) {
      upcomingVisits.push({
        id: sc.resolution.workOrderId || `site-clean-${sc.site.id}`,
        site_id: sc.site.id,
        cleaning_location_id: sc.site.cleaning_location_id || null,
        cleaning_locations: null,
        scheduled_date: sc.resolution.scheduledDate,
        status: sc.resolution.status || "scheduled",
        sites: { name: sc.site.name },
        source: sc.resolution.workOrderId ? "work_order" : "site",
        acknowledged_at: sc.resolution.isAcknowledged ? new Date().toISOString() : null,
        society_approved_at: null,
      });
      visitSiteIds.add(sc.site.id);
    }
  }

  const inverterIds = inverters.map((i) => i.id);

  let latestTelemetry: any[] = [];
  if (inverterIds.length > 0) {
    const latestTelsRes = await serviceClient.rpc("get_latest_telemetry", { inverter_ids: inverterIds });
    latestTelemetry = latestTelsRes.data ?? [];
  }

  // Group latest telemetry by inverter ID
  const latestInvTelemetryMap = new Map<string, any>();
  const latestTelemetryTimestampMap = new Map<string, string>();
  for (const t of latestTelemetry) {
    latestInvTelemetryMap.set(t.inverter_id, t);
    if (t.timestamp) {
      latestTelemetryTimestampMap.set(t.inverter_id, t.timestamp);
    }
  }

  // Calculate Portfolio Energy Metrics
  let currentPowerKw = 0;
  let todayGenerationKwh = 0;
  let lifetimeGenerationKwh = 0;
  const totalCapacityKwp = sites.reduce((sum, s) => sum + Number(s.capacity_kwp || 0), 0);

  for (const inv of inverters) {
    const tel = latestInvTelemetryMap.get(inv.id);
    if (tel) {
      currentPowerKw += Number(tel.ac_power_kw || 0);
      todayGenerationKwh += Number(tel.daily_generation_kwh || 0);
      lifetimeGenerationKwh += Number(tel.total_generation_kwh || 0);
    }
  }

  // Today's Specific Yield calculation
  const todaySpecificYield = totalCapacityKwp > 0 ? (todayGenerationKwh / totalCapacityKwp) : 0;

  // Group inverters by site
  const siteInverters = new Map<string, any[]>();
  for (const inv of inverters) {
    const list = siteInverters.get(inv.site_id) ?? [];
    list.push(inv);
    siteInverters.set(inv.site_id, list);
  }

  // Site Status Counts & Live Inverter Issues (keeps Question 1 and Question 2 100% consistent)
  let onlineSitesCount = 0;
  let attentionSitesCount = 0;
  const sitesNeedingAttention: string[] = [];
  const liveInverterIssues: ClientInverterIssue[] = [];

  for (const site of sites) {
    const siteInvs = siteInverters.get(site.id) ?? [];
    const siteStatus = getSiteStatus(siteInvs, latestInvTelemetryMap, undefined, site.service_tier);
    if (siteStatus === "ONLINE") {
      onlineSitesCount++;
    } else {
      attentionSitesCount++;
      sitesNeedingAttention.push(site.name);
      const badInvs = siteInvs
        .map((inv) => ({ inv, disp: getInverterStatus(inv, latestInvTelemetryMap.get(inv.id)) }))
        .filter((x) => x.disp === "OFFLINE" || x.disp === "FAULT" || x.disp === "NO GRID");

      for (const { inv, disp } of badInvs) {
        liveInverterIssues.push({
          siteId: site.id,
          siteName: site.name,
          inverterId: inv.id,
          serialNumber: inv.serial_number,
          model: inv.model,
          status: disp as "OFFLINE" | "FAULT" | "NO GRID",
          lastSeenAt: inv.last_seen_at || latestInvTelemetryMap.get(inv.id)?.timestamp || null,
          totalInvertersAtSite: siteInvs.length,
          affectedCountAtSite: badInvs.length,
        });
      }
    }
  }

  // Calculate Health Score with Phase 6 verification states
  const healthResult = calculateClientHealthScore({
    inverters,
    alerts: alerts.filter((a) => a.status === "open"),
    sites,
    tickets,
    latestTelemetryTimestampMap,
  });

  // Calculate Savings if grid_tariff_inr_per_kwh is configured
  const configuredTariffs = sites.map((s) => s.grid_tariff_inr_per_kwh).filter((t) => t !== null && t !== undefined);
  const avgTariff = configuredTariffs.length > 0
    ? (configuredTariffs.reduce((a, b) => Number(a) + Number(b), 0) / configuredTariffs.length)
    : null;

  const savingsResult = calculateFinancialSavings(lifetimeGenerationKwh, avgTariff);
  const todaySavingsResult = calculateFinancialSavings(todayGenerationKwh, avgTariff);

  // Sanitized Service Timeline Events & Popups
  const serviceEvents = sanitizeServiceEvents(alerts, workOrders, cleaningLogs, tickets, upcomingVisits, sites, {
    currentUserId: profile.id,
    readReceiptKeys,
    locationGovernanceMap,
  });
  // Structured Client Operational Log & Service Requests (including live offline/faulted inverters)
  const clientServiceRequests = formatClientServiceRequests(tickets, workOrders, sitesMap, alerts, liveInverterIssues);
  const activeRequestsCount = clientServiceRequests.filter(
    (r) => r.status !== "auto_resolved" && r.status !== "physically_resolved"
  ).length;

  const portfolioName = customerOrg?.name || profile.organization || "Solar Portfolio";
  const allSystemsHealthy = attentionSitesCount === 0;
  const isCleaningOnlyPortfolio = sites.length > 0 && sites.every((s) => s.service_tier === "cleaning_only");

  // Server action for acknowledging completed cleaning logs directly from client portal
  async function acknowledgeCleaning(formData: FormData) {
    "use server";
    const { requireAuth, canAccessSite, isValidUuid } = await import("@/lib/security/auth-guard");
    const auth = await requireAuth({
      allowedRoles: ["client", "super_admin", "epc_admin", "senior_technician"],
    });
    if (auth.error) return;
    const { ctx } = auth;

    const rawIds = ((formData.get("logIds") || formData.get("logId")) as string) || "";
    const ids = rawIds
      .split(",")
      .map((s) => s.trim())
      .filter((s) => isValidUuid(s));
    if (ids.length === 0) return;

    const { data: logs } = await ctx.service
      .from("cleaning_logs")
      .select("id, sites(id, org_id, client_id, client_org_id)")
      .in("id", ids);

    const authorizedIds = (logs ?? [])
      .filter((l: any) => canAccessSite(ctx, l.sites))
      .map((l: any) => l.id);

    if (authorizedIds.length === 0) return;

    await ctx.service
      .from("cleaning_logs")
      .update({ client_acknowledged: true, client_acknowledged_at: new Date().toISOString() })
      .in("id", authorizedIds);
    revalidatePath("/client");
  }

  // Consolidate multi-wing group cleaning logs for group clients (e.g. Alcove) into 1 card per group visit,
  // while keeping individual-owner sites (e.g. individual flat owners in Majestica) showing their own site.
  const clientSitesPerLocation = new Map<string, number>();
  for (const s of sites) {
    if (s.cleaning_location_id) {
      clientSitesPerLocation.set(
        s.cleaning_location_id,
        (clientSitesPerLocation.get(s.cleaning_location_id) || 0) + 1
      );
    }
  }

  type DisplayCleaningVisit = {
    key: string;
    log: any;
    logIds: string[];
    displayName: string;
    isGroup: boolean;
    siteCount: number;
    allAcknowledged: boolean;
  };

  const displayCleaningLogs: DisplayCleaningVisit[] = [];
  const seenGroupVisitMap = new Map<string, DisplayCleaningVisit>();

  for (const log of cleaningLogs) {
    const siteRec = sitesMap.get(log.site_id);
    const locId = siteRec?.cleaning_location_id || null;
    const locInfo = locId ? locationGovernanceMap.get(locId) : null;
    const clientOwnedInGroup = locId ? clientSitesPerLocation.get(locId) || 0 : 0;
    const remarkGroupMatch = typeof log.remarks === "string" ? log.remarks.match(/\[Group:\s*([^\]]+)\]/i) : null;
    const groupName = locInfo?.name || (remarkGroupMatch ? remarkGroupMatch[1].trim() : null);
    const isMultiSiteClientGroup = Boolean(groupName && (clientOwnedInGroup > 1 || (sites.length > 1 && remarkGroupMatch)));

    if (isMultiSiteClientGroup && groupName) {
      const minuteKey = log.performed_at ? String(log.performed_at).slice(0, 16) : "unknown";
      const eventKey = `${(locId || groupName).toLowerCase()}::${minuteKey}`;
      const existing = seenGroupVisitMap.get(eventKey);
      if (existing) {
        existing.logIds.push(log.id);
        existing.siteCount += 1;
        existing.allAcknowledged = existing.allAcknowledged && Boolean(log.client_acknowledged);
        continue;
      }
      const entry: DisplayCleaningVisit = {
        key: `grp-${log.id}`,
        log,
        logIds: [log.id],
        displayName: groupName,
        isGroup: true,
        siteCount: 1,
        allAcknowledged: Boolean(log.client_acknowledged),
      };
      seenGroupVisitMap.set(eventKey, entry);
      displayCleaningLogs.push(entry);
    } else {
      const siteName = log.sites?.name || siteRec?.name || "Solar Site";
      displayCleaningLogs.push({
        key: log.id,
        log,
        logIds: [log.id],
        displayName: siteName,
        isGroup: false,
        siteCount: 1,
        allAcknowledged: Boolean(log.client_acknowledged),
      });
    }
  }

  // Consolidate Cleaning Schedule rows by Site Group for multi-site group clients (e.g. Alcove),
  // while individual-owner clients (e.g. Majestica flat owners) still see their own individual site.
  type DisplayScheduleRow = {
    key: string;
    displayName: string;
    location: string;
    lastCleanedOn: string | null;
    resolution: (typeof siteCleanings)[number]["resolution"];
    isGroup: boolean;
    siteCount: number;
    href: string;
  };

  const displaySiteCleanings: DisplayScheduleRow[] = [];
  const seenScheduleGroups = new Set<string>();

  for (const sc of siteCleanings) {
    const locId = sc.site.cleaning_location_id || null;
    const locInfo = locId ? locationGovernanceMap.get(locId) : null;
    const ownedCount = locId ? clientSitesPerLocation.get(locId) || 0 : 0;

    if (locId && locInfo && ownedCount > 1) {
      if (seenScheduleGroups.has(locId)) continue;
      seenScheduleGroups.add(locId);

      const groupEntries = siteCleanings.filter((item) => item.site.cleaning_location_id === locId);
      const scheduledEntry = groupEntries.find((e) => e.resolution.isScheduled) || groupEntries[0];
      const latestCleaned = groupEntries
        .map((e) => e.site.last_cleaned_on)
        .filter(Boolean)
        .sort()
        .reverse()[0] || null;

      displaySiteCleanings.push({
        key: `sched-grp-${locId}`,
        displayName: locInfo.name,
        location: scheduledEntry.site.location || "",
        lastCleanedOn: latestCleaned,
        resolution: scheduledEntry.resolution,
        isGroup: true,
        siteCount: groupEntries.length,
        href: "/client/sites",
      });
    } else {
      displaySiteCleanings.push({
        key: sc.site.id,
        displayName: sc.site.name,
        location: sc.site.location || "",
        lastCleanedOn: sc.site.last_cleaned_on || null,
        resolution: sc.resolution,
        isGroup: false,
        siteCount: 1,
        href: `/client/sites/${sc.site.id}`,
      });
    }
  }

  const scheduledCleaningsCount = displaySiteCleanings.filter((r) => r.resolution.isScheduled).length;

  return (
    <div className="space-y-6 sm:space-y-10 pb-8" data-testid="client-portfolio-page">
      <ClientGlobalPopups events={serviceEvents} />

      {/* Portfolio Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 border-b pb-4 sm:pb-5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-[11px] sm:text-xs uppercase tracking-wider font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2.5 py-0.5 rounded-full">
              Customer Portal
            </span>
            <span className="hidden sm:inline text-xs text-muted-foreground">
              {isCleaningOnlyPortfolio ? "• Preventive Cleaning Care Hub" : "• Portfolio Executive Hub"}
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-display font-semibold tracking-tight mt-1 truncate">
            {portfolioName}
          </h1>
          <p className="hidden sm:block text-sm text-muted-foreground mt-0.5 max-w-3xl">
            {isCleaningOnlyPortfolio
              ? "Scheduled preventive module washing, photographic before & after service verification, and on-demand technician support."
              : "24/7 automated telemetry supervision, preventive module care, and verified field operations for your solar installations."}
          </p>
        </div>

        <div className={`${isCleaningOnlyPortfolio ? "flex" : "grid grid-cols-2 sm:flex"} items-center gap-2 sm:gap-2.5 w-full sm:w-auto`}>
          {!isCleaningOnlyPortfolio && (
            <Link href="/client/reports" className="w-full sm:w-auto">
              <Button variant="outline" size="sm" className="w-full sm:w-auto gap-1.5 text-xs h-9">
                <BarChart3 className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                <span className="sm:hidden">Reports</span>
                <span className="hidden sm:inline">Monthly Reports</span>
              </Button>
            </Link>
          )}
          <Link href="/client/sites" className="w-full sm:w-auto">
            <Button size="sm" className="w-full sm:w-auto gap-1.5 text-xs h-9">
              <Building2 className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
              <span className="sm:hidden">Sites ({sites.length})</span>
              <span className="hidden sm:inline">View All Sites ({sites.length})</span>
            </Button>
          </Link>
        </div>
      </div>

      {/* Customer Question Navigation / Quick Links Bar — Single horizontal scroll strip on mobile */}
      <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto no-scrollbar py-0.5 -mx-1 px-1 sm:mx-0 sm:flex-wrap sm:p-2 sm:bg-muted/30 sm:rounded-xl sm:border text-xs">
        <span className="hidden sm:flex font-semibold text-muted-foreground px-2 items-center gap-1.5 shrink-0">
          <HelpCircle className="h-3.5 w-3.5 text-primary" /> Key Questions:
        </span>
        {!isCleaningOnlyPortfolio && (
          <a href="#performance" className="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full sm:rounded-lg bg-card hover:bg-accent border font-medium text-foreground transition-colors flex items-center gap-1.5">
            <Sun className="h-3.5 w-3.5 text-amber-500" />
            <span className="sm:hidden">Performance</span>
            <span className="hidden sm:inline">1. Plant Performance</span>
          </a>
        )}
        <a href="#active-care" className="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full sm:rounded-lg bg-card hover:bg-accent border font-medium text-foreground transition-colors flex items-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
          <span className="sm:hidden">{isCleaningOnlyPortfolio ? "Support" : "Issues & Care"}</span>
          <span className="hidden sm:inline">{isCleaningOnlyPortfolio ? "Service & Support" : "2. System Issues & Care"}</span>
        </a>
        <a href="#cleaning-schedule" className="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full sm:rounded-lg bg-card hover:bg-accent border font-medium text-foreground transition-colors flex items-center gap-1.5">
          <SprayCan className="h-3.5 w-3.5 text-primary" />
          <span className="sm:hidden">Cleaning</span>
          <span className="hidden sm:inline">{isCleaningOnlyPortfolio ? "Cleaning Schedule" : "3. Cleaning Schedule"}</span>
        </a>
        <a href="#work-evidence" className="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full sm:rounded-lg bg-card hover:bg-accent border font-medium text-foreground transition-colors flex items-center gap-1.5">
          <Camera className="h-3.5 w-3.5 text-blue-500" />
          <span className="sm:hidden">Photos</span>
          <span className="hidden sm:inline">{isCleaningOnlyPortfolio ? "Field Work & Evidence" : "4. Field Work & Evidence"}</span>
        </a>
        {!isCleaningOnlyPortfolio && (
          <a href="#reports-analytics" className="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full sm:rounded-lg bg-card hover:bg-accent border font-medium text-foreground transition-colors flex items-center gap-1.5">
            <BarChart3 className="h-3.5 w-3.5 text-purple-500" />
            <span className="sm:hidden">Analytics</span>
            <span className="hidden sm:inline">5. Reports &amp; Analytics</span>
          </a>
        )}
        <a href="#operational-history" className="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full sm:rounded-lg bg-card hover:bg-accent border font-medium text-foreground transition-colors flex items-center gap-1.5">
          <Clock className="h-3.5 w-3.5 text-muted-foreground" />
          <span className="sm:hidden">History</span>
          <span className="hidden sm:inline">Operational Log</span>
        </a>
      </div>

      {/* CLEANING-ONLY PORTFOLIO EXECUTIVE BANNER */}
      {isCleaningOnlyPortfolio ? (
        <section className="space-y-3 sm:space-y-4">
          <Card className="overflow-hidden border shadow-sm bg-gradient-to-r from-emerald-500/10 via-card to-card border-emerald-500/30">
            <CardContent className="p-4 sm:p-6">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 sm:gap-6">
                <div className="flex items-start gap-3 sm:gap-4">
                  <div className="flex items-center justify-center h-10 w-10 sm:h-14 sm:w-14 rounded-xl sm:rounded-2xl shrink-0 bg-emerald-500/20 text-emerald-600 dark:text-emerald-400">
                    <SprayCan className="h-5 w-5 sm:h-8 sm:w-8" />
                  </div>
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                      <h3 className="text-base sm:text-xl font-bold tracking-tight text-foreground leading-snug">
                        Preventive Cleaning Care Active
                      </h3>
                      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] sm:text-xs font-medium whitespace-nowrap border bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25">
                        <span className="h-1.5 w-1.5 rounded-full shrink-0 bg-emerald-500" />
                        <span>Active Plan</span>
                      </span>
                    </div>
                    <p className="text-xs sm:text-sm text-muted-foreground max-w-2xl leading-relaxed">
                      All {sites.length} {sites.length === 1 ? "installation is" : "installations are"} covered under Solar Assist preventive module washing with photographic before &amp; after verification.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-3 divide-x bg-background/80 backdrop-blur py-2.5 sm:py-3 rounded-xl border w-full lg:w-auto lg:min-w-[340px] text-center sm:text-left">
                  <div className="px-2.5 sm:px-4">
                    <div className="text-[10px] sm:text-xs text-muted-foreground">Sites Covered</div>
                    <div className="text-sm sm:text-lg font-bold font-mono text-foreground">{sites.length}</div>
                  </div>
                  <div className="px-2.5 sm:px-4">
                    <div className="text-[10px] sm:text-xs text-muted-foreground">Upcoming</div>
                    <div className="text-sm sm:text-lg font-bold font-mono text-emerald-600 dark:text-emerald-400">{scheduledCleaningsCount}</div>
                  </div>
                  <div className="px-2.5 sm:px-4">
                    <div className="text-[10px] sm:text-xs text-muted-foreground">Completed Visits</div>
                    <div className="text-sm sm:text-lg font-bold font-mono text-foreground">{displayCleaningLogs.length}</div>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        </section>
      ) : (
      /* QUESTION 1: Is my solar plant performing properly? */
      <section id="performance" className="space-y-3 sm:space-y-4 scroll-mt-20">
        <div className="flex items-center justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <Badge variant="outline" className="text-[10px] sm:text-xs bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20">
                Q1
              </Badge>
              <h2 className="text-base sm:text-xl font-bold tracking-tight">
                <span className="sm:hidden">Plant Performance</span>
                <span className="hidden sm:inline">Is my solar plant performing properly?</span>
              </h2>
            </div>
            <p className="hidden sm:block text-xs text-muted-foreground mt-0.5">
              Live power generation output, verified operating status, and portfolio health score.
            </p>
          </div>
        </div>

        {/* 10-Second Executive Status Banner */}
        <Card className={`overflow-hidden border shadow-sm ${allSystemsHealthy
          ? "bg-gradient-to-r from-emerald-500/10 via-card to-card border-emerald-500/30"
          : "bg-gradient-to-r from-amber-500/10 via-card to-card border-amber-500/30"
          }`}>
          <CardContent className="p-4 sm:p-6">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 sm:gap-6">
              <div className="flex items-start gap-3 sm:gap-4">
                <div className={`flex items-center justify-center h-10 w-10 sm:h-14 sm:w-14 rounded-xl sm:rounded-2xl shrink-0 ${allSystemsHealthy
                  ? "bg-emerald-500/20 text-emerald-600 dark:text-emerald-400"
                  : "bg-amber-500/20 text-amber-600 dark:text-amber-400"
                  }`}>
                  {allSystemsHealthy ? (
                    <ShieldCheck className="h-5 w-5 sm:h-8 sm:w-8" />
                  ) : (
                    <AlertCircle className="h-5 w-5 sm:h-8 sm:w-8" />
                  )}
                </div>

                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                    <h3 className="text-base sm:text-xl font-bold tracking-tight text-foreground leading-snug">
                      {allSystemsHealthy
                        ? "All Systems Normal"
                        : `${attentionSitesCount} ${attentionSitesCount === 1 ? 'Site Needs' : 'Sites Need'} Attention`}
                    </h3>
                    <span
                      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] sm:text-xs font-medium whitespace-nowrap border ${
                        allSystemsHealthy
                          ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25"
                          : "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/25"
                      }`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${allSystemsHealthy ? "bg-emerald-500 animate-pulse" : "bg-amber-500"}`} />
                      <span>{allSystemsHealthy ? "Smooth" : "Managing"}</span>
                    </span>
                  </div>
                  <p className="text-xs sm:text-sm text-muted-foreground max-w-2xl leading-relaxed">
                    {allSystemsHealthy ? (
                      `All ${sites.length} installations are generating normally under 24/7 supervision.`
                    ) : (
                      `Solar Assist is actively supervising recovery at ${sitesNeedingAttention.join(", ")}.`
                    )}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-3 divide-x bg-background/80 backdrop-blur py-2.5 sm:py-3 rounded-xl border w-full lg:w-auto lg:min-w-[340px] text-center sm:text-left">
                <div className="px-2.5 sm:px-4">
                  <div className="text-[10px] sm:text-xs text-muted-foreground">Online</div>
                  <div className="text-sm sm:text-lg font-bold font-mono text-foreground">{onlineSitesCount}/{sites.length}</div>
                </div>
                <div className="px-2.5 sm:px-4">
                  <div className="text-[10px] sm:text-xs text-muted-foreground">Live Power</div>
                  <div className="text-sm sm:text-lg font-bold font-mono text-foreground">{currentPowerKw.toFixed(1)} kW</div>
                </div>
                <div className="px-2.5 sm:px-4">
                  <div className="text-[10px] sm:text-xs text-muted-foreground">Health</div>
                  <div className="text-sm sm:text-lg font-bold font-mono text-emerald-600 dark:text-emerald-400">
                    {healthResult.score}<span className="text-[10px] sm:text-xs font-normal text-muted-foreground">/100</span>
                  </div>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* 4 Headline Customer Metric Cards — Sleek 2x2 Bento on Mobile */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
          {/* Metric 1: Energy Produced Today */}
          <Card className="hover:shadow-sm transition-shadow">
            <CardHeader className="p-3.5 sm:p-6 pb-1.5 sm:pb-2">
              <CardDescription className="text-[10px] sm:text-xs font-medium uppercase tracking-wider flex items-center justify-between gap-1">
                <span className="truncate">Energy Today</span>
                <Sun className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-emerald-500 shrink-0" />
              </CardDescription>
              <CardTitle className="text-xl sm:text-3xl font-bold font-mono text-foreground mt-0.5 sm:mt-1 truncate">
                {kWh(todayGenerationKwh)}
              </CardTitle>
            </CardHeader>
            <CardContent className="p-3.5 sm:p-6 pt-0 hidden sm:block">
              <p className="text-xs text-muted-foreground">
                Units of clean electricity generated today across your portfolio
              </p>
            </CardContent>
          </Card>

          {/* Metric 2: Today's Specific Yield */}
          <Card className="hover:shadow-sm transition-shadow">
            <CardHeader className="p-3.5 sm:p-6 pb-1.5 sm:pb-2">
              <CardDescription className="text-[10px] sm:text-xs font-medium uppercase tracking-wider flex items-center justify-between gap-1">
                <span className="truncate">Specific Yield</span>
                <Activity className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-amber-500 shrink-0" />
              </CardDescription>
              <CardTitle className="text-xl sm:text-3xl font-bold font-mono text-foreground mt-0.5 sm:mt-1 truncate">
                {todaySpecificYield.toFixed(2)}{" "}
                <span className="text-[10px] sm:text-sm font-sans font-normal text-muted-foreground">kWh/kWp</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="p-3.5 sm:p-6 pt-0 hidden sm:block">
              <p className="text-xs text-muted-foreground flex items-start gap-1">
                <Info className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
                <span>Electricity generated relative to installed solar capacity.</span>
              </p>
            </CardContent>
          </Card>

          {/* Metric 3: System Health Score with Explainability */}
          <Card className="hover:shadow-sm transition-shadow">
            <CardHeader className="p-3.5 sm:p-6 pb-1 sm:pb-2">
              <CardDescription className="text-[10px] sm:text-xs font-medium uppercase tracking-wider flex items-center justify-between gap-1">
                <span className="truncate">System Health</span>
                <ShieldCheck className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-emerald-500 shrink-0" />
              </CardDescription>
              <CardTitle className="text-xl sm:text-3xl font-bold font-mono text-foreground mt-0.5 sm:mt-1">
                {healthResult.score}{" "}
                <span className="text-[10px] sm:text-sm font-sans font-normal text-muted-foreground">/ 100</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="p-3.5 sm:p-6 pt-0 space-y-1.5 sm:space-y-2">
              <p className="hidden sm:block text-xs text-muted-foreground leading-normal">
                {healthResult.summary}
              </p>
              <ClientHealthBreakdownModal
                healthResult={healthResult}
                trigger={
                  <button type="button" className="text-[11px] sm:text-xs text-primary font-medium hover:underline flex items-center gap-0.5 sm:gap-1">
                    <span className="sm:hidden">Details</span>
                    <span className="hidden sm:inline">View explainable factors</span>
                    <ArrowUpRight className="h-3 w-3" />
                  </button>
                }
              />
            </CardContent>
          </Card>

          {/* Metric 4: Financial Savings (or Installed Capacity when grid tariff is not configured) */}
          {savingsResult ? (
            <Card className="hover:shadow-sm transition-shadow">
              <CardHeader className="p-3.5 sm:p-6 pb-1.5 sm:pb-2">
                <CardDescription className="text-[10px] sm:text-xs font-medium uppercase tracking-wider flex items-center justify-between gap-1">
                  <span className="truncate">Est. Savings</span>
                  <Coins className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-emerald-500 shrink-0" />
                </CardDescription>
                <CardTitle className="text-xl sm:text-3xl font-bold font-mono text-foreground mt-0.5 sm:mt-1 truncate">
                  {savingsResult.formatted}
                </CardTitle>
              </CardHeader>
              <CardContent className="p-3.5 sm:p-6 pt-0 hidden sm:block">
                <p className="text-xs text-muted-foreground">
                  {avgTariff ? `Calculated at ₹${avgTariff.toFixed(2)}/kWh grid tariff` : "Estimated solar savings"}
                </p>
              </CardContent>
            </Card>
          ) : (
            <Card className="hover:shadow-sm transition-shadow">
              <CardHeader className="p-3.5 sm:p-6 pb-1.5 sm:pb-2">
                <CardDescription className="text-[10px] sm:text-xs font-medium uppercase tracking-wider flex items-center justify-between gap-1">
                  <span className="truncate">Installed Capacity</span>
                  <Zap className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-emerald-500 shrink-0" />
                </CardDescription>
                <CardTitle className="text-xl sm:text-3xl font-bold font-mono text-foreground mt-0.5 sm:mt-1 truncate">
                  {totalCapacityKwp.toFixed(1)}{" "}
                  <span className="text-[10px] sm:text-sm font-sans font-normal text-muted-foreground">kWp</span>
                </CardTitle>
              </CardHeader>
              <CardContent className="p-3.5 sm:p-6 pt-0 hidden sm:block">
                <p className="text-xs text-muted-foreground">
                  Total solar DC capacity across {sites.length} {sites.length === 1 ? "installation" : "installations"}
                </p>
              </CardContent>
            </Card>
          )}
        </div>

        {/* Individual Solar Sites Operational Status Grid */}
        <div className="space-y-3 pt-2">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold tracking-tight text-foreground flex items-center gap-2">
              <Building2 className="h-4 w-4 text-primary" /> Solar Installations Overview ({sites.length})
            </h3>
            <Link href="/client/sites" className="text-xs text-primary font-medium hover:underline flex items-center gap-1">
              View all sites <ArrowUpRight className="h-3 w-3" />
            </Link>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {sites.map((s) => {
              const siteInvs = siteInverters.get(s.id) ?? [];
              const siteStatus = getSiteStatus(siteInvs, latestInvTelemetryMap, undefined, s.service_tier);

              let sitePower = 0;
              let siteTodayYield = 0;
              for (const inv of siteInvs) {
                const tel = latestInvTelemetryMap.get(inv.id);
                if (tel) {
                  sitePower += Number(tel.ac_power_kw || 0);
                  siteTodayYield += Number(tel.daily_generation_kwh || 0);
                }
              }

              const siteSavings = calculateFinancialSavings(siteTodayYield, s.grid_tariff_inr_per_kwh);
              const isSiteNormal = siteStatus === "ONLINE";
              const cleanMatch = siteCleanings.find((sc) => sc.site.id === s.id);
              const cleanRes = cleanMatch ? cleanMatch.resolution : resolveSiteCleaning(s, { visits: rawVisits, workOrders, todayStr });

              return (
                <Card key={s.id} className="overflow-hidden hover:shadow-md transition-all border border-border/70 hover:border-border flex flex-col justify-between bg-card">
                  <div>
                    <CardHeader className="pb-3 border-b space-y-2 bg-muted/15">
                      <div className="flex items-start justify-between gap-2.5">
                        <Link href={`/client/sites/${s.id}`} className="hover:underline flex-1 min-w-0">
                          <CardTitle className="text-base font-semibold text-foreground leading-snug break-words">
                            {s.name}
                          </CardTitle>
                        </Link>

                        <div className="shrink-0">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap border ${
                              isSiteNormal
                                ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25"
                                : "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/25"
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                isSiteNormal ? "bg-emerald-500 animate-pulse" : "bg-amber-500"
                              }`}
                            />
                            <span>{isSiteNormal ? "Operating Normally" : "Attention Needed"}</span>
                          </span>
                        </div>
                      </div>

                      <p className="text-xs text-muted-foreground flex items-start gap-1 leading-normal break-words">
                        <MapPin className="h-3.5 w-3.5 shrink-0 text-muted-foreground/80 mt-0.5" />
                        <span className="break-words">{s.location}</span>
                      </p>
                    </CardHeader>

                    <CardContent className="pt-3.5 pb-2 text-xs space-y-3">
                      <div className="grid grid-cols-2 gap-3 bg-muted/25 p-3 rounded-xl border border-border/50">
                        <div>
                          <div className="text-[11px] text-muted-foreground font-medium">System Size</div>
                          <div className="font-semibold font-mono text-sm text-foreground mt-0.5">{s.capacity_kwp} kWp</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted-foreground font-medium">Current Output</div>
                          <div className="font-semibold font-mono text-sm text-foreground mt-0.5">{sitePower.toFixed(2)} kW</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted-foreground font-medium">Energy Today</div>
                          <div className="font-semibold font-mono text-sm text-emerald-600 dark:text-emerald-400 mt-0.5">{siteTodayYield.toFixed(1)} kWh</div>
                        </div>
                        {siteSavings ? (
                          <div>
                            <div className="text-[11px] text-muted-foreground font-medium">Estimated Savings</div>
                            <div className="font-semibold font-mono text-sm text-foreground mt-0.5">
                              {siteSavings.formatted}
                            </div>
                          </div>
                        ) : (
                          <div>
                            <div className="text-[11px] text-muted-foreground font-medium">Inverters</div>
                            <div className="font-semibold font-mono text-sm text-foreground mt-0.5">
                              {siteInvs.length}
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="pt-2 border-t flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
                        <div>
                          Last Cleaned: <span className="font-medium text-foreground">{s.last_cleaned_on ? formatDate(s.last_cleaned_on) : "—"}</span>
                        </div>
                        <div>
                          Next Planned: <span className="font-medium text-emerald-600 dark:text-emerald-400">{cleanRes.formattedDate}</span>
                        </div>
                      </div>
                    </CardContent>
                  </div>

                  <CardContent className="pt-0 pb-3">
                    <div className="pt-2 flex justify-end">
                      <Link href={`/client/sites/${s.id}`}>
                        <Button variant="outline" size="sm" className="text-xs gap-1.5 h-8 font-medium hover:bg-primary/5 hover:text-primary hover:border-primary/30 transition-colors">
                          <span>View Site Details</span>
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </Button>
                      </Link>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      </section>
      )}

      {/* QUESTION 2: Is anything wrong, and what is being done about it? */}
      <section id="active-care" className="space-y-3 sm:space-y-4 scroll-mt-20">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <Badge variant="outline" className="text-[10px] sm:text-xs bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20">
                Q2
              </Badge>
              <h2 className="text-base sm:text-xl font-bold tracking-tight">
                <span className="sm:hidden">System Issues &amp; Care</span>
                <span className="hidden sm:inline">Is anything wrong, and what is being done about it?</span>
              </h2>
            </div>
            <p className="hidden sm:block text-xs text-muted-foreground mt-0.5">
              Transparent 24/7 supervision from automated fault detection to field intervention and telemetry verification.
            </p>
          </div>
          {clientServiceRequests.length > 0 && (
            <a href="#operational-history" className="text-xs text-primary font-medium hover:underline flex items-center gap-1">
              <span>View full log ({clientServiceRequests.length})</span>
              <ChevronRight className="h-3 w-3" />
            </a>
          )}
        </div>

        {/* Reassuring zero-issues card when all is nominal */}
        {activeRequestsCount === 0 ? (
          <Card className="bg-emerald-500/5 border-emerald-500/30">
            <CardContent className="p-5 flex items-start sm:items-center justify-between gap-4 flex-wrap sm:flex-nowrap">
              <div className="flex items-start sm:items-center gap-4">
                <div className="h-11 w-11 rounded-2xl bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <ShieldCheck className="h-6 w-6" />
                </div>
                <div className="space-y-0.5">
                  <div className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <span>Zero Open Operational Exceptions</span>
                    <Badge variant="success" className="text-[10px] py-0 px-2">24/7 Monitored</Badge>
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    All solar installations are operating at nominal electrical parameters. Solar Assist automated telemetry monitoring is supervising all inverter channels, ground insulation, and string currents. No manual intervention required.
                  </p>
                </div>
              </div>
              <a href="#operational-history" className="shrink-0">
                <Button variant="outline" size="sm" className="text-xs h-7 gap-1">
                  View Past Care Logs ({clientServiceRequests.length})
                </Button>
              </a>
            </CardContent>
          </Card>
        ) : (
          /* Active issue present: show ONLY the single active issue card directly */
          <div className="space-y-2">
            <div className="text-xs font-semibold text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{activeRequestsCount} Active Item(s) Under Solar Assist Supervision</span>
            </div>
            {(() => {
              const activeReq = clientServiceRequests.find(
                (r) => r.status !== "auto_resolved" && r.status !== "physically_resolved"
              ) || clientServiceRequests[0];

              return (
                <Card className="border shadow-sm p-4 space-y-3.5 bg-card border-amber-500/30">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-xs font-bold text-foreground bg-muted px-2 py-0.5 rounded border">
                        {activeReq.ticketNumber}
                      </span>
                      <span className="text-xs font-semibold text-foreground">{activeReq.siteName}</span>
                      <span className="text-xs text-muted-foreground">•</span>
                      <Badge variant="outline" className="text-[10px] uppercase tracking-wider font-semibold">
                        {activeReq.macroCategory}
                      </Badge>
                      <Badge variant="secondary" className="text-[10px]">
                        Action: {activeReq.actionTakenLabel}
                      </Badge>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-muted-foreground font-mono">
                        {formatDateTime(activeReq.updatedAt)}
                      </span>
                      <Badge variant={activeReq.statusBadgeVariant} className="text-xs capitalize">
                        {activeReq.statusLabel}
                      </Badge>
                    </div>
                  </div>

                  <div>
                    <h3 className="font-semibold text-sm text-foreground flex items-center gap-1.5">
                      <Activity className="h-4 w-4 text-primary shrink-0" />
                      {activeReq.title}
                    </h3>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-0.5">
                    <div className="bg-muted/40 p-3 rounded-lg border border-border/60 space-y-1">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                        <Info className="h-3.5 w-3.5 text-blue-500 shrink-0" />
                        <span>What is going on</span>
                      </div>
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        {activeReq.whatIsGoingOn || activeReq.explanation}
                      </p>
                    </div>

                    <div className="bg-emerald-500/5 p-3 rounded-lg border border-emerald-500/20 space-y-1">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                        <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                        <span>What Solar Assist is doing</span>
                      </div>
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        {activeReq.whatSaIsDoing || "Solar Assist automated telemetry engine and 24/7 O&M team are supervising resolution and verifying power generation."}
                      </p>
                    </div>
                  </div>

                  {/* Factual Dynamic Operational Workflow Steps */}
                  <div className="pt-1">
                    <div className={`grid gap-1.5 text-center ${
                      activeReq.workflowSteps.length === 3 ? "grid-cols-3" :
                      activeReq.workflowSteps.length === 4 ? "grid-cols-4" :
                      activeReq.workflowSteps.length === 5 ? "grid-cols-5" : "grid-cols-2"
                    }`}>
                      {activeReq.workflowSteps.map((st, sIdx) => {
                        const isCompleted = st.status === "completed";
                        const isCurrent = st.status === "current";

                        return (
                          <div key={sIdx} className="space-y-1 p-1 rounded bg-muted/20 border border-border/40">
                            <div
                              className={`h-1.5 rounded-full transition-all ${isCompleted
                                ? "bg-emerald-500"
                                : isCurrent
                                  ? "bg-primary animate-pulse"
                                  : "bg-muted"
                                }`}
                            />
                            <div
                              className={`text-[10px] font-medium leading-tight ${isCompleted
                                ? "text-emerald-600 dark:text-emerald-400 font-semibold"
                                : isCurrent
                                  ? "text-primary font-bold"
                                  : "text-muted-foreground"
                                }`}
                            >
                              {st.label}
                            </div>
                            <div className="text-[9px] text-muted-foreground hidden sm:block">
                              {st.desc}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="pt-2 flex justify-between items-center border-t text-xs text-muted-foreground">
                    <span>Supervised operational lifecycle</span>
                    <a href="#operational-history" className="text-primary font-medium hover:underline flex items-center gap-1">
                      View full history in Operational Log ↓
                    </a>
                  </div>
                </Card>
              );
            })()}
          </div>
        )}

        {/* Client-Initiated Technician / Visit Request */}
        <ClientVisitRequestCard
          sites={sites.map((s) => ({ id: s.id, name: s.name }))}
          initialRequests={clientVisitRequests}
        />
      </section>

      {/* QUESTION 3: When is the next cleaning, and when was the last one completed? */}
      <section id="cleaning-schedule" className="space-y-3 sm:space-y-4 scroll-mt-20">
        <div className="flex items-center justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <Badge variant="outline" className="text-[10px] sm:text-xs bg-primary/10 text-primary border-primary/20">
                Q3
              </Badge>
              <h2 className="text-base sm:text-xl font-bold tracking-tight">
                <span className="sm:hidden">Cleaning Schedule</span>
                <span className="hidden sm:inline">When is the next cleaning, and when was the last one completed?</span>
              </h2>
            </div>
            <p className="hidden sm:block text-xs text-muted-foreground mt-0.5">
              Scheduled solar module washing to prevent soiling degradation and maintain peak yield.
            </p>
          </div>
        </div>

        {/* Contract Cleaning Cycle Tracker (Completed vs Pending) */}
        {contractCleaningQuotas.length > 0 && (
          <Card className="border shadow-sm">
            <CardHeader className="pb-3 border-b bg-card">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base font-semibold flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" /> Contract Cleaning Cycle Summary
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Track completed solar module cleanings vs. pending cleanings remaining in your active O&amp;M contract cycle.
                  </CardDescription>
                </div>
                <Badge variant="outline" className="text-xs font-mono">
                  {contractCleaningQuotas.reduce((acc, q) => acc + q.completed, 0)} Done ·{" "}
                  {contractCleaningQuotas.reduce((acc, q) => acc + q.pending, 0)} Pending
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="pt-4 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {contractCleaningQuotas.map((cq) => (
                <div
                  key={cq.id}
                  className="rounded-xl border border-border/70 bg-muted/20 p-3.5 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-foreground truncate">{cq.site_name}</div>
                      <div className="text-[11px] text-muted-foreground font-mono">
                        Cycle: {formatDate(cq.start_date)} – {formatDate(cq.end_date)}
                      </div>
                    </div>
                    <Badge variant="secondary" className="text-[10px] font-mono shrink-0">
                      {cq.pct}%
                    </Badge>
                  </div>
                  <div className="w-full h-2 rounded-full bg-muted overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${
                        cq.pending === 0 ? "bg-emerald-500" : "bg-primary"
                      }`}
                      style={{ width: `${Math.min(100, cq.pct)}%` }}
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-1 text-center">
                    <div className="rounded-lg bg-background border px-2 py-1.5">
                      <div className="text-[10px] text-muted-foreground">Contracted</div>
                      <div className="font-mono font-bold text-sm text-foreground">{cq.contracted}</div>
                    </div>
                    <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/20 px-2 py-1.5">
                      <div className="text-[10px] text-emerald-700 dark:text-emerald-400">Completed</div>
                      <div className="font-mono font-bold text-sm text-emerald-700 dark:text-emerald-400">
                        {cq.completed}
                      </div>
                    </div>
                    <div className="rounded-lg bg-amber-500/10 border border-amber-500/20 px-2 py-1.5">
                      <div className="text-[10px] text-amber-700 dark:text-amber-400">Pending</div>
                      <div className="font-mono font-bold text-sm text-amber-700 dark:text-amber-400">
                        {cq.pending}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        )}

        {/* Comprehensive Cleaning Schedule Matrix */}
        <Card className="border shadow-sm overflow-hidden">
          <CardHeader className="p-4 sm:p-6 pb-3 border-b bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-sm sm:text-base font-semibold flex items-center gap-2">
                  <SprayCan className="h-4 w-4 text-primary shrink-0" /> Cleaning Schedule
                </CardTitle>
                <CardDescription className="hidden sm:block text-xs">
                  Authoritative schedule derived from monthly O&M planning, active work orders, and site routine cadences.
                </CardDescription>
              </div>
              <Badge variant="outline" className="text-[11px] sm:text-xs font-mono">
                {upcomingVisits.length} Upcoming
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {/* Sleek Mobile Card List */}
            <div className="md:hidden divide-y">
              {displaySiteCleanings.map(({ key, displayName, lastCleanedOn, resolution: res, isGroup, siteCount, href }) => {
                const daysAgo = lastCleanedOn
                  ? Math.round((new Date(todayStr + "T00:00:00").getTime() - new Date(lastCleanedOn.slice(0, 10) + "T00:00:00").getTime()) / 86400000)
                  : null;

                return (
                  <Link
                    key={`mobile-clean-${key}`}
                    href={href}
                    className="block p-3.5 hover:bg-muted/20 transition-colors space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-sm text-foreground truncate">
                          {displayName}
                          {isGroup && siteCount > 1 && (
                            <span className="text-[11px] font-normal text-muted-foreground ml-1.5 font-mono">
                              ({siteCount} sites)
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-muted-foreground">Every {res.cycleDays} days</div>
                      </div>
                      <Badge
                        variant={
                          res.completedToday
                            ? "success"
                            : res.isWithin2Days
                            ? "warning"
                            : res.isScheduled
                            ? "secondary"
                            : "outline"
                        }
                        className="capitalize text-[10px] shrink-0"
                      >
                        {res.displayStatus}
                      </Badge>
                    </div>
                    <div className="grid grid-cols-2 gap-2 rounded-lg bg-muted/30 border border-border/50 p-2.5 text-xs">
                      <div>
                        <div className="text-[10px] text-muted-foreground">Last Cleaned</div>
                        <div className="font-medium text-foreground">
                          {lastCleanedOn ? formatDate(lastCleanedOn) : "Never"}
                        </div>
                        {daysAgo !== null && (
                          <div className="text-[10px] text-muted-foreground">
                            {daysAgo === 0 ? "Completed today" : daysAgo === 1 ? "1 day ago" : `${daysAgo}d ago`}
                          </div>
                        )}
                      </div>
                      <div>
                        <div className="text-[10px] text-muted-foreground">Next Service</div>
                        <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                          {res.formattedDate}
                        </div>
                        {res.daysUntil !== null && (
                          <div className="text-[10px] text-muted-foreground">
                            {res.daysUntil === 0 ? "Today" : res.daysUntil === 1 ? "Tomorrow" : `In ${res.daysUntil}d`}
                          </div>
                        )}
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto pt-2">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b bg-muted/30 text-muted-foreground">
                    <th className="py-2.5 px-4 text-left font-medium">Solar Installation</th>
                    <th className="py-2.5 px-4 text-left font-medium">Last Cleaned On</th>
                    <th className="py-2.5 px-4 text-left font-medium">Routine Cadence</th>
                    <th className="py-2.5 px-4 text-left font-medium">Next Planned Service</th>
                    <th className="py-2.5 px-4 text-left font-medium">Schedule Status</th>
                    <th className="py-2.5 px-4 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {displaySiteCleanings.map(({ key, displayName, location, lastCleanedOn, resolution: res, isGroup, siteCount, href }) => {
                    const daysAgo = lastCleanedOn
                      ? Math.round((new Date(todayStr + "T00:00:00").getTime() - new Date(lastCleanedOn.slice(0, 10) + "T00:00:00").getTime()) / 86400000)
                      : null;

                    return (
                      <tr key={key} className="hover:bg-muted/10 transition-colors">
                        <td className="py-3 px-4 font-medium text-foreground">
                          <div>
                            {displayName}
                            {isGroup && siteCount > 1 && (
                              <span className="text-[11px] font-normal text-muted-foreground ml-1.5 font-mono">
                                ({siteCount} sites)
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                            <MapPin className="h-3 w-3" /> {location}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          {lastCleanedOn ? (
                            <div>
                              <div className="font-medium text-foreground">{formatDate(lastCleanedOn)}</div>
                              <div className="text-[10px] text-muted-foreground">
                                {daysAgo === 0 ? "Completed today" : daysAgo === 1 ? "1 day ago" : `${daysAgo} days ago`}
                              </div>
                            </div>
                          ) : (
                            <span className="text-muted-foreground">Never recorded</span>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono">
                          Every {res.cycleDays} days
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                            <Calendar className="h-3.5 w-3.5" />
                            <span>{res.formattedDate}</span>
                          </div>
                          {res.daysUntil !== null && (
                            <div className="text-[10px] text-muted-foreground">
                              {res.daysUntil === 0 ? "Scheduled today" : res.daysUntil === 1 ? "Scheduled tomorrow" : `In ${res.daysUntil} days`}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <Badge
                            variant={
                              res.completedToday
                                ? "success"
                                : res.isWithin2Days
                                ? "warning"
                                : res.isScheduled
                                ? "secondary"
                                : "outline"
                            }
                            className="capitalize text-[11px]"
                          >
                            {res.displayStatus}
                          </Badge>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <Link href={href}>
                            <Button variant="ghost" size="sm" className="h-7 text-xs gap-1">
                              {isGroup ? "View Sites" : "View Site"} <ChevronRight className="h-3 w-3" />
                            </Button>
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </section>

      {/* QUESTION 4: What work has been performed, and what evidence confirms completion? */}
      <section id="work-evidence" className="space-y-3 sm:space-y-4 scroll-mt-20">
        <div className="flex items-center justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <Badge variant="outline" className="text-[10px] sm:text-xs bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20">
                Q4
              </Badge>
              <h2 className="text-base sm:text-xl font-bold tracking-tight">
                <span className="sm:hidden">Field Work &amp; Photos</span>
                <span className="hidden sm:inline">What work has been performed, and what evidence confirms completion?</span>
              </h2>
            </div>
            <p className="hidden sm:block text-xs text-muted-foreground mt-0.5">
              Photographic verification, safety check logs, and technician field remarks.
            </p>
          </div>
        </div>

        {/* Cleaning Logs & Service Proofs List */}
        <Card className="border shadow-sm overflow-hidden">
          <CardHeader className="p-4 sm:p-6 pb-3 border-b bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-sm sm:text-base font-semibold flex items-center gap-2">
                  <Camera className="h-4 w-4 text-blue-500 shrink-0" /> Completed Visits &amp; Proofs
                </CardTitle>
                <CardDescription className="hidden sm:block text-xs">
                  Inspect high-resolution Before &amp; After photos, safety confirmations, and technician sign-offs.
                </CardDescription>
              </div>
              <Badge variant="outline" className="text-[11px] sm:text-xs font-mono">
                {displayCleaningLogs.length} Visits
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="p-3 sm:p-6 pt-3 sm:pt-4 space-y-3 sm:space-y-4">
            {displayCleaningLogs.length === 0 ? (
              <div className="text-xs text-muted-foreground text-center py-8 sm:py-10 space-y-2">
                <CheckCircle2 className="h-8 w-8 text-emerald-500 mx-auto" />
                <div>No historical cleaning logs recorded yet. Proofs will populate as technicians complete field work.</div>
              </div>
            ) : (
              displayCleaningLogs.slice(0, 6).map(({ key, log, logIds, displayName, isGroup, siteCount, allAcknowledged }) => {
                return (
                  <div key={key} className="p-3 sm:p-4 border rounded-xl bg-card/60 space-y-2.5 sm:space-y-3 text-xs">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-2 border-b pb-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
                        <div className="min-w-0 truncate">
                          <span className="font-semibold text-sm text-foreground">{displayName}</span>
                          {isGroup && siteCount > 1 && (
                            <span className="text-muted-foreground text-[11px] ml-1.5 font-mono">
                              ({siteCount} sites)
                            </span>
                          )}
                          <span className="hidden sm:inline text-muted-foreground text-xs ml-2">• Module Washing &amp; Safety Inspection</span>
                        </div>
                      </div>
                      <div className="flex items-center justify-between sm:justify-end gap-2 text-muted-foreground pl-6 sm:pl-0">
                        <span className="inline-flex items-center gap-1 text-[11px]">
                          <Clock className="h-3 w-3 shrink-0" />
                          {formatDateTime(log.performed_at)}
                        </span>
                        {allAcknowledged ? (
                          <Badge variant="success" className="text-[10px] shrink-0">
                            <Check className="h-3 w-3 mr-1" /> Acknowledged
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="text-[10px] text-amber-600 dark:text-amber-400 border-amber-500/30 shrink-0">
                            Pending Review
                          </Badge>
                        )}
                      </div>
                    </div>

                    {/* Evidence Viewer with Before/After Photos */}
                    <div>
                      <ClientEvidenceViewer
                        title={`Cleaning & Safety Proofs • ${displayName}`}
                        safetyPhotoUrl={log.safety_photo_url}
                        beforePhotoUrl={log.beforePhotoUrl || log.before_photo_url}
                        afterPhotoUrl={log.afterPhotoUrl || log.after_photo_url}
                        damagePhotoUrl={log.damage_photo_url}
                        damageObserved={log.damage_observed}
                        damageType={log.damage_type}
                        remarks={log.remarks}
                      />
                    </div>

                    {/* Acknowledgment action */}
                    {!allAcknowledged && (
                      <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-t text-[11px] text-muted-foreground">
                        <span className="hidden sm:inline">Confirm that cleaning results have been reviewed</span>
                        <form action={acknowledgeCleaning} className="w-full sm:w-auto">
                          <input type="hidden" name="logIds" value={logIds.join(",")} />
                          <Button type="submit" size="sm" variant="outline" className="w-full sm:w-auto text-xs h-8 sm:h-7 gap-1">
                            <CheckCircle2 className="h-3 w-3 text-emerald-500" /> Acknowledge Service Visit
                          </Button>
                        </form>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>

        {/* Technical Maintenance & Field Visits (Logged by Senior Tech / Engineering Team) */}
        {(() => {
          const clientTechVisits = (workOrders || []).filter((wo: any) => {
            if (wo.type === "cleaning" || wo.status !== "completed") return false;
            const m = wo.measurements_json || {};
            if (m.visible_to_client === false) return false;
            return true;
          });
          if (clientTechVisits.length === 0) return null;

          return (
            <Card>
              <CardHeader className="p-3.5 sm:p-6 pb-2.5 sm:pb-3 border-b">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-sm sm:text-base font-semibold flex items-center gap-2">
                      <Wrench className="h-4 w-4 text-primary" /> Technical Visits &amp; Field Maintenance
                    </CardTitle>
                    <CardDescription className="hidden sm:block text-xs">
                      On-site technical inspections, repairs, and before/after photographic proof logged by our engineering team.
                    </CardDescription>
                  </div>
                  <Badge variant="outline" className="text-[11px] sm:text-xs font-mono">
                    {clientTechVisits.length} {clientTechVisits.length === 1 ? "Visit" : "Visits"}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="p-3 sm:p-6 pt-3 sm:pt-4 space-y-3 sm:space-y-4">
                {clientTechVisits.slice(0, 8).map((tv: any) => {
                  const m = tv.measurements_json || {};
                  const siteLabel = tv.sites?.name || sitesMap.get(tv.site_id)?.name || "Solar Installation";
                  const beforeArr: string[] = Array.isArray(m.before_photos) ? m.before_photos : [];
                  const afterArr: string[] = Array.isArray(m.after_photos) ? m.after_photos : [];
                  const fallbackArr: string[] = Array.isArray(tv.evidence_photos) ? tv.evidence_photos : [];
                  const beforeVal = beforeArr.length > 0 ? JSON.stringify(beforeArr) : (fallbackArr.length > 0 && afterArr.length === 0 ? JSON.stringify(fallbackArr) : null);
                  const afterVal = afterArr.length > 0 ? JSON.stringify(afterArr) : null;
                  const visitTs = tv.completed_at || tv.scheduled_date || tv.created_at;

                  return (
                    <div key={tv.id} className="p-3 sm:p-4 border rounded-xl bg-card/60 space-y-2.5 text-xs">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 border-b pb-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <Wrench className="h-4 w-4 text-primary shrink-0" />
                          <div className="min-w-0">
                            <span className="font-semibold text-sm text-foreground">{siteLabel}</span>
                            <span className="text-muted-foreground text-xs ml-2">
                              • {m.visit_category || "Technical Site Visit"}
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 text-muted-foreground pl-6 sm:pl-0">
                          <span className="inline-flex items-center gap-1 text-[11px]">
                            <Clock className="h-3 w-3 shrink-0" />
                            {formatDate(visitTs)}
                          </span>
                          <Badge variant="success" className="text-[10px] shrink-0">
                            <Check className="h-3 w-3 mr-1" /> Completed
                          </Badge>
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <div className="font-semibold text-foreground text-sm">{tv.title}</div>
                        <p className="text-muted-foreground whitespace-pre-wrap leading-relaxed">
                          {tv.execution_findings || tv.description}
                        </p>
                        <div className="flex flex-wrap gap-2 pt-1">
                          {m.inverter_label && (
                            <Badge variant="outline" className="text-[10px] font-mono">
                              Equipment: {m.inverter_label}
                            </Badge>
                          )}
                          {m.parts_replaced && (
                            <Badge variant="outline" className="text-[10px]">
                              Parts: {m.parts_replaced}
                            </Badge>
                          )}
                          {m.dc_voltage && (
                            <Badge variant="outline" className="text-[10px] font-mono">
                              DC: {m.dc_voltage}
                            </Badge>
                          )}
                          {m.ac_voltage && (
                            <Badge variant="outline" className="text-[10px] font-mono">
                              AC: {m.ac_voltage}
                            </Badge>
                          )}
                          {m.string_current && (
                            <Badge variant="outline" className="text-[10px] font-mono">
                              Current: {m.string_current}
                            </Badge>
                          )}
                        </div>
                        {tv.follow_up_recommendation && (
                          <div className="text-[11px] text-muted-foreground pt-0.5">
                            <strong className="text-foreground">Recommendation:</strong> {tv.follow_up_recommendation}
                          </div>
                        )}
                      </div>

                      {(beforeVal || afterVal) && (
                        <div className="pt-1">
                          <ClientEvidenceViewer
                            title={`Technical Visit Photos • ${siteLabel}`}
                            beforePhotoUrl={beforeVal}
                            afterPhotoUrl={afterVal}
                            remarks={tv.execution_findings || tv.description}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          );
        })()}
      </section>

      {/* QUESTION 5: Where can I find reports and historical performance? (Hidden for cleaning-only portfolios) */}
      {!isCleaningOnlyPortfolio && (
      <section id="reports-analytics" className="space-y-3 sm:space-y-4 scroll-mt-20">
        <div className="flex items-center justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <Badge variant="outline" className="text-[10px] sm:text-xs bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/20">
                Q5
              </Badge>
              <h2 className="text-base sm:text-xl font-bold tracking-tight">
                <span className="sm:hidden">Reports &amp; Analytics</span>
                <span className="hidden sm:inline">Where can I find reports and historical performance?</span>
              </h2>
            </div>
            <p className="hidden sm:block text-xs text-muted-foreground mt-0.5">
              Interactive solar production analytics and official monthly performance statements.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Interactive Production Analytics Chart */}
          <Card className="lg:col-span-2">
            <CardHeader className="flex flex-row items-center justify-between pb-2 border-b">
              <div>
                <CardTitle className="text-base font-semibold">Solar Production Analytics</CardTitle>
                <CardDescription className="text-xs">
                  Interactive energy output and specific yield trends across your solar portfolio
                </CardDescription>
              </div>
              <Badge variant="outline" className="text-xs font-mono">
                Live Telemetry
              </Badge>
            </CardHeader>
            <CardContent className="pt-4">
              <PerformanceAnalyticsSection
                siteIds={siteIds}
                isPortfolio={true}
                isClientView={true}
                initialInverterIds={inverterIds}
                initialTotalCapacity={totalCapacityKwp}
              />
            </CardContent>
          </Card>

          {/* Monthly Performance Statements Hub */}
          <Card className="flex flex-col justify-between">
            <div>
              <CardHeader className="pb-3 border-b">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-base font-semibold flex items-center gap-2">
                    <FileText className="h-4 w-4 text-purple-500" /> Monthly Reports
                  </CardTitle>
                  <Badge variant="secondary" className="text-xs">Official Statements</Badge>
                </div>
                <CardDescription className="text-xs">
                  Audited monthly generation, specific yield, and financial savings summaries.
                </CardDescription>
              </CardHeader>

              <CardContent className="pt-4 space-y-3 text-xs">
                <div className="p-3 border rounded-xl bg-card hover:bg-accent/30 transition-colors flex items-center justify-between">
                  <div>
                    <div className="font-semibold text-foreground">October 2026 Report</div>
                    <div className="text-[11px] text-muted-foreground">Current billing cycle • In Progress</div>
                  </div>
                  <Link href="/client/reports?month=October%202026">
                    <Button variant="outline" size="sm" className="h-7 text-xs gap-1">
                      View Report <ExternalLink className="h-3 w-3" />
                    </Button>
                  </Link>
                </div>

                <div className="p-3 border rounded-xl bg-card hover:bg-accent/30 transition-colors flex items-center justify-between">
                  <div>
                    <div className="font-semibold text-foreground">September 2026 Report</div>
                    <div className="text-[11px] text-muted-foreground">Audited monthly statement • Finalized</div>
                  </div>
                  <Link href="/client/reports?month=September%202026">
                    <Button variant="outline" size="sm" className="h-7 text-xs gap-1">
                      View Report <ExternalLink className="h-3 w-3" />
                    </Button>
                  </Link>
                </div>

                <div className="p-3 border rounded-xl bg-card hover:bg-accent/30 transition-colors flex items-center justify-between">
                  <div>
                    <div className="font-semibold text-foreground">August 2026 Report</div>
                    <div className="text-[11px] text-muted-foreground">Audited monthly statement • Finalized</div>
                  </div>
                  <Link href="/client/reports?month=August%202026">
                    <Button variant="outline" size="sm" className="h-7 text-xs gap-1">
                      View Report <ExternalLink className="h-3 w-3" />
                    </Button>
                  </Link>
                </div>
              </CardContent>
            </div>

            <div className="p-4 border-t bg-muted/20 text-xs text-muted-foreground flex items-center justify-between">
              <span>PDF and spreadsheet data exports available</span>
              <Link href="/client/reports" className="text-primary font-medium hover:underline text-[11px] flex items-center gap-1">
                Open Reports Hub <ArrowUpRight className="h-3 w-3" />
              </Link>
            </div>
          </Card>
        </div>
      </section>
      )}

      {/* SYSTEM OPERATIONAL LOG & SERVICE CARE (Moved towards the end & Collapsible by default) */}
      <section id="operational-history" className="space-y-4 scroll-mt-20">
        <ClientServiceRequestsSection
          serviceRequests={clientServiceRequests}
          title="System Operational Log & Service Care"
          description="Transparent operational tracking from automated fault detection to field intervention and telemetry recovery verification."
          defaultCollapsed={true}
        />
      </section>
    </div>
  );
}
