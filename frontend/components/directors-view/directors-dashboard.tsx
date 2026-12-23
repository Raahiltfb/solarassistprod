"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Activity,
  AlertCircle,
  Calendar,
  ChevronDown,
  ChevronUp,
  Database,
  GitCompare,
  Loader2,
  RefreshCw,
} from "lucide-react";
import {
  COMPARISON_OPTIONS,
  DATE_PRESET_OPTIONS,
  type ComparisonMode,
  type DatePreset,
} from "@/lib/directors-view-dates";
import type { DirectorsViewPayload } from "@/lib/directors-view-types";
import { readClientCache, writeClientCache } from "@/lib/client-cache";
import { OperationsSection } from "./operations-section";
import { FleetHealthSection } from "./fleet-health-section";
import { TeamPerformanceSection } from "./team-performance-section";

type ActiveTab = "all" | "operations" | "fleet_health" | "team_performance";

export function DirectorsDashboard({
  initialData = null,
}: {
  initialData?: DirectorsViewPayload | null;
}) {
  const [preset, setPreset] = useState<DatePreset>("last_30_days");
  const [compare, setCompare] = useState<ComparisonMode>("previous_period");
  const [customStart, setCustomStart] = useState<string>(() => {
    const d = new Date(Date.now() - 29 * 86400_000 + 5.5 * 3600_000);
    return d.toISOString().slice(0, 10);
  });
  const [customEnd, setCustomEnd] = useState<string>(() => {
    const d = new Date(Date.now() + 5.5 * 3600_000);
    return d.toISOString().slice(0, 10);
  });
  const [activeTab, setActiveTab] = useState<ActiveTab>("all");
  const [showDataGaps, setShowDataGaps] = useState(false);

  const [data, setData] = useState<DirectorsViewPayload | null>(initialData);
  const [loading, setLoading] = useState<boolean>(!initialData);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const consumedInitialRef = useRef<boolean>(Boolean(initialData));

  const cacheKey =
    preset === "custom"
      ? `directors-view:custom:${compare}:${customStart}:${customEnd}`
      : `directors-view:${preset}:${compare}`;

  const fetchDashboard = useCallback(async (opts?: { silent?: boolean }) => {
    if (opts?.silent) {
      setIsRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const qs = new URLSearchParams({ preset, compare });
      if (preset === "custom") {
        qs.set("start", customStart);
        qs.set("end", customEnd);
      }
      const res = await fetch(`/api/directors-view?${qs.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const payload = (await res.json()) as DirectorsViewPayload;
      setData(payload);
      writeClientCache(cacheKey, payload);
    } catch (err: any) {
      if (!opts?.silent) {
        setError(err?.message || "Failed to load Director's View analytics.");
      }
    } finally {
      setLoading(false);
      setIsRefreshing(false);
    }
  }, [preset, compare, customStart, customEnd, cacheKey]);

  useEffect(() => {
    // Skip redundant initial fetch when the Server Component already hydrated this exact default view.
    if (
      consumedInitialRef.current &&
      initialData &&
      preset === "last_30_days" &&
      compare === "previous_period"
    ) {
      consumedInitialRef.current = false;
      writeClientCache(cacheKey, initialData);
      return;
    }

    const cached = readClientCache<DirectorsViewPayload>(cacheKey);
    if (cached) {
      setData(cached);
      setLoading(false);
      fetchDashboard({ silent: true });
    } else {
      fetchDashboard();
    }
  }, [fetchDashboard, cacheKey, initialData, preset, compare]);

  const refreshedLabel = (() => {
    if (!data?.meta.refreshedAt) return "—";
    const tz =
      data.meta.timezone && data.meta.timezone.includes("/")
        ? data.meta.timezone
        : "Asia/Kolkata";
    try {
      return new Date(data.meta.refreshedAt).toLocaleString("en-IN", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        timeZone: tz,
      });
    } catch {
      return new Date(data.meta.refreshedAt).toLocaleString("en-IN");
    }
  })();

  const hasComparison = Boolean(data?.meta.comparisonRange && data.meta.compare !== "none");

  return (
    <div className="space-y-6 pb-14" data-testid="directors-view-dashboard">
      {/* Top Executive Header & Global Historical Filter Bar */}
      <div className="space-y-4 border-b pb-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <Activity className="h-7 w-7 text-primary shrink-0" />
              <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-foreground">
                Director&apos;s View
              </h1>
              {data?.meta.isDemoOrg && (
                <Badge variant="outline" className="text-[11px] bg-amber-500/10 text-amber-700 border-amber-500/30">
                  Demo Environment
                </Badge>
              )}
            </div>
            <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
              Historical &amp; real-time operational intelligence across Operations Performance, Fleet Health, and Team Performance.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-muted-foreground font-mono">
              Refreshed: {refreshedLabel} ({data?.meta.timezone || "IST"})
            </span>
            <Button
              size="sm"
              variant="outline"
              className="h-8 text-xs gap-1.5"
              onClick={() => fetchDashboard()}
              disabled={loading || isRefreshing}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading || isRefreshing ? "animate-spin" : ""}`} />
              Refresh
            </Button>
            <Button asChild size="sm" variant="outline" className="h-8 text-xs">
              <Link href="/reports">Reports</Link>
            </Button>
          </div>
        </div>

        {/* Global Date Range + Comparison Controls */}
        <Card className="border bg-card/80 shadow-sm">
          <CardContent className="p-3.5 space-y-3">
            <div className="flex flex-wrap items-end gap-3">
              {/* Preset Selector */}
              <div className="space-y-1 min-w-[200px]">
                <label className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                  <Calendar className="h-3 w-3" />
                  Date Range Preset
                </label>
                <select
                  value={preset}
                  onChange={(e) => setPreset(e.target.value as DatePreset)}
                  className="h-9 w-full rounded-md border border-input bg-background px-3 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  {DATE_PRESET_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Custom Date Range Pickers */}
              {preset === "custom" && (
                <div className="flex flex-wrap items-end gap-2">
                  <div className="space-y-1">
                    <label className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      From
                    </label>
                    <Input
                      type="date"
                      value={customStart}
                      onChange={(e) => setCustomStart(e.target.value)}
                      className="h-9 text-xs w-[145px]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      To
                    </label>
                    <Input
                      type="date"
                      value={customEnd}
                      onChange={(e) => setCustomEnd(e.target.value)}
                      className="h-9 text-xs w-[145px]"
                    />
                  </div>
                </div>
              )}

              {/* Comparison Selector */}
              <div className="space-y-1 min-w-[210px]">
                <label className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                  <GitCompare className="h-3 w-3" />
                  Comparison Period
                </label>
                <select
                  value={compare}
                  onChange={(e) => setCompare(e.target.value as ComparisonMode)}
                  className="h-9 w-full rounded-md border border-input bg-background px-3 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  {COMPARISON_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Section Filter Tabs */}
              <div className="ml-auto flex flex-wrap items-center gap-1 rounded-lg border bg-muted/40 p-1">
                {(
                  [
                    ["all", "All Sections"],
                    ["operations", "1. Operations"],
                    ["fleet_health", "2. Fleet Health"],
                    ["team_performance", "3. Team Performance"],
                  ] as const
                ).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setActiveTab(val)}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                      activeTab === val
                        ? "bg-background text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            {/* Active Window Context & Audit Notes Toggle */}
            {data && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t text-[11px] text-muted-foreground">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className="font-mono text-[11px] bg-background">
                    Period: {data.meta.currentRange.label} ({data.meta.currentRange.days}d · {data.meta.granularity})
                  </Badge>
                  {data.meta.comparisonRange && (
                    <Badge variant="outline" className="font-mono text-[11px] bg-background">
                      vs {data.meta.comparisonRange.label}
                    </Badge>
                  )}
                  {data.meta.earliestTelemetryDate && (
                    <span className="font-mono text-[10px]">
                      Telemetry history: {data.meta.earliestTelemetryDate} → {data.meta.latestTelemetryDate}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setShowDataGaps((p) => !p)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-foreground hover:text-primary transition-colors"
                >
                  <Database className="h-3.5 w-3.5" />
                  Historical Data Coverage &amp; Schema Gaps ({data.meta.dataGaps.length})
                  {showDataGaps ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>
              </div>
            )}

            {/* Collapsible Honest Data Coverage & Schema Gaps Disclosure */}
            {showDataGaps && data && (
              <div className="pt-2 border-t grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {data.meta.dataGaps.map((gap) => (
                  <div
                    key={gap.id}
                    className="p-3 rounded-md border bg-muted/30 space-y-1 text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-foreground">{gap.title}</span>
                      <Badge variant="outline" className="text-[9px] uppercase shrink-0">
                        {gap.status.replace(/_/g, " ")}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground leading-snug">{gap.impact}</p>
                    <p className="text-foreground leading-snug">
                      <strong>Current handling:</strong> {gap.currentBehavior}
                    </p>
                    <p className="text-[10px] font-mono text-muted-foreground break-all">
                      <strong>Recommended schema:</strong> {gap.recommendedSchema}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Loading & Error States */}
      {error && (
        <Card className="border-rose-500/40 bg-rose-500/5">
          <CardContent className="p-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm text-rose-700 dark:text-rose-400">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
            <Button size="sm" variant="outline" onClick={() => fetchDashboard()}>
              Retry
            </Button>
          </CardContent>
        </Card>
      )}

      {loading && !data && (
        <div className="flex items-center justify-center py-20 gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin text-primary" />
          <span>Loading historical operational intelligence...</span>
        </div>
      )}

      {data && (
        <div className={`space-y-10 transition-opacity ${loading ? "opacity-60" : "opacity-100"}`}>
          {(activeTab === "all" || activeTab === "operations") && (
            <OperationsSection
              operations={data.operations}
              hasComparison={hasComparison}
              rangeLabel={data.meta.currentRange.label}
              granularity={data.meta.granularity}
            />
          )}

          {(activeTab === "all" || activeTab === "fleet_health") && (
            <FleetHealthSection
              fleetHealth={data.fleetHealth}
              hasComparison={hasComparison}
              rangeLabel={data.meta.currentRange.label}
              granularity={data.meta.granularity}
            />
          )}

          {(activeTab === "all" || activeTab === "team_performance") && (
            <TeamPerformanceSection
              teamPerformance={data.teamPerformance}
              hasComparison={hasComparison}
              rangeLabel={data.meta.currentRange.label}
              granularity={data.meta.granularity}
            />
          )}
        </div>
      )}
    </div>
  );
}
