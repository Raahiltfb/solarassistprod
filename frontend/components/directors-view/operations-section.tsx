"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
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
import { ClipboardCheck, ExternalLink, Search } from "lucide-react";
import type { DirectorKpi, DirectorsViewPayload } from "@/lib/directors-view-types";
import { DirectorKpiCard } from "./kpi-card";

type DrilldownKind =
  | null
  | "cleaning_scheduled"
  | "cleaning_completed"
  | "maintenance_preventive"
  | "maintenance_corrective"
  | "tickets_raised"
  | "tickets_resolved"
  | "tickets_open"
  | "tickets_overdue"
  | "recurring_issues";

const DRILLDOWN_TITLES: Record<Exclude<DrilldownKind, null>, string> = {
  cleaning_scheduled: "Scheduled Cleaning Visits",
  cleaning_completed: "Cleaning Logs in Selected Period",
  maintenance_preventive: "Preventive Maintenance & Inspections",
  maintenance_corrective: "Corrective Maintenance Jobs",
  tickets_raised: "Service Tickets Raised in Period",
  tickets_resolved: "Service Tickets Resolved in Period",
  tickets_open: "Currently Open Service Tickets",
  tickets_overdue: "Currently Overdue Service Tickets (SLA Breached)",
  recurring_issues: "Repeat Complaints & Recurring Fault Patterns",
};

