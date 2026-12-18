"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
  ChevronRight,
  Cpu,
  ExternalLink,
  Search,
} from "lucide-react";
import type { DirectorsViewPayload, SiteHealthRow } from "@/lib/directors-view-types";
import { DirectorKpiCard } from "./kpi-card";

function statusBadgeStyle(status: string): string {
  const s = status.toUpperCase();
  if (s === "ONLINE") return "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30";
  if (s === "STANDBY") return "bg-slate-500/10 text-slate-700 dark:text-slate-300 border-slate-500/30";
  if (s === "PARTIALLY ONLINE" || s === "FAULT") return "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30";
  return "bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/30";
}

export function FleetHealthSection({
  fleetHealth,
  hasComparison,
  rangeLabel,
  granularity,
}: {
  fleetHealth: DirectorsViewPayload["fleetHealth"];
  hasComparison: boolean;
  rangeLabel: string;
  granularity: string;
}) {
  const [siteFilter, setSiteFilter] = useState<"all" | "exceptions" | "offline" | "missing_data">("all");
  const [search, setSearch] = useState("");
  const [selectedSite, setSelectedSite] = useState<SiteHealthRow | null>(null);

  const dq = fleetHealth.dataQualitySummary;
  const totalInvDays = Math.max(1, dq.totalExpectedInverterDays);
  const onlineActiveDays = Math.max(0, dq.onlineInverterDays - dq.actualZeroGenInverterDays);

  const filteredSites = useMemo(() => {
    const q = search.trim().toLowerCase();
    return fleetHealth.sitesBreakdown.filter((s) => {
      if (siteFilter === "exceptions") {
        const isEx =
          s.currentStatus === "OFFLINE" ||
          s.criticalOpenFaults > 0 ||
          s.hasCommFailure ||
          s.hasGenerationAnomaly ||
          s.requiresInspection;
        if (!isEx) return false;
      } else if (siteFilter === "offline" && s.currentStatus !== "OFFLINE" && s.offlineIncidentDays === 0) {
        return false;
      } else if (siteFilter === "missing_data" && s.missingTelemetryDays === 0) {
        return false;
      }
      if (!q) return true;
      return (
        s.siteName.toLowerCase().includes(q) ||
        s.location.toLowerCase().includes(q) ||
        s.currentStatus.toLowerCase().includes(q)
      );
    });
  }, [fleetHealth.sitesBreakdown, siteFilter, search]);

  return (
    <section id="section-fleet-health" className="space-y-4 scroll-mt-20">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-bold tracking-tight flex items-center gap-2 text-foreground">
            <Activity className="h-5 w-5 text-primary" />
            <span>2. Fleet Health</span>
          </h2>
          <p className="text-xs text-muted-foreground">
            Live monitored fleet status and timestamped historical availability, uptime, generation, and fault frequency ({rangeLabel} · {granularity} view). Click any site to drill down to individual inverters.
          </p>
        </div>
      </div>

      {/* 10 Core Fleet Health KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        {fleetHealth.kpis.map((kpi) => (
          <DirectorKpiCard key={kpi.key} kpi={kpi} hasComparison={hasComparison} />
        ))}
      </div>

      {/* Explicit Telemetry Data Integrity Bar: Active vs Zero Gen vs Offline vs Missing Telemetry */}
      <Card className="border shadow-sm">
        <CardContent className="p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-foreground">
                Historical Telemetry Integrity Breakdown ({dq.totalExpectedInverterDays.toLocaleString("en-IN")} Inverter-Days in Period)
              </div>
              <div className="text-[11px] text-muted-foreground">
                Missing telemetry is strictly separated from actual zero generation and offline equipment — never converted into 0 kWh.
              </div>
            </div>
            <Badge variant="outline" className="font-mono text-xs">
              Coverage: {dq.coveragePct !== null ? `${dq.coveragePct}%` : "N/A"}
            </Badge>
          </div>

          <div className="h-2.5 w-full rounded-full bg-muted overflow-hidden flex">
            {onlineActiveDays > 0 && (
              <div
                className="bg-emerald-500 h-full"
                style={{ width: `${(onlineActiveDays / totalInvDays) * 100}%` }}
                title={`Active Generating: ${onlineActiveDays} inv-days`}
              />
            )}
            {dq.actualZeroGenInverterDays > 0 && (
              <div
                className="bg-amber-500 h-full"
                style={{ width: `${(dq.actualZeroGenInverterDays / totalInvDays) * 100}%` }}
                title={`Online Actual Zero Gen: ${dq.actualZeroGenInverterDays} inv-days`}
              />
            )}
            {dq.offlineInverterDays > 0 && (
              <div
                className="bg-rose-500 h-full"
                style={{ width: `${(dq.offlineInverterDays / totalInvDays) * 100}%` }}
                title={`Recorded Offline: ${dq.offlineInverterDays} inv-days`}
              />
            )}
            {dq.missingTelemetryInverterDays > 0 && (
              <div
                className="bg-slate-400/70 dark:bg-slate-600 h-full"
                style={{ width: `${(dq.missingTelemetryInverterDays / totalInvDays) * 100}%` }}
                title={`Missing Telemetry: ${dq.missingTelemetryInverterDays} inv-days`}
              />
            )}
          </div>

          <div className="flex flex-wrap gap-x-5 gap-y-1 text-[11px]">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" />
              Active Generating: <strong className="font-mono">{onlineActiveDays.toLocaleString("en-IN")}</strong> inv-days
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-amber-500" />
              Actual Zero Gen (Online): <strong className="font-mono">{dq.actualZeroGenInverterDays.toLocaleString("en-IN")}</strong> inv-days
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-rose-500" />
              Offline Equipment: <strong className="font-mono">{dq.offlineInverterDays.toLocaleString("en-IN")}</strong> inv-days
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-slate-400" />
              Missing Telemetry (Excluded): <strong className="font-mono">{dq.missingTelemetryInverterDays.toLocaleString("en-IN")}</strong> inv-days
            </span>
          </div>
        </CardContent>
      </Card>

      {/* Historical Fleet Availability & Generation Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="border shadow-sm">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold">
              Historical Availability, Uptime &amp; Telemetry Coverage
            </CardTitle>
            <CardDescription className="text-xs">
              Inverter availability (%) &amp; site uptime (%) across reporting intervals; line breaks indicate 100% missing telemetry
            </CardDescription>
          </CardHeader>
          <CardContent className="h-[260px] pt-2">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={fleetHealth.trends} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" className="stroke-border/60" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" />
                <YAxis tick={{ fontSize: 11 }} domain={[0, 100]} unit="%" />
                <Tooltip
                  contentStyle={{
                    fontSize: 12,
                    borderRadius: 8,
                    border: "1px solid hsl(var(--border))",
                    backgroundColor: "hsl(var(--card))",
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Line
                  type="monotone"
                  dataKey="inverterAvailabilityPct"
                  name="Inverter Availability (%)"
                  stroke="#10b981"
                  strokeWidth={2}
                  connectNulls={false}
                  dot={{ r: 2.5 }}
                />
                <Line
                  type="monotone"
                  dataKey="siteUptimePct"
                  name="Site Uptime (%)"
                  stroke="#0ea5e9"
                  strokeWidth={2}
                  connectNulls={false}
                  dot={{ r: 2.5 }}
                />
                <Line
                  type="monotone"
                  dataKey="telemetryCoveragePct"
                  name="Telemetry Coverage (%)"
                  stroke="#94a3b8"
                  strokeDasharray="4 4"
                  strokeWidth={1.5}
                  connectNulls={false}
                  dot={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card className="border shadow-sm">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold">
              Actual vs Model-Expected Generation (kWh)
            </CardTitle>
            <CardDescription className="text-xs">
              Calculated strictly over reporting inverter-days (clear-sky seasonal baseline; missing telemetry days omitted)
            </CardDescription>
          </CardHeader>
          <CardContent className="h-[260px] pt-2">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={fleetHealth.trends} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" className="stroke-border/60" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip
                  formatter={(value: any, name: string) => [
                    value === null || value === undefined
                      ? "No Telemetry"
                      : `${Number(value).toLocaleString("en-IN", { maximumFractionDigits: 1 })} kWh`,
                    name,
                  ]}
                  contentStyle={{
                    fontSize: 12,
                    borderRadius: 8,
                    border: "1px solid hsl(var(--border))",
                    backgroundColor: "hsl(var(--card))",
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="actualGenerationKwh" name="Actual Generation (kWh)" fill="#10b981" radius={[3, 3, 0, 0]} />
                <Bar dataKey="expectedGenerationKwh" name="Clear-Sky Model Expected (kWh)" fill="#cbd5e1" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      {/* Critical Site Exceptions Strip */}
      {fleetHealth.criticalExceptions.length > 0 && (
        <Card className="border-rose-500/30 bg-rose-500/[0.03] shadow-sm">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold flex items-center gap-2 text-rose-700 dark:text-rose-400">
              <AlertTriangle className="h-4 w-4" />
              Critical Site Exceptions ({fleetHealth.criticalExceptions.length})
            </CardTitle>
            <CardDescription className="text-xs">
              Sites currently offline, reporting critical faults, experiencing communication failures, or flagged for inspection
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {fleetHealth.criticalExceptions.slice(0, 9).map((s) => (
                <button
                  key={s.siteId}
                  type="button"
                  onClick={() => setSelectedSite(s)}
                  className="text-left p-3 rounded-lg border bg-card hover:border-primary/50 transition-colors space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-xs truncate">{s.siteName}</span>
                    <Badge variant="outline" className={`text-[10px] shrink-0 ${statusBadgeStyle(s.currentStatus)}`}>
                      {s.currentStatus}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[10px] text-muted-foreground">
                    <span>{s.capacityKwp.toFixed(0)} kWp</span>
                    <span>·</span>
                    <span>{s.inverterCount} inv</span>
                    {s.criticalOpenFaults > 0 && (
                      <span className="text-rose-600 dark:text-rose-400 font-medium">
                        · {s.criticalOpenFaults} critical fault{s.criticalOpenFaults === 1 ? "" : "s"}
                      </span>
                    )}
                    {s.hasGenerationAnomaly && (
                      <span className="text-amber-600 dark:text-amber-400 font-medium">· Yield anomaly</span>
                    )}
                    {s.requiresInspection && (
                      <span className="text-sky-600 dark:text-sky-400 font-medium">· Inspection needed</span>
                    )}
                  </div>
                </button>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Site-Level Historical Performance Breakdown (Drill-Down Fleet -> Site -> Inverters) */}
      <Card className="border shadow-sm">
        <CardHeader className="pb-3 border-b">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="text-sm font-semibold">
                Site-Level Fleet Health &amp; Historical Performance ({filteredSites.length} monitored sites)
              </CardTitle>
              <CardDescription className="text-xs">
                Click any row to drill down into individual inverter availability, generation, zero-gen days, and missing telemetry
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center rounded-md border bg-muted/40 p-0.5 text-[11px]">
                {(
                  [
                    ["all", "All"],
                    ["exceptions", "Exceptions"],
                    ["offline", "Offline Incidents"],
                    ["missing_data", "Missing Data"],
                  ] as const
                ).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setSiteFilter(val)}
                    className={`px-2 py-1 rounded text-[11px] font-medium transition-colors ${
                      siteFilter === val
                        ? "bg-background text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <div className="relative w-48">
                <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search site..."
                  className="pl-8 h-7 text-xs"
                />
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs">Site</TableHead>
                <TableHead className="text-xs">Live Status</TableHead>
                <TableHead className="text-xs text-right">kWp</TableHead>
                <TableHead className="text-xs text-right">Period Gen (kWh)</TableHead>
                <TableHead className="text-xs text-right">vs Model</TableHead>
                <TableHead className="text-xs text-right">Avail %</TableHead>
                <TableHead className="text-xs text-right">Offline Days</TableHead>
                <TableHead className="text-xs text-right">Missing Days</TableHead>
                <TableHead className="text-xs text-right">Faults</TableHead>
                <TableHead className="text-xs w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredSites.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={10} className="text-center text-xs text-muted-foreground py-8">
                    No monitored sites match this filter.
                  </TableCell>
                </TableRow>
              ) : (
                filteredSites.map((s) => (
                  <TableRow
                    key={s.siteId}
                    className="cursor-pointer hover:bg-muted/50"
                    onClick={() => setSelectedSite(s)}
                  >
                    <TableCell className="text-xs font-medium">
                      <div>{s.siteName}</div>
                      <div className="text-[10px] text-muted-foreground">
                        {s.inverterCount} inverter{s.inverterCount === 1 ? "" : "s"}
                        {s.actualZeroGenDays > 0 ? ` · ${s.actualZeroGenDays} zero-gen inv-d` : ""}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className={`text-[10px] ${statusBadgeStyle(s.currentStatus)}`}>
                        {s.currentStatus}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right">{s.capacityKwp.toFixed(0)}</TableCell>
                    <TableCell className="text-xs font-mono text-right">
                      {s.periodGenerationKwh !== null
                        ? s.periodGenerationKwh.toLocaleString("en-IN", { maximumFractionDigits: 1 })
                        : <span className="text-muted-foreground">No Telemetry</span>}
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right">
                      {s.performanceVsExpectedPct !== null ? (
                        <span
                          className={
                            s.performanceVsExpectedPct < 65
                              ? "text-rose-600 dark:text-rose-400 font-semibold"
                              : s.performanceVsExpectedPct >= 85
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-amber-600 dark:text-amber-400"
                          }
                        >
                          {s.performanceVsExpectedPct}%
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right">
                      {s.availabilityPct !== null ? `${s.availabilityPct}%` : "N/A"}
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right">
                      {s.offlineIncidentDays > 0 ? (
                        <span className="text-rose-600 dark:text-rose-400 font-semibold">{s.offlineIncidentDays}</span>
                      ) : (
                        "0"
                      )}
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right text-muted-foreground">
                      {s.missingTelemetryDays}
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right">
                      {s.faultCountInPeriod > 0 ? (
                        <Badge variant="outline" className="text-[10px] font-mono">
                          {s.faultCountInPeriod}
                        </Badge>
                      ) : (
                        "0"
                      )}
                    </TableCell>
                    <TableCell>
                      <ChevronRight className="h-4 w-4 text-muted-foreground" />
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Site -> Individual Inverters Drill-Down Modal */}
      <Dialog open={selectedSite !== null} onOpenChange={(o) => !o && setSelectedSite(null)}>
        <DialogContent className="max-w-4xl max-h-[82vh] flex flex-col">
          {selectedSite && (
            <>
              <DialogHeader>
                <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
                  <div>
                    <DialogTitle className="flex items-center gap-2">
                      <Cpu className="h-5 w-5 text-primary" />
                      {selectedSite.siteName} — Inverter Breakdown
                    </DialogTitle>
                    <DialogDescription>
                      {selectedSite.capacityKwp.toFixed(1)} kWp · {selectedSite.inverterCount} inverter(s) · Period: {rangeLabel}
                    </DialogDescription>
                  </div>
                  <Button asChild size="sm" variant="outline" className="h-7 text-xs">
                    <Link href={`/sites/${selectedSite.siteId}`}>
                      Open Site Page <ExternalLink className="h-3 w-3 ml-1" />
                    </Link>
                  </Button>
                </div>
              </DialogHeader>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="p-2.5 rounded border bg-muted/30">
                  <div className="text-[10px] text-muted-foreground uppercase">Period Gen</div>
                  <div className="font-mono font-bold text-sm">
                    {selectedSite.periodGenerationKwh !== null
                      ? `${selectedSite.periodGenerationKwh.toLocaleString("en-IN")} kWh`
                      : "No Telemetry"}
                  </div>
                </div>
                <div className="p-2.5 rounded border bg-muted/30">
                  <div className="text-[10px] text-muted-foreground uppercase">Availability</div>
                  <div className="font-mono font-bold text-sm">
                    {selectedSite.availabilityPct !== null ? `${selectedSite.availabilityPct}%` : "N/A"}
                  </div>
                </div>
                <div className="p-2.5 rounded border bg-muted/30">
                  <div className="text-[10px] text-muted-foreground uppercase">Offline Days</div>
                  <div className="font-mono font-bold text-sm text-rose-600 dark:text-rose-400">
                    {selectedSite.offlineIncidentDays}
                  </div>
                </div>
                <div className="p-2.5 rounded border bg-muted/30">
                  <div className="text-[10px] text-muted-foreground uppercase">Missing Telemetry Days</div>
                  <div className="font-mono font-bold text-sm text-muted-foreground">
                    {selectedSite.missingTelemetryDays}
                  </div>
                </div>
              </div>

              <div className="overflow-y-auto border rounded-md flex-1">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-xs">Inverter Serial / Model</TableHead>
                      <TableHead className="text-xs">OEM</TableHead>
                      <TableHead className="text-xs">Live Status</TableHead>
                      <TableHead className="text-xs text-right">kW</TableHead>
                      <TableHead className="text-xs text-right">Period Gen</TableHead>
                      <TableHead className="text-xs text-right">Avail %</TableHead>
                      <TableHead className="text-xs text-right">On / Off / 0-Gen / Missing</TableHead>
                      <TableHead className="text-xs text-right">Alerts</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {selectedSite.inverters.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={8} className="text-center text-xs text-muted-foreground py-6">
                          No inverters registered for this site.
                        </TableCell>
                      </TableRow>
                    ) : (
                      selectedSite.inverters.map((inv) => (
                        <TableRow key={inv.id}>
                          <TableCell className="text-xs">
                            <div className="font-mono font-medium">{inv.serialNumber}</div>
                            <div className="text-[10px] text-muted-foreground">{inv.model}</div>
                          </TableCell>
                          <TableCell className="text-xs uppercase">{inv.oem}</TableCell>
                          <TableCell>
                            <Badge variant="outline" className={`text-[10px] ${statusBadgeStyle(inv.currentStatus)}`}>
                              {inv.currentStatus}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs font-mono text-right">{inv.capacityKw}</TableCell>
                          <TableCell className="text-xs font-mono text-right">
                            {inv.periodGenerationKwh !== null
                              ? `${inv.periodGenerationKwh.toLocaleString("en-IN")} kWh`
                              : <span className="text-muted-foreground">No Telemetry</span>}
                          </TableCell>
                          <TableCell className="text-xs font-mono text-right">
                            {inv.availabilityPct !== null ? `${inv.availabilityPct}%` : "N/A"}
                          </TableCell>
                          <TableCell className="text-xs font-mono text-right whitespace-nowrap">
                            <span className="text-emerald-600 dark:text-emerald-400">{inv.onlineDays}</span>
                            {" / "}
                            <span className="text-rose-600 dark:text-rose-400">{inv.offlineDays}</span>
                            {" / "}
                            <span className="text-amber-600 dark:text-amber-400">{inv.actualZeroGenDays}</span>
                            {" / "}
                            <span className="text-muted-foreground">{inv.missingTelemetryDays}</span>
                          </TableCell>
                          <TableCell className="text-xs font-mono text-right">{inv.alertCount}</TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
