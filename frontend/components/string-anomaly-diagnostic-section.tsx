"use client";

import { useState, useEffect, useMemo } from "react";
import { useRouter } from "next/navigation";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { toast } from "sonner";
import { AlertTriangle, ShieldAlert, Zap, ArrowRight, Wrench, CheckCircle2, Filter, Info, LineChart, HelpCircle, Eye } from "lucide-react";
import { analyzeStringAnomalies, calculateMedian, isNonDispatchAnomaly, StringAnomaly, AnomalyType } from "@/lib/string-anomaly-engine";
import { formatDateTime } from "@/lib/utils";
import { createClient } from "@/lib/supabase/client";
import { ResponsiveContainer, LineChart as ReLineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid, Legend, ReferenceArea } from "recharts";

export interface MultiStringNavigationContext {
  inverterId?: string;
  metric?: "voltage_v" | "current_a" | "power_kw";
  stringIndex?: number;
}

export function StringAnomalyDiagnosticSection({
  telemetry,
  strings,
  inverters,
  sites,
  initialAnomalies,
  onNavigateToTab,
}: {
  telemetry: any[];
  strings: any[];
  inverters: any[];
  sites: any[];
  initialAnomalies?: StringAnomaly[];
  onNavigateToTab?: (tab: string, context?: MultiStringNavigationContext) => void;
}) {
  const sb = createClient();
  const router = useRouter();
  const [calibratedStringIds, setCalibratedStringIds] = useState<Set<string>>(new Set());
  const [calibratingId, setCalibratingId] = useState<string | null>(null);

  const anomalies: StringAnomaly[] = useMemo(() => {
    const base =
      initialAnomalies && initialAnomalies.length > 0
        ? initialAnomalies
        : analyzeStringAnomalies(telemetry, strings, inverters, sites);
    if (calibratedStringIds.size === 0) return base;
    return base.filter((a) => !calibratedStringIds.has(a.string_id));
  }, [initialAnomalies, telemetry, strings, inverters, sites, calibratedStringIds]);

  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [dispatchingId, setDispatchingId] = useState<string | null>(null);
  const [selectedAnomalyForChart, setSelectedAnomalyForChart] = useState<StringAnomaly | null>(null);
  const [selectedBenchmarkDetails, setSelectedBenchmarkDetails] = useState<StringAnomaly | null>(null);

  const filteredAnomalies = anomalies.filter((a) => {
    if (typeFilter === "all") return true;
    return a.type === typeFilter;
  });

  const actionableAnomalies = anomalies.filter((a) => !isNonDispatchAnomaly(a.type));
  const totalLossKwh = actionableAnomalies.reduce((sum, a) => sum + a.estimated_loss_kwh, 0);
  const totalLossInr = actionableAnomalies.reduce((sum, a) => sum + a.estimated_loss_inr, 0);
  const disconnectedCount = anomalies.filter((a) => a.type === "string_disconnected").length;
  const sustainedCount = anomalies.filter((a) => a.type === "sustained_underperformance").length;
  const curtailedCount = anomalies.filter((a) => a.type === "mppt_curtailed").length;
  const recurringShadowCount = anomalies.filter((a) => a.type === "recurring_structural_shadow").length;
  const overvoltageCount = anomalies.filter((a) => a.type === "grid_overvoltage_derating").length;

  const ANOMALY_TYPE_LABELS: Record<AnomalyType, string> = {
    string_disconnected: "String Disconnected",
    sustained_underperformance: "Sustained Underperformance",
    transient_shadow: "Transient Shadow",
    recurring_structural_shadow: "Recurring Structural Shadow",
    late_afternoon_shadow: "Late-Afternoon Shadow",
    mppt_curtailed: "MPPT Curtailed / Export Limit",
    grid_overvoltage_derating: "Grid Overvoltage Derating",
    voltage_droop: "Voltage Droop / Collapse",
    global_low_production: "Global Low Production",
    inverter_offline: "Inverter Offline",
  };

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function canCalibrateString(anom: StringAnomaly): boolean {
    return (
      anom.type !== "inverter_offline" &&
      anom.string_index > 0 &&
      UUID_RE.test(anom.string_id)
    );
  }

  async function handleMarkNormalDesign(anom: StringAnomaly) {
    if (!canCalibrateString(anom)) return;
    setCalibratingId(anom.id);
    try {
      const currRef = anom.historical_current_a > 0 ? anom.historical_current_a : anom.actual_current_a;
      const peerCurrRef = anom.benchmark_current_a > 0 ? anom.benchmark_current_a : 0;
      const expectedCurrentRatio =
        peerCurrRef > 0 && currRef > 0 ? Math.round((currRef / peerCurrRef) * 1000) / 1000 : null;

      const voltRef = anom.historical_voltage_v > 0 ? anom.historical_voltage_v : anom.actual_voltage_v;
      const peerVoltRef = anom.benchmark_voltage_v > 0 ? anom.benchmark_voltage_v : 0;
      const expectedVoltageRatio =
        peerVoltRef > 0 && voltRef > 0 ? Math.round((voltRef / peerVoltRef) * 1000) / 1000 : null;

      const res = await fetch("/api/diagnostics/string-override", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          string_id: anom.string_id,
          expected_current_ratio: expectedCurrentRatio,
          expected_voltage_ratio: expectedVoltageRatio,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to calibrate string configuration");
      }

      setCalibratedStringIds((prev) => {
        const next = new Set(prev);
        next.add(anom.string_id);
        return next;
      });
      if (selectedAnomalyForChart?.string_id === anom.string_id) {
        setSelectedAnomalyForChart(null);
      }
      toast.success(
        `String #${anom.string_index} marked as normal design (ratios locked: ${
          expectedCurrentRatio ? `${expectedCurrentRatio}x I` : "auto I"
        } / ${expectedVoltageRatio ? `${expectedVoltageRatio}x V` : "auto V"}).`
      );
      router.refresh();
    } catch (err: any) {
      toast.error(err?.message || "Failed to save normal string configuration");
    } finally {
      setCalibratingId(null);
    }
  }

  async function handleDispatchTicket(anomaly: StringAnomaly) {
    setDispatchingId(anomaly.id);
    try {
      const { data: profile } = await sb.from("profiles").select("org_id").limit(1).single();

      const { data: ticket, error } = await sb.from("tickets").insert({
        org_id: profile?.org_id || sites[0]?.org_id,
        site_id: anomaly.site_id,
        inverter_id: anomaly.inverter_id,
        title: `[String Diagnostic] ${anomaly.type.replace("_", " ").toUpperCase()} - ${anomaly.inverter_name} String #${anomaly.string_index}`,
        description: `${anomaly.recommended_action}\n\nTechnical 3-Way Benchmark Details:\n- Actual Current: ${anomaly.actual_current_a}A\n- Peer Median: ${anomaly.benchmark_current_a}A\n- Historical Self Baseline: ${anomaly.historical_current_a}A\n- Expected Design Target: ${anomaly.expected_current_a}A\n- Peer Deviation: ${anomaly.deviation_pct}%\n- Historical Deviation: ${anomaly.historical_deviation_pct}%\n- Persistence: ${anomaly.duration_mins} mins\n- Peers Included: ${anomaly.peer_strings_included.join(", ")}\n- Exclusion Rationale: ${anomaly.exclusion_reason || "None"}`,
        priority: anomaly.severity === "critical" ? "p1" : anomaly.severity === "high" ? "p2" : "p3",
        status: "open",
      }).select("id").single();

      if (error) throw error;

      toast.success(`Service Ticket created for String #${anomaly.string_index} (${anomaly.inverter_name})`);
    } catch (err: any) {
      toast.error(err.message || "Failed to dispatch ticket");
    }
    setDispatchingId(null);
  }

  const [chartMetricMode, setChartMetricMode] = useState<"current" | "voltage">("current");
  const [daylightFilter, setDaylightFilter] = useState<boolean>(true);
  const [chartTimeWindow, setChartTimeWindow] = useState<"focused" | "3d" | "all">("focused");
  const [chartMounted, setChartMounted] = useState<boolean>(false);
  const [fetchedHistoryMap, setFetchedHistoryMap] = useState<Record<string, any[]>>({});
  const [loadingHistory, setLoadingHistory] = useState<boolean>(false);

  useEffect(() => {
    if (selectedAnomalyForChart) {
      setChartMounted(false);
      const timer = setTimeout(() => setChartMounted(true), 50);
      return () => clearTimeout(timer);
    } else {
      setChartMounted(false);
    }
  }, [selectedAnomalyForChart]);

  // Fetch true inverter-scoped string telemetry from Supabase whenever the modal opens or time window changes
  useEffect(() => {
    if (!selectedAnomalyForChart?.inverter_id) return;
    const cacheKey = `${selectedAnomalyForChart.inverter_id}:${chartTimeWindow}`;
    if (fetchedHistoryMap[cacheKey]) return;

    let cancelled = false;
    setLoadingHistory(true);
    const params = new URLSearchParams({
      inverter_id: selectedAnomalyForChart.inverter_id,
      window: chartTimeWindow,
    });
    if (selectedAnomalyForChart.last_detected_at) {
      params.set("anchor", selectedAnomalyForChart.last_detected_at);
    }

    fetch(`/api/diagnostics/string-history?${params.toString()}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!cancelled && json && Array.isArray(json.rows)) {
          setFetchedHistoryMap((prev) => ({ ...prev, [cacheKey]: json.rows }));
        }
      })
      .catch((err) => {
        console.error("Failed to load inverter string history:", err);
      })
      .finally(() => {
        if (!cancelled) setLoadingHistory(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedAnomalyForChart, chartTimeWindow, fetchedHistoryMap]);

  function handleOpenGraph(anom: StringAnomaly) {
    setSelectedAnomalyForChart(anom);
    setChartMetricMode(anom.type === "voltage_droop" ? "voltage" : "current");
    setDaylightFilter(true);
    setChartTimeWindow("focused");
  }

  // Format persistence duration nicely (e.g. "72h (3 days)")
  function formatPersistence(mins?: number) {
    if (!mins || mins <= 0) return "0 mins";
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    if (hrs < 24) {
      return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs} hrs`;
    }
    const days = Math.round((mins / 1440) * 10) / 10;
    if (days >= 30) {
      return `> 30d (${days}d)`;
    }
    return `${hrs}h (${days}d)`;
  }

  // Isolate sibling string IDs belonging strictly to the SAME inverter
  const siblingStringIds = useMemo(() => {
    if (!selectedAnomalyForChart) return new Set<string>();
    return new Set(
      strings
        .filter(
          (s) =>
            s.inverter_id === selectedAnomalyForChart.inverter_id &&
            s.id !== selectedAnomalyForChart.string_id
        )
        .map((s) => s.id)
    );
  }, [selectedAnomalyForChart, strings]);

  // Active telemetry pool for the modal chart (prefer dedicated inverter history fetched for selected window)
  const activeModalTelemetry = useMemo(() => {
    if (!selectedAnomalyForChart) return [];
    const cacheKey = `${selectedAnomalyForChart.inverter_id}:${chartTimeWindow}`;
    const fetched = fetchedHistoryMap[cacheKey];
    if (fetched && fetched.length > 0) {
      return fetched;
    }
    return telemetry;
  }, [selectedAnomalyForChart, chartTimeWindow, fetchedHistoryMap, telemetry]);

  // Index sibling points by timestamp for O(1) lookup (strictly within same inverter)
  const siblingByTimestamp = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const t of activeModalTelemetry) {
      if (siblingStringIds.has(t.string_id)) {
        const list = map.get(t.timestamp) || [];
        list.push(t);
        map.set(t.timestamp, list);
      }
    }
    return map;
  }, [activeModalTelemetry, siblingStringIds]);

  // Generate timeseries data from actual recorded string telemetry points
  const stringHistoryPoints = useMemo(() => {
    if (!selectedAnomalyForChart) return [];
    const allPts = activeModalTelemetry
      .filter((t) => t.string_id === selectedAnomalyForChart.string_id)
      .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

    if (chartTimeWindow === "all" || allPts.length === 0) {
      return allPts;
    }

    const latestPtMs = new Date(allPts[allPts.length - 1].timestamp).getTime();
    const lastDetectedMs = new Date(selectedAnomalyForChart.last_detected_at).getTime();
    const anchorEnd = !isNaN(lastDetectedMs)
      ? Math.min(latestPtMs, lastDetectedMs + 2 * 3600_000)
      : latestPtMs;

    const spanHours = chartTimeWindow === "focused" ? 24 : 72;
    const windowStart = anchorEnd - spanHours * 3600_000;
    const windowEnd = chartTimeWindow === "3d" ? Math.max(latestPtMs, anchorEnd) : anchorEnd;

    const filtered = allPts.filter((pt) => {
      const ptMs = new Date(pt.timestamp).getTime();
      return ptMs >= windowStart && ptMs <= windowEnd;
    });

    return filtered.length >= 2 ? filtered : allPts;
  }, [selectedAnomalyForChart, activeModalTelemetry, chartTimeWindow]);

  const rawChartData = useMemo(() => {
    return stringHistoryPoints.map((pt) => {
      const ts = pt.timestamp;
      const dateObj = new Date(ts);
      const timeStr = dateObj.toLocaleTimeString("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
        timeZone: "Asia/Kolkata",
      });
      const dateStr = dateObj.toLocaleDateString("en-IN", {
        month: "short",
        day: "numeric",
        timeZone: "Asia/Kolkata",
      });
      const fullLabel = `${dateStr} ${timeStr}`;

      // IST fractional hour (0..24) for reliable daylight filtering
      const istTotalMins = (dateObj.getUTCHours() * 60 + dateObj.getUTCMinutes() + 330) % 1440;
      const istHour = istTotalMins / 60;
      const isDaylightHour = istHour >= 6.0 && istHour <= 19.0;

      // Compute sibling strings median at this exact timestamp (strictly within same inverter)
      const siblingPoints = (siblingByTimestamp.get(ts) || []).filter((t) => (t.voltage_v || 0) > 50);
      const validCurrents = siblingPoints.map((t) => Number(t.current_a || 0)).filter((c) => c > 0.2);
      const validVoltages = siblingPoints.map((t) => Number(t.voltage_v || 0)).filter((v) => v > 50);

      const actualCurr = Number(pt.current_a || 0);
      const actualVolt = Number(pt.voltage_v || 0);

      // Daylight operation detection: true when within daylight window AND peers or string is active
      const hasElectricalActivity = validVoltages.length > 0 || actualVolt > 50 || actualCurr > 0.2;
      const isOperating = isDaylightHour && hasElectricalActivity;

      const peerCurr = validCurrents.length > 0
        ? calculateMedian(validCurrents)
        : (isOperating ? (selectedAnomalyForChart?.benchmark_current_a ?? 0) : 0);
      const peerVolt = validVoltages.length > 0
        ? calculateMedian(validVoltages)
        : (isOperating ? (selectedAnomalyForChart?.benchmark_voltage_v ?? 0) : 0);

      // Historical baseline calculation scaled with peer median diurnal curve
      const hasHistCurrent = (selectedAnomalyForChart?.historical_current_a ?? 0) > 0;
      const hasHistVoltage = (selectedAnomalyForChart?.historical_voltage_v ?? 0) > 0;
      const currRatio = (hasHistCurrent && (selectedAnomalyForChart?.benchmark_current_a ?? 0) > 0)
        ? (selectedAnomalyForChart!.historical_current_a / selectedAnomalyForChart!.benchmark_current_a)
        : 1.0;
      const voltRatio = (hasHistVoltage && (selectedAnomalyForChart?.benchmark_voltage_v ?? 0) > 0)
        ? (selectedAnomalyForChart!.historical_voltage_v / selectedAnomalyForChart!.benchmark_voltage_v)
        : 1.0;

      const historicalCurrVal = hasHistCurrent
        ? (peerCurr > 0 ? Number((peerCurr * currRatio).toFixed(2)) : 0)
        : undefined;

      const historicalVoltVal = hasHistVoltage
        ? (peerVolt > 0 ? Number((peerVolt * voltRatio).toFixed(1)) : 0)
        : undefined;

      return {
        timestamp: ts,
        time: fullLabel,
        timeOnly: timeStr,
        isOperating,
        isDaylightHour,
        actualCurrent: Number(actualCurr.toFixed(2)),
        peerMedianCurrent: Number(peerCurr.toFixed(2)),
        historicalCurrent: historicalCurrVal,
        actualVoltage: Number(actualVolt.toFixed(1)),
        peerMedianVoltage: Number(peerVolt.toFixed(1)),
        historicalVoltage: historicalVoltVal,
      };
    });
  }, [stringHistoryPoints, siblingByTimestamp, selectedAnomalyForChart]);

  // Filter nighttime 0V/0A readings when daylightFilter is active; show full 24h cycle when disabled
  const chartData = useMemo(() => {
    if (!daylightFilter) return rawChartData;
    const filtered = rawChartData.filter(
      (d) => d.isDaylightHour && (d.actualVoltage > 30 || d.peerMedianVoltage > 30 || d.actualCurrent > 0.1 || d.peerMedianCurrent > 0.1)
    );
    return filtered.length > 0 ? filtered : rawChartData.filter((d) => d.isDaylightHour);
  }, [daylightFilter, rawChartData]);

  const currentValues = chartData.flatMap((d) => [d.actualCurrent, d.peerMedianCurrent]).filter((v) => typeof v === "number" && !isNaN(v) && v > 0);
  const maxCurrent = currentValues.length > 0 ? Math.max(...currentValues) : 10;
  const yDomainCurrent: [number, number] = [0, Math.ceil(maxCurrent * 1.25) || 10];

  const voltageValues = chartData.flatMap((d) => [d.actualVoltage, d.peerMedianVoltage]).filter((v) => typeof v === "number" && !isNaN(v) && v > 50);
  const minVoltage = voltageValues.length > 0 ? Math.min(...voltageValues) : 300;
  const maxVoltage = voltageValues.length > 0 ? Math.max(...voltageValues) : 700;
  const yDomainVoltage: [number, number] = [
    Math.max(0, Math.floor(minVoltage * 0.9)),
    Math.ceil(maxVoltage * 1.1) || 800,
  ];

  // Accurately compute the anomaly window on the X-axis from genuine anomaly timestamps and telemetry deviations
  const anomalyWindow = useMemo(() => {
    if (!selectedAnomalyForChart || chartData.length === 0) return null;

    const firstMs = new Date(selectedAnomalyForChart.first_detected_at).getTime();
    const lastMs = new Date(selectedAnomalyForChart.last_detected_at).getTime();

    // 1. Check points directly within [first_detected_at, last_detected_at]
    const pointsInWindow = chartData.filter((d) => {
      const ptMs = new Date(d.timestamp).getTime();
      return ptMs >= firstMs && ptMs <= lastMs;
    });

    let x1 = "";
    let x2 = "";
    let startIndex = 0;
    let endIndex = chartData.length - 1;

    if (pointsInWindow.length > 0) {
      startIndex = chartData.findIndex((d) => d.timestamp === pointsInWindow[0].timestamp);
      endIndex = chartData.findIndex((d) => d.timestamp === pointsInWindow[pointsInWindow.length - 1].timestamp);
      x1 = pointsInWindow[0].time;
      x2 = pointsInWindow[pointsInWindow.length - 1].time;
    } else {
      // 2. Identify actual physical drop in chartData
      const isVoltage = selectedAnomalyForChart.type === "voltage_droop";
      const deviatingPoints = chartData.filter((d) => {
        if (isVoltage) {
          return d.peerMedianVoltage > 150 && (d.peerMedianVoltage - d.actualVoltage) >= 30;
        }
        return d.peerMedianCurrent >= 1.5 && (d.peerMedianCurrent - d.actualCurrent) >= 1.5;
      });

      if (deviatingPoints.length > 0) {
        startIndex = chartData.findIndex((d) => d.timestamp === deviatingPoints[0].timestamp);
        endIndex = chartData.findIndex((d) => d.timestamp === deviatingPoints[deviatingPoints.length - 1].timestamp);
        x1 = deviatingPoints[0].time;
        x2 = deviatingPoints[deviatingPoints.length - 1].time;
      } else {
        // 3. Fallback: closest chart points to first_detected_at and last_detected_at
        let minDiffStart = Infinity;
        let minDiffEnd = Infinity;
        let closestStartIdx = 0;
        let closestEndIdx = chartData.length - 1;

        for (let i = 0; i < chartData.length; i++) {
          const ptMs = new Date(chartData[i].timestamp).getTime();
          const diffStart = Math.abs(ptMs - firstMs);
          const diffEnd = Math.abs(ptMs - lastMs);
          if (diffStart < minDiffStart) {
            minDiffStart = diffStart;
            closestStartIdx = i;
          }
          if (diffEnd < minDiffEnd) {
            minDiffEnd = diffEnd;
            closestEndIdx = i;
          }
        }
        startIndex = closestStartIdx;
        endIndex = closestEndIdx;
        x1 = chartData[closestStartIdx].time;
        x2 = chartData[closestEndIdx].time;
      }
    }

    // Ensure ReferenceArea has visible width across at least 2 points
    if (x1 === x2 && chartData.length > 1) {
      if (endIndex < chartData.length - 1) {
        endIndex++;
        x2 = chartData[endIndex].time;
      } else if (startIndex > 0) {
        startIndex--;
        x1 = chartData[startIndex].time;
      }
    }

    // Determine safe label position to strictly prevent SVG boundary clipping
    const isNearRightEdge = endIndex >= chartData.length - 6;
    const isNearLeftEdge = startIndex <= 5;
    const labelPosition: "insideTopRight" | "insideTopLeft" | "insideTop" = isNearRightEdge
      ? "insideTopRight"
      : isNearLeftEdge
      ? "insideTopLeft"
      : "insideTop";

    return {
      x1,
      x2,
      labelPosition,
    };
  }, [selectedAnomalyForChart, chartData]);

  return (
    <div className="space-y-6" data-testid="string-anomaly-section">
      {/* Summary KPI Bar */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Card className="border shadow-sm">
          <CardContent className="pt-4 space-y-1">
            <div className="text-xs text-muted-foreground font-medium">Actionable String Faults</div>
            <div className="text-2xl font-bold font-mono text-foreground">{actionableAnomalies.length}</div>
            <div className="text-xs text-muted-foreground">
              {disconnectedCount} disconnected, {sustainedCount} underperforming
              {curtailedCount + recurringShadowCount + overvoltageCount > 0
                ? ` · ${curtailedCount + recurringShadowCount + overvoltageCount} auto-filtered`
                : ""}
            </div>
          </CardContent>
        </Card>

        <Card className="border shadow-sm">
          <CardContent className="pt-4 space-y-1">
            <div className="text-xs text-muted-foreground font-medium">Voltage Droop Anomalies</div>
            <div className="text-2xl font-bold font-mono text-amber-600 dark:text-amber-400">
              {anomalies.filter((a) => a.type === "voltage_droop" || a.voltage_deviation_pct < -10).length}
            </div>
            <div className="text-xs text-muted-foreground">DC voltage &gt; 12% below 30d self-baseline</div>
          </CardContent>
        </Card>

        <Card className="border shadow-sm">
          <CardContent className="pt-4 space-y-1">
            <div className="text-xs text-muted-foreground font-medium">Estimated Generation Loss</div>
            <div className="text-2xl font-bold font-mono text-amber-600 dark:text-amber-400">{totalLossKwh.toFixed(1)} kWh</div>
            <div className="text-xs text-muted-foreground">Across active anomaly durations</div>
          </CardContent>
        </Card>

        <Card className="border shadow-sm">
          <CardContent className="pt-4 space-y-1">
            <div className="text-xs text-muted-foreground font-medium">Estimated Financial Impact</div>
            <div className="text-2xl font-bold font-mono text-foreground">₹{totalLossInr.toLocaleString()}</div>
            <div className="text-xs text-muted-foreground">Based on ₹7.50/kWh tariff rate</div>
          </CardContent>
        </Card>
      </div>

      {/* Filter Tabs */}
      <div className="flex items-center gap-2 flex-wrap">
        <Button
          size="sm"
          variant={typeFilter === "all" ? "default" : "outline"}
          onClick={() => setTypeFilter("all")}
          className="text-xs h-7"
        >
          All Anomalies ({anomalies.length})
        </Button>
        <Button
          size="sm"
          variant={typeFilter === "string_disconnected" ? "default" : "outline"}
          onClick={() => setTypeFilter("string_disconnected")}
          className="text-xs h-7"
        >
          Disconnected ({anomalies.filter((a) => a.type === "string_disconnected").length})
        </Button>
        <Button
          size="sm"
          variant={typeFilter === "sustained_underperformance" ? "default" : "outline"}
          onClick={() => setTypeFilter("sustained_underperformance")}
          className="text-xs h-7"
        >
          Sustained Underperformance ({anomalies.filter((a) => a.type === "sustained_underperformance").length})
        </Button>
        <Button
          size="sm"
          variant={typeFilter === "voltage_droop" ? "default" : "outline"}
          onClick={() => setTypeFilter("voltage_droop")}
          className="text-xs h-7"
        >
          Voltage Droop ({anomalies.filter((a) => a.type === "voltage_droop").length})
        </Button>
        <Button
          size="sm"
          variant={typeFilter === "mppt_curtailed" ? "default" : "outline"}
          onClick={() => setTypeFilter("mppt_curtailed")}
          className="text-xs h-7"
        >
          MPPT Curtailed ({curtailedCount})
        </Button>
        <Button
          size="sm"
          variant={typeFilter === "recurring_structural_shadow" ? "default" : "outline"}
          onClick={() => setTypeFilter("recurring_structural_shadow")}
          className="text-xs h-7"
        >
          Recurring Shadow ({recurringShadowCount})
        </Button>
        {overvoltageCount > 0 && (
          <Button
            size="sm"
            variant={typeFilter === "grid_overvoltage_derating" ? "default" : "outline"}
            onClick={() => setTypeFilter("grid_overvoltage_derating")}
            className="text-xs h-7"
          >
            Grid Overvoltage ({overvoltageCount})
          </Button>
        )}
      </div>

      {/* Anomalies Table (Desktop) + Card List (Mobile) */}
      <Card className="border shadow-sm overflow-hidden">
        <CardHeader className="pb-3 border-b bg-muted/30">
          <CardTitle className="text-sm font-semibold flex items-center justify-between gap-2">
            <span className="truncate">Detected String Anomalies &amp; Evidence</span>
            <span className="text-xs text-muted-foreground font-normal shrink-0">{filteredAnomalies.length} items</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {/* Mobile Card Layout */}
          <div className="md:hidden divide-y divide-border/70">
            {filteredAnomalies.map((anom) => (
              <div key={anom.id} className="p-3.5 space-y-2.5 bg-card">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <Badge
                        variant={
                          anom.severity === "critical"
                            ? "destructive"
                            : anom.severity === "high"
                            ? "warning"
                            : "secondary"
                        }
                        className={`text-[10px] uppercase font-bold ${
                          anom.severity === "info"
                            ? "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30"
                            : ""
                        }`}
                      >
                        {anom.severity}
                      </Badge>
                      <span className="font-bold font-mono text-xs text-foreground">
                        {anom.string_index > 0 ? `String #${anom.string_index}` : "All Strings"}
                      </span>
                      {anom.is_parallel_2p && (
                        <Badge variant="outline" className="text-[9px] px-1.5 py-0 border-indigo-400/50 text-indigo-700 dark:text-indigo-300 bg-indigo-500/10">
                          2P Parallel
                        </Badge>
                      )}
                      {anom.is_single_1p_among_2p && (
                        <Badge variant="outline" className="text-[9px] px-1.5 py-0 border-teal-400/50 text-teal-700 dark:text-teal-300 bg-teal-500/10">
                          1P Single String (vs 2P Peers)
                        </Badge>
                      )}
                    </div>
                    <div className="text-xs font-semibold text-foreground mt-1">
                      {anom.type === "inverter_offline"
                        ? "Inverter Offline"
                        : ANOMALY_TYPE_LABELS[anom.type] || anom.type.replace(/_/g, " ")}
                    </div>
                    <div className="text-[11px] text-muted-foreground font-mono truncate">
                      {anom.site_name} · {anom.inverter_name}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div
                      className={`text-sm font-bold font-mono ${
                        anom.type === "inverter_offline" || anom.deviation_pct < -15 || anom.voltage_deviation_pct < -10
                          ? "text-destructive"
                          : "text-amber-600"
                      }`}
                    >
                      {anom.type === "inverter_offline"
                        ? "OFFLINE"
                        : anom.type === "voltage_droop"
                        ? `${anom.voltage_deviation_pct}% V`
                        : anom.deviation_pct < 0
                        ? `${anom.deviation_pct.toFixed(0)}% I`
                        : `-${Math.abs(anom.deviation_pct).toFixed(0)}% I`}
                    </div>
                    <div className="text-[10px] text-muted-foreground font-mono">
                      {formatPersistence(anom.duration_mins)}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 bg-muted/40 rounded-lg p-2 text-[11px] font-mono">
                  <div>
                    <span className="text-[10px] font-sans text-muted-foreground block">Current (Actual / Peer)</span>
                    <span className="font-bold text-foreground">
                      {anom.type === "inverter_offline" ? "0 A" : `${anom.actual_current_a} A`}
                    </span>
                    <span className="text-muted-foreground">
                      {" / "}
                      {anom.type === "inverter_offline" ? "Offline" : `${anom.benchmark_current_a} A`}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] font-sans text-muted-foreground block">Voltage (Actual / Peer)</span>
                    <span className="font-bold text-foreground">
                      {anom.type === "inverter_offline" ? "0 V" : `${anom.actual_voltage_v} V`}
                    </span>
                    <span className="text-muted-foreground">
                      {" / "}
                      {anom.type === "inverter_offline" ? "Offline" : `${anom.benchmark_voltage_v} V`}
                    </span>
                  </div>
                </div>

                {(anom.explanation_notes || anom.recommended_action) && (
                  <p className="text-[11px] text-muted-foreground leading-snug">
                    {anom.explanation_notes || anom.recommended_action}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => handleOpenGraph(anom)}
                    className="h-8 text-xs gap-1.5 flex-1 text-primary"
                  >
                    <LineChart className="h-3.5 w-3.5" />
                    <span>View Graph</span>
                  </Button>
                  {anom.type !== "inverter_offline" && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setSelectedBenchmarkDetails(anom)}
                      className="h-8 px-2.5 text-xs text-muted-foreground"
                      title="Why this expected value?"
                    >
                      <HelpCircle className="h-3.5 w-3.5" />
                    </Button>
                  )}
                  {isNonDispatchAnomaly(anom.type) || anom.requires_technician === false ? (
                    <Badge variant="outline" className="text-[10px] font-medium text-muted-foreground bg-muted/40 h-8 px-2.5">
                      No Dispatch
                    </Badge>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={dispatchingId === anom.id}
                      onClick={() => handleDispatchTicket(anom)}
                      className="h-8 text-xs gap-1.5 flex-1 text-primary hover:text-primary-foreground hover:bg-primary"
                    >
                      <Wrench className="h-3 w-3" />
                      <span>{dispatchingId === anom.id ? "Creating..." : "Create Ticket"}</span>
                    </Button>
                  )}
                  {canCalibrateString(anom) && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={calibratingId === anom.id}
                      onClick={() => handleMarkNormalDesign(anom)}
                      className="h-8 text-[11px] gap-1 w-full border-emerald-500/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10"
                      title="Lock this string's current & voltage ratios as a normal physical wiring configuration"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {calibratingId === anom.id
                          ? "Calibrating..."
                          : "Mark as Normal String Configuration"}
                      </span>
                    </Button>
                  )}
                </div>
              </div>
            ))}
            {filteredAnomalies.length === 0 && (
              <div className="text-center py-8 px-4 text-xs text-muted-foreground">
                No string anomalies detected for the selected filter.
              </div>
            )}
          </div>

          {/* Desktop Table Layout */}
          <div className="hidden md:block overflow-x-auto">
          <Table className="text-xs">
            <TableHeader className="bg-muted/50 uppercase tracking-wider font-semibold">
              <TableRow>
                <TableHead>Severity</TableHead>
                <TableHead>Location & Inverter</TableHead>
                <TableHead>Channel</TableHead>
                <TableHead>Anomaly Type</TableHead>
                <TableHead className="text-right">Current (I / I_exp)</TableHead>
                <TableHead className="text-right">Voltage (V / V_exp)</TableHead>
                <TableHead className="text-right">Deviation</TableHead>
                <TableHead className="text-right">Persistence</TableHead>
                <TableHead className="text-center">Visual Proof</TableHead>
                <TableHead>Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredAnomalies.map((anom) => (
                <TableRow key={anom.id} className="hover:bg-muted/30">
                  <TableCell>
                    <Badge 
                      variant={
                        anom.severity === "critical" 
                          ? "destructive" 
                          : anom.severity === "high" 
                          ? "warning" 
                          : "secondary"
                      }
                      className={`text-[10px] uppercase font-bold ${
                        anom.severity === "info"
                          ? "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30"
                          : ""
                      }`}
                    >
                      {anom.severity}
                    </Badge>
                  </TableCell>
                  <TableCell className="font-semibold">
                    <div>{anom.site_name}</div>
                    <div className="text-[10px] text-muted-foreground font-mono">{anom.inverter_name}</div>
                  </TableCell>
                  <TableCell className="font-bold font-mono">
                    <div>{anom.string_index > 0 ? `String #${anom.string_index}` : "All Strings"}</div>
                    {anom.is_parallel_2p && (
                      <Badge variant="outline" className="text-[9px] mt-0.5 px-1.5 py-0 border-indigo-400/50 text-indigo-700 dark:text-indigo-300 bg-indigo-500/10 font-sans">
                        2P Parallel Input
                      </Badge>
                    )}
                    {anom.is_single_1p_among_2p && (
                      <Badge variant="outline" className="text-[9px] mt-0.5 px-1.5 py-0 border-teal-400/50 text-teal-700 dark:text-teal-300 bg-teal-500/10 font-sans">
                        1P Single String (vs 2P Peers)
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="font-semibold text-foreground flex items-center gap-1.5 flex-wrap">
                      {anom.type === "inverter_offline" ? (
                        <span className="text-destructive font-bold flex items-center gap-1">
                          <Zap className="h-3.5 w-3.5 fill-destructive" /> Inverter Offline
                        </span>
                      ) : (
                        <span>{ANOMALY_TYPE_LABELS[anom.type] || anom.type.replace(/_/g, " ")}</span>
                      )}
                      {anom.ac_overvoltage_v && anom.ac_overvoltage_v > 253 && (
                        <Badge variant="outline" className="text-[9px] px-1.5 py-0 border-amber-400 text-amber-700 dark:text-amber-300 font-mono">
                          AC {anom.ac_overvoltage_v}V
                        </Badge>
                      )}
                    </div>
                    <div className="text-[10px] text-muted-foreground break-words leading-tight max-w-[300px] mt-0.5">
                      {anom.explanation_notes || anom.recommended_action}
                    </div>
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    <div className="font-bold text-foreground">{anom.type === "inverter_offline" ? "0 A" : `${anom.actual_current_a} A`}</div>
                    <div className="text-[10px] text-muted-foreground flex items-center justify-end gap-1">
                      <span>{anom.type === "inverter_offline" ? "Offline" : `Median: ${anom.benchmark_current_a} A`}</span>
                      {anom.type !== "inverter_offline" && (
                        <button 
                          onClick={() => setSelectedBenchmarkDetails(anom)} 
                          className="text-primary hover:underline focus:outline-none"
                          title="Why this expected value?"
                        >
                          <HelpCircle className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    <div className="font-bold text-foreground">{anom.type === "inverter_offline" ? "0 V" : `${anom.actual_voltage_v} V`}</div>
                    <div className="text-[10px] text-muted-foreground">
                      {anom.type === "inverter_offline" ? "Offline" : `Median: ${anom.benchmark_voltage_v} V`}
                    </div>
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    <span className={`font-bold ${anom.type === "inverter_offline" || anom.deviation_pct < -15 || anom.voltage_deviation_pct < -10 ? "text-destructive" : "text-amber-600"}`}>
                      {anom.type === "inverter_offline"
                        ? "OFFLINE"
                        : anom.type === "voltage_droop"
                        ? `${anom.voltage_deviation_pct}% V`
                        : anom.deviation_pct < 0
                        ? `${anom.deviation_pct.toFixed(0)}% I`
                        : `-${Math.abs(anom.deviation_pct).toFixed(0)}% I`}
                    </span>
                  </TableCell>
                  <TableCell className="text-right font-mono">{anom.duration_mins}m</TableCell>
                  <TableCell className="text-center">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleOpenGraph(anom)}
                      className="h-7 text-[11px] gap-1 text-primary hover:bg-primary/10"
                    >
                      <LineChart className="h-3.5 w-3.5" />
                      <span>View Graph</span>
                    </Button>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col items-start gap-1.5">
                      {isNonDispatchAnomaly(anom.type) || anom.requires_technician === false ? (
                        <Badge variant="outline" className="text-[10px] font-medium text-muted-foreground bg-muted/40">
                          No Dispatch Needed
                        </Badge>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={dispatchingId === anom.id}
                          onClick={() => handleDispatchTicket(anom)}
                          className="h-7 text-xs gap-1 text-primary hover:text-primary-foreground hover:bg-primary"
                        >
                          <Wrench className="h-3 w-3" />
                          <span>{dispatchingId === anom.id ? "Creating..." : "Create Ticket"}</span>
                        </Button>
                      )}
                      {canCalibrateString(anom) && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={calibratingId === anom.id}
                          onClick={() => handleMarkNormalDesign(anom)}
                          className="h-6 px-2 text-[10px] gap-1 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10"
                          title="Permanently calibrate this string's physical ratio as normal design"
                        >
                          <CheckCircle2 className="h-3 w-3 shrink-0" />
                          <span>
                            {calibratingId === anom.id
                              ? "Saving..."
                              : "Mark as Normal Design"}
                          </span>
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
              {filteredAnomalies.length === 0 && (
                <TableRow>
                  <TableCell colSpan={10} className="text-center py-8 text-muted-foreground">
                    No string anomalies detected for the selected filter.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          </div>
        </CardContent>
      </Card>

      {/* Visual Chart Evidence Modal */}
      <Dialog open={!!selectedAnomalyForChart} onOpenChange={(open) => !open && setSelectedAnomalyForChart(null)}>
        <DialogContent className="w-[calc(100vw-0.75rem)] sm:w-[95vw] max-w-4xl sm:max-w-4xl max-h-[92dvh] overflow-y-auto overflow-x-hidden overscroll-contain p-3.5 sm:p-6 gap-3 sm:gap-4">
          {selectedAnomalyForChart && (
            <div className="space-y-3 sm:space-y-4 min-w-0">
              <DialogHeader className="text-left pr-8 space-y-1.5">
                <DialogTitle className="text-sm sm:text-base flex flex-wrap items-center gap-2 leading-snug">
                  <span className="font-semibold text-foreground break-words">
                    {selectedAnomalyForChart.inverter_name} — String #{selectedAnomalyForChart.string_index}
                  </span>
                  {selectedAnomalyForChart.is_parallel_2p && (
                    <Badge variant="outline" className="text-[10px] border-indigo-400/50 text-indigo-700 dark:text-indigo-300 bg-indigo-500/10">
                      2P Parallel Input
                    </Badge>
                  )}
                  {selectedAnomalyForChart.is_single_1p_among_2p && (
                    <Badge variant="outline" className="text-[10px] border-teal-400/50 text-teal-700 dark:text-teal-300 bg-teal-500/10">
                      1P Single String (vs 2P Peers)
                    </Badge>
                  )}
                  <Badge
                    variant={selectedAnomalyForChart.severity === "critical" ? "destructive" : "warning"}
                    className="text-[10px] sm:text-xs uppercase font-mono tracking-wider"
                  >
                    {selectedAnomalyForChart.type.replace(/_/g, " ")}
                  </Badge>
                </DialogTitle>
                <DialogDescription className="text-[11px] sm:text-xs text-muted-foreground">
                  String telemetry compared against peer-string median and historical baselines.
                </DialogDescription>
              </DialogHeader>

              {/* Responsive Graph Controls Toolbar */}
              <div className="flex flex-wrap items-center gap-2">
                {/* Time Window Focus Toggle */}
                <div className="flex items-center bg-muted p-0.5 rounded-md border text-[11px]">
                  <button
                    type="button"
                    onClick={() => setChartTimeWindow("focused")}
                    className={`px-2 py-1 font-medium rounded transition-colors ${chartTimeWindow === "focused" ? "bg-background text-foreground shadow-sm font-semibold" : "text-muted-foreground hover:text-foreground"}`}
                    title="Focused 24-hour diurnal window centered on the anomaly incident"
                  >
                    24h
                  </button>
                  <button
                    type="button"
                    onClick={() => setChartTimeWindow("3d")}
                    className={`px-2 py-1 font-medium rounded transition-colors ${chartTimeWindow === "3d" ? "bg-background text-foreground shadow-sm font-semibold" : "text-muted-foreground hover:text-foreground"}`}
                    title="3-day window surrounding the anomaly incident"
                  >
                    3 Days
                  </button>
                  <button
                    type="button"
                    onClick={() => setChartTimeWindow("all")}
                    className={`px-2 py-1 font-medium rounded transition-colors ${chartTimeWindow === "all" ? "bg-background text-foreground shadow-sm font-semibold" : "text-muted-foreground hover:text-foreground"}`}
                    title="Show all recorded telemetry history (up to 30 days)"
                  >
                    All History
                  </button>
                </div>

                {/* Daylight filter toggle */}
                <div className="flex items-center bg-muted p-0.5 rounded-md border text-[11px]">
                  <button
                    type="button"
                    onClick={() => setDaylightFilter(true)}
                    className={`px-2 py-1 font-medium rounded transition-colors ${daylightFilter ? "bg-background text-foreground shadow-sm font-semibold" : "text-muted-foreground hover:text-foreground"}`}
                    title="Show daylight operating hours only (06:00–19:00 IST, excludes night 0V/0A drops)"
                  >
                    Daylight
                  </button>
                  <button
                    type="button"
                    onClick={() => setDaylightFilter(false)}
                    className={`px-2 py-1 font-medium rounded transition-colors ${!daylightFilter ? "bg-background text-foreground shadow-sm font-semibold" : "text-muted-foreground hover:text-foreground"}`}
                    title="Show full 24h day/night cycle including overnight readings"
                  >
                    24h All
                  </button>
                </div>

                {/* Metric Mode Toggle */}
                <div className="flex items-center bg-muted p-0.5 rounded-md border text-[11px]">
                  <button
                    type="button"
                    onClick={() => setChartMetricMode("current")}
                    className={`px-2 py-1 font-medium rounded transition-colors ${chartMetricMode === "current" ? "bg-background text-foreground shadow-sm font-semibold" : "text-muted-foreground hover:text-foreground"}`}
                  >
                    Current (A)
                  </button>
                  <button
                    type="button"
                    onClick={() => setChartMetricMode("voltage")}
                    className={`px-2 py-1 font-medium rounded transition-colors ${chartMetricMode === "voltage" ? "bg-background text-foreground shadow-sm font-semibold" : "text-muted-foreground hover:text-foreground"}`}
                  >
                    Voltage (V)
                  </button>
                </div>
              </div>

              {/* Crystal Clear Anomaly Metrics Bar */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 bg-muted/40 p-2.5 sm:p-3 rounded-xl border border-border/60 text-xs">
                <div className="bg-card/70 p-2 sm:p-2.5 rounded-lg border border-border/40 space-y-0.5">
                  <span className="text-muted-foreground block text-[10px] font-semibold uppercase tracking-wider">
                    {chartMetricMode === "current" ? "Actual Current" : "Actual Voltage"}
                  </span>
                  <span className={`text-sm sm:text-base font-bold font-mono ${chartMetricMode === "current" ? "text-rose-600 dark:text-rose-400" : "text-sky-600 dark:text-sky-400"}`}>
                    {chartMetricMode === "current" ? `${selectedAnomalyForChart.actual_current_a} A` : `${selectedAnomalyForChart.actual_voltage_v} V`}
                  </span>
                </div>

                <div className="bg-card/70 p-2 sm:p-2.5 rounded-lg border border-border/40 space-y-0.5">
                  <span className="text-muted-foreground block text-[10px] font-semibold uppercase tracking-wider">
                    Peer Median
                  </span>
                  <span className="text-sm sm:text-base font-bold font-mono text-emerald-600 dark:text-emerald-400">
                    {chartMetricMode === "current" ? `${selectedAnomalyForChart.benchmark_current_a} A` : `${selectedAnomalyForChart.benchmark_voltage_v} V`}
                  </span>
                </div>

                <div className="bg-card/70 p-2 sm:p-2.5 rounded-lg border border-border/40 space-y-0.5">
                  <span className="text-muted-foreground block text-[10px] font-semibold uppercase tracking-wider">
                    Self Baseline
                  </span>
                  <span className="text-sm sm:text-base font-bold font-mono text-violet-600 dark:text-violet-400">
                    {chartMetricMode === "current"
                      ? (selectedAnomalyForChart.historical_current_a > 0 ? `${selectedAnomalyForChart.historical_current_a} A` : "N/A")
                      : (selectedAnomalyForChart.historical_voltage_v > 0 ? `${selectedAnomalyForChart.historical_voltage_v} V` : "N/A")}
                  </span>
                </div>

                <div className="bg-card/70 p-2 sm:p-2.5 rounded-lg border border-border/40 space-y-0.5">
                  <span className="text-muted-foreground block text-[10px] font-semibold uppercase tracking-wider">
                    Peer Deviation
                  </span>
                  <span className="text-sm sm:text-base font-bold font-mono text-rose-600 dark:text-rose-400">
                    {selectedAnomalyForChart.deviation_pct}%
                  </span>
                </div>

                <div className="bg-card/70 p-2 sm:p-2.5 rounded-lg border border-border/40 space-y-0.5 col-span-2 sm:col-span-1">
                  <span className="text-muted-foreground block text-[10px] font-semibold uppercase tracking-wider">
                    Persistence
                  </span>
                  <span className="text-sm sm:text-base font-bold font-mono text-foreground">
                    {formatPersistence(selectedAnomalyForChart.duration_mins)}
                  </span>
                </div>
              </div>

              {/* Active Incident Window Context Banner */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 px-3 py-2 bg-rose-500/10 border border-rose-500/20 rounded-md text-[11px] sm:text-xs">
                <div className="flex items-start sm:items-center gap-2 min-w-0">
                  <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse shrink-0 mt-1 sm:mt-0" />
                  <span className="font-semibold text-rose-600 dark:text-rose-400 break-words">
                    Window: {formatDateTime(selectedAnomalyForChart.first_detected_at)} → {formatDateTime(selectedAnomalyForChart.last_detected_at)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-muted-foreground font-mono text-[10px] sm:text-[11px]">
                  {loadingHistory ? (
                    <span className="animate-pulse text-primary">Loading {chartTimeWindow === "all" ? "30d history" : chartTimeWindow === "3d" ? "3-day" : "24h"} telemetry...</span>
                  ) : chartData.length > 0 ? (
                    <span>
                      <strong className="text-foreground">{chartData.length}</strong> pts · {daylightFilter ? "Daylight" : "24h"}
                    </span>
                  ) : null}
                  <span>
                    Duration: <strong className="text-foreground">{formatPersistence(selectedAnomalyForChart.duration_mins)}</strong>
                  </span>
                </div>
              </div>

              {/* Chart Overlay (touch-pan-y allows smooth vertical mobile scrolling over the chart) */}
              <div className="w-full pt-1 h-[250px] sm:h-[320px] min-h-[250px] sm:min-h-[320px] touch-pan-y">
                {loadingHistory && chartData.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-xs text-muted-foreground animate-pulse">
                    Fetching recorded inverter telemetry...
                  </div>
                ) : chartData.length === 0 || (chartMetricMode === "current" ? currentValues.length === 0 : voltageValues.length === 0) ? (
                  <div className="flex flex-col items-center justify-center h-full text-center p-6 bg-muted/20 border border-dashed rounded-lg">
                    <Info className="h-8 w-8 text-muted-foreground mb-2" />
                    <p className="text-sm font-semibold text-foreground">No Timeseries Telemetry Available</p>
                    <p className="text-xs text-muted-foreground max-w-sm mt-1">
                      No string telemetry points were recorded for this channel during the active observation window.
                    </p>
                  </div>
                ) : chartMounted ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <ReLineChart
                      key={`${selectedAnomalyForChart.id}-${chartMetricMode}-${daylightFilter}-${chartTimeWindow}`}
                      data={chartData}
                      margin={{ top: 12, right: 12, left: -6, bottom: 4 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" opacity={0.25} />
                      <XAxis dataKey="time" tick={{ fontSize: 10 }} interval="preserveStartEnd" minTickGap={24} />
                      <YAxis
                        width={46}
                        domain={chartMetricMode === "current" ? yDomainCurrent : yDomainVoltage}
                        unit={chartMetricMode === "current" ? "A" : "V"}
                        tick={{ fontSize: 10 }}
                      />
                      <Tooltip
                        contentStyle={{ backgroundColor: "#0f172a", borderColor: "#334155", color: "#f8fafc", fontSize: "11px", borderRadius: "8px", maxWidth: "240px" }}
                        formatter={(val: any, name: any) => {
                          if (val === undefined || val === null) return ["--", name];
                          return [`${Number(val).toFixed(2)} ${chartMetricMode === "current" ? "A" : "V"}`, name];
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: "11px", paddingTop: "6px" }} />
                      {anomalyWindow && (
                        <ReferenceArea
                          x1={anomalyWindow.x1}
                          x2={anomalyWindow.x2}
                          fill="rgba(239, 68, 68, 0.12)"
                          stroke="rgba(239, 68, 68, 0.4)"
                          label={{
                            value: "Anomaly",
                            fill: "#ef4444",
                            fontSize: 10,
                            position: anomalyWindow.labelPosition,
                            offset: 6,
                          }}
                        />
                      )}
                      {chartMetricMode === "current" && (
                        <Line
                          key="actualCurrent"
                          type="monotone"
                          dataKey="actualCurrent"
                          name={`String #${selectedAnomalyForChart.string_index} (Actual)`}
                          stroke="#ef4444"
                          strokeWidth={2.5}
                          dot={false}
                          activeDot={{ r: 5, fill: "#ef4444" }}
                          isAnimationActive={false}
                        />
                      )}
                      {chartMetricMode === "current" && (
                        <Line
                          key="peerMedianCurrent"
                          type="monotone"
                          dataKey="peerMedianCurrent"
                          name="Peer Median"
                          stroke="#10b981"
                          strokeWidth={2}
                          strokeDasharray="4 4"
                          dot={false}
                          activeDot={{ r: 4, fill: "#10b981" }}
                          isAnimationActive={false}
                        />
                      )}
                      {chartMetricMode === "current" && (selectedAnomalyForChart.historical_current_a ?? 0) > 0 && (
                        <Line
                          key="historicalCurrent"
                          type="monotone"
                          dataKey="historicalCurrent"
                          name="Self Baseline"
                          stroke="#8b5cf6"
                          strokeWidth={1.5}
                          strokeDasharray="2 2"
                          dot={false}
                          activeDot={{ r: 4, fill: "#8b5cf6" }}
                          isAnimationActive={false}
                        />
                      )}
                      {chartMetricMode === "voltage" && (
                        <Line
                          key="actualVoltage"
                          type="monotone"
                          dataKey="actualVoltage"
                          name={`String #${selectedAnomalyForChart.string_index} (Actual)`}
                          stroke="#3b82f6"
                          strokeWidth={2.5}
                          dot={false}
                          activeDot={{ r: 5, fill: "#3b82f6" }}
                          isAnimationActive={false}
                        />
                      )}
                      {chartMetricMode === "voltage" && (
                        <Line
                          key="peerMedianVoltage"
                          type="monotone"
                          dataKey="peerMedianVoltage"
                          name="Peer Median"
                          stroke="#10b981"
                          strokeWidth={2}
                          strokeDasharray="4 4"
                          dot={false}
                          activeDot={{ r: 4, fill: "#10b981" }}
                          isAnimationActive={false}
                        />
                      )}
                      {chartMetricMode === "voltage" && (selectedAnomalyForChart.historical_voltage_v ?? 0) > 0 && (
                        <Line
                          key="historicalVoltage"
                          type="monotone"
                          dataKey="historicalVoltage"
                          name="Self Baseline"
                          stroke="#8b5cf6"
                          strokeWidth={1.5}
                          strokeDasharray="2 2"
                          dot={false}
                          activeDot={{ r: 4, fill: "#8b5cf6" }}
                          isAnimationActive={false}
                        />
                      )}
                    </ReLineChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-full flex items-center justify-center text-xs text-muted-foreground">
                    Loading recorded telemetry graph...
                  </div>
                )}
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-primary/5 p-3 rounded-md border border-primary/20 text-xs">
                <div className="space-y-0.5 min-w-0">
                  <div className="font-semibold text-primary">O&amp;M Engineer Diagnosis:</div>
                  <div className="text-foreground leading-snug break-words">{selectedAnomalyForChart.recommended_action}</div>
                </div>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                  {canCalibrateString(selectedAnomalyForChart) && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={calibratingId === selectedAnomalyForChart.id}
                      onClick={() => handleMarkNormalDesign(selectedAnomalyForChart)}
                      className="w-full sm:w-auto shrink-0 h-8 text-xs gap-1.5 border-emerald-500/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10"
                      title="Lock this string's current and voltage ratios as a normal physical wiring configuration"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {calibratingId === selectedAnomalyForChart.id
                          ? "Calibrating..."
                          : "Mark as Normal String Configuration"}
                      </span>
                    </Button>
                  )}
                  {onNavigateToTab && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        const isVoltage = selectedAnomalyForChart.type === "voltage_droop";
                        const targetMetric: "voltage_v" | "current_a" = isVoltage ? "voltage_v" : "current_a";
                        onNavigateToTab("multi-string", {
                          inverterId: selectedAnomalyForChart.inverter_id,
                          metric: targetMetric,
                          stringIndex: selectedAnomalyForChart.string_index,
                        });
                        setSelectedAnomalyForChart(null);
                      }}
                      className="w-full sm:w-auto shrink-0 h-8 text-xs gap-1 border-primary/30 text-primary hover:bg-primary hover:text-primary-foreground"
                    >
                      <span>Inspect in Multi-String Analytics</span>
                      <ArrowRight className="h-3 w-3" />
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Benchmark Methodology Details Modal */}
      <Dialog open={!!selectedBenchmarkDetails} onOpenChange={(open) => !open && setSelectedBenchmarkDetails(null)}>
        <DialogContent className="max-w-md">
          {selectedBenchmarkDetails && (
            <>
              <DialogHeader>
                <DialogTitle className="text-base flex items-center gap-2">
                  <Info className="h-4 w-4 text-primary" />
                  <span>Why this Expected Value?</span>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  Canonical benchmarking methodology for String #{selectedBenchmarkDetails.string_index} on {selectedBenchmarkDetails.inverter_name}.
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-3 text-xs pt-1">
                <div className="p-2.5 rounded bg-muted/50 border space-y-1">
                  <div className="font-semibold text-foreground">Benchmarking Dimension</div>
                  <div className="text-muted-foreground">{selectedBenchmarkDetails.benchmark_methodology}</div>
                </div>

                <div className="p-2.5 rounded bg-muted/50 border space-y-1">
                  <div className="font-semibold text-foreground">Peer Population Included</div>
                  <div className="text-muted-foreground font-mono">
                    Strings {selectedBenchmarkDetails.peer_strings_included.join(", ")}
                  </div>
                </div>

                <div className="p-2.5 rounded bg-muted/50 border space-y-1">
                  <div className="font-semibold text-foreground">Exclusion Criteria / Rationale</div>
                  <div className="text-muted-foreground">
                    {selectedBenchmarkDetails.exclusion_reason || "None"}
                  </div>
                </div>

                <div className="p-2.5 rounded bg-muted/50 border space-y-1">
                  <div className="font-semibold text-foreground">Calculation Window</div>
                  <div className="text-muted-foreground">Rolling 60-minute active generation period</div>
                </div>

                <div className="p-2.5 rounded bg-muted/50 border space-y-1">
                  <div className="font-semibold text-foreground">Deviation Formula</div>
                  <div className="text-muted-foreground font-mono">
                    Deviation % = ((Measured Current - Peer Median) / Peer Median) * 100%
                  </div>
                </div>
              </div>

              <DialogFooter className="pt-2 border-t">
                <Button size="sm" variant="outline" onClick={() => setSelectedBenchmarkDetails(null)} className="text-xs">
                  Close
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

