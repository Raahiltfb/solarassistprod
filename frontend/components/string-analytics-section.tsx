"use client";

import { useState, useEffect } from "react";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend, ReferenceDot } from "recharts";
import { format, parseISO, subDays, startOfDay, endOfDay, isSameDay } from "date-fns";
import { createClient } from "@/lib/supabase/client";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { MiniCalendarPicker } from "@/components/ui/mini-calendar-picker";
import { AlertTriangle, ShieldAlert } from "lucide-react";
import { StringAnomaly } from "@/lib/string-anomaly-engine";

const STRING_COLORS = [
  "#3b82f6", // Blue
  "#eab308", // Yellow
  "#10b981", // Green
  "#ec4899", // Pink
  "#f97316", // Orange
  "#8b5cf6", // Purple
  "#06b6d4", // Cyan
  "#ef4444", // Red
  "#a855f7", // Violet
  "#14b8a6", // Teal
  "#f43f5e", // Rose
  "#6366f1", // Indigo
  "#84cc16", // Lime
  "#e11d48", // Crimson
  "#4f46e5"  // Royal Blue
];

interface StringAnalyticsSectionProps {
  inverters: any[];
  anomalies?: StringAnomaly[];
  initialInverterId?: string;
  initialMetric?: "voltage_v" | "current_a" | "power_kw";
  targetStringIndex?: number;
}