function fmtDateShort(val?: string | null): string {
  if (!val) return "—";
  const d = new Date(val.length === 10 ? `${val}T00:00:00Z` : val);
  if (Number.isNaN(d.getTime())) return val;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

export function OperationsSection({
  operations,
  hasComparison,
  rangeLabel,
  granularity,
}: {
  operations: DirectorsViewPayload["operations"];
  hasComparison: boolean;
  rangeLabel: string;
  granularity: string;
}) {
  const [drillKind, setDrillKind] = useState<DrilldownKind>(null);
  const [search, setSearch] = useState("");

  const handleKpiDrill = (kpi: DirectorKpi) => {
    if (!kpi.drilldownKey) return;
    setSearch("");
    setDrillKind(kpi.drilldownKey as DrilldownKind);
  };

  const filteredCleaning = useMemo(() => {
    const q = search.trim().toLowerCase();
    return operations.drilldown.cleaningJobs.filter((r) => {
      if (drillKind === "cleaning_scheduled" && r.recordType !== "scheduled_visit") return false;
      if (drillKind === "cleaning_completed" && r.recordType !== "log") return false;
      if (!q) return true;
      return (
        r.siteName.toLowerCase().includes(q) ||
        r.technicianName.toLowerCase().includes(q) ||
        r.teamName.toLowerCase().includes(q) ||
        r.status.toLowerCase().includes(q)
      );
    });
  }, [operations.drilldown.cleaningJobs, drillKind, search]);

  const filteredMaint = useMemo(() => {
    const q = search.trim().toLowerCase();
    return operations.drilldown.maintenanceJobs.filter((r) => {
      if (drillKind === "maintenance_preventive" && r.category !== "preventive") return false;
      if (drillKind === "maintenance_corrective" && r.category !== "corrective") return false;
      if (!q) return true;
      return (
        r.siteName.toLowerCase().includes(q) ||
        r.title.toLowerCase().includes(q) ||
        r.technicianName.toLowerCase().includes(q)
      );
    });
  }, [operations.drilldown.maintenanceJobs, drillKind, search]);

  const filteredTickets = useMemo(() => {
    const q = search.trim().toLowerCase();
    return operations.drilldown.tickets.filter((t) => {
      const isOpen = t.status !== "resolved" && t.status !== "closed";
      if (drillKind === "tickets_open" && !isOpen) return false;
      if (drillKind === "tickets_overdue" && !t.isOverdue) return false;
      if (drillKind === "tickets_resolved" && isOpen) return false;
      if (!q) return true;
      return (
        t.siteName.toLowerCase().includes(q) ||
        t.title.toLowerCase().includes(q) ||
        t.ownerName.toLowerCase().includes(q) ||
        t.priority.toLowerCase().includes(q)
      );
    });
  }, [operations.drilldown.tickets, drillKind, search]);

  const filteredRecurring = useMemo(() => {
    const q = search.trim().toLowerCase();
    return operations.drilldown.recurringIssues.filter((r) => {
      if (!q) return true;
      return (
        r.siteName.toLowerCase().includes(q) ||
        r.category.toLowerCase().includes(q)
      );
    });
  }, [operations.drilldown.recurringIssues, search]);

  return (
    <section id="section-operations" className="space-y-4 scroll-mt-20">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-bold tracking-tight flex items-center gap-2 text-foreground">
            <ClipboardCheck className="h-5 w-5 text-primary" />
            <span>1. Operations Performance</span>
          </h2>
          <p className="text-xs text-muted-foreground">
            O&amp;M service delivery across cleaning execution, preventive/corrective maintenance, tickets, and SLA compliance ({rangeLabel} · {granularity} view). Click any KPI card to inspect underlying records.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={() => {
              setSearch("");
              setDrillKind("cleaning_completed");
            }}
          >
            Inspect Cleanings
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={() => {
              setSearch("");
              setDrillKind("tickets_raised");
            }}
          >
            Inspect Tickets
          </Button>
        </div>
      </div>

      {/* 12 Core Operations KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {operations.kpis.map((kpi) => (
          <DirectorKpiCard
            key={kpi.key}
            kpi={kpi}
            hasComparison={hasComparison}
            onDrillDown={handleKpiDrill}
          />
        ))}
      </div>

      {/* Historical Operations Trend Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Chart 1: Cleaning Scheduled vs Completed */}
        <Card className="border shadow-sm">
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <div>
              <CardTitle className="text-sm font-semibold">
                Cleaning Execution Trend
              </CardTitle>
              <CardDescription className="text-xs">
                Scheduled visits vs completed cleanings &amp; blocked attempts ({granularity})
              </CardDescription>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-xs"
              onClick={() => {
                setSearch("");
                setDrillKind("cleaning_completed");
              }}
            >
              Drill Down
            </Button>
          </CardHeader>
          <CardContent className="h-[250px] pt-2">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={operations.cleaningTrend} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" className="stroke-border/60" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" />
                <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                <Tooltip
                  contentStyle={{
                    fontSize: 12,
                    borderRadius: 8,
                    border: "1px solid hsl(var(--border))",
                    backgroundColor: "hsl(var(--card))",
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="scheduled" name="Scheduled" fill="#94a3b8" radius={[3, 3, 0, 0]} />
                <Bar dataKey="completed" name="Completed" fill="#10b981" radius={[3, 3, 0, 0]} />
                <Bar dataKey="attemptedNotDone" name="Blocked / Attempted" fill="#f59e0b" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Chart 2: Tickets Raised vs Resolved + Historical Backlog */}
        <Card className="border shadow-sm">
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <div>
              <CardTitle className="text-sm font-semibold">
                Ticket Flow &amp; Historical Backlog
              </CardTitle>
              <CardDescription className="text-xs">
                Tickets raised vs resolved per bucket with true historical end-of-period backlog
              </CardDescription>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-xs"
              onClick={() => {
                setSearch("");
                setDrillKind("tickets_raised");
              }}
            >
              Drill Down
            </Button>
          </CardHeader>
          <CardContent className="h-[250px] pt-2">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={operations.ticketTrend} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" className="stroke-border/60" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" />
                <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                <Tooltip
                  contentStyle={{
                    fontSize: 12,
                    borderRadius: 8,
                    border: "1px solid hsl(var(--border))",
                    backgroundColor: "hsl(var(--card))",
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="raised" name="Raised" fill="#f97316" radius={[3, 3, 0, 0]} />
                <Bar dataKey="resolved" name="Resolved" fill="#10b981" radius={[3, 3, 0, 0]} />
                <Line
                  type="monotone"
                  dataKey="backlogAtEnd"
                  name="Open Backlog"
                  stroke="#0f172a"
                  strokeWidth={2}
                  dot={{ r: 2.5 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Chart 3: Preventive vs Corrective Maintenance */}
        <Card className="border shadow-sm">
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <div>
              <CardTitle className="text-sm font-semibold">
                Preventive vs Corrective Maintenance
              </CardTitle>
              <CardDescription className="text-xs">
                Scheduled &amp; completed PM vs fault-driven corrective interventions
              </CardDescription>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-xs"
              onClick={() => {
                setSearch("");
                setDrillKind("maintenance_preventive");
              }}
            >
              Drill Down
            </Button>
          </CardHeader>
          <CardContent className="h-[230px] pt-2">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={operations.maintenanceTrend} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" className="stroke-border/60" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" />
                <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                <Tooltip
                  contentStyle={{
                    fontSize: 12,
                    borderRadius: 8,
                    border: "1px solid hsl(var(--border))",
                    backgroundColor: "hsl(var(--card))",
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="preventiveScheduled" name="PM Scheduled" fill="#64748b" radius={[3, 3, 0, 0]} />
                <Bar dataKey="preventiveCompleted" name="PM Completed" fill="#0ea5e9" radius={[3, 3, 0, 0]} />
                <Bar dataKey="correctiveJobs" name="Corrective Jobs" fill="#ef4444" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Chart 4: Resolution Time, SLA & Recurring Faults */}
        <Card className="border shadow-sm">
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <div>
              <CardTitle className="text-sm font-semibold">
                SLA Compliance &amp; Avg Resolution Time
              </CardTitle>
              <CardDescription className="text-xs">
                SLA adherence (%) and average ticket turnaround (hours); gaps mean no resolved tickets in bucket
              </CardDescription>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-xs"
              onClick={() => {
                setSearch("");
                setDrillKind("recurring_issues");
              }}
            >
              Recurring ({operations.drilldown.recurringIssues.length})
            </Button>
          </CardHeader>
          <CardContent className="h-[230px] pt-2">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={operations.ticketTrend} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" className="stroke-border/60" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" />
                <YAxis yAxisId="left" tick={{ fontSize: 11 }} domain={[0, 100]} unit="%" />
                <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 11 }} unit="h" />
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
                  yAxisId="left"
                  type="monotone"
                  dataKey="slaCompliancePct"
                  name="SLA Compliance (%)"
                  stroke="#10b981"
                  strokeWidth={2}
                  connectNulls={false}
                  dot={{ r: 3 }}
                />
                <Line
                  yAxisId="right"
                  type="monotone"
                  dataKey="avgResolutionHours"
                  name="Avg Resolution (h)"
                  stroke="#6366f1"
                  strokeWidth={2}
                  connectNulls={false}
                  dot={{ r: 3 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      {/* Operations Drill-Down Modal */}
      <Dialog open={drillKind !== null} onOpenChange={(o) => !o && setDrillKind(null)}>
        <DialogContent className="max-w-4xl max-h-[82vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>{drillKind ? DRILLDOWN_TITLES[drillKind] : ""}</DialogTitle>
            <DialogDescription>
              Underlying operational records for {rangeLabel}. Click any site name to open its full site workspace.
            </DialogDescription>
          </DialogHeader>

          <div className="relative">
            <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter by site, technician, team, title, or status..."
              className="pl-8 h-8 text-xs"
            />
          </div>

          <div className="overflow-y-auto border rounded-md flex-1">
            {(drillKind === "cleaning_scheduled" || drillKind === "cleaning_completed") && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Date</TableHead>
                    <TableHead className="text-xs">Site</TableHead>
                    <TableHead className="text-xs">kWp</TableHead>
                    <TableHead className="text-xs">Team</TableHead>
                    <TableHead className="text-xs">Technician</TableHead>
                    <TableHead className="text-xs">Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredCleaning.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="text-center text-xs text-muted-foreground py-8">
                        No cleaning records match this filter in the selected period.
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredCleaning.slice(0, 200).map((r) => (
                      <TableRow key={`${r.recordType}-${r.id}`}>
                        <TableCell className="text-xs font-mono whitespace-nowrap">
                          {fmtDateShort(r.date)}
                        </TableCell>
                        <TableCell className="text-xs font-medium">
                          <Link
                            href={`/sites/${r.siteId}`}
                            className="hover:underline text-primary inline-flex items-center gap-1"
                          >
                            {r.siteName}
                            <ExternalLink className="h-3 w-3" />
                          </Link>
                        </TableCell>
                        <TableCell className="text-xs font-mono">{r.capacityKwp.toFixed(1)}</TableCell>
                        <TableCell className="text-xs">{r.teamName}</TableCell>
                        <TableCell className="text-xs">{r.technicianName}</TableCell>
                        <TableCell>
                          <Badge variant="outline" className="text-[10px] capitalize">
                            {r.status.replace(/_/g, " ")}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            )}

            {(drillKind === "maintenance_preventive" || drillKind === "maintenance_corrective") && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Date</TableHead>
                    <TableHead className="text-xs">Site</TableHead>
                    <TableHead className="text-xs">Job Title</TableHead>
                    <TableHead className="text-xs">Type</TableHead>
                    <TableHead className="text-xs">Technician</TableHead>
                    <TableHead className="text-xs">Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredMaint.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="text-center text-xs text-muted-foreground py-8">
                        No maintenance work orders found for this period.
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredMaint.map((r) => (
                      <TableRow key={r.id}>
                        <TableCell className="text-xs font-mono whitespace-nowrap">
                          {fmtDateShort(r.scheduledDate)}
                        </TableCell>
                        <TableCell className="text-xs font-medium">
                          <Link href={`/sites/${r.siteId}`} className="hover:underline text-primary">
                            {r.siteName}
                          </Link>
                        </TableCell>
                        <TableCell className="text-xs">{r.title}</TableCell>
                        <TableCell className="text-xs capitalize">{r.rawType.replace(/_/g, " ")}</TableCell>
                        <TableCell className="text-xs">{r.technicianName}</TableCell>
                        <TableCell>
                          <Badge variant="outline" className="text-[10px] capitalize">
                            {r.status.replace(/_/g, " ")}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            )}

            {(drillKind === "tickets_raised" ||
              drillKind === "tickets_resolved" ||
              drillKind === "tickets_open" ||
              drillKind === "tickets_overdue") && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Created</TableHead>
                    <TableHead className="text-xs">Site</TableHead>
                    <TableHead className="text-xs">Ticket</TableHead>
                    <TableHead className="text-xs">Priority</TableHead>
                    <TableHead className="text-xs">Owner</TableHead>
                    <TableHead className="text-xs">Status / SLA</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredTickets.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="text-center text-xs text-muted-foreground py-8">
                        No tickets match this filter.
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredTickets.map((t) => (
                      <TableRow key={t.id}>
                        <TableCell className="text-xs font-mono whitespace-nowrap">
                          {fmtDateShort(t.createdAt)}
                        </TableCell>
                        <TableCell className="text-xs font-medium">
                          <Link href={`/sites/${t.siteId}`} className="hover:underline text-primary">
                            {t.siteName}
                          </Link>
                        </TableCell>
                        <TableCell className="text-xs max-w-[240px] truncate" title={t.title}>
                          {t.title}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="text-[10px] uppercase">
                            {t.priority}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs">{t.ownerName}</TableCell>
                        <TableCell className="text-xs space-x-1 whitespace-nowrap">
                          <Badge variant="outline" className="text-[10px] capitalize">
                            {t.status.replace(/_/g, " ")}
                          </Badge>
                          {t.isOverdue && (
                            <Badge variant="destructive" className="text-[10px]">
                              Overdue
                            </Badge>
                          )}
                          {t.resolutionHours !== null && (
                            <span className="text-[10px] font-mono text-muted-foreground">
                              ({t.resolutionHours}h)
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            )}

            {drillKind === "recurring_issues" && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Site</TableHead>
                    <TableHead className="text-xs">Recurring Pattern</TableHead>
                    <TableHead className="text-xs">Occurrences</TableHead>
                    <TableHead className="text-xs">Reopened</TableHead>
                    <TableHead className="text-xs">Latest Event</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredRecurring.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={5} className="text-center text-xs text-muted-foreground py-8">
                        No recurring fault patterns or repeat complaints detected in this period.
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredRecurring.map((r, idx) => (
                      <TableRow key={`${r.siteId}-${idx}`}>
                        <TableCell className="text-xs font-medium">
                          <Link href={`/sites/${r.siteId}`} className="hover:underline text-primary">
                            {r.siteName}
                          </Link>
                        </TableCell>
                        <TableCell className="text-xs">{r.category}</TableCell>
                        <TableCell className="text-xs font-mono font-semibold">{r.occurrences}</TableCell>
                        <TableCell className="text-xs font-mono">{r.reopenedTickets}</TableCell>
                        <TableCell className="text-xs font-mono">{fmtDateShort(r.latestAt)}</TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
