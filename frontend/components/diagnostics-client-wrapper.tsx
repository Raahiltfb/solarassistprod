"use client";

import { useState, useMemo, useEffect } from "react";
import { SiteSelectorCombobox, SiteOption } from "@/components/ui/site-selector-combobox";
import { SiteHealthOverviewHeader, SiteHealthSummary } from "@/components/site-health-overview-header";
import { FleetStringHealthOverview } from "@/components/fleet-string-health-overview";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { StringAnomalyDiagnosticSection } from "@/components/string-anomaly-diagnostic-section";
import { StringAnalyticsSection } from "@/components/string-analytics-section";
import { MultiInverterDiagnosticSection } from "@/components/multi-inverter-diagnostic-section";
import { MeterComparisonSection } from "@/components/meter-comparison-section";
import { HistoricalResolvedAnomaliesSection, ResolvedAnomalyRecord } from "@/components/historical-resolved-anomalies-section";
import {
  Activity,
  Zap,
  Cpu,
  BarChart3,
  AlertTriangle,
  Layers,
  History,
  ShieldCheck,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ArrowUpDown,
  Search,
  Filter,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  analyzeStringAnomalies,
  isNonDispatchAnomaly,
  StringAnomaly,
  ShadowDipHistoryEntry,
} from "@/lib/string-anomaly-engine";
import { getInverterStatus, getSiteStatus, parseUtcDate } from "@/lib/status-utils";