export function StringAnalyticsSection({
  inverters,
  anomalies = [],
  initialInverterId,
  initialMetric,
  targetStringIndex,
}: StringAnalyticsSectionProps) {
  const sb = createClient();

  const [selectedInvId, setSelectedInvId] = useState<string>(
    initialInverterId && inverters.some((i) => i.id === initialInverterId)
      ? initialInverterId
      : inverters[0]?.id || ""
  );
  const [strings, setStrings] = useState<any[]>([]);
  const [selectedStrIds, setSelectedStrIds] = useState<string[]>([]);
  
  const [startDate, setStartDate] = useState<Date>(startOfDay(new Date()));
  const [endDate, setEndDate] = useState<Date>(endOfDay(new Date()));

  const [telemetry, setTelemetry] = useState<any[]>([]);
  const [metric, setMetric] = useState<"voltage_v" | "current_a" | "power_kw">(
    initialMetric || "current_a"
  );
  const [loading, setLoading] = useState<boolean>(false);

  // Synchronize state when navigating or when inverters change
  useEffect(() => {
    if (initialInverterId && inverters.some((i) => i.id === initialInverterId)) {
      setSelectedInvId(initialInverterId);
    } else if (inverters.length > 0 && (!selectedInvId || !inverters.some((i) => i.id === selectedInvId))) {
      setSelectedInvId(inverters[0].id);
    } else if (inverters.length === 0) {
      setSelectedInvId("");
      setStrings([]);
      setSelectedStrIds([]);
      setTelemetry([]);
    }
  }, [initialInverterId, inverters, selectedInvId]);

  useEffect(() => {
    if (initialMetric) {
      setMetric(initialMetric);
    } else if (
      invAnomalies.length > 0 &&
      invAnomalies.every((a) => a.type === "voltage_droop")
    ) {
      setMetric("voltage_v");
    }
  }, [initialMetric, selectedInvId]);

  // Filter active anomalies for the currently selected inverter
  const invAnomalies = (anomalies || []).filter(
    (a) => a.inverter_id === selectedInvId && (a.status === "active" || !a.status)
  );

  const stringAnomalyMap = new Map<number, StringAnomaly>();
  for (const a of invAnomalies) {
    stringAnomalyMap.set(Number(a.string_index), a);
  }

  // Fetch strings when inverter changes - Enforcing strict numeric sorting
  useEffect(() => {
    if (!selectedInvId) return;
    async function loadStrings() {
      const { data } = await sb
        .from("strings")
        .select("id, string_index")
        .eq("inverter_id", selectedInvId);
      
      // Enforce strict numeric sorting on string_index (ascending)
      const strList = (data ?? []).sort((a, b) => Number(a.string_index) - Number(b.string_index));
      setStrings(strList);
      
      if (strList.length > 0) {
        // Select all strings by default for comprehensive monitoring
        setSelectedStrIds(strList.map((s) => s.id));
      } else {
        setSelectedStrIds([]);
      }
    }
    loadStrings();
  }, [selectedInvId]);

  // Fetch string telemetry when string or date range changes
  useEffect(() => {
    if (selectedStrIds.length === 0) {
      setTelemetry([]);
      return;
    }
    async function loadTelemetry() {
      setLoading(true);
      try {
        const { data } = await sb
          .from("string_telemetry")
          .select("timestamp, string_id, voltage_v, current_a, power_kw")
          .in("string_id", selectedStrIds)
          .gte("timestamp", startDate.toISOString())
          .lte("timestamp", endDate.toISOString())
          .order("timestamp", { ascending: true });

        setTelemetry(data ?? []);
      } catch (err) {
        console.error("Failed to load string telemetry:", err);
      }
      setLoading(false);
    }
    loadTelemetry();
  }, [selectedStrIds, startDate, endDate]);

  const defaultMetrics = [
    { key: "voltage_v", label: "Voltage", unit: "V" },
    { key: "current_a", label: "Current", unit: "A" },
    { key: "power_kw", label: "Power", unit: "kW" }
  ];

  const activeMetricConfig = defaultMetrics.find((m) => m.key === metric) || defaultMetrics[0];

  // Group telemetry records by timestamp for Recharts overlay + keep full V/I/P lookup for multi-metric tooltips
  const timeMap = new Map<string, Record<string, number | null>>();
  const fullPointMap = new Map<string, { current_a: number | null; voltage_v: number | null; power_kw: number | null }>();
  for (const r of telemetry) {
    const strObj = strings.find((s) => s.id === r.string_id);
    if (!strObj) continue;
    
    const label = `String #${strObj.string_index}`;
    const existing = timeMap.get(r.timestamp) ?? {};
    existing[label] = r[metric] !== null && r[metric] !== undefined ? Number(r[metric]) : null;
    timeMap.set(r.timestamp, existing);
    fullPointMap.set(`${r.timestamp}::${label}`, {
      current_a: r.current_a !== null && r.current_a !== undefined ? Number(r.current_a) : null,
      voltage_v: r.voltage_v !== null && r.voltage_v !== undefined ? Number(r.voltage_v) : null,
      power_kw: r.power_kw !== null && r.power_kw !== undefined ? Number(r.power_kw) : null,
    });
  }

  const chartData = Array.from(timeMap.entries()).map(([timestamp, values]) => ({
    timestamp,
    ...values
  })).sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  // Find selected strings for display line elements
  const selectedStringsInfo = strings.filter((s) => selectedStrIds.includes(s.id));

  // Determine if there are actual valid numeric data points to plot on the chart
  const hasValidData =
    chartData.length > 0 &&
    selectedStringsInfo.length > 0 &&
    chartData.some((row) =>
      selectedStringsInfo.some((s) => {
        const val = (row as any)[`String #${s.string_index}`];
        return typeof val === "number" && !isNaN(val);
      })
    );

  const toggleStringSelection = (id: string) => {
    setSelectedStrIds((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]
    );
  };

  const selectAllStrings = () => {
    setSelectedStrIds(strings.map((s) => s.id));
  };

  const clearStringSelection = () => {
    setSelectedStrIds([]);
  };

  // Identify healthy baseline strings on this inverter (strings that are not flagged as anomalous)
  const healthyStrings = strings.filter((s) => !stringAnomalyMap.has(Number(s.string_index)));
  const healthyKeys = healthyStrings.map((s) => `String #${s.string_index}`);

  const focusIssueStrings = () => {
    const issueIds = strings
      .filter((s) => stringAnomalyMap.has(Number(s.string_index)))
      .map((s) => s.id);
    // Also include the first healthy string so users can visually see the reference line!
    const firstHealthy = healthyStrings[0];
    const targetIds = firstHealthy ? [...issueIds, firstHealthy.id] : issueIds;
    if (targetIds.length > 0) {
      setSelectedStrIds(targetIds);
    }
  };

  // For each flagged string, locate the point of worst deviation vs. the healthy peer baseline
  const [hoveredMarker, setHoveredMarker] = useState<string | null>(null);
  const anomalyMarkers = selectedStringsInfo
    .filter((s) => stringAnomalyMap.has(Number(s.string_index)))
    .map((s) => {
      const key = `String #${s.string_index}`;
      const anomaly = stringAnomalyMap.get(Number(s.string_index))!;

      // Metric relevance check:
      // Current-based anomalies show when metric is current_a or power_kw
      // Voltage-based anomalies show when metric is voltage_v or power_kw
      const isVoltageAnomaly = anomaly.type === "voltage_droop";
      if (metric === "voltage_v" && !isVoltageAnomaly) return null;
      if (metric === "current_a" && isVoltageAnomaly) return null;

      const firstMs = new Date(anomaly.first_detected_at).getTime();
      const lastMs = new Date(anomaly.last_detected_at).getTime();

      let worstInWindow: { timestamp: string; value: number; peer: number; gap: number } | null = null;
      let worstOverall: { timestamp: string; value: number; peer: number; gap: number } | null = null;

      for (const row of chartData as any[]) {
        const v = row[key];
        if (typeof v !== "number") continue;

        // Determine baseline:
        // Priority 1: Median of healthy sister strings at this timestamp
        const healthyValues = healthyKeys
          .map((k) => row[k])
          .filter((val) => typeof val === "number" && (metric === "voltage_v" ? val > 50 : val > 0.2)) as number[];

        let peer = 0;
        if (healthyValues.length > 0) {
          healthyValues.sort((a, b) => a - b);
          const mid = Math.floor(healthyValues.length / 2);
          peer = healthyValues.length % 2 ? healthyValues[mid] : (healthyValues[mid - 1] + healthyValues[mid]) / 2;
        } else {
          // Priority 2: Other selected strings excluding self
          const otherValues = Object.entries(row)
            .filter(([k, val]) => k !== "timestamp" && k !== key && typeof val === "number" && (metric === "voltage_v" ? (val as number) > 50 : (val as number) > 0.2))
            .map(([, val]) => val as number)
            .sort((a, b) => a - b);
          if (otherValues.length > 0) {
            const mid = Math.floor(otherValues.length / 2);
            peer = otherValues.length % 2 ? otherValues[mid] : (otherValues[mid - 1] + otherValues[mid]) / 2;
          } else {
            // Priority 3: Anomaly benchmark value
            peer = metric === "voltage_v" ? anomaly.benchmark_voltage_v : anomaly.benchmark_current_a;
          }
        }

        // Active solar generation threshold to avoid dusk/dawn/night jitter:
        const isActiveGen = metric === "voltage_v" ? peer >= 150 : metric === "power_kw" ? peer >= 0.5 : peer >= 1.5;
        if (!isActiveGen) continue;

        const gap = peer - v;
        if (gap <= 0) continue;

        const rowMs = new Date(row.timestamp).getTime();
        const isInWindow = rowMs >= firstMs && rowMs <= lastMs;

        if (isInWindow) {
          if (!worstInWindow || gap > worstInWindow.gap) {
            worstInWindow = { timestamp: row.timestamp, value: v, peer, gap };
          }
        } else {
          if (!worstOverall || gap > worstOverall.gap) {
            worstOverall = { timestamp: row.timestamp, value: v, peer, gap };
          }
        }
      }

      const targetPoint = worstInWindow || worstOverall;
      if (!targetPoint) return null;

      return {
        id: s.id,
        stringIndex: s.string_index,
        anomaly,
        ...targetPoint,
        pct: targetPoint.peer > 0 ? (targetPoint.gap / targetPoint.peer) * 100 : 0,
        color: anomaly.severity === "critical" || anomaly.type === "string_disconnected" ? "#ef4444" : "#f59e0b",
      };
    })
    .filter(Boolean) as Array<{
      id: string; stringIndex: number; anomaly: StringAnomaly; timestamp: string;
      value: number; peer: number; gap: number; pct: number; color: string;
    }>;
  const activeMarker = anomalyMarkers.find((m) => m.id === hoveredMarker) || null;

  return (
    <div className="space-y-4 min-w-0" data-testid="string-diagnostics-section">
      <div className="flex flex-col gap-3 bg-accent/30 p-3 sm:p-4 rounded-xl border border-border/40">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="w-full sm:w-[240px]">
            <Select value={selectedInvId} onValueChange={setSelectedInvId}>
              <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select inverter" /></SelectTrigger>
              <SelectContent>
                {inverters.map((inv) => (
                  <SelectItem key={inv.id} value={inv.id}>
                    SN: {inv.serial_number || inv.oem_device_id} ({inv.model})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {targetStringIndex !== undefined && (
              <Badge variant="outline" className="text-[11px] bg-primary/10 text-primary border-primary/30">
                Focus: String #{targetStringIndex} ({metric === "voltage_v" ? "Voltage" : "Current"})
              </Badge>
            )}
            <MiniCalendarPicker
              startDate={startDate}
              endDate={endDate}
              onChange={(start, end) => {
                setStartDate(start);
                setEndDate(end);
              }}
            />
          </div>
        </div>

        {strings.length > 0 && (
          <div className="bg-card/65 p-2.5 sm:px-3 sm:py-2 rounded-lg border border-border/50 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-xs text-muted-foreground font-medium">
                  Strings ({selectedStrIds.length}/{strings.length}):
                </span>
                <button
                  type="button"
                  onClick={selectAllStrings}
                  className="h-6 text-[10px] px-2 rounded border bg-background hover:bg-muted font-medium text-muted-foreground hover:text-foreground transition-all"
                >
                  All
                </button>
                <button
                  type="button"
                  onClick={clearStringSelection}
                  className="h-6 text-[10px] px-2 rounded border bg-background hover:bg-muted font-medium text-muted-foreground hover:text-foreground transition-all"
                >
                  Clear
                </button>
                {invAnomalies.length > 0 && (
                  <button
                    type="button"
                    onClick={focusIssueStrings}
                    className="h-6 text-[10px] px-2 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 font-semibold border border-amber-500/30 transition-all flex items-center gap-1"
                  >
                    <AlertTriangle className="h-3 w-3" />
                    <span>Issues ({invAnomalies.length})</span>
                  </button>
                )}
              </div>
              {selectedStringsInfo.length > 6 && (
                <span className="text-[10px] text-muted-foreground">
                  Tap chips below to toggle lines
                </span>
              )}
            </div>

            {/* Scrollable chip container so 12-24+ strings never push the graph off-screen on mobile */}
            <div className="flex flex-wrap gap-1.5 max-h-[112px] sm:max-h-[150px] overflow-y-auto overscroll-contain pr-1">
              {strings.map((str, idx) => {
                const isSelected = selectedStrIds.includes(str.id);
                const anomaly = stringAnomalyMap.get(Number(str.string_index));
                const hasIssue = !!anomaly;
                const isTarget = targetStringIndex !== undefined && Number(str.string_index) === targetStringIndex;
                const lineColor = hasIssue
                  ? anomaly.severity === "critical" || anomaly.type === "string_disconnected"
                    ? "#ef4444"
                    : "#f59e0b"
                  : STRING_COLORS[Math.max(0, Number(str.string_index) - 1) % STRING_COLORS.length];

                return (
                  <button
                    key={str.id}
                    type="button"
                    title={
                      hasIssue
                        ? `String #${str.string_index} ISSUE: ${anomaly.type.replace(/_/g, " ").toUpperCase()}${
                            anomaly.deviation_pct > 0 ? ` (-${anomaly.deviation_pct.toFixed(0)}% drop)` : ""
                          } | Action: ${anomaly.recommended_action}`
                        : `String #${str.string_index} (Optimal)`
                    }
                    onClick={() => toggleStringSelection(str.id)}
                    className={`text-xs h-7 px-2 rounded font-semibold transition-all duration-150 active:scale-95 flex items-center gap-1.5 shrink-0 ${
                      isTarget ? "ring-2 ring-primary ring-offset-1 ring-offset-background font-bold shadow-sm " : ""
                    }${
                      hasIssue
                        ? isSelected
                          ? "bg-amber-600 text-white shadow-sm ring-1 ring-amber-400 dark:bg-amber-700"
                          : "border-2 border-amber-500/80 text-amber-700 dark:text-amber-400 bg-amber-500/15 hover:bg-amber-500/25"
                        : isSelected
                        ? "bg-primary text-primary-foreground shadow-sm"
                        : "bg-background text-muted-foreground border border-border/60 hover:text-foreground hover:bg-accent/40"
                    }`}
                  >
                    <span
                      className="h-2 w-2 rounded-full shrink-0 border border-white/40"
                      style={{ backgroundColor: lineColor }}
                    />
                    {hasIssue && <AlertTriangle className="h-2.5 w-2.5 shrink-0" />}
                    <span>#{str.string_index}</span>
                    {hasIssue && (
                      <span className="text-[9px] uppercase tracking-wider font-bold opacity-90">
                        {anomaly.type === "string_disconnected" ? "OFF" : "ERR"}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Flagged Issue Alert Banner */}
      {invAnomalies.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 dark:bg-amber-950/20 text-xs">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 rounded-lg bg-amber-500/20 text-amber-600 dark:text-amber-400 shrink-0">
              <AlertTriangle className="h-4 w-4" />
            </div>
            <div>
              <div className="font-semibold text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                <span>{invAnomalies.length} String {invAnomalies.length === 1 ? "Anomaly" : "Anomalies"} Flagged on this Inverter</span>
                <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-800 dark:text-amber-300 font-mono font-medium">
                  ATTENTION NEEDED
                </span>
              </div>
              <p className="text-amber-700/90 dark:text-amber-400 text-[11px] mt-0.5">
                {invAnomalies.map((a) => (
                  <span key={a.id} className="mr-3 inline-block">
                    <strong>String #{a.string_index}</strong>:{" "}
                    {a.type === "voltage_droop" && a.actual_voltage_v < 150 && a.historical_voltage_v >= 180
                      ? `Voltage Collapse (${a.actual_voltage_v.toFixed(0)}V vs ${a.benchmark_voltage_v.toFixed(0)}V peer — check Voltage / Power tabs)`
                      : a.type.replace(/_/g, " ")}
                    {a.type !== "voltage_droop" && a.deviation_pct < 0 && ` (${a.deviation_pct.toFixed(0)}%)`}
                    {a.type === "voltage_droop" && !(a.actual_voltage_v < 150 && a.historical_voltage_v >= 180) && a.voltage_deviation_pct < 0 && ` (${a.voltage_deviation_pct.toFixed(0)}% V)`}
                  </span>
                ))}
              </p>
            </div>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={focusIssueStrings}
            className="h-7 text-xs border-amber-500/40 text-amber-800 dark:text-amber-300 hover:bg-amber-500/20"
          >
            Focus Flagged Strings Only
          </Button>
        </div>
      )}

      {loading ? (
        <div className="h-[320px] flex items-center justify-center border border-dashed rounded-xl bg-card">
          <span className="text-xs text-muted-foreground animate-pulse">Loading string telemetry...</span>
        </div>
      ) : telemetry.length > 0 ? (
        <div className="space-y-3">
          <div className="flex gap-2">
            {defaultMetrics.map((m) => (
              <Button
                key={m.key}
                size="sm"
                variant={metric === m.key ? "default" : "outline"}
                onClick={() => setMetric(m.key as any)}
                className="text-xs h-7 px-3"
              >
                {m.label} ({m.unit})
              </Button>
            ))}
          </div>

          <div className="relative h-[280px] sm:h-[360px] bg-card p-2.5 sm:p-4 rounded-xl border border-border/30 shadow-sm overflow-x-clip touch-pan-y">
            {!hasValidData && (
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-6 bg-card/95 backdrop-blur-[2px] rounded-xl z-20">
                <AlertTriangle className="h-8 w-8 text-amber-500/80 mb-2" />
                <p className="text-sm font-semibold text-foreground">Inverter Telemetry Currently Unavailable</p>
                <p className="text-xs text-muted-foreground max-w-sm mt-1">
                  {selectedStringsInfo.length === 0
                    ? "Select one or more strings above to view timeseries telemetry curves."
                    : `No ${activeMetricConfig.label.toLowerCase()} telemetry data points were recorded for this inverter during the selected time period.`}
                </p>
              </div>
            )}
            {activeMarker && (
              <div className="absolute top-3 right-3 z-10 w-64 rounded-lg border border-border bg-card/95 backdrop-blur p-3 shadow-lg text-[11px] pointer-events-none">
                <div className="flex items-center gap-1.5 font-semibold mb-1.5" style={{ color: activeMarker.color }}>
                  <AlertTriangle className="h-3.5 w-3.5" />
                  String #{activeMarker.stringIndex} — {activeMarker.anomaly.type.replace(/_/g, " ")}
                </div>
                <div className="text-muted-foreground mb-2">
                  {(() => { try { return format(parseISO(activeMarker.timestamp), "d MMM, HH:mm"); } catch { return activeMarker.timestamp; } })()}
                </div>
                <div className="grid grid-cols-2 gap-y-1 font-mono">
                  <span className="text-muted-foreground font-sans">This string</span>
                  <span className="text-right font-bold">{activeMarker.value.toFixed(2)} {activeMetricConfig.unit}</span>
                  <span className="text-muted-foreground font-sans">Peer median</span>
                  <span className="text-right">{activeMarker.peer.toFixed(2)} {activeMetricConfig.unit}</span>
                  <span className="text-muted-foreground font-sans">Gap</span>
                  <span className="text-right font-bold" style={{ color: activeMarker.color }}>
                    −{activeMarker.gap.toFixed(2)} ({activeMarker.pct.toFixed(0)}%)
                  </span>
                  {activeMarker.anomaly.historical_current_a > 0 && (
                    <>
                      <span className="text-muted-foreground font-sans">Own history</span>
                      <span className="text-right">{activeMarker.anomaly.historical_current_a.toFixed(2)} A</span>
                    </>
                  )}
                </div>
              </div>
            )}
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData} margin={{ top: 10, right: 8, left: -10, bottom: 0 }}>
                <CartesianGrid stroke="hsl(var(--border))" strokeDasharray="3 3" vertical={false} />
                <XAxis 
                  dataKey="timestamp" 
                  tickFormatter={(t) => {
                    try {
                      return format(parseISO(t), isSameDay(startDate, endDate) ? "HH:mm" : "d MMM HH:mm");
                    } catch {
                      return "";
                    }
                  }} 
                  tickLine={false} 
                  axisLine={false} 
                  className="text-[10px] fill-muted-foreground"
                />
                <YAxis tickLine={false} axisLine={false} className="text-[10px] fill-muted-foreground" />
                <Tooltip
                  contentStyle={{
                    background: "hsl(var(--card))",
                    border: "1px solid hsl(var(--border))",
                    borderRadius: 8,
                    fontSize: 11,
                    maxHeight: "200px",
                    overflowY: "auto",
                  }}
                  wrapperStyle={{ zIndex: 30 }}
                  labelFormatter={(t) => {
                    try {
                      return format(parseISO(String(t)), "MMM d, yyyy HH:mm");
                    } catch {
                      return String(t);
                    }
                  }}
                  formatter={(value: any, name: any, item: any) => {
                    const isIssueName = String(name).includes("⚠️");
                    const isNoData = value === null || value === undefined;
                    const tsKey = item?.payload?.timestamp;
                    const baseKey = item?.dataKey;
                    const fullPt = tsKey && baseKey ? fullPointMap.get(`${tsKey}::${baseKey}`) : null;
                    return [
                      <span className="inline-flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono font-bold">
                          {isNoData ? "— (No Data)" : `${Number(value).toFixed(2)} ${activeMetricConfig.unit}`}
                        </span>
                        {fullPt && !isNoData && (
                          <span className="font-mono text-[10px] text-muted-foreground">
                            ({metric !== "voltage_v" && fullPt.voltage_v !== null ? `${fullPt.voltage_v.toFixed(1)} V` : ""}
                            {metric !== "voltage_v" && metric !== "current_a" && fullPt.voltage_v !== null && fullPt.current_a !== null ? " · " : ""}
                            {metric !== "current_a" && fullPt.current_a !== null ? `${fullPt.current_a.toFixed(2)} A` : ""}
                            {metric !== "power_kw" && fullPt.power_kw !== null ? ` · ${fullPt.power_kw.toFixed(2)} kW` : ""})
                          </span>
                        )}
                        {isIssueName && (
                          <span className="px-1 py-0.5 text-[9px] rounded bg-amber-500/20 text-amber-700 dark:text-amber-400 font-bold">
                            ANOMALY
                          </span>
                        )}
                      </span>,
                      name,
                    ];
                  }}
                />
                {selectedStringsInfo.length <= 6 && (
                  <Legend
                    verticalAlign="top"
                    height={32}
                    iconType="circle"
                    iconSize={8}
                    wrapperStyle={{ fontSize: 10, fontWeight: 500 }}
                  />
                )}
                {selectedStringsInfo.map((str, idx) => {
                  const anomaly = stringAnomalyMap.get(Number(str.string_index));
                  const isIssue = !!anomaly;
                  const isVoltageCollapse =
                    isIssue &&
                    anomaly.type === "voltage_droop" &&
                    anomaly.actual_voltage_v < 150 &&
                    anomaly.historical_voltage_v >= 180;
                  const parallelTag = anomaly?.is_parallel_2p ? " [2P PARALLEL]" : "";
                  const lineName = isIssue
                    ? `String #${str.string_index}${parallelTag} [${
                        anomaly.type === "string_disconnected"
                          ? "DISCONNECTED"
                          : anomaly.type === "mppt_curtailed"
                          ? "CURTAILED"
                          : anomaly.type === "recurring_structural_shadow"
                          ? "RECURRING SHADOW"
                          : anomaly.type === "late_afternoon_shadow"
                          ? "LATE-PM SHADOW"
                          : anomaly.type === "grid_overvoltage_derating"
                          ? "GRID OVERVOLTAGE"
                          : isVoltageCollapse
                          ? "VOLTAGE COLLAPSE"
                          : anomaly.type === "voltage_droop"
                          ? "LOW VOLTAGE"
                          : "ISSUE"
                      }]`
                    : `String #${str.string_index}`;

                  return (
                    <Line 
                      key={str.id}
                      type="monotone" 
                      name={lineName}
                      dataKey={`String #${str.string_index}`}
                      connectNulls={false}
                      stroke={
                        isIssue
                          ? (anomaly.severity === "critical" || anomaly.type === "string_disconnected" ? "#ef4444" : "#f59e0b")
                          : STRING_COLORS[Math.max(0, Number(str.string_index) - 1) % STRING_COLORS.length]
                      } 
                      strokeWidth={isIssue ? 3.5 : 2}
                      strokeDasharray={isIssue && anomaly.type === "string_disconnected" ? "4 2" : undefined}
                      dot={false}
                      activeDot={{ r: isIssue ? 6 : 4 }}
                    />
                  );
                })}
                {anomalyMarkers.map((m) => (
                  <ReferenceDot
                    key={`marker-${m.id}`}
                    x={m.timestamp}
                    y={m.value}
                    ifOverflow="extendDomain"
                    shape={(props: any) => (
                      <g
                        style={{ cursor: "pointer" }}
                        onMouseEnter={() => setHoveredMarker(m.id)}
                        onMouseLeave={() => setHoveredMarker(null)}
                      >
                        <circle cx={props.cx} cy={props.cy} r={16} fill={m.color} fillOpacity={0.12} className="animate-pulse" />
                        <circle cx={props.cx} cy={props.cy} r={11} fill="none" stroke={m.color} strokeWidth={2.5} />
                        <circle cx={props.cx} cy={props.cy} r={3} fill={m.color} />
                        <text x={props.cx} y={props.cy - 18} textAnchor="middle" fontSize={10} fontWeight={700} fill={m.color}>
                          #{m.stringIndex} −{m.pct.toFixed(0)}%
                        </text>
                      </g>
                    )}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      ) : (
        <div className="h-[320px] flex flex-col items-center justify-center text-center p-6 border border-dashed rounded-xl bg-card">
          <AlertTriangle className="h-8 w-8 text-muted-foreground/60 mb-2" />
          <p className="text-sm font-semibold text-foreground">Inverter Telemetry Currently Unavailable</p>
          <p className="text-xs text-muted-foreground max-w-sm mt-1">
            No historical string telemetry found for this inverter during the selected date range.
          </p>
        </div>
      )}
    </div>
  );
}

