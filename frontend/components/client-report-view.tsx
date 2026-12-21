"use client";

import React, { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { 
  Printer, 
  Download, 
  Calendar, 
  Zap, 
  Sun, 
  Coins, 
  ShieldCheck, 
  SprayCan, 
  Wrench, 
  Leaf, 
  TreePine, 
  CheckCircle2, 
  Filter,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronsUpDown,
  Archive,
  Cpu,
  Clock,
  Layers,
  FileText,
  Activity,
  GitCompareArrows,
  Camera
} from "lucide-react";
import { 
  ResponsiveContainer, 
  BarChart, 
  Bar, 
  LineChart,
  Line,
  XAxis, 
  YAxis, 
  Tooltip, 
  Legend, 
  CartesianGrid,
  ReferenceLine 
} from "recharts";
import { cn, kWh, formatDate, formatDateTime } from "@/lib/utils";
import { sanitizeClientRemarks } from "@/lib/client-sanitizer";
import { parsePhotoUrls, toAuthorizedPhotoUrl } from "@/lib/photo-evidence";
import { ClientEvidenceViewer } from "@/components/client-evidence-viewer";

export interface ReportSiteData {
  id: string;
  name: string;
  capacity_kwp: number;
  location: string;
  grid_tariff_inr_per_kwh?: number | null;
  last_cleaned_on?: string | null;
  cleaning_cycle_days: number;
  service_tier?: string | null;
  next_scheduled_cleaning?: string | null;
}

export interface ReportGenerationDay {
  date: string;
  generation_kwh: number;
  specific_yield: number;
  expected_kwh: number;
  status?: "normal" | "low_generation" | "offline" | "upcoming";
  sample_count?: number;
  peak_power_kw?: number;
}

export interface ReportCleaningLog {
  id: string;
  site_id: string;
  site_name: string;
  performed_at: string;
  safety_photo_url?: string | null;
  before_photo_url?: string | null;
  after_photo_url?: string | null;
  damage_photo_url?: string | null;
  damage_observed?: boolean | null;
  damage_type?: string | null;
  attempt_status?: "completed" | "attempted_not_completed" | null;
  not_done_reason?: string | null;
  remarks?: string | null;
}

export interface ReportIncident {
  id: string;
  site_name: string;
  title: string;
  status: string;
  verification_status: string;
  created_at: string;
  resolved_at?: string | null;
  post_repair_metric?: string | null;
  resolution_mode?: "automated" | "technician" | "acknowledged" | "open";
  resolution_summary?: string | null;
}

export interface ReportTechnicalVisit {
  id: string;
  site_id: string;
  site_name: string;
  performed_at: string;
  title: string;
  visit_category: string;
  work_done: string;
  parts_replaced?: string | null;
  inverter_label?: string | null;
  engineer_name?: string | null;
  follow_up?: string | null;
  before_photos: string[];
  after_photos: string[];
  dc_voltage?: string | null;
  ac_voltage?: string | null;
  string_current?: string | null;
}

export interface AvailableMonthOption {
  value: string; // e.g. "2026-10"
  label: string; // e.g. "October 2026"
  isLatestThree?: boolean;
}

export interface ComparisonSeriesItem {
  id: string;
  name: string;
  capacity_kwp: number;
  location?: string | null;
  total_generation_kwh: number;
  expected_generation_kwh: number;
  specific_yield: number;
  performance_ratio: number | null;
  availability_pct: number;
  estimated_value_inr: number | null;
  daily_generation: Record<string, number>;
}

export interface ReportInverterItem {
  id: string;
  site_id: string;
  site_name: string;
  name: string;
  oem?: string | null;
  model?: string | null;
  capacity_kw: number;
  total_generation_kwh: number;
  specific_yield: number;
  availability_pct: number;
  share_of_site_pct: number;
  daily_generation: Record<string, number>;
}

export interface ReportInverterSiteGroup {
  site_id: string;
  site_name: string;
  site_capacity_kwp: number;
  cumulative_generation_kwh: number;
  cumulative_specific_yield: number;
  inverters: ReportInverterItem[];
}

export interface ReportMonthlySummary {
  yearMonth: string;
  label: string;
  generation_kwh: number;
  expected_kwh: number;
  specific_yield: number;
  performance_ratio: number | null;
  availability_pct: number;
  estimated_value_inr: number | null;
  per_series_kwh?: Record<string, number>;
}

export interface ClientFilterOption {
  id: string;
  label: string;
}

const COMPARE_COLORS = [
  "#10b981", // emerald
  "#3b82f6", // blue
  "#f59e0b", // amber
  "#8b5cf6", // violet
  "#ef4444", // rose/red
  "#06b6d4", // cyan
  "#f97316", // orange
  "#6366f1", // indigo
  "#14b8a6", // teal
  "#ec4899", // pink
];

interface ClientReportViewProps {
  clientName: string;
  organizationName: string;
  sites: ReportSiteData[];
  selectedSiteId: string;
  selectedMonth: string; // "YYYY-MM"
  monthLabel: string; // "October 2026"
  availableMonths: AvailableMonthOption[];
  generationDays: ReportGenerationDay[];
  totalGenerationKwh: number;
  expectedGenerationKwh: number;
  specificYield: number;
  performanceRatio: number | null;
  inverterAvailability: number;
  cleanings: ReportCleaningLog[];
  technicalVisits?: ReportTechnicalVisit[];
  incidents: ReportIncident[];
  healthScore: number;
  avgTariff: number | null;
  canCompare?: boolean;
  canCompareInverters?: boolean;
  isCompareMode?: boolean;
  comparisonSeries?: ComparisonSeriesItem[];
  inverterGroups?: ReportInverterSiteGroup[];
  isAllMonths?: boolean;
  monthlyBreakdown?: ReportMonthlySummary[];
  clientFilterOptions?: ClientFilterOption[];
  selectedClientFilter?: string;
  collapsible?: boolean;
}

export function ClientReportView({
  clientName,
  organizationName,
  sites,
  selectedSiteId,
  selectedMonth,
  monthLabel,
  availableMonths,
  generationDays,
  totalGenerationKwh,
  expectedGenerationKwh,
  specificYield,
  performanceRatio,
  inverterAvailability,
  cleanings,
  technicalVisits = [],
  incidents,
  healthScore,
  avgTariff,
  canCompare = false,
  canCompareInverters = false,
  isCompareMode = false,
  comparisonSeries = [],
  inverterGroups = [],
  isAllMonths = false,
  monthlyBreakdown = [],
  clientFilterOptions,
  selectedClientFilter = "all",
  collapsible = false,
}: ClientReportViewProps) {
  const [siteFilter, setSiteFilter] = useState(selectedSiteId || "all");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [reportMode, setReportMode] = useState<"full" | "cleaning_only">("full");
  const [compareChartType, setCompareChartType] = useState<"line" | "bar">(
    comparisonSeries.length > 3 ? "line" : "bar"
  );

  type ReportSectionKey =
    | "comparison"
    | "chart"
    | "monthly"
    | "daily"
    | "inverters"
    | "cleanings"
    | "technical_visits"
    | "incidents";

  const ALL_SECTIONS: ReportSectionKey[] = [
    "comparison",
    "chart",
    "monthly",
    "daily",
    "inverters",
    "cleanings",
    "technical_visits",
    "incidents",
  ];

  const [openSections, setOpenSections] = useState<Record<ReportSectionKey, boolean>>(() => ({
    comparison: true,
    chart: true,
    monthly: !collapsible,
    daily: !collapsible,
    inverters: !collapsible,
    cleanings: !collapsible,
    technical_visits: !collapsible,
    incidents: !collapsible,
  }));

  function toggleSection(key: ReportSectionKey) {
    if (!collapsible) return;
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  const allExpanded = ALL_SECTIONS.every((k) => openSections[k]);
  function toggleAllSections() {
    const nextVal = !allExpanded;
    setOpenSections({
      comparison: nextVal,
      chart: nextVal,
      monthly: nextVal,
      daily: nextVal,
      inverters: nextVal,
      cleanings: nextVal,
      technical_visits: nextVal,
      incidents: nextVal,
    });
  }

  const isWholeScope =
    siteFilter === "all" || siteFilter === "compare" || siteFilter === "compare_inverters";

  const scopedSites = sites.filter((s) => isWholeScope || s.id === siteFilter);

  const totalCapacityKwp = scopedSites.reduce((sum, s) => sum + Number(s.capacity_kwp || 0), 0);

  const selectedSite = !isWholeScope ? sites.find((s) => s.id === siteFilter) : null;

  const hasInverterTelemetry =
    totalGenerationKwh > 0 ||
    inverterGroups.some((g) => g.inverters.length > 0) ||
    generationDays.some((d) => d.generation_kwh > 0);

  const isAutoCleaningOnly =
    (scopedSites.length > 0 && scopedSites.every((s) => s.service_tier === "cleaning_only")) ||
    !hasInverterTelemetry;

  const isCleaningOnlyReport = isAutoCleaningOnly || reportMode === "cleaning_only";

  // Financial Savings
  const financialSavings = avgTariff ? totalGenerationKwh * avgTariff : null;

  // Environmental impact calculations (CEA Grid Factor: ~0.82 kg CO2 / kWh)
  const co2AvoidedKg = totalGenerationKwh * 0.82;
  const co2AvoidedTonnes = (co2AvoidedKg / 1000).toFixed(2);
  const treesEquivalent = Math.round(co2AvoidedKg / 20);

  // Month navigation helper
  const currentMonthIdx = availableMonths.findIndex(
    (m) => m.value === selectedMonth || m.label === selectedMonth
  );

  const canGoPrevious = !isAllMonths && currentMonthIdx >= 0 && currentMonthIdx < availableMonths.length - 1;
  const canGoNext = !isAllMonths && currentMonthIdx > 0;

  function handleNavigateMonth(newMonthValue: string) {
    const url = new URL(window.location.href);
    url.searchParams.set("month", newMonthValue);
    if (siteFilter && siteFilter !== "all") {
      url.searchParams.set("site_id", siteFilter);
    } else {
      url.searchParams.delete("site_id");
    }
    window.location.href = url.toString();
  }

  function handleNavigateSite(newSiteId: string) {
    setSiteFilter(newSiteId);
    const url = new URL(window.location.href);
    if (newSiteId === "all") {
      url.searchParams.delete("site_id");
    } else {
      url.searchParams.set("site_id", newSiteId);
    }
    url.searchParams.set("month", selectedMonth);
    window.location.href = url.toString();
  }

  function handleNavigateClient(newClientId: string) {
    const url = new URL(window.location.href);
    if (newClientId === "all") {
      url.searchParams.delete("client_id");
    } else {
      url.searchParams.set("client_id", newClientId);
    }
    url.searchParams.delete("site_id");
    url.searchParams.set("month", selectedMonth);
    window.location.href = url.toString();
  }

  function handlePrint() {
    window.print();
  }

  // Format chart data: monthly points when All Months is selected, daily points for a single month
  const chartData = isAllMonths && monthlyBreakdown.length > 0
    ? monthlyBreakdown.map((m) => {
        const row: Record<string, any> = {
          day: m.label,
          fullDate: m.yearMonth,
          generation: m.generation_kwh,
          expected: m.expected_kwh,
          yield: m.specific_yield,
        };
        if (isCompareMode && comparisonSeries.length > 0) {
          comparisonSeries.forEach((s, idx) => {
            row[`series_${idx}`] = m.per_series_kwh?.[s.id] ?? 0;
          });
        }
        return row;
      })
    : generationDays.map((d) => {
        const dayNum = parseInt(d.date.slice(-2), 10);
        const row: Record<string, any> = {
          day: `${dayNum}`,
          fullDate: d.date,
          generation: d.generation_kwh,
          expected: d.expected_kwh,
          yield: d.specific_yield,
          status: d.status,
        };
        if (isCompareMode && comparisonSeries.length > 0) {
          comparisonSeries.forEach((s, idx) => {
            row[`series_${idx}`] = d.status === "upcoming" ? null : (s.daily_generation[d.date] ?? 0);
          });
        }
        return row;
      });

  // Deduplicate group cleanings in report log when multiple sites in the same group share a cleaning event
  const consolidatedCleanings = (() => {
    type Entry = { key: string; item: ReportCleaningLog; label: string; count: number };
    const result: Entry[] = [];
    const seen = new Map<string, Entry>();
    for (const c of cleanings) {
      const m = typeof c.remarks === "string" ? c.remarks.match(/\[Group:\s*([^\]]+)\]/i) : null;
      const gName = m ? m[1].trim() : null;
      if (gName && sites.length > 1) {
        const eventKey = `${gName.toLowerCase()}::${String(c.performed_at || "").slice(0, 16)}`;
        const existing = seen.get(eventKey);
        if (existing) {
          existing.count += 1;
          continue;
        }
        const entry: Entry = { key: `grp-${c.id}`, item: c, label: gName, count: 1 };
        seen.set(eventKey, entry);
        result.push(entry);
      } else {
        result.push({ key: c.id, item: c, label: c.site_name, count: 1 });
      }
    }
    return result;
  })();

  return (
    <div className="space-y-6">
      {/* Interactive Controls & Navigation (Hidden during Print) */}
      <div className="print:hidden flex flex-wrap items-center justify-between gap-4 p-4 bg-card border rounded-xl shadow-sm">
        <div className="flex flex-wrap items-center gap-3">
          {clientFilterOptions && clientFilterOptions.length > 0 && (
            <>
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                Client:
              </div>
              <select
                value={selectedClientFilter}
                onChange={(e) => handleNavigateClient(e.target.value)}
                className="text-xs font-medium border rounded-md px-2.5 py-1.5 bg-background text-foreground max-w-[200px]"
              >
                <option value="all">All Clients ({clientFilterOptions.length})</option>
                {clientFilterOptions.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </>
          )}

          {/* Site Scope Filter */}
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Filter className="h-4 w-4" /> Scope:
          </div>
          <select
            value={siteFilter}
            onChange={(e) => handleNavigateSite(e.target.value)}
            className="text-xs font-medium border rounded-md px-2.5 py-1.5 bg-background text-foreground"
          >
            <option value="all">Entire Portfolio ({sites.length} Sites)</option>
            {sites.length > 1 && (
              <option value="compare">
                Compare All Sites ({sites.length})
              </option>
            )}
            {canCompareInverters && (
              <option value="compare_inverters">
                Compare All Inverters / Meters ({inverterGroups.reduce((s, g) => s + g.inverters.length, 0)})
              </option>
            )}
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.capacity_kwp} kWp)
              </option>
            ))}
          </select>

          {/* Month Selector Dropdown */}
          <div className="flex items-center gap-1">
            <select
              value={selectedMonth}
              onChange={(e) => handleNavigateMonth(e.target.value)}
              className="text-xs font-semibold border rounded-md px-2.5 py-1.5 bg-background text-foreground"
            >
              <option value="all">All Available Months (Consolidated)</option>
              {availableMonths.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label} {m.isLatestThree ? "• Ready" : "• On Demand"}
                </option>
              ))}
            </select>

            {/* 1-Click Previous / Next Month Navigation */}
            <div className="flex items-center gap-0.5 border rounded-md p-0.5 bg-muted/40">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => canGoPrevious && handleNavigateMonth(availableMonths[currentMonthIdx + 1].value)}
                disabled={!canGoPrevious}
                title="Previous Month"
                className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => canGoNext && handleNavigateMonth(availableMonths[currentMonthIdx - 1].value)}
                disabled={!canGoNext}
                title="Next Month"
                className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>

        {/* Action Buttons: Report Mode Toggle, Expand/Collapse, Print/PDF & Archive Drawer */}
        <div className="flex items-center gap-2 flex-wrap">
          {!isAutoCleaningOnly && (
            <div className="inline-flex items-center rounded-md border bg-muted/40 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setReportMode("full")}
                className={cn(
                  "px-2.5 py-1 rounded font-medium transition-colors",
                  reportMode === "full"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                Full Report
              </button>
              <button
                type="button"
                onClick={() => setReportMode("cleaning_only")}
                className={cn(
                  "px-2.5 py-1 rounded font-medium transition-colors flex items-center gap-1",
                  reportMode === "cleaning_only"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <SprayCan className="h-3 w-3 text-emerald-600" />
                <span>Cleaning-Only</span>
              </button>
            </div>
          )}

          {collapsible && !isCleaningOnlyReport && (
            <Button
              variant="outline"
              size="sm"
              onClick={toggleAllSections}
              className="gap-1.5 text-xs h-8"
            >
              <ChevronsUpDown className="h-3.5 w-3.5" />
              <span>{allExpanded ? "Collapse All" : "Expand All"}</span>
            </Button>
          )}

          <Button
            variant="outline"
            size="sm"
            onClick={() => setHistoryOpen(true)}
            className="gap-1.5 text-xs h-8"
          >
            <Archive className="h-3.5 w-3.5" />
            <span>Report Archive</span>
          </Button>

          <Button onClick={handlePrint} size="sm" className="gap-2 text-xs h-8">
            <Printer className="h-4 w-4" />
            <span>Print / Save PDF</span>
          </Button>
        </div>
      </div>

      {/* Printable Report Document Wrapper */}
      <div className="printable-report bg-card border rounded-2xl shadow-sm p-6 sm:p-10 space-y-8 print:p-0 print:border-0 print:shadow-none print:bg-white print:text-black">
        {/* Document Header — Clean Executive Letterhead */}
        <div className="page-break-avoid border-b pb-5 space-y-4">
          {/* Top Letterhead Row: Prominent Logo Left + Report Metadata Right */}
          <div className="flex items-center justify-between gap-6 border-b border-border/60 pb-4">
            <div className="shrink-0 flex items-center">
              <img
                src="/logo-full.png"
                alt="Solar Assist"
                className="dark:hidden h-14 sm:h-16 print:h-[72px] w-auto object-contain print:block"
              />
              <img
                src="/logo-full-dark-trans.png"
                alt="Solar Assist"
                className="hidden dark:block h-14 sm:h-16 print:h-[72px] w-auto object-contain print:hidden"
              />
            </div>

            <div className="flex flex-col items-end text-right gap-1.5 min-w-0">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 px-3 py-1 rounded-full border border-emerald-500/25 print:border-emerald-600 print:text-emerald-800">
                {isCleaningOnlyReport
                  ? isAllMonths
                    ? "Consolidated Preventive Cleaning Report"
                    : "Official Preventive Cleaning Report"
                  : isAllMonths
                  ? isCompareMode
                    ? "Consolidated Multi-Month Comparison Report"
                    : "Consolidated Full-Period O&M Report"
                  : isCompareMode
                  ? "Side-by-Side Comparison Report"
                  : "Official O&M Performance Report"}
              </span>
              <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-0.5 text-xs text-muted-foreground print:text-gray-700">
                <span>
                  Reporting Period: <strong className="text-foreground print:text-black">{monthLabel}</strong>
                </span>
                <span className="text-border">•</span>
                <span className="font-mono">
                  Capacity: <strong className="text-foreground print:text-black">{totalCapacityKwp.toFixed(2)} kWp</strong>
                </span>
              </div>
            </div>
          </div>

          {/* Site / Portfolio Title & Location */}
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-foreground print:text-black">
                {selectedSite
                  ? selectedSite.name
                  : isCompareMode
                  ? `${organizationName || clientName} — Comparison`
                  : organizationName || clientName}
              </h1>
              {selectedSite?.location && (
                <p className="text-xs text-muted-foreground print:text-gray-600 leading-relaxed max-w-2xl">
                  {selectedSite.location}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              {!isCleaningOnlyReport && (
                <Badge variant="outline" className="text-[10px] font-mono">
                  {isAllMonths
                    ? `${monthlyBreakdown.length} ${monthlyBreakdown.length === 1 ? "Month" : "Months"} • ${generationDays.length} Days`
                    : `${generationDays.length} Days Complete`}
                </Badge>
              )}
              {!isCleaningOnlyReport && isCompareMode && comparisonSeries.length > 0 && (
                <Badge variant="secondary" className="text-[10px] font-mono">
                  {comparisonSeries.length} Sites / Meters Compared
                </Badge>
              )}
            </div>
          </div>
        </div>

        {/* Executive Summary Metrics Grid (4 Key Metric Cards) */}
        {isCleaningOnlyReport ? (() => {
          const completedCount = consolidatedCleanings.filter(
            (entry) => entry.item.attempt_status !== "attempted_not_completed"
          ).length;
          const totalPhotos = consolidatedCleanings.reduce((acc, { item: c }) => {
            return (
              acc +
              parsePhotoUrls(c.before_photo_url).length +
              parsePhotoUrls(c.after_photo_url).length +
              parsePhotoUrls(c.damage_photo_url).length
            );
          }, 0);
          return (
            <div className="page-break-avoid grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="p-4 border rounded-xl bg-card/60 print:bg-gray-50 print:border-gray-300 space-y-1 min-w-0 overflow-hidden">
                <div className="text-[11px] uppercase tracking-wider font-semibold text-muted-foreground flex items-center justify-between">
                  <span>Cleanings Completed</span>
                  <SprayCan className="h-4 w-4 text-emerald-500 shrink-0" />
                </div>
                <div className="text-2xl sm:text-3xl font-bold font-mono text-foreground print:text-black truncate">
                  {completedCount}
                </div>
                <p className="text-[10px] text-muted-foreground print:text-gray-600 truncate">
                  {consolidatedCleanings.length} total visit{consolidatedCleanings.length === 1 ? "" : "s"} in {monthLabel}
                </p>
              </div>

              <div className="p-4 border rounded-xl bg-card/60 print:bg-gray-50 print:border-gray-300 space-y-1 min-w-0 overflow-hidden">
                <div className="text-[11px] uppercase tracking-wider font-semibold text-muted-foreground flex items-center justify-between">
                  <span>Installed Capacity</span>
                  <Layers className="h-4 w-4 text-amber-500 shrink-0" />
                </div>
                <div className="text-2xl sm:text-3xl font-bold font-mono text-foreground print:text-black truncate">
                  {totalCapacityKwp.toFixed(1)} <span className="text-xs font-normal text-muted-foreground">kWp</span>
                </div>
                <p className="text-[10px] text-muted-foreground print:text-gray-600 truncate">
                  Total DC capacity under care
                </p>
              </div>

              <div className="p-4 border rounded-xl bg-card/60 print:bg-gray-50 print:border-gray-300 space-y-1 min-w-0 overflow-hidden">
                <div className="text-[11px] uppercase tracking-wider font-semibold text-muted-foreground flex items-center justify-between">
                  <span>Sites Covered</span>
                  <ShieldCheck className="h-4 w-4 text-blue-500 shrink-0" />
                </div>
                <div className="text-2xl sm:text-3xl font-bold font-mono text-foreground print:text-black truncate">
                  {scopedSites.length}
                </div>
                <p className="text-[10px] text-muted-foreground print:text-gray-600 truncate">
                  Preventive module care scope
                </p>
              </div>

              <div className="p-4 border rounded-xl bg-card/60 print:bg-gray-50 print:border-gray-300 space-y-1 min-w-0 overflow-hidden">
                <div className="text-[11px] uppercase tracking-wider font-semibold text-muted-foreground flex items-center justify-between">
                  <span>Photo Proofs</span>
                  <Camera className="h-4 w-4 text-emerald-500 shrink-0" />
                </div>
                <div className="text-2xl sm:text-3xl font-bold font-mono text-foreground print:text-black truncate">
                  {totalPhotos}
                </div>
                <p className="text-[10px] text-muted-foreground print:text-gray-600 truncate">
                  Verified before &amp; after photos
                </p>
              </div>
            </div>
          );
        })() : (
        <div className="page-break-avoid grid grid-cols-2 md:grid-cols-4 gap-4">
          {/* 1. Total Generation */}
          <div className="p-4 border rounded-xl bg-card/60 print:bg-gray-50 print:border-gray-300 space-y-1 min-w-0 overflow-hidden">
            <div className="text-[11px] uppercase tracking-wider font-semibold text-muted-foreground flex items-center justify-between">
              <span>Clean Energy Generated</span>
              <Zap className="h-4 w-4 text-emerald-500 shrink-0" />
            </div>
            <div className="text-2xl sm:text-3xl font-bold font-mono text-foreground print:text-black truncate">
              {kWh(totalGenerationKwh)}
            </div>
            <p className="text-[10px] text-muted-foreground print:text-gray-600 truncate">
              Total clean units produced in {monthLabel}
            </p>
          </div>

          {/* 2. Specific Yield */}
          <div className="p-4 border rounded-xl bg-card/60 print:bg-gray-50 print:border-gray-300 space-y-1 min-w-0 overflow-hidden">
            <div className="text-[11px] uppercase tracking-wider font-semibold text-muted-foreground flex items-center justify-between">
              <span>Specific Yield</span>
              <Sun className="h-4 w-4 text-amber-500 shrink-0" />
            </div>
            <div className="text-2xl sm:text-3xl font-bold font-mono text-foreground print:text-black truncate">
              {specificYield.toFixed(2)} <span className="text-xs font-normal text-muted-foreground">kWh/kWp</span>
            </div>
            <p className="text-[10px] text-muted-foreground print:text-gray-600 truncate">
              Yield per kilowatt peak installed
            </p>
          </div>

          {/* 3. Performance Ratio & Inverter Availability */}
          <div className="p-4 border rounded-xl bg-card/60 print:bg-gray-50 print:border-gray-300 space-y-1 min-w-0 overflow-hidden">
            <div className="text-[11px] uppercase tracking-wider font-semibold text-muted-foreground flex items-center justify-between">
              <span>Performance Ratio</span>
              <Activity className="h-4 w-4 text-blue-500 shrink-0" />
            </div>
            <div className="text-2xl sm:text-3xl font-bold font-mono text-foreground print:text-black truncate">
              {performanceRatio !== null ? `${performanceRatio}%` : "—"}
            </div>
            <p className="text-[10px] text-muted-foreground print:text-gray-600 truncate">
              Availability: <strong>{inverterAvailability}%</strong> reporting uptime
            </p>
          </div>

          {/* 4. Estimated Commercial Value (or Installed Capacity when grid tariff is not configured) */}
          {financialSavings ? (
            <div className="p-4 border rounded-xl bg-card/60 print:bg-gray-50 print:border-gray-300 space-y-1 min-w-0 overflow-hidden">
              <div className="text-[11px] uppercase tracking-wider font-semibold text-muted-foreground flex items-center justify-between">
                <span>Estimated Value</span>
                <Coins className="h-4 w-4 text-emerald-500 shrink-0" />
              </div>
              <div
                className="font-bold truncate tracking-tight text-foreground print:text-black text-2xl sm:text-3xl font-mono"
                title={`₹${Math.round(financialSavings).toLocaleString("en-IN")}`}
              >
                {`₹${Math.round(financialSavings).toLocaleString("en-IN")}`}
              </div>
              <p className="text-[10px] text-muted-foreground print:text-gray-600 truncate">
                {avgTariff ? `Calculated at ₹${avgTariff.toFixed(2)}/kWh grid tariff` : "Estimated energy savings"}
              </p>
            </div>
          ) : (
            <div className="p-4 border rounded-xl bg-card/60 print:bg-gray-50 print:border-gray-300 space-y-1 min-w-0 overflow-hidden">
              <div className="text-[11px] uppercase tracking-wider font-semibold text-muted-foreground flex items-center justify-between">
                <span>Installed Capacity</span>
                <Layers className="h-4 w-4 text-emerald-500 shrink-0" />
              </div>
              <div className="text-2xl sm:text-3xl font-bold font-mono text-foreground print:text-black truncate">
                {totalCapacityKwp.toFixed(2)} <span className="text-xs font-normal text-muted-foreground">kWp</span>
              </div>
              <p className="text-[10px] text-muted-foreground print:text-gray-600 truncate">
                Total DC capacity covered in report
              </p>
            </div>
          )}
        </div>
        )}

        {/* Environmental Offset Banner */}
        {!isCleaningOnlyReport && (
        <div className="page-break-avoid p-4 rounded-xl border bg-emerald-500/10 border-emerald-500/20 print:bg-emerald-50 print:border-emerald-300 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-full bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <Leaf className="h-5 w-5" />
            </div>
            <div>
              <div className="text-sm font-bold text-foreground print:text-black">Environmental Impact Statement</div>
              <p className="text-xs text-muted-foreground print:text-gray-700 mt-0.5">
                Clean solar generation prevented approximately <span className="font-semibold text-foreground print:text-black">{co2AvoidedTonnes} tonnes</span> of greenhouse CO₂ emissions.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 bg-background/80 px-3.5 py-1.5 rounded-lg border text-xs font-medium print:bg-white print:border-emerald-300">
            <TreePine className="h-4 w-4 text-emerald-600" />
            <span>Equivalent to planting ~{treesEquivalent} mature trees</span>
          </div>
        </div>
        )}

        {/* Comparison Summary Table (Only in Compare Mode) */}
        {!isCleaningOnlyReport && isCompareMode && comparisonSeries.length > 0 && (
          <div className="space-y-3">
            <div
              onClick={() => toggleSection("comparison")}
              className={cn(
                "flex items-center justify-between border-b pb-2 gap-2",
                collapsible && "cursor-pointer select-none hover:bg-muted/30 -mx-2 px-2 py-1.5 rounded-lg transition-colors"
              )}
            >
              <div className="min-w-0">
                <h2 className="text-base font-bold text-foreground print:text-black flex items-center gap-2">
                  <GitCompareArrows className="h-4 w-4 text-primary shrink-0" />
                  <span>Site / Meter Performance Comparison ({monthLabel})</span>
                </h2>
                <p className="text-xs text-muted-foreground print:text-gray-600">
                  Individual, non-cumulative performance metrics across all {comparisonSeries.length} sites/meters
                </p>
              </div>
              {collapsible && (
                <ChevronDown
                  className={cn(
                    "h-4 w-4 text-muted-foreground shrink-0 transition-transform print:hidden",
                    !openSections.comparison && "-rotate-90"
                  )}
                />
              )}
            </div>

            <div className={cn("border rounded-xl overflow-x-auto print:border-gray-300", !openSections.comparison && "hidden print:block")}>
              <table className="w-full text-xs text-left">
                <thead className="bg-muted/50 print:bg-gray-100 border-b font-medium text-muted-foreground print:text-black">
                  <tr>
                    <th className="p-2.5">Site / Meter</th>
                    <th className="p-2.5 text-right">Capacity (kWp)</th>
                    <th className="p-2.5 text-right">Generation (kWh)</th>
                    <th className="p-2.5 text-right">Share (%)</th>
                    <th className="p-2.5 text-right">Specific Yield</th>
                    <th className="p-2.5 text-right">PR (%)</th>
                    <th className="p-2.5 text-right">Availability</th>
                    {avgTariff !== null && <th className="p-2.5 text-right">Est. Value</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border print:divide-gray-200">
                  {comparisonSeries.map((s, idx) => {
                    const color = COMPARE_COLORS[idx % COMPARE_COLORS.length];
                    const sharePct =
                      totalGenerationKwh > 0
                        ? ((s.total_generation_kwh / totalGenerationKwh) * 100).toFixed(1)
                        : "0.0";
                    return (
                      <tr key={s.id} className="hover:bg-muted/20 print:hover:bg-transparent">
                        <td className="p-2.5 font-semibold text-foreground print:text-black">
                          <div className="flex items-center gap-2">
                            <span
                              className="inline-block h-2.5 w-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: color }}
                            />
                            <span>{s.name}</span>
                          </div>
                        </td>
                        <td className="p-2.5 text-right font-mono">{s.capacity_kwp.toFixed(2)}</td>
                        <td className="p-2.5 text-right font-mono font-semibold text-foreground print:text-black">
                          {s.total_generation_kwh.toLocaleString("en-IN", { maximumFractionDigits: 1 })}
                        </td>
                        <td className="p-2.5 text-right font-mono text-muted-foreground">{sharePct}%</td>
                        <td className="p-2.5 text-right font-mono text-emerald-600 dark:text-emerald-400 print:text-emerald-800">
                          {s.specific_yield.toFixed(2)} <span className="text-[10px]">kWh/kWp</span>
                        </td>
                        <td className="p-2.5 text-right font-mono">
                          {s.performance_ratio !== null ? `${s.performance_ratio}%` : "—"}
                        </td>
                        <td className="p-2.5 text-right font-mono">{s.availability_pct}%</td>
                        {avgTariff !== null && (
                          <td className="p-2.5 text-right font-mono">
                            {s.estimated_value_inr !== null
                              ? `₹${s.estimated_value_inr.toLocaleString("en-IN")}`
                              : "—"}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Daily / Monthly Production Summary Chart */}
        {!isCleaningOnlyReport && (
        <>
        <div className="page-break-avoid space-y-3 pt-2">
          <div
            onClick={() => toggleSection("chart")}
            className={cn(
              "flex flex-wrap items-center justify-between gap-2 border-b pb-2",
              collapsible && "cursor-pointer select-none hover:bg-muted/30 -mx-2 px-2 py-1.5 rounded-lg transition-colors"
            )}
          >
            <div>
              <h2 className="text-base font-bold text-foreground print:text-black flex items-center gap-2">
                <Sun className="h-4 w-4 text-amber-500" />
                {isAllMonths
                  ? isCompareMode
                    ? `Monthly Generation Comparison (${monthLabel})`
                    : `Monthly Solar Production Profile (${monthLabel})`
                  : isCompareMode
                  ? `Daily Generation Comparison (${monthLabel})`
                  : `Daily Solar Production Profile (${monthLabel})`}
              </h2>
              <p className="text-xs text-muted-foreground print:text-gray-600">
                {isAllMonths
                  ? isCompareMode
                    ? `Side-by-side monthly energy yield across ${comparisonSeries.length} sites/meters (non-cumulative)`
                    : `Monthly actual energy yield across all ${monthlyBreakdown.length} available months`
                  : isCompareMode
                  ? `Side-by-side daily energy yield across ${comparisonSeries.length} sites/meters (non-cumulative)`
                  : `Daily actual energy yield across all calendar days of ${monthLabel}`}
              </p>
            </div>
            <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
              {isCompareMode && comparisonSeries.length > 0 && (
                <div className="print:hidden inline-flex items-center rounded-md border bg-muted/40 p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setCompareChartType("line")}
                    className={cn(
                      "px-2 py-0.5 rounded font-medium transition-colors",
                      compareChartType === "line" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"
                    )}
                  >
                    Line
                  </button>
                  <button
                    type="button"
                    onClick={() => setCompareChartType("bar")}
                    className={cn(
                      "px-2 py-0.5 rounded font-medium transition-colors",
                      compareChartType === "bar" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"
                    )}
                  >
                    Grouped Bar
                  </button>
                </div>
              )}
              <Badge variant="outline" className="text-xs font-mono">
                {isAllMonths ? `${monthlyBreakdown.length} Months` : `Day 1 to ${generationDays.length}`}
              </Badge>
              {collapsible && (
                <button
                  type="button"
                  onClick={() => toggleSection("chart")}
                  className="p-1 text-muted-foreground hover:text-foreground print:hidden"
                  aria-label="Toggle Production Chart"
                >
                  <ChevronDown
                    className={cn("h-4 w-4 transition-transform", !openSections.chart && "-rotate-90")}
                  />
                </button>
              )}
            </div>
          </div>

          <div className={cn("h-96 sm:h-[420px] print:h-[440px] w-full pt-1", !openSections.chart && "hidden print:block")}>
            <ResponsiveContainer width="100%" height="100%">
              {isCompareMode && comparisonSeries.length > 0 ? (
                compareChartType === "line" ? (
                  <LineChart data={chartData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.2} vertical={false} />
                    <XAxis
                      dataKey="day"
                      fontSize={10}
                      tickLine={false}
                      axisLine={false}
                      interval={isAllMonths ? 0 : chartData.length > 20 ? 2 : 1}
                    />
                    <YAxis fontSize={10} tickLine={false} axisLine={false} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: "hsl(var(--card))",
                        borderColor: "hsl(var(--border))",
                        fontSize: "11px",
                        borderRadius: "8px",
                      }}
                      formatter={(val: any, name: any) => [`${Number(val).toFixed(1)} kWh`, name]}
                      labelFormatter={(lbl) => (isAllMonths ? `${lbl}` : `Day ${lbl} • ${monthLabel}`)}
                    />
                    <Legend wrapperStyle={{ fontSize: "11px", paddingTop: "4px" }} />
                    {comparisonSeries.map((s, idx) => (
                      <Line
                        key={s.id}
                        type="monotone"
                        dataKey={`series_${idx}`}
                        name={s.name}
                        stroke={COMPARE_COLORS[idx % COMPARE_COLORS.length]}
                        strokeWidth={2}
                        dot={isAllMonths}
                        connectNulls={false}
                      />
                    ))}
                  </LineChart>
                ) : (
                  <BarChart data={chartData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.2} vertical={false} />
                    <XAxis
                      dataKey="day"
                      fontSize={10}
                      tickLine={false}
                      axisLine={false}
                      interval={isAllMonths ? 0 : chartData.length > 20 ? 2 : 1}
                    />
                    <YAxis fontSize={10} tickLine={false} axisLine={false} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: "hsl(var(--card))",
                        borderColor: "hsl(var(--border))",
                        fontSize: "11px",
                        borderRadius: "8px",
                      }}
                      formatter={(val: any, name: any) => [`${Number(val).toFixed(1)} kWh`, name]}
                      labelFormatter={(lbl) => (isAllMonths ? `${lbl}` : `Day ${lbl} • ${monthLabel}`)}
                    />
                    <Legend wrapperStyle={{ fontSize: "11px", paddingTop: "4px" }} />
                    {comparisonSeries.map((s, idx) => (
                      <Bar
                        key={s.id}
                        dataKey={`series_${idx}`}
                        name={s.name}
                        fill={COMPARE_COLORS[idx % COMPARE_COLORS.length]}
                        radius={[2, 2, 0, 0]}
                      />
                    ))}
                  </BarChart>
                )
              ) : (
                <BarChart data={chartData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" opacity={0.2} vertical={false} />
                  <XAxis 
                    dataKey="day" 
                    fontSize={10} 
                    tickLine={false} 
                    axisLine={false}
                    interval={isAllMonths ? 0 : chartData.length > 20 ? 2 : 1}
                  />
                  <YAxis fontSize={10} tickLine={false} axisLine={false} />
                  <Tooltip 
                    contentStyle={{ 
                      backgroundColor: "hsl(var(--card))", 
                      borderColor: "hsl(var(--border))", 
                      fontSize: "11px",
                      borderRadius: "8px"
                    }} 
                    formatter={(val: any) => [`${Number(val).toFixed(1)} kWh`, "Generation"]}
                    labelFormatter={(lbl) => (isAllMonths ? `${lbl}` : `Day ${lbl} • ${monthLabel}`)}
                  />
                  <Legend 
                    wrapperStyle={{ fontSize: "11px", paddingTop: "4px" }}
                    formatter={(value) => value === "generation" ? "Actual Generation (kWh)" : "Target Baseline (kWh)"}
                  />
                  <Bar dataKey="generation" name="generation" fill="#10b981" radius={[3, 3, 0, 0]} />
                </BarChart>
              )}
            </ResponsiveContainer>
          </div>
        </div>

        {/* Month-by-Month Consolidated Breakdown (Only when All Months is selected) */}
        {isAllMonths && monthlyBreakdown.length > 0 && (
          <div className="space-y-3 pt-2">
            <div
              onClick={() => toggleSection("monthly")}
              className={cn(
                "flex items-center justify-between border-b pb-2 gap-2",
                collapsible && "cursor-pointer select-none hover:bg-muted/30 -mx-2 px-2 py-1.5 rounded-lg transition-colors"
              )}
            >
              <div>
                <h2 className="text-base font-bold text-foreground print:text-black flex items-center gap-2">
                  <Calendar className="h-4 w-4 text-primary" />
                  Month-by-Month Consolidated Summary ({monthlyBreakdown.length} Months)
                </h2>
                <p className="text-xs text-muted-foreground print:text-gray-600">
                  Monthly generation totals across the entire available reporting period
                </p>
              </div>
              {collapsible && (
                <ChevronDown
                  className={cn(
                    "h-4 w-4 text-muted-foreground shrink-0 transition-transform print:hidden",
                    !openSections.monthly && "-rotate-90"
                  )}
                />
              )}
            </div>

            <div className={cn("border rounded-xl overflow-x-auto print:border-gray-300", !openSections.monthly && "hidden print:block")}>
              {isCompareMode && comparisonSeries.length > 0 ? (
                <table className="w-full text-xs text-left">
                  <thead className="bg-muted/50 print:bg-gray-100 border-b font-medium text-muted-foreground print:text-black">
                    <tr>
                      <th className="p-2.5 whitespace-nowrap">Month</th>
                      {comparisonSeries.map((s, idx) => (
                        <th key={s.id} className="p-2.5 text-right whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5 justify-end">
                            <span
                              className="inline-block h-2 w-2 rounded-full shrink-0"
                              style={{ backgroundColor: COMPARE_COLORS[idx % COMPARE_COLORS.length] }}
                            />
                            {s.name} (kWh)
                          </span>
                        </th>
                      ))}
                      <th className="p-2.5 text-right whitespace-nowrap">Combined (kWh)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border print:divide-gray-200">
                    {monthlyBreakdown.map((m) => (
                      <tr key={m.yearMonth} className="hover:bg-muted/20 print:hover:bg-transparent">
                        <td className="p-2.5 font-medium text-foreground print:text-black whitespace-nowrap">
                          {m.label}
                        </td>
                        {comparisonSeries.map((s) => (
                          <td key={s.id} className="p-2.5 text-right font-mono font-semibold text-foreground print:text-black">
                            {(m.per_series_kwh?.[s.id] ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 1 })}
                          </td>
                        ))}
                        <td className="p-2.5 text-right font-mono text-muted-foreground">
                          {m.generation_kwh.toLocaleString("en-IN", { maximumFractionDigits: 1 })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-muted/40 print:bg-gray-100 border-t font-bold text-foreground print:text-black">
                    <tr>
                      <td className="p-2.5">Period Total (kWh)</td>
                      {comparisonSeries.map((s) => (
                        <td key={s.id} className="p-2.5 text-right font-mono">
                          {s.total_generation_kwh.toLocaleString("en-IN", { maximumFractionDigits: 1 })}
                        </td>
                      ))}
                      <td className="p-2.5 text-right font-mono">
                        {totalGenerationKwh.toLocaleString("en-IN", { maximumFractionDigits: 1 })}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              ) : (
                <table className="w-full text-xs text-left">
                  <thead className="bg-muted/50 print:bg-gray-100 border-b font-medium text-muted-foreground print:text-black">
                    <tr>
                      <th className="p-2.5">Month</th>
                      <th className="p-2.5 text-right">Generation (kWh)</th>
                      <th className="p-2.5 text-right">Specific Yield</th>
                      <th className="p-2.5 text-right">PR (%)</th>
                      <th className="p-2.5 text-right">Availability</th>
                      {avgTariff !== null && <th className="p-2.5 text-right">Est. Value</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border print:divide-gray-200">
                    {monthlyBreakdown.map((m) => (
                      <tr key={m.yearMonth} className="hover:bg-muted/20 print:hover:bg-transparent">
                        <td className="p-2.5 font-medium text-foreground print:text-black">{m.label}</td>
                        <td className="p-2.5 text-right font-mono font-semibold text-foreground print:text-black">
                          {m.generation_kwh.toLocaleString("en-IN", { maximumFractionDigits: 1 })}
                        </td>
                        <td className="p-2.5 text-right font-mono text-emerald-600 dark:text-emerald-400 print:text-emerald-800">
                          {m.specific_yield.toFixed(2)} <span className="text-[10px]">kWh/kWp</span>
                        </td>
                        <td className="p-2.5 text-right font-mono">
                          {m.performance_ratio !== null ? `${m.performance_ratio}%` : "—"}
                        </td>
                        <td className="p-2.5 text-right font-mono">{m.availability_pct}%</td>
                        {avgTariff !== null && (
                          <td className="p-2.5 text-right font-mono">
                            {m.estimated_value_inr !== null
                              ? `₹${m.estimated_value_inr.toLocaleString("en-IN")}`
                              : "—"}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-muted/40 print:bg-gray-100 border-t font-bold text-foreground print:text-black">
                    <tr>
                      <td className="p-2.5">Period Total ({monthlyBreakdown.length} Months)</td>
                      <td className="p-2.5 text-right font-mono">
                        {totalGenerationKwh.toLocaleString("en-IN", { maximumFractionDigits: 1 })}
                      </td>
                      <td className="p-2.5 text-right font-mono text-emerald-600 dark:text-emerald-400 print:text-emerald-800">
                        {specificYield.toFixed(2)} <span className="text-[10px]">kWh/kWp</span>
                      </td>
                      <td className="p-2.5 text-right font-mono">
                        {performanceRatio !== null ? `${performanceRatio}%` : "—"}
                      </td>
                      <td className="p-2.5 text-right font-mono">{inverterAvailability}%</td>
                      {avgTariff !== null && (
                        <td className="p-2.5 text-right font-mono">
                          {financialSavings ? `₹${Math.round(financialSavings).toLocaleString("en-IN")}` : "—"}
                        </td>
                      )}
                    </tr>
                  </tfoot>
                </table>
              )}
            </div>
          </div>
        )}

        {/* Day-by-Day Generation Table (Full Month 1 to 31, No 15-Day Clipping) */}
        <div className="space-y-3 pt-2">
          <div
            onClick={() => toggleSection("daily")}
            className={cn(
              "flex items-center justify-between border-b pb-2 gap-2",
              collapsible && "cursor-pointer select-none hover:bg-muted/30 -mx-2 px-2 py-1.5 rounded-lg transition-colors"
            )}
          >
            <div>
              <h2 className="text-base font-bold text-foreground print:text-black">
                {isCompareMode
                  ? `Day-by-Day Site Comparison (${generationDays.length} Days)`
                  : `Day-by-Day Telemetry Breakdown (${generationDays.length} Days)`}
              </h2>
              <p className="text-xs text-muted-foreground print:text-gray-600">
                Full chronological calendar record for the complete month of {monthLabel}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-xs text-muted-foreground font-mono">
                Complete Calendar Month
              </span>
              {collapsible && (
                <ChevronDown
                  className={cn(
                    "h-4 w-4 text-muted-foreground transition-transform print:hidden",
                    !openSections.daily && "-rotate-90"
                  )}
                />
              )}
            </div>
          </div>

          <div className={cn("border rounded-xl overflow-x-auto print:border-gray-300", !openSections.daily && "hidden print:block")}>
            {isCompareMode && comparisonSeries.length > 0 ? (
              <table className="w-full text-xs text-left">
                <thead className="bg-muted/50 print:bg-gray-100 border-b font-medium text-muted-foreground print:text-black">
                  <tr>
                    <th className="p-2.5 whitespace-nowrap">Date</th>
                    {comparisonSeries.map((s, idx) => (
                      <th key={s.id} className="p-2.5 text-right whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5 justify-end">
                          <span
                            className="inline-block h-2 w-2 rounded-full shrink-0"
                            style={{ backgroundColor: COMPARE_COLORS[idx % COMPARE_COLORS.length] }}
                          />
                          {s.name} (kWh)
                        </span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border print:divide-gray-200">
                  {generationDays.map((d, i) => {
                    const isUpcoming = d.status === "upcoming";
                    return (
                      <tr key={i} className="hover:bg-muted/20 print:hover:bg-transparent">
                        <td className="p-2.5 font-medium text-foreground print:text-black whitespace-nowrap">
                          {formatDate(d.date)}
                        </td>
                        {comparisonSeries.map((s) => (
                          <td
                            key={s.id}
                            className="p-2.5 text-right font-mono font-semibold text-foreground print:text-black"
                          >
                            {isUpcoming ? "—" : (s.daily_generation[d.date] ?? 0).toFixed(1)}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="bg-muted/40 print:bg-gray-100 border-t font-bold text-foreground print:text-black">
                  <tr>
                    <td className="p-2.5">Monthly Total (kWh)</td>
                    {comparisonSeries.map((s) => (
                      <td key={s.id} className="p-2.5 text-right font-mono">
                        {s.total_generation_kwh.toLocaleString("en-IN", { maximumFractionDigits: 1 })}
                      </td>
                    ))}
                  </tr>
                </tfoot>
              </table>
            ) : (
              <table className="w-full text-xs text-left">
                <thead className="bg-muted/50 print:bg-gray-100 border-b font-medium text-muted-foreground print:text-black">
                  <tr>
                    <th className="p-2.5">Date</th>
                    <th className="p-2.5 text-right">Energy Generated (kWh)</th>
                    <th className="p-2.5 text-right">Specific Yield (kWh/kWp)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border print:divide-gray-200">
                  {generationDays.map((d, i) => {
                    const isUpcoming = d.status === "upcoming";

                    return (
                      <tr key={i} className="hover:bg-muted/20 print:hover:bg-transparent">
                        <td className="p-2.5 font-medium text-foreground print:text-black">
                          {formatDate(d.date)}
                        </td>
                        <td className="p-2.5 text-right font-mono font-semibold text-foreground print:text-black">
                          {isUpcoming ? "—" : d.generation_kwh.toFixed(1)}
                        </td>
                        <td className="p-2.5 text-right font-mono text-emerald-600 dark:text-emerald-400 print:text-emerald-800">
                          {isUpcoming ? "—" : d.specific_yield.toFixed(2)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
        </>
        )}

        {/* Inverter-Level Generation & Specific Yield Breakdown */}
        {!isCleaningOnlyReport && inverterGroups.length > 0 && (
          <div className="space-y-3 pt-2">
            <div
              onClick={() => toggleSection("inverters")}
              className={cn(
                "flex items-center justify-between border-b pb-2 gap-2",
                collapsible && "cursor-pointer select-none hover:bg-muted/30 -mx-2 px-2 py-1.5 rounded-lg transition-colors"
              )}
            >
              <div>
                <h2 className="text-base font-bold text-foreground print:text-black flex items-center gap-2">
                  <Cpu className="h-4 w-4 text-primary" />
                  Inverter-Level Generation &amp; Specific Yield ({monthLabel})
                </h2>
                <p className="text-xs text-muted-foreground print:text-gray-600">
                  Individual inverter/meter generation and specific yield alongside cumulative site totals
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Badge variant="outline" className="text-xs font-mono">
                  {inverterGroups.reduce((s, g) => s + g.inverters.length, 0)} Inverters
                </Badge>
                {collapsible && (
                  <ChevronDown
                    className={cn(
                      "h-4 w-4 text-muted-foreground transition-transform print:hidden",
                      !openSections.inverters && "-rotate-90"
                    )}
                  />
                )}
              </div>
            </div>

            <div className={cn("space-y-4", !openSections.inverters && "hidden print:block")}>
              {inverterGroups.map((group) => (
                <div key={group.site_id} className="border rounded-xl overflow-x-auto print:border-gray-300">
                  <div className="bg-muted/40 print:bg-gray-100 px-3 py-2 border-b flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="font-bold text-foreground print:text-black">
                      {group.site_name}
                      <span className="ml-2 font-normal text-muted-foreground">
                        ({group.inverters.length} {group.inverters.length === 1 ? "Inverter" : "Inverters"} • {group.site_capacity_kwp.toFixed(2)} kWp)
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-foreground print:text-black">
                      Cumulative: <strong>{kWh(group.cumulative_generation_kwh)}</strong> • Spec. Yield:{" "}
                      <strong className="text-emerald-600 dark:text-emerald-400 print:text-emerald-800">
                        {group.cumulative_specific_yield.toFixed(2)} kWh/kWp
                      </strong>
                    </div>
                  </div>
                  <table className="w-full text-xs text-left">
                    <thead className="bg-muted/20 print:bg-gray-50 border-b font-medium text-muted-foreground print:text-black">
                      <tr>
                        <th className="p-2.5">Inverter / Meter</th>
                        <th className="p-2.5">OEM / Model</th>
                        <th className="p-2.5 text-right">Capacity (kWp)</th>
                        <th className="p-2.5 text-right">Generation (kWh)</th>
                        <th className="p-2.5 text-right">Specific Yield</th>
                        <th className="p-2.5 text-right">Share of Site</th>
                        <th className="p-2.5 text-right">Availability</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border print:divide-gray-200">
                      {group.inverters.map((inv) => (
                        <tr key={inv.id} className="hover:bg-muted/20 print:hover:bg-transparent">
                          <td className="p-2.5 font-semibold font-mono text-foreground print:text-black">
                            {inv.name}
                          </td>
                          <td className="p-2.5 text-muted-foreground">
                            {[inv.oem?.toUpperCase(), inv.model].filter(Boolean).join(" • ") || "—"}
                          </td>
                          <td className="p-2.5 text-right font-mono">{inv.capacity_kw.toFixed(2)}</td>
                          <td className="p-2.5 text-right font-mono font-semibold text-foreground print:text-black">
                            {inv.total_generation_kwh.toLocaleString("en-IN", { maximumFractionDigits: 1 })}
                          </td>
                          <td className="p-2.5 text-right font-mono text-emerald-600 dark:text-emerald-400 print:text-emerald-800">
                            {inv.specific_yield.toFixed(2)} <span className="text-[10px]">kWh/kWp</span>
                          </td>
                          <td className="p-2.5 text-right font-mono text-muted-foreground">
                            {inv.share_of_site_pct.toFixed(1)}%
                          </td>
                          <td className="p-2.5 text-right font-mono">{inv.availability_pct}%</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="bg-muted/30 print:bg-gray-100 border-t font-bold text-foreground print:text-black">
                      <tr>
                        <td colSpan={2} className="p-2.5">
                          {group.site_name} Cumulative ({group.inverters.length} Inverters)
                        </td>
                        <td className="p-2.5 text-right font-mono">{group.site_capacity_kwp.toFixed(2)}</td>
                        <td className="p-2.5 text-right font-mono">
                          {group.cumulative_generation_kwh.toLocaleString("en-IN", { maximumFractionDigits: 1 })}
                        </td>
                        <td className="p-2.5 text-right font-mono text-emerald-600 dark:text-emerald-400 print:text-emerald-800">
                          {group.cumulative_specific_yield.toFixed(2)} <span className="text-[10px]">kWh/kWp</span>
                        </td>
                        <td className="p-2.5 text-right font-mono">100.0%</td>
                        <td className="p-2.5 text-right font-mono">—</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Preventive Panel Cleaning Section */}
        <div className="space-y-3 pt-4">
          <div
            onClick={() => toggleSection("cleanings")}
            className={cn(
              "flex items-center justify-between border-b pb-2 gap-2",
              collapsible && "cursor-pointer select-none hover:bg-muted/30 -mx-2 px-2 py-1.5 rounded-lg transition-colors"
            )}
          >
            <div>
              <h2 className="text-base font-bold text-foreground print:text-black flex items-center gap-2">
                <SprayCan className="h-4 w-4 text-primary" /> Preventive Panel Cleaning Log
              </h2>
              <p className="text-xs text-muted-foreground print:text-gray-600">
                Module washing cycles completed during {monthLabel}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Badge variant="outline" className="text-xs font-mono">
                {consolidatedCleanings.length} Cleanings Recorded
              </Badge>
              {collapsible && (
                <ChevronDown
                  className={cn(
                    "h-4 w-4 text-muted-foreground transition-transform print:hidden",
                    !openSections.cleanings && "-rotate-90"
                  )}
                />
              )}
            </div>
          </div>

          <div className={cn("space-y-5", !isCleaningOnlyReport && !openSections.cleanings && "hidden print:block")}>
          {cleanings.length === 0 ? (
            <div className="p-6 text-center border rounded-xl bg-accent/20 print:bg-gray-50 text-xs text-muted-foreground print:text-gray-600">
              No module washing cycles were scheduled or logged in {monthLabel}. Washing is performed according to the cycle policy.
            </div>
          ) : (
            <>
              <div className="border rounded-xl overflow-x-auto print:border-gray-300">
                <table className="w-full text-xs text-left">
                  <thead className="bg-muted/50 print:bg-gray-100 border-b font-medium text-muted-foreground print:text-black">
                    <tr>
                      <th className="p-2.5">Site</th>
                      <th className="p-2.5">Cleaning Date</th>
                      <th className="p-2.5">Quality Verification</th>
                      <th className="p-2.5">Roof & Condition Notes</th>
                      <th className="p-2.5 text-right print:hidden">Photo Proof</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border print:divide-gray-200">
                    {consolidatedCleanings.map(({ key, item: c, label, count }) => (
                      <tr key={key} className="hover:bg-muted/20 print:hover:bg-transparent">
                        <td className="p-2.5 font-semibold text-foreground print:text-black">
                          {label}
                          {count > 1 && (
                            <span className="ml-1.5 text-[10px] font-normal font-mono text-muted-foreground">
                              ({count} sites)
                            </span>
                          )}
                        </td>
                        <td className="p-2.5 text-muted-foreground print:text-gray-600">{formatDateTime(c.performed_at)}</td>
                        <td className="p-2.5">
                          {c.attempt_status === "attempted_not_completed" ? (
                            <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-semibold print:text-amber-800">
                              Attempted — Not Complete
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium print:text-emerald-800">
                              <CheckCircle2 className="h-3 w-3" /> Certified Cleaned
                            </span>
                          )}
                        </td>
                        <td className="p-2.5 text-muted-foreground print:text-gray-600">
                          {c.attempt_status === "attempted_not_completed"
                            ? `Reason: ${c.not_done_reason || "See remarks"}`
                            : c.damage_observed
                            ? `Condition noted: ${c.damage_type || "minor note"}`
                            : "Modules clean & verified"}
                          {sanitizeClientRemarks(c.remarks) ? ` • Note: ${sanitizeClientRemarks(c.remarks)}` : ""}
                        </td>
                        <td className="p-2.5 text-right print:hidden">
                          <ClientEvidenceViewer
                            title={`Cleaning Evidence • ${c.site_name}`}
                            safetyPhotoUrl={isCleaningOnlyReport ? null : c.safety_photo_url}
                            beforePhotoUrl={c.before_photo_url}
                            afterPhotoUrl={c.after_photo_url}
                            damagePhotoUrl={c.damage_photo_url}
                            damageObserved={c.damage_observed}
                            damageType={c.damage_type}
                            remarks={c.remarks}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Embedded Photographic Cleaning Verification Gallery (Included in Downloaded PDF / Print) */}
              {(() => {
                const visitsWithPhotos = consolidatedCleanings
                  .map(({ key, item: c, label, count }) => {
                    const photos: Array<{ url: string; tag: string; tone: string }> = [];
                    if (!isCleaningOnlyReport) {
                      parsePhotoUrls(c.safety_photo_url).forEach((url, idx, arr) =>
                        photos.push({
                          url,
                          tag: arr.length > 1 ? `Safety / PPE (${idx + 1})` : "Safety / PPE",
                          tone: "bg-blue-500/10 text-blue-700 border-blue-500/20 print:bg-blue-50 print:text-blue-800 print:border-blue-300",
                        })
                      );
                    }
                    parsePhotoUrls(c.before_photo_url).forEach((url, idx, arr) =>
                      photos.push({
                        url,
                        tag: arr.length > 1 ? `Before Cleaning (${idx + 1})` : "Before Cleaning",
                        tone: "bg-amber-500/10 text-amber-800 border-amber-500/20 print:bg-amber-50 print:text-amber-800 print:border-amber-300",
                      })
                    );
                    parsePhotoUrls(c.after_photo_url).forEach((url, idx, arr) =>
                      photos.push({
                        url,
                        tag: arr.length > 1 ? `After Cleaning (${idx + 1})` : "After Cleaning",
                        tone: "bg-emerald-500/10 text-emerald-700 border-emerald-500/20 print:bg-emerald-50 print:text-emerald-800 print:border-emerald-300",
                      })
                    );
                    parsePhotoUrls(c.damage_photo_url).forEach((url, idx, arr) =>
                      photos.push({
                        url,
                        tag: arr.length > 1 ? `Condition Noted (${idx + 1})` : "Condition Noted",
                        tone: "bg-red-500/10 text-red-700 border-red-500/20 print:bg-red-50 print:text-red-800 print:border-red-300",
                      })
                    );
                    return { key, c, label, count, photos };
                  })
                  .filter((v) => v.photos.length > 0);

                if (visitsWithPhotos.length === 0) return null;

                return (
                  <div className="space-y-4 pt-2">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-bold text-foreground print:text-black flex items-center gap-2">
                        <Camera className="h-4 w-4 text-primary" /> Photographic Cleaning Verification
                      </h3>
                      <span className="text-[11px] font-mono text-muted-foreground print:text-gray-600">
                        {visitsWithPhotos.reduce((sum, v) => sum + v.photos.length, 0)} Verified Photos
                      </span>
                    </div>

                    <div className="space-y-4">
                      {visitsWithPhotos.map(({ key, c, label, count, photos }) => {
                        const cleanNote = sanitizeClientRemarks(c.remarks);
                        return (
                          <div
                            key={`gallery-${key}`}
                            className="border rounded-xl p-3.5 space-y-3 bg-card/40 print:bg-white print:border-gray-300"
                          >
                            <div className="page-break-avoid flex flex-wrap items-center justify-between gap-2 border-b pb-2 text-xs">
                              <div className="font-semibold text-foreground print:text-black">
                                {label}
                                {count > 1 && (
                                  <span className="ml-1.5 text-[10px] font-normal font-mono text-muted-foreground">
                                    ({count} sites)
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-2 text-[11px] text-muted-foreground print:text-gray-600">
                                <span>{formatDateTime(c.performed_at)}</span>
                                <span className="font-medium text-emerald-700 print:text-emerald-800">
                                  • {c.attempt_status === "attempted_not_completed" ? "Attempted — Not Complete" : "Certified Cleaned"}
                                </span>
                              </div>
                            </div>

                            <div className="grid grid-cols-2 sm:grid-cols-3 print:grid-cols-3 gap-3">
                              {photos.map((photo, idx) => (
                                <div
                                  key={`${key}-img-${idx}`}
                                  className="page-break-avoid border rounded-lg overflow-hidden bg-muted/20 print:bg-gray-50 print:border-gray-300 flex flex-col"
                                >
                                  <div className="aspect-[4/3] w-full bg-black/5 overflow-hidden">
                                    <img
                                      src={photo.url}
                                      alt={`${label} - ${photo.tag}`}
                                      loading="eager"
                                      className="w-full h-full object-cover"
                                    />
                                  </div>
                                  <div className="px-2 py-1.5 border-t bg-card print:bg-white flex items-center justify-between">
                                    <span className={cn("text-[10px] font-semibold px-1.5 py-0.5 rounded border", photo.tone)}>
                                      {photo.tag}
                                    </span>
                                  </div>
                                </div>
                              ))}
                            </div>

                            {cleanNote && (
                              <p className="text-[11px] text-muted-foreground print:text-gray-700 pt-1">
                                <span className="font-semibold text-foreground print:text-black">Service Note:</span> {cleanNote}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}
            </>
          )}
          </div>
        </div>

        {/* Technical Maintenance & Field Visits Section */}
        {technicalVisits.length > 0 && (
        <div className="space-y-4 pt-4">
          <div
            onClick={() => toggleSection("technical_visits")}
            className={cn(
              "flex items-center justify-between border-b pb-2 gap-2",
              collapsible && "cursor-pointer select-none hover:bg-muted/30 -mx-2 px-2 py-1.5 rounded-lg transition-colors"
            )}
          >
            <div>
              <h2 className="text-base font-bold text-foreground print:text-black flex items-center gap-2">
                <Wrench className="h-4 w-4 text-primary" /> Technical Maintenance &amp; Field Visits
              </h2>
              <p className="text-xs text-muted-foreground print:text-gray-600">
                On-site technical inspections, fault resolutions, and photographic verification during {monthLabel}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Badge variant="outline" className="text-xs font-mono">
                {technicalVisits.length} {technicalVisits.length === 1 ? "Visit" : "Visits"}
              </Badge>
              {collapsible && (
                <ChevronDown
                  className={cn(
                    "h-4 w-4 text-muted-foreground transition-transform print:hidden",
                    !openSections.technical_visits && "-rotate-90"
                  )}
                />
              )}
            </div>
          </div>

          <div className={cn("space-y-4", !openSections.technical_visits && "hidden print:block")}>
            {technicalVisits.map((tv) => {
              const visitPhotos: Array<{ url: string; tag: string; tone: string }> = [];
              tv.before_photos.forEach((rawUrl, idx) => {
                const url = toAuthorizedPhotoUrl(rawUrl);
                if (!url) return;
                visitPhotos.push({
                  url,
                  tag: tv.before_photos.length > 1 ? `Before Work (${idx + 1})` : "Before Work",
                  tone: "bg-amber-500/10 text-amber-700 border-amber-500/20 print:bg-amber-50 print:text-amber-800 print:border-amber-300",
                });
              });
              tv.after_photos.forEach((rawUrl, idx) => {
                const url = toAuthorizedPhotoUrl(rawUrl);
                if (!url) return;
                visitPhotos.push({
                  url,
                  tag: tv.after_photos.length > 1 ? `After Work (${idx + 1})` : "After Work",
                  tone: "bg-emerald-500/10 text-emerald-700 border-emerald-500/20 print:bg-emerald-50 print:text-emerald-800 print:border-emerald-300",
                });
              });

              return (
                <div
                  key={`tech-visit-${tv.id}`}
                  className="border rounded-xl p-3.5 space-y-3 bg-card/40 print:bg-white print:border-gray-300"
                >
                  <div className="page-break-avoid flex flex-wrap items-center justify-between gap-2 border-b pb-2 text-xs">
                    <div>
                      <span className="font-semibold text-foreground print:text-black">{tv.site_name}</span>
                      <span className="text-muted-foreground print:text-gray-600 ml-2">
                        • {tv.visit_category}
                      </span>
                      {tv.inverter_label && (
                        <span className="ml-2 text-[10px] font-mono text-muted-foreground print:text-gray-600">
                          ({tv.inverter_label})
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-muted-foreground print:text-gray-600">
                      <span>{formatDate(tv.performed_at)}</span>
                      <span className="font-medium text-emerald-700 print:text-emerald-800">
                        • Completed
                      </span>
                    </div>
                  </div>

                  <div className="space-y-1.5 text-xs">
                    <div className="font-semibold text-foreground print:text-black">{tv.title}</div>
                    {tv.work_done && (
                      <p className="text-muted-foreground print:text-gray-700 whitespace-pre-wrap leading-relaxed">
                        {tv.work_done}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground print:text-gray-700 pt-1">
                      {tv.parts_replaced && (
                        <span><strong className="text-foreground print:text-black">Parts Replaced:</strong> {tv.parts_replaced}</span>
                      )}
                      {tv.dc_voltage && (
                        <span><strong className="text-foreground print:text-black">DC Voltage:</strong> {tv.dc_voltage}</span>
                      )}
                      {tv.ac_voltage && (
                        <span><strong className="text-foreground print:text-black">AC Voltage:</strong> {tv.ac_voltage}</span>
                      )}
                      {tv.string_current && (
                        <span><strong className="text-foreground print:text-black">String Current:</strong> {tv.string_current}</span>
                      )}
                    </div>
                    {tv.follow_up && (
                      <p className="text-[11px] text-muted-foreground print:text-gray-700">
                        <strong className="text-foreground print:text-black">Recommendation:</strong> {tv.follow_up}
                      </p>
                    )}
                  </div>

                  {visitPhotos.length > 0 && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 print:grid-cols-3 gap-3 pt-1">
                      {visitPhotos.map((photo, idx) => (
                        <div
                          key={`${tv.id}-img-${idx}`}
                          className="page-break-avoid border rounded-lg overflow-hidden bg-muted/20 print:bg-gray-50 print:border-gray-300 flex flex-col"
                        >
                          <div className="aspect-[4/3] w-full bg-black/5 overflow-hidden">
                            <img
                              src={photo.url}
                              alt={`${tv.site_name} - ${photo.tag}`}
                              loading="eager"
                              className="w-full h-full object-cover"
                            />
                          </div>
                          <div className="px-2 py-1.5 border-t bg-card print:bg-white flex items-center justify-between">
                            <span className={cn("text-[10px] font-semibold px-1.5 py-0.5 rounded border", photo.tone)}>
                              {photo.tag}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        )}

        {/* Service Requests & Incident Verification Section (Hidden for cleaning-only reports with no incidents) */}
        {(!isCleaningOnlyReport || incidents.length > 0) && (
        <div className="space-y-3 pt-4">
          <div
            onClick={() => toggleSection("incidents")}
            className={cn(
              "flex items-center justify-between border-b pb-2 gap-2",
              collapsible && "cursor-pointer select-none hover:bg-muted/30 -mx-2 px-2 py-1.5 rounded-lg transition-colors"
            )}
          >
            <div>
              <h2 className="text-base font-bold text-foreground print:text-black flex items-center gap-2">
                <Wrench className="h-4 w-4 text-primary" /> Technical Intelligence & Service Records
              </h2>
              <p className="text-xs text-muted-foreground print:text-gray-600">
                Operational incidents and verified resolutions logged during {monthLabel}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Badge variant="outline" className="text-xs font-mono">
                {incidents.length} Records
              </Badge>
              {collapsible && (
                <ChevronDown
                  className={cn(
                    "h-4 w-4 text-muted-foreground transition-transform print:hidden",
                    !openSections.incidents && "-rotate-90"
                  )}
                />
              )}
            </div>
          </div>

          <div className={cn(!openSections.incidents && "hidden print:block")}>
          {incidents.length === 0 ? (
            <div className="p-6 text-center border rounded-xl bg-accent/20 print:bg-gray-50 text-xs text-muted-foreground print:text-gray-600">
              Zero unscheduled downtime or critical hardware faults recorded during this period.
            </div>
          ) : (
            <div className="border rounded-xl overflow-x-auto print:border-gray-300">
              <table className="w-full text-xs text-left">
                <thead className="bg-muted/50 print:bg-gray-100 border-b font-medium text-muted-foreground print:text-black">
                  <tr>
                    <th className="p-2.5">Site</th>
                    <th className="p-2.5">Service Scope</th>
                    <th className="p-2.5">Date Logged</th>
                    <th className="p-2.5">Resolution Mode</th>
                    <th className="p-2.5 text-right">Telemetry Verification</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border print:divide-gray-200">
                  {incidents.map((inc) => {
                    const isAuto = inc.resolution_mode === "automated";
                    const isPhys = inc.resolution_mode === "technician";
                    const isAck = inc.resolution_mode === "acknowledged";

                    return (
                      <tr key={inc.id} className="hover:bg-muted/20 print:hover:bg-transparent">
                        <td className="p-2.5 font-semibold text-foreground print:text-black">{inc.site_name}</td>
                        <td className="p-2.5 font-medium text-foreground print:text-black">{inc.title}</td>
                        <td className="p-2.5 text-muted-foreground print:text-gray-600">{formatDate(inc.created_at)}</td>
                        <td className="p-2.5 space-y-0.5">
                          {isAuto ? (
                            <div>
                              <Badge variant="success" className="text-[10px] bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30 print:border-emerald-700 print:text-emerald-800">
                                🤖 Automated Resolution
                              </Badge>
                              <div className="text-[9px] text-muted-foreground print:text-gray-600 mt-0.5">
                                Normalized via telemetry; no physical work recorded
                              </div>
                            </div>
                          ) : isPhys ? (
                            <div>
                              <Badge variant="default" className="text-[10px] bg-blue-500/10 text-blue-700 dark:text-blue-400 border border-blue-500/30 print:border-blue-700 print:text-blue-800">
                                🔧 Field Technician Service
                              </Badge>
                              <div className="text-[9px] text-muted-foreground print:text-gray-600 mt-0.5">
                                Physical repairs & inspection completed on site
                              </div>
                            </div>
                          ) : isAck ? (
                            <div>
                              <Badge variant="secondary" className="text-[10px]">
                                👁️ Acknowledged
                              </Badge>
                              <div className="text-[9px] text-muted-foreground print:text-gray-600 mt-0.5">
                                24/7 supervision active
                              </div>
                            </div>
                          ) : (
                            <Badge variant="warning" className="text-[10px]">
                              Active Supervision
                            </Badge>
                          )}
                        </td>
                        <td className="p-2.5 text-right text-muted-foreground print:text-gray-600">
                          {inc.post_repair_metric || "Confirmed by telemetry baseline"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          </div>
        </div>
        )}

        {/* Certificate / Sign-off Footer */}
        <div className="page-break-avoid pt-6 border-t flex flex-wrap items-center justify-between gap-4 text-xs text-muted-foreground print:text-gray-600">
          <div className="space-y-1">
            <div className="font-semibold text-foreground print:text-black">Solar Assist O&M Supervised Operations</div>
            <div>
              {isCleaningOnlyReport
                ? "Scheduled preventive solar module washing and photographic service verification."
                : "Continuous automated telemetry ingestion, string diagnostics, and proactive field servicing."}
            </div>
          </div>

          <div className="text-right">
            <div className="font-mono text-[11px] text-foreground print:text-black">
              Verification ID: SA-CERT-{selectedMonth.replace("-", "")}-{selectedSiteId === "all" ? "PORT" : selectedSiteId.slice(0, 4).toUpperCase()}
            </div>
            <div className="text-[10px] text-emerald-600 dark:text-emerald-400 font-medium flex items-center justify-end gap-1">
              <CheckCircle2 className="h-3 w-3" /> System Certified Healthy
            </div>
          </div>
        </div>
      </div>

      {/* Historical Report Archive & Retention Modal */}
      <Dialog open={historyOpen} onOpenChange={setHistoryOpen}>
        <DialogContent className="max-w-xl p-6">
          <DialogHeader className="pb-3 border-b">
            <div className="flex items-center justify-between">
              <div>
                <DialogTitle className="text-lg font-bold flex items-center gap-2">
                  <Archive className="h-5 w-5 text-primary" />
                  Monthly Report Archive & Retention
                </DialogTitle>
                <DialogDescription className="text-xs text-muted-foreground mt-0.5">
                  The latest 3 monthly reports are readily available for immediate download. Older months are generated on demand from database records.
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          <div className="space-y-3 pt-2 max-h-[60vh] overflow-y-auto pr-1">
            <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wider pb-1">
              Available Monthly Statements:
            </div>

            <div className="divide-y border rounded-xl overflow-hidden">
              {availableMonths.map((m) => {
                const isSelected = m.value === selectedMonth;
                const isReady = m.isLatestThree;

                return (
                  <div
                    key={m.value}
                    className={`p-3 flex items-center justify-between gap-3 text-xs transition-colors ${
                      isSelected ? "bg-primary/10" : "hover:bg-muted/30"
                    }`}
                  >
                    <div className="space-y-0.5">
                      <div className="font-semibold text-foreground flex items-center gap-2">
                        <span>{m.label}</span>
                        {isSelected && (
                          <Badge variant="outline" className="text-[9px] bg-primary/20 text-primary border-primary/30">
                            Currently Viewing
                          </Badge>
                        )}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {isReady ? "Ready for immediate download" : "Generated on demand from historical telemetry"}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant={isSelected ? "default" : "outline"}
                        onClick={() => {
                          handleNavigateMonth(m.value);
                          setHistoryOpen(false);
                        }}
                        className="text-xs h-7 gap-1"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        <span>View Statement</span>
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