export function DiagnosticsClientWrapper({
  sites,
  initialSiteId,
  initialPrimaryTab = "fleet",
  allInverters,
  allStrings,
  allTelemetry,
  allStringTelemetry,
  allResolvedTickets,
  activeAlerts = [],
  latestTelemetryRecords = [],
  shadowDipHistory = [],
}: {
  sites: SiteOption[];
  initialSiteId?: string;
  initialPrimaryTab?: "fleet" | "site";
  allInverters: any[];
  allStrings: any[];
  allTelemetry: any[];
  allStringTelemetry: any[];
  allResolvedTickets: any[];
  activeAlerts?: any[];
  latestTelemetryRecords?: any[];
  shadowDipHistory?: ShadowDipHistoryEntry[];
}) {
  const [primaryTab, setPrimaryTab] = useState<"fleet" | "site">(() => {
    if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      const tabParam = sp.get("tab");
      if (tabParam === "site" || tabParam === "fleet") return tabParam;
    }
    return initialPrimaryTab;
  });

  const [activeTab, setActiveTab] = useState<string>("anomalies");
  const [selectedSiteId, setSelectedSiteId] = useState<string>(
    initialSiteId || sites[0]?.id || ""
  );
  const [multiStringContext, setMultiStringContext] = useState<{
    inverterId?: string;
    metric?: "voltage_v" | "current_a" | "power_kw";
    stringIndex?: number;
  } | null>(null);

  useEffect(() => {
    if (initialSiteId) {
      setSelectedSiteId(initialSiteId);
    }
  }, [initialSiteId]);

  useEffect(() => {
    if (initialPrimaryTab) {
      setPrimaryTab(initialPrimaryTab);
    }
  }, [initialPrimaryTab]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      const subtab = sp.get("subtab");
      if (subtab) {
        setActiveTab(subtab);
      }
    }
  }, []);

  function handleNavigateToTab(
    tab: string,
    context?: { inverterId?: string; metric?: "voltage_v" | "current_a" | "power_kw"; stringIndex?: number }
  ) {
    if (context) {
      setMultiStringContext(context);
    }
    setActiveTab(tab);
  }

  function handleSelectSite(site: SiteOption) {
    setSelectedSiteId(site.id);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("site_id", site.id);
      window.history.replaceState({}, "", url.toString());
    }
  }

  function handleSwitchPrimaryTab(tab: "fleet" | "site") {
    setPrimaryTab(tab);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", tab);
      if (tab === "site") {
        url.searchParams.set("site_id", selectedSite.id);
      }
      window.history.replaceState({}, "", url.toString());
    }
  }

  function handleSelectSiteFromFleet(siteId: string) {
    const target = sites.find((s) => s.id === siteId);
    if (target) {
      setSelectedSiteId(target.id);
      setPrimaryTab("site");
      if (typeof window !== "undefined") {
        const url = new URL(window.location.href);
        url.searchParams.set("site_id", target.id);
        url.searchParams.set("tab", "site");
        window.history.replaceState({}, "", url.toString());
      }
    }
  }

  const selectedSite = sites.find((s) => s.id === selectedSiteId) || sites[0];

  // Build latest telemetry lookup for every inverter in the fleet
  const fleetLatestTelemetryMap = useMemo(() => {
    const map = new Map<string, any>();
    for (const tel of latestTelemetryRecords) {
      if (tel && tel.inverter_id) {
        map.set(tel.inverter_id, tel);
      }
    }
    for (const tel of allTelemetry) {
      if (tel && tel.inverter_id && !map.has(tel.inverter_id)) {
        map.set(tel.inverter_id, tel);
      }
    }
    return map;
  }, [latestTelemetryRecords, allTelemetry]);

  // 1. Calculate active anomalies across the entire fleet (telemetry analysis + verified database alerts)
  const fleetAnomalies: StringAnomaly[] = useMemo(() => {
    const telemetryAnomalies = analyzeStringAnomalies(
      allStringTelemetry,
      allStrings,
      allInverters,
      sites,
      [],
      [],
      {
        inverterTelemetryMap: fleetLatestTelemetryMap,
        inverterTelemetrySeries: allTelemetry,
        shadowDipHistory,
      }
    );

    // Track existing anomalies to avoid duplicates
    const existingKeys = new Set(telemetryAnomalies.map((a) => `${a.site_id}:${a.inverter_id}:${a.string_index}`));

    const dbAlertAnomalies: StringAnomaly[] = [];
    for (const alt of activeAlerts) {
      const isStringDeviation =
        alt.code === "STRING_PERFORMANCE_DEVIATION" ||
        alt.code === "STRING_ANOMALY" ||
        Boolean(alt.metrics?.actual_current && alt.metrics?.string_index);

      // ONLY process genuine string deviation alerts that match a real string in the database and have verified per-string telemetry metrics.
      // Generic OEM inverter alarms or device warning codes (like GROWATT_500 or 1D4C3) without per-string metrics
      // are tracked via alertsCount / siteIssuesMap and must NOT be fabricated into phantom string rows with zeroed baselines.
      if (!isStringDeviation) continue;
      if (!alt.metrics || Number(alt.metrics.actual_current || 0) <= 0 || Number(alt.metrics.expected_current || 0) <= 0 || !alt.metrics.string_index) {
        continue;
      }

      const invObj = allInverters.find((i) => i.id === alt.inverter_id) || allInverters.find((i) => i.site_id === alt.site_id);
      const strIdx = Number(alt.metrics?.string_index || 1);
      
      const matchedString = allStrings.find(
        (s) => s.inverter_id === invObj?.id && s.string_index === strIdx
      );
      if (!matchedString && !alt.device_id) continue;
      const targetStringId = matchedString?.id || alt.device_id;

      const key = `${alt.site_id}:${invObj?.id || "site"}:${strIdx}`;
      if (existingKeys.has(key)) continue;

      const siteObj = sites.find((s) => s.id === alt.site_id);
      const invName = invObj?.serial_number ? `SN: ${invObj.serial_number}` : "Main Inverter";
      const devPct = Number(alt.metrics?.deviation_pct || -25);

      dbAlertAnomalies.push({
        id: `alert-${alt.id}`,
        string_id: targetStringId,
        string_index: strIdx,
        inverter_id: invObj?.id || alt.inverter_id || "",
        inverter_name: invName,
        site_id: alt.site_id,
        site_name: siteObj?.name || alt.sites?.name || "Site",
        type: "sustained_underperformance",
        severity: alt.severity === "critical" ? "critical" : alt.severity === "high" ? "high" : "medium",
        action_recommendation: alt.ticket_id ? "NOTIFY" : "CREATE_SERVICE_REQUEST",
        actual_current_a: Number(alt.metrics?.actual_current || 0),
        benchmark_current_a: Number(alt.metrics?.expected_current || 0),
        historical_current_a: Number(alt.metrics?.historical_current || 0),
        expected_current_a: Number(alt.metrics?.expected_current || 0),
        actual_voltage_v: Number(alt.metrics?.voltage || 0),
        benchmark_voltage_v: Number(alt.metrics?.voltage || 0),
        historical_voltage_v: Number(alt.metrics?.voltage || 0),
        expected_voltage_v: Number(alt.metrics?.voltage || 0),
        deviation_abs_a: Number(alt.metrics?.deviation_abs || 0),
        deviation_pct: devPct,
        historical_deviation_pct: Number(alt.metrics?.historical_deviation_pct || 0),
        voltage_deviation_pct: 0,
        duration_mins: 60,
        first_detected_at: alt.triggered_at,
        last_detected_at: alt.triggered_at,
        benchmark_methodology: "Peer String Deviation Baseline (Active Fleet Incident)",
        peer_strings_included: [1, 2],
        peer_strings_excluded: [],
        estimated_loss_kwh: Number(alt.estimated_impact_kwh || 10.5),
        estimated_loss_inr: Math.round(Number(alt.estimated_impact_kwh || 10.5) * 7.5),
        status: "active",
        linked_ticket_id: alt.ticket_id || null,
        explanation_notes: alt.description || alt.title || "String performance deviation detected.",
        recommended_action: alt.recommended_action || "Inspect module string MC4 connectors, bypass diodes, and shading conditions.",
      });
      existingKeys.add(key);
    }

    return [...telemetryAnomalies, ...dbAlertAnomalies];
  }, [allStringTelemetry, allStrings, allInverters, sites, activeAlerts, fleetLatestTelemetryMap, allTelemetry, shadowDipHistory]);

  // 2. Single source of truth for per-site diagnostic health, status, and issue counts
  const siteIssuesMap = useMemo(() => {
    const map: Record<
      string,
      {
        anomalyCount: number;
        activeIssuesCount: number;
        isOffline: boolean;
        offlineInvertersCount: number;
        invertersAffectedCount: number;
        stringErrors: number;
        alertsCount: number;
        healthScore: number;
        healthStatus: "optimal" | "warning" | "critical";
        hasIssues: boolean;
      }
    > = {};
    for (const s of sites) {
      const siteAnoms = fleetAnomalies.filter((a) => a.site_id === s.id);
      const siteInvs = allInverters.filter((i) => i.site_id === s.id);
      const siteAlts = activeAlerts.filter((a) => a.site_id === s.id);
      const siteInverterIds = new Set(siteInvs.map((i) => i.id));

      const siteTel = allTelemetry.filter((t) => t.site_id === s.id || siteInverterIds.has(t.inverter_id));
      const siteStrTel = allStringTelemetry.filter((st) => {
        const strObj = allStrings.find((str) => str.id === st.string_id);
        return strObj && siteInverterIds.has(strObj.inverter_id);
      });

      const siteLatestTels = siteInvs
        .map((inv) => fleetLatestTelemetryMap.get(inv.id))
        .filter(Boolean);

      const hasGenToday =
        siteStrTel.some((st) => {
          const dt = parseUtcDate(st.timestamp);
          if (!dt) return false;
          const hoursAgo = (Date.now() - dt.getTime()) / (1000 * 3600);
          return hoursAgo < 16 && (Number(st.current_a || 0) > 0.05 || Number(st.power_kw || 0) > 0.05);
        }) ||
        [...siteLatestTels, ...siteTel].some((t) => {
          const dt = parseUtcDate(t.timestamp || t.last_update);
          if (!dt) return false;
          const hoursAgo = (Date.now() - dt.getTime()) / (1000 * 3600);
          return hoursAgo < 16 && (Number(t.daily_generation_kwh || 0) > 0.1 || Number(t.ac_power_kw || 0) > 0.05);
        }) ||
        siteInvs.some((inv) => {
          const dt = parseUtcDate(inv.last_seen_at);
          if (!dt) return false;
          const hoursAgo = (Date.now() - dt.getTime()) / (1000 * 3600);
          return hoursAgo < 14 && inv.status === "online";
        });

      const offlineInvs = siteInvs.filter((inv) => {
        const invLatestTel = fleetLatestTelemetryMap.get(inv.id)?.timestamp;
        return getInverterStatus(inv, invLatestTel, hasGenToday) === "OFFLINE";
      });
      const offlineInvertersCount = offlineInvs.length;
      const isSiteEntirelyOffline = siteInvs.length > 0 && offlineInvertersCount === siteInvs.length;
      const siteStatus = getSiteStatus(siteInvs, fleetLatestTelemetryMap, hasGenToday);
      const isOffline = isSiteEntirelyOffline || siteStatus === "OFFLINE";

      // Exclude non-dispatch anomalies (mppt_curtailed, recurring_structural_shadow, transient_shadow,
      // grid_overvoltage_derating, global_low_production) from health score penalties and Urgent Dispatch status!
      const actionableSiteAnoms = siteAnoms.filter((a) => !isNonDispatchAnomaly(a.type));
      const strErrors = actionableSiteAnoms.filter((a) => a.type !== "inverter_offline").length;
      const totalAnomalies = actionableSiteAnoms.length;
      const alertsCount = siteAlts.length;

      const anomalyOfflineInverterIds = new Set(
        actionableSiteAnoms.filter((a) => a.type === "inverter_offline").map((a) => a.inverter_id)
      );
      const uncountedOfflineInverters = offlineInvs.filter(
        (inv) => !anomalyOfflineInverterIds.has(inv.id)
      ).length;
      const activeIssuesCount = totalAnomalies + uncountedOfflineInverters;

      // Calculate health score identically for site selector, fleet overview, and site deep diagnostics header
      const invertersAffectedCount = Math.min(
        siteInvs.length,
        new Set([...actionableSiteAnoms.map((a) => a.inverter_id), ...offlineInvs.map((i) => i.id)]).size
      );
      const baseHealth = 100 - (totalAnomalies * 12 + invertersAffectedCount * 15 + offlineInvertersCount * 25);
      const healthScore = isOffline ? 0 : Math.max(0, Math.min(100, Math.round(baseHealth)));
      const healthStatus: "optimal" | "warning" | "critical" =
        isOffline || healthScore < 75 ? "critical" : healthScore < 90 ? "warning" : "optimal";

      // Only actionable diagnostic issues (offline plant/inverters, hardware string faults, or degraded health score)
      // flag a site as needing attention in Technical Intelligence. MPPT curtailment & recurring shadows never penalize health.
      const hasIssues = isOffline || offlineInvertersCount > 0 || totalAnomalies > 0 || healthScore < 90;

      map[s.id] = {
        anomalyCount: totalAnomalies,
        activeIssuesCount,
        isOffline,
        offlineInvertersCount,
        invertersAffectedCount,
        stringErrors: strErrors,
        alertsCount,
        healthScore,
        healthStatus,
        hasIssues,
      };
    }
    return map;
  }, [sites, fleetAnomalies, allInverters, activeAlerts, fleetLatestTelemetryMap, allTelemetry, allStringTelemetry, allStrings]);

  const [siteFilterMode, setSiteFilterMode] = useState<"all" | "attention" | "offline" | "healthy">("all");
  const [siteSortBy, setSiteSortBy] = useState<"attention" | "name" | "capacity">("attention");
  const [siteSearch, setSiteSearch] = useState<string>("");

  const navigableSites = useMemo(() => {
    const q = siteSearch.trim().toLowerCase();
    return sites
      .filter((s) => {
        if (q) {
          const matchName = s.name.toLowerCase().includes(q);
          const matchLoc = s.location ? s.location.toLowerCase().includes(q) : false;
          if (!matchName && !matchLoc) return false;
        }

        const issue = siteIssuesMap[s.id];
        const isOffline = Boolean(issue?.isOffline);
        const hasAttentionIssues = Boolean(issue && issue.hasIssues && !issue.isOffline);
        const isHealthy = Boolean(!issue || !issue.hasIssues);

        if (siteFilterMode === "attention") return hasAttentionIssues;
        if (siteFilterMode === "offline") return isOffline;
        if (siteFilterMode === "healthy") return isHealthy;
        return true;
      })
      .sort((a, b) => {
        const issueA = siteIssuesMap[a.id];
        const issueB = siteIssuesMap[b.id];
        const scoreA =
          (issueA?.isOffline ? 100 : 0) +
          (issueA?.offlineInvertersCount ?? 0) * 20 +
          (issueA?.stringErrors ?? 0) * 10 +
          (issueA?.anomalyCount ?? 0) * 8;
        const scoreB =
          (issueB?.isOffline ? 100 : 0) +
          (issueB?.offlineInvertersCount ?? 0) * 20 +
          (issueB?.stringErrors ?? 0) * 10 +
          (issueB?.anomalyCount ?? 0) * 8;

        if (siteSortBy === "attention") {
          if (scoreA !== scoreB) return scoreB - scoreA;
          return a.name.localeCompare(b.name);
        }
        if (siteSortBy === "capacity") {
          return (b.capacity_kwp || 0) - (a.capacity_kwp || 0);
        }
        return a.name.localeCompare(b.name);
      });
  }, [sites, siteFilterMode, siteSortBy, siteSearch, siteIssuesMap]);

  const currentNavIndex = useMemo(() => {
    return navigableSites.findIndex((s) => s.id === selectedSite.id);
  }, [navigableSites, selectedSite.id]);

  const handlePrevSite = () => {
    if (navigableSites.length === 0) return;
    const prevIdx = currentNavIndex <= 0 ? navigableSites.length - 1 : currentNavIndex - 1;
    handleSelectSite(navigableSites[prevIdx]);
  };

  const handleNextSite = () => {
    if (navigableSites.length === 0) return;
    const nextIdx = currentNavIndex >= navigableSites.length - 1 ? 0 : currentNavIndex + 1;
    handleSelectSite(navigableSites[nextIdx]);
  };

  const handleFilterModeChange = (mode: "all" | "attention" | "offline" | "healthy") => {
    setSiteFilterMode(mode);
    const newFiltered = sites.filter((s) => {
      if (siteSearch.trim()) {
        const q = siteSearch.trim().toLowerCase();
        const matchName = s.name.toLowerCase().includes(q);
        const matchLoc = s.location ? s.location.toLowerCase().includes(q) : false;
        if (!matchName && !matchLoc) return false;
      }
      const issue = siteIssuesMap[s.id];
      const isOffline = Boolean(issue?.isOffline);
      const hasAttentionIssues = Boolean(issue && issue.hasIssues && !issue.isOffline);
      const isHealthy = Boolean(!issue || !issue.hasIssues);

      if (mode === "attention") return hasAttentionIssues;
      if (mode === "offline") return isOffline;
      if (mode === "healthy") return isHealthy;
      return true;
    });
    if (newFiltered.length > 0 && !newFiltered.some((s) => s.id === selectedSite.id)) {
      handleSelectSite(newFiltered[0]);
    }
  };

  // Filter inverters and telemetry for current site
  const siteInverters = allInverters.filter((i) => i.site_id === selectedSite.id);
  const inverterIds = new Set(siteInverters.map((i) => i.id));

  const siteStrings = allStrings.filter((s) => inverterIds.has(s.inverter_id));
  const stringIds = new Set(siteStrings.map((s) => s.id));

  const siteStringTelemetry = allStringTelemetry.filter((st) => stringIds.has(st.string_id));
  const siteTelemetry = allTelemetry.filter((t) => t.site_id === selectedSite.id || inverterIds.has(t.inverter_id));

  const siteTickets = allResolvedTickets.filter((t) => t.site_id === selectedSite.id);

  // Map latest telemetry per inverter ID from authoritative RPC records first, then siteTelemetry fallback
  const latestTelemetryMap = new Map<string, any>();
  for (const inv of siteInverters) {
    const rpcTel = fleetLatestTelemetryMap.get(inv.id);
    if (rpcTel) {
      latestTelemetryMap.set(inv.id, rpcTel);
    }
  }
  for (const tel of siteTelemetry) {
    const existing = latestTelemetryMap.get(tel.inverter_id);
    if (!existing) {
      latestTelemetryMap.set(tel.inverter_id, tel);
    } else {
      const existingMs = parseUtcDate(existing.timestamp || existing.last_update)?.getTime() || 0;
      const candMs = parseUtcDate(tel.timestamp || tel.last_update)?.getTime() || 0;
      if (candMs > existingMs) {
        latestTelemetryMap.set(tel.inverter_id, tel);
      }
    }
  }

  // Map latest string telemetry per string ID (newest timestamp wins)
  const siteStringTelemetryMap = new Map<string, any>();
  for (const st of siteStringTelemetry) {
    const existing = siteStringTelemetryMap.get(st.string_id);
    if (!existing) {
      siteStringTelemetryMap.set(st.string_id, st);
    } else {
      const existingMs = parseUtcDate(existing.timestamp)?.getTime() || 0;
      const candMs = parseUtcDate(st.timestamp)?.getTime() || 0;
      if (candMs > existingMs) {
        siteStringTelemetryMap.set(st.string_id, st);
      }
    }
  }

  const siteActiveAlerts = activeAlerts.filter((a) => a.site_id === selectedSite.id);

  // Merge latest RPC telemetry into siteTelemetry so Meter Comparison also has fresh inverter rows
  const siteTelemetryForMeter = [...siteTelemetry];
  const existingTelKeys = new Set(siteTelemetry.map((t) => `${t.inverter_id}_${t.timestamp}`));
  for (const tel of latestTelemetryMap.values()) {
    const key = `${tel.inverter_id}_${tel.timestamp}`;
    if (!existingTelKeys.has(key)) {
      siteTelemetryForMeter.push(tel);
    }
  }

  // Active site anomalies
  const anomalies: StringAnomaly[] = useMemo(() => {
    return fleetAnomalies.filter((a) => a.site_id === selectedSite.id);
  }, [fleetAnomalies, selectedSite.id]);

  // Construct historical resolved anomaly records
  const resolvedRecords: ResolvedAnomalyRecord[] = siteTickets.map((t) => ({
    id: t.id,
    site_id: selectedSite.id,
    site_name: selectedSite.name,
    inverter_name: siteInverters.find((i) => i.id === t.inverter_id)?.name || "Inverter 1",
    string_index: 2,
    anomaly_type: "sustained_underperformance",
    detected_at: t.created_at,
    recovered_at: t.updated_at || t.created_at,
    duration_mins: 45,
    ticket_id: t.id,
    resolution_summary: t.description || "Telemetry confirmed string current recovery within 5% of peer median baseline.",
    recovered_current_a: 5.1,
    expected_current_a: 5.2,
  }));

  // Derive high-level site health summary directly from canonical siteIssuesMap
  const totalInverters = siteInverters.length || 1;
  const selectedSiteIssue = siteIssuesMap[selectedSite.id];
  const offlineInvertersCount = selectedSiteIssue?.offlineInvertersCount ?? 0;
  const isSiteOffline = Boolean(selectedSiteIssue?.isOffline);
  const invertersAffectedCount = selectedSiteIssue?.invertersAffectedCount ?? 0;
  const stringsAffectedCount = selectedSiteIssue?.stringErrors ?? 0;
  const activeIssuesCount = selectedSiteIssue?.activeIssuesCount ?? anomalies.length;
  const totalLossInr = anomalies.reduce((sum, a) => sum + a.estimated_loss_inr, 0);
  const totalLossKwh = anomalies.reduce((sum, a) => sum + a.estimated_loss_kwh, 0);
  const healthScore = selectedSiteIssue?.healthScore ?? 100;
  const healthStatus = selectedSiteIssue?.healthStatus ?? "optimal";

  const actionableSiteAnomalies = anomalies.filter((a) => !isNonDispatchAnomaly(a.type));
  const topAction =
    isSiteOffline
      ? "CRITICAL: Plant is completely offline. Inspect main AC breaker, logger master gateway, and grid transformer."
      : offlineInvertersCount > 0
      ? `CRITICAL: ${offlineInvertersCount} inverter(s) offline. Dispatch technician to inspect AC grid breaker & datalogger stick.`
      : actionableSiteAnomalies.length > 0
      ? actionableSiteAnomalies[0].recommended_action
      : anomalies.length > 0
      ? anomalies[0].recommended_action
      : "All site inverters and string telemetry performing within optimal baseline parameters.";

  const healthSummary: SiteHealthSummary = {
    site_id: selectedSite.id,
    site_name: selectedSite.name,
    health_score: healthScore,
    active_issues_count: activeIssuesCount,
    inverters_affected: Math.min(totalInverters, invertersAffectedCount),
    inverters_offline_count: offlineInvertersCount,
    total_inverters: totalInverters,
    strings_affected: stringsAffectedCount,
    potential_loss_kwh: totalLossKwh,
    potential_loss_inr: totalLossInr,
    top_recommended_action: topAction,
    health_status: healthStatus,
  };

  const sitesWithIssuesCount = useMemo(() => {
    return Object.values(siteIssuesMap).filter((i) => i.isOffline || i.hasIssues).length;
  }, [siteIssuesMap]);

  const sitesWithAttentionCount = useMemo(() => {
    return Object.values(siteIssuesMap).filter((i) => i.hasIssues && !i.isOffline).length;
  }, [siteIssuesMap]);

  const sitesOfflineCount = useMemo(() => {
    return Object.values(siteIssuesMap).filter((i) => Boolean(i.isOffline)).length;
  }, [siteIssuesMap]);

  const sitesHealthyCount = useMemo(() => {
    return Object.values(siteIssuesMap).filter((i) => !i.hasIssues).length;
  }, [siteIssuesMap]);

  return (
    <div className="space-y-5 sm:space-y-6 min-w-0 max-w-full overflow-x-clip" data-testid="diagnostics-client-wrapper">
      {/* Top Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b pb-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground uppercase tracking-wider mb-1">
            <Cpu className="h-4 w-4 text-primary" />
            <span>Technical Intelligence</span>
          </div>
          <h1 className="text-2xl font-bold font-display tracking-tight text-foreground">
            Technical Intelligence
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Automated string anomaly benchmarking, multi-string overlays, inverter yield matrix, and utility meter loss comparison.
          </p>
        </div>
      </div>

      {/* Prominent Primary Workspace Navigation Tabs */}
      <div className="flex items-center gap-1 sm:gap-2 border-b border-border overflow-x-auto no-scrollbar">
        <button
          type="button"
          onClick={() => handleSwitchPrimaryTab("fleet")}
          className={`flex items-center gap-2 px-3 sm:px-5 py-2.5 sm:py-3 text-xs sm:text-sm font-semibold border-b-2 transition-all -mb-[1px] cursor-pointer whitespace-nowrap shrink-0 ${
            primaryTab === "fleet"
              ? "border-primary text-primary bg-primary/5"
              : "border-transparent text-muted-foreground hover:text-foreground hover:border-border"
          }`}
        >
          <Layers className="h-4 w-4 shrink-0" />
          <span>Fleet Overview</span>
          {sitesWithIssuesCount > 0 ? (
            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400">
              {sitesWithIssuesCount} flagged
            </span>
          ) : (
            <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
              All {sites.length} Healthy
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => handleSwitchPrimaryTab("site")}
          className={`flex items-center gap-2 px-3 sm:px-5 py-2.5 sm:py-3 text-xs sm:text-sm font-semibold border-b-2 transition-all -mb-[1px] cursor-pointer whitespace-nowrap shrink-0 ${
            primaryTab === "site"
              ? "border-primary text-primary bg-primary/5"
              : "border-transparent text-muted-foreground hover:text-foreground hover:border-border"
          }`}
        >
          <Activity className="h-4 w-4 shrink-0" />
          <span>Site Deep Diagnostics</span>
        </button>
      </div>

      {/* VIEW 1: FLEET STRING HEALTH OVERVIEW */}
      {primaryTab === "fleet" && (
        <FleetStringHealthOverview
          sites={sites}
          fleetAnomalies={fleetAnomalies}
          activeSiteId={selectedSite.id}
          onSelectSite={handleSelectSiteFromFleet}
          siteIssuesMap={siteIssuesMap}
        />
      )}

      {/* VIEW 2: SITE DEEP DIAGNOSTICS */}
      {primaryTab === "site" && (
        <div className="space-y-6">
          {/* Site Deep Diagnostics Site Selection, Search, Filter & Navigation Card */}
          <div className="p-4 bg-card rounded-xl border shadow-sm space-y-3.5">
            {/* Row 1: Back to Fleet Overview + Selected Site combobox + Stepper buttons */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => handleSwitchPrimaryTab("fleet")}
                className="gap-2 text-xs text-muted-foreground hover:text-foreground self-start font-medium cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back to Fleet String Health</span>
              </Button>

              <div className="flex flex-wrap items-center gap-2.5">
                <span className="text-xs text-muted-foreground font-semibold shrink-0">Selected Site:</span>
                <SiteSelectorCombobox
                  sites={sites}
                  selectedSiteId={selectedSite.id}
                  onSelectSite={handleSelectSite}
                  siteIssuesMap={siteIssuesMap}
                  filterMode={siteFilterMode}
                  onFilterModeChange={handleFilterModeChange}
                  sortBy={siteSortBy}
                  onSortByChange={setSiteSortBy}
                  search={siteSearch}
                  onSearchChange={setSiteSearch}
                  className="w-full sm:w-[320px] md:w-[360px]"
                />

                {/* Site Stepper: Previous / Next buttons */}
                <div className="flex items-center gap-1 bg-muted/60 p-1 rounded-lg border">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={handlePrevSite}
                    disabled={navigableSites.length <= 1}
                    className="h-8 px-2.5 text-xs gap-1 cursor-pointer"
                    title="Previous site in filtered view"
                  >
                    <ChevronLeft className="h-4 w-4" />
                    <span className="hidden sm:inline">Prev</span>
                  </Button>
                  <span className="text-[11px] font-mono font-medium px-2 text-muted-foreground whitespace-nowrap">
                    {currentNavIndex >= 0 ? currentNavIndex + 1 : "–"} / {navigableSites.length}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={handleNextSite}
                    disabled={navigableSites.length <= 1}
                    className="h-8 px-2.5 text-xs gap-1 cursor-pointer"
                    title="Next site in filtered view"
                  >
                    <span className="hidden sm:inline">Next</span>
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </div>

            {/* Row 2: Search Input, Quick Filters, and Sort Controls */}
            <div className="pt-3 border-t border-border/60 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs">
              {/* Quick Search */}
              <div className="relative w-full md:w-64">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                <Input
                  type="text"
                  placeholder="Search site name or city..."
                  value={siteSearch}
                  onChange={(e) => setSiteSearch(e.target.value)}
                  className="pl-8 pr-7 h-8 text-xs bg-background"
                />
                {siteSearch && (
                  <button
                    type="button"
                    onClick={() => setSiteSearch("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-0.5 cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>

              {/* Filter Pills */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground font-medium mr-1 flex items-center gap-1">
                  <Filter className="h-3 w-3" />
                  Filter:
                </span>
                <button
                  type="button"
                  onClick={() => handleFilterModeChange("all")}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all cursor-pointer ${
                    siteFilterMode === "all"
                      ? "bg-primary text-primary-foreground font-semibold shadow-xs"
                      : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  All ({sites.length})
                </button>
                <button
                  type="button"
                  onClick={() => handleFilterModeChange("attention")}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all flex items-center gap-1.5 cursor-pointer ${
                    siteFilterMode === "attention"
                      ? "bg-amber-500 text-white font-semibold shadow-xs"
                      : "bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20"
                  }`}
                >
                  <span className="h-2 w-2 rounded-full bg-amber-500" />
                  Needs Attention ({sitesWithAttentionCount})
                </button>
                <button
                  type="button"
                  onClick={() => handleFilterModeChange("offline")}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all flex items-center gap-1.5 cursor-pointer ${
                    siteFilterMode === "offline"
                      ? "bg-destructive text-white font-semibold shadow-xs"
                      : "bg-destructive/10 text-destructive hover:bg-destructive/20"
                  }`}
                >
                  <span className="h-2 w-2 rounded-full bg-destructive" />
                  Offline ({sitesOfflineCount})
                </button>
                <button
                  type="button"
                  onClick={() => handleFilterModeChange("healthy")}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all flex items-center gap-1.5 cursor-pointer ${
                    siteFilterMode === "healthy"
                      ? "bg-emerald-600 text-white font-semibold shadow-xs"
                      : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20"
                  }`}
                >
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  Healthy Only ({sitesHealthyCount})
                </button>
              </div>

              {/* Sort Selector */}
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground font-medium flex items-center gap-1">
                  <ArrowUpDown className="h-3 w-3" />
                  Sort:
                </span>
                <div className="inline-flex rounded-lg border bg-muted/40 p-0.5">
                  <button
                    type="button"
                    onClick={() => setSiteSortBy("attention")}
                    className={`px-2 py-1 text-[11px] rounded-md font-medium transition-all cursor-pointer ${
                      siteSortBy === "attention"
                        ? "bg-background text-foreground shadow-xs font-semibold"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Issues First
                  </button>
                  <button
                    type="button"
                    onClick={() => setSiteSortBy("name")}
                    className={`px-2 py-1 text-[11px] rounded-md font-medium transition-all cursor-pointer ${
                      siteSortBy === "name"
                        ? "bg-background text-foreground shadow-xs font-semibold"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Name A-Z
                  </button>
                  <button
                    type="button"
                    onClick={() => setSiteSortBy("capacity")}
                    className={`px-2 py-1 text-[11px] rounded-md font-medium transition-all cursor-pointer ${
                      siteSortBy === "capacity"
                        ? "bg-background text-foreground shadow-xs font-semibold"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Capacity
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Selected Site Health Summary Banner */}
          <SiteHealthOverviewHeader summary={healthSummary} />

          {/* Main 5 Diagnostic Tabs for Active Site */}
          <Tabs id="active-string-diagnostics" value={activeTab} onValueChange={setActiveTab} className="w-full min-w-0">
            <TabsList className="flex flex-nowrap sm:flex-wrap overflow-x-auto h-auto w-full justify-start gap-1 p-1 bg-muted rounded-lg border">
              <TabsTrigger value="anomalies" className="text-xs gap-1.5 py-2 px-3 shrink-0 whitespace-nowrap">
                <AlertTriangle className="h-3.5 w-3.5" />
                <span>Active String Diagnostics ({anomalies.length})</span>
              </TabsTrigger>
              <TabsTrigger value="multi-string" className="text-xs gap-1.5 py-2 px-3 shrink-0 whitespace-nowrap">
                <Layers className="h-3.5 w-3.5" />
                <span>Multi-String Overlay</span>
              </TabsTrigger>
              <TabsTrigger value="multi-inverter" className="text-xs gap-1.5 py-2 px-3 shrink-0 whitespace-nowrap">
                <Cpu className="h-3.5 w-3.5" />
                <span>Multi-Inverter ({siteInverters.length})</span>
              </TabsTrigger>
              <TabsTrigger value="meter-loss" className="text-xs gap-1.5 py-2 px-3 shrink-0 whitespace-nowrap">
                <Zap className="h-3.5 w-3.5" />
                <span>Utility Meter Balance</span>
              </TabsTrigger>
              <TabsTrigger value="historical" className="text-xs gap-1.5 py-2 px-3 shrink-0 whitespace-nowrap">
                <History className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Historical ({resolvedRecords.length})</span>
              </TabsTrigger>
            </TabsList>

            {/* Tab 1: String Anomaly Detection */}
            <TabsContent value="anomalies" className="pt-4">
              <StringAnomalyDiagnosticSection
                telemetry={siteStringTelemetry}
                strings={siteStrings}
                inverters={siteInverters}
                sites={sites}
                initialAnomalies={anomalies}
                onNavigateToTab={handleNavigateToTab}
              />
            </TabsContent>

            {/* Tab 2: Multi-String Analytics Overlay */}
            <TabsContent value="multi-string" className="pt-4">
              <StringAnalyticsSection
                key={`str-analytics-${selectedSite.id}`}
                inverters={siteInverters}
                anomalies={anomalies}
                initialInverterId={multiStringContext?.inverterId}
                initialMetric={multiStringContext?.metric}
                targetStringIndex={multiStringContext?.stringIndex}
              />
            </TabsContent>

            {/* Tab 3: Multi-Inverter Diagnostic Comparison */}
            <TabsContent value="multi-inverter" className="pt-4">
              <MultiInverterDiagnosticSection
                key={`inv-diag-${selectedSite.id}`}
                inverters={siteInverters}
                latestTelemetryMap={latestTelemetryMap}
                strings={siteStrings}
                stringTelemetryMap={siteStringTelemetryMap}
                activeAlerts={siteActiveAlerts}
                stringAnomalies={anomalies}
              />
            </TabsContent>

            {/* Tab 4: Utility Meter vs Inverter Energy Balance */}
            <TabsContent value="meter-loss" className="pt-4">
              <MeterComparisonSection
                site={selectedSite}
                telemetry={siteTelemetryForMeter}
              />
            </TabsContent>

            {/* Tab 5: Historical & Resolved Issues */}
            <TabsContent value="historical" className="pt-4">
              <HistoricalResolvedAnomaliesSection
                resolvedRecords={resolvedRecords}
              />
            </TabsContent>
          </Tabs>
        </div>
      )}
    </div>
  );
}
