"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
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
import { ChevronRight, ExternalLink, Search, Users } from "lucide-react";
import type {
  DirectorsViewPayload,
  TeamComparisonRow,
  TechnicianComparisonRow,
} from "@/lib/directors-view-types";
import { DirectorKpiCard } from "./kpi-card";

function fmtHoursShort(h: number | null): string {
  if (h === null) return "N/A";
  if (h < 1) return `${Math.round(h * 60)}m`;
  return `${h.toFixed(1)}h`;
}

export function TeamPerformanceSection({
  teamPerformance,
  hasComparison,
  rangeLabel,
  granularity,
}: {
  teamPerformance: DirectorsViewPayload["teamPerformance"];
  hasComparison: boolean;
  rangeLabel: string;
  granularity: string;
}) {
  const [selectedTeam, setSelectedTeam] = useState<TeamComparisonRow | null>(null);
  const [selectedTech, setSelectedTech] = useState<TechnicianComparisonRow | null>(null);
  const [jobSearch, setJobSearch] = useState("");
  const [techFilterTeamId, setTechFilterTeamId] = useState<string>("all");

  const filteredTechs = useMemo(() => {
    if (techFilterTeamId === "all") return teamPerformance.techniciansComparison;
    return teamPerformance.techniciansComparison.filter((t) => t.teamId === techFilterTeamId);
  }, [teamPerformance.techniciansComparison, techFilterTeamId]);

  const drillJobs = useMemo(() => {
    const q = jobSearch.trim().toLowerCase();
    return teamPerformance.jobsDrilldown.filter((j) => {
      if (selectedTech) {
        if (j.technicianId !== selectedTech.technicianId) {
          // Also include team visits if tech is on that team and job has no single tech assigned
          if (!(selectedTech.teamId && j.teamId === selectedTech.teamId && !j.technicianId)) {
            return false;
          }
        }
      } else if (selectedTeam) {
        if (selectedTeam.teamId === "unassigned") {
          if (j.teamId !== null) return false;
        } else if (j.teamId !== selectedTeam.teamId) {
          return false;
        }
      }
      if (!q) return true;
      return (
        j.siteName.toLowerCase().includes(q) ||
        j.title.toLowerCase().includes(q) ||
        j.technicianName.toLowerCase().includes(q) ||
        j.status.toLowerCase().includes(q)
      );
    });
  }, [teamPerformance.jobsDrilldown, selectedTeam, selectedTech, jobSearch]);

  const drillTitle = selectedTech
    ? `${selectedTech.name} — Individual Jobs`
    : selectedTeam
      ? `${selectedTeam.teamName} — Team Jobs & Technicians`
      : "";

  return (
    <section id="section-team-performance" className="space-y-4 scroll-mt-20">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-bold tracking-tight flex items-center gap-2 text-foreground">
            <Users className="h-5 w-5 text-primary" />
            <span>3. Team Performance</span>
          </h2>
          <p className="text-xs text-muted-foreground">
            Field team and technician delivery weighted by job type, plant capacity (kWp), and active field days — never ranked by raw job count alone ({rangeLabel} · {granularity} view).
          </p>
        </div>
      </div>

      {/* 10 Core Team Performance KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        {teamPerformance.kpis.map((kpi) => (
          <DirectorKpiCard key={kpi.key} kpi={kpi} hasComparison={hasComparison} />
        ))}
      </div>

      {/* Workload & Completion Trend Chart */}
      <Card className="border shadow-sm">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-semibold">
            Field Workload &amp; Completion Trend
          </CardTitle>
          <CardDescription className="text-xs">
            Assigned jobs vs completed cleanings and maintenance visits across {granularity} intervals
          </CardDescription>
        </CardHeader>
        <CardContent className="h-[240px] pt-2">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={teamPerformance.trends} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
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
              <Bar dataKey="jobsAssigned" name="Assigned Jobs" fill="#94a3b8" radius={[3, 3, 0, 0]} />
              <Bar dataKey="cleaningsCompleted" name="Cleanings Completed" fill="#10b981" radius={[3, 3, 0, 0]} />
              <Bar dataKey="maintenanceCompleted" name="Maintenance Completed" fill="#0ea5e9" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      {/* Team Comparison Table */}
      <Card className="border shadow-sm">
        <CardHeader className="pb-3 border-b">
          <CardTitle className="text-sm font-semibold">
            Team Performance Comparison ({teamPerformance.teamsComparison.length} teams)
          </CardTitle>
          <CardDescription className="text-xs">
            Click any team row to drill down into its technicians and individual jobs in {rangeLabel}
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs">Team &amp; Members</TableHead>
                <TableHead className="text-xs text-right">Assigned</TableHead>
                <TableHead className="text-xs text-right">Completed (Clean / Maint)</TableHead>
                <TableHead className="text-xs text-right">Completion %</TableHead>
                <TableHead className="text-xs text-right">Total kWp</TableHead>
                <TableHead className="text-xs text-right">Avg Site kWp</TableHead>
                <TableHead className="text-xs text-right">Active Days</TableHead>
                <TableHead className="text-xs text-right">kWp / Day</TableHead>
                <TableHead className="text-xs text-right">Avg Time</TableHead>
                <TableHead className="text-xs text-right">Pending / Overdue</TableHead>
                <TableHead className="text-xs text-right">Repeats</TableHead>
                <TableHead className="text-xs w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {teamPerformance.teamsComparison.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={12} className="text-center text-xs text-muted-foreground py-8">
                    No team records found.
                  </TableCell>
                </TableRow>
              ) : (
                teamPerformance.teamsComparison.map((t) => (
                  <TableRow
                    key={t.teamId}
                    className="cursor-pointer hover:bg-muted/50"
                    onClick={() => {
                      setJobSearch("");
                      setSelectedTech(null);
                      setSelectedTeam(t);
                    }}
                  >
                    <TableCell className="text-xs">
                      <div className="font-semibold flex items-center gap-1.5">
                        <span
                          className="h-2.5 w-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: t.colorCode || "#64748b" }}
                        />
                        {t.teamName}
                      </div>
                      <div className="text-[10px] text-muted-foreground">
                        {t.memberNames.length > 0 ? t.memberNames.join(", ") : `${t.memberCount} members`}
                      </div>
                      {t.attributionNote && (
                        <div className="text-[10px] text-amber-600 dark:text-amber-400">
                          {t.attributionNote}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right">{t.jobsAssigned}</TableCell>
                    <TableCell className="text-xs font-mono text-right">
                      <strong>{t.jobsCompleted}</strong>{" "}
                      <span className="text-[10px] text-muted-foreground">
                        ({t.cleaningsCompleted}C / {t.maintenanceCompleted}M)
                      </span>
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right">
                      {t.completionRatePct !== null ? `${t.completionRatePct}%` : "N/A"}
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right font-semibold">
                      {t.totalKwpServiced.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right">
                      {t.avgSiteSizeKwp !== null ? t.avgSiteSizeKwp.toFixed(0) : "—"}
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right">{t.activeWorkingDays}</TableCell>
                    <TableCell className="text-xs font-mono text-right">
                      {t.kwpPerActiveDay !== null ? t.kwpPerActiveDay.toFixed(0) : "—"}
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right">
                      {fmtHoursShort(t.avgCompletionHours)}
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right whitespace-nowrap">
                      {t.jobsPending}
                      {" / "}
                      <span className={t.overdueAssignments > 0 ? "text-rose-600 dark:text-rose-400 font-semibold" : ""}>
                        {t.overdueAssignments}
                      </span>
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right">{t.repeatVisits}</TableCell>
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

      {/* Technician-Level Comparison (Fair Context: Job Type, Capacity, Complexity, Working Days) */}
      <Card className="border shadow-sm">
        <CardHeader className="pb-3 border-b">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm font-semibold">
                Technician Execution Breakdown ({filteredTechs.length} technicians)
              </CardTitle>
              <CardDescription className="text-xs">
                Ordered by Weighted Workload Index (job complexity × site kWp), not raw job count. Click any technician to inspect individual jobs.
              </CardDescription>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <Button
                size="sm"
                variant={techFilterTeamId === "all" ? "default" : "outline"}
                className="h-7 text-[11px]"
                onClick={() => setTechFilterTeamId("all")}
              >
                All Teams
              </Button>
              {teamPerformance.teamsComparison
                .filter((t) => t.teamId !== "unassigned")
                .map((t) => (
                  <Button
                    key={t.teamId}
                    size="sm"
                    variant={techFilterTeamId === t.teamId ? "default" : "outline"}
                    className="h-7 text-[11px]"
                    onClick={() => setTechFilterTeamId(t.teamId)}
                  >
                    {t.teamName}
                  </Button>
                ))}
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs">Technician</TableHead>
                <TableHead className="text-xs">Team</TableHead>
                <TableHead className="text-xs text-right">Clean / Maint</TableHead>
                <TableHead className="text-xs text-right">Total kWp</TableHead>
                <TableHead className="text-xs text-right">Avg Site kWp</TableHead>
                <TableHead className="text-xs text-right">Active Days</TableHead>
                <TableHead className="text-xs text-right">kWp / Day</TableHead>
                <TableHead className="text-xs text-right">Workload Index</TableHead>
                <TableHead className="text-xs text-right">Comp %</TableHead>
                <TableHead className="text-xs text-right">FTR %</TableHead>
                <TableHead className="text-xs text-right">Pending / Od</TableHead>
                <TableHead className="text-xs w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredTechs.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={12} className="text-center text-xs text-muted-foreground py-8">
                    No technicians found for this filter.
                  </TableCell>
                </TableRow>
              ) : (
                filteredTechs.map((p) => (
                  <TableRow
                    key={p.technicianId}
                    className="cursor-pointer hover:bg-muted/50"
                    onClick={() => {
                      setJobSearch("");
                      setSelectedTeam(null);
                      setSelectedTech(p);
                    }}
                  >
                    <TableCell className="text-xs">
                      <div className="font-medium">{p.name}</div>
                      <div className="text-[10px] text-muted-foreground capitalize">
                        {p.role.replace(/_/g, " ")}
                      </div>
                    </TableCell>
                    <TableCell className="text-xs">{p.teamName}</TableCell>
                    <TableCell className="text-xs font-mono text-right whitespace-nowrap">
                      {p.cleaningsCompleted}C / {p.maintenanceCompleted}M
                      {p.cleaningsAttemptedNotDone > 0 && (
                        <span className="text-amber-600 dark:text-amber-400"> (+{p.cleaningsAttemptedNotDone} blk)</span>
                      )}
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right font-semibold">
                      {p.totalKwpServiced.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right">
                      {p.avgSiteSizeKwp !== null ? p.avgSiteSizeKwp.toFixed(0) : "—"}
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right">{p.activeWorkingDays}</TableCell>
                    <TableCell className="text-xs font-mono text-right">
                      {p.kwpPerActiveDay !== null ? p.kwpPerActiveDay.toFixed(0) : "—"}
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right font-semibold text-primary">
                      {p.complexityWeightScore.toFixed(1)}
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right">
                      {p.completionRatePct !== null ? `${p.completionRatePct}%` : "N/A"}
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right">
                      {p.firstTimeResolutionPct !== null ? `${p.firstTimeResolutionPct}%` : "N/A"}
                    </TableCell>
                    <TableCell className="text-xs font-mono text-right whitespace-nowrap">
                      {p.jobsPending}
                      {" / "}
                      <span className={p.overdueAssignments > 0 ? "text-rose-600 dark:text-rose-400 font-semibold" : ""}>
                        {p.overdueAssignments}
                      </span>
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

      {/* Team -> Technician -> Individual Job Drill-Down Modal */}
      <Dialog
        open={selectedTeam !== null || selectedTech !== null}
        onOpenChange={(o) => {
          if (!o) {
            setSelectedTeam(null);
            setSelectedTech(null);
          }
        }}
      >
        <DialogContent className="max-w-4xl max-h-[82vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>{drillTitle}</DialogTitle>
            <DialogDescription>
              Historical and active jobs attributed during {rangeLabel}. Click a technician badge to narrow further, or a site to open its workspace.
            </DialogDescription>
          </DialogHeader>

          {selectedTeam && !selectedTech && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-muted-foreground mr-1">Filter by member:</span>
              {teamPerformance.techniciansComparison
                .filter((p) => p.teamId === selectedTeam.teamId)
                .map((p) => (
                  <Button
                    key={p.technicianId}
                    size="sm"
                    variant="outline"
                    className="h-6 text-[11px]"
                    onClick={() => setSelectedTech(p)}
                  >
                    {p.name} ({p.jobsCompleted})
                  </Button>
                ))}
            </div>
          )}

          {selectedTech && selectedTeam && (
            <div>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 text-[11px] px-2"
                onClick={() => setSelectedTech(null)}
              >
                ← Back to {selectedTeam.teamName}
              </Button>
            </div>
          )}

          <div className="relative">
            <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              value={jobSearch}
              onChange={(e) => setJobSearch(e.target.value)}
              placeholder="Search site, job title, technician, or status..."
              className="pl-8 h-8 text-xs"
            />
          </div>

          <div className="overflow-y-auto border rounded-md flex-1">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-xs">Date</TableHead>
                  <TableHead className="text-xs">Site</TableHead>
                  <TableHead className="text-xs text-right">kWp</TableHead>
                  <TableHead className="text-xs">Job</TableHead>
                  <TableHead className="text-xs">Technician</TableHead>
                  <TableHead className="text-xs">Duration</TableHead>
                  <TableHead className="text-xs">Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {drillJobs.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} className="text-center text-xs text-muted-foreground py-8">
                      No jobs recorded in this period.
                    </TableCell>
                  </TableRow>
                ) : (
                  drillJobs.slice(0, 200).map((j) => (
                    <TableRow key={`${j.jobKind}-${j.id}`}>
                      <TableCell className="text-xs font-mono whitespace-nowrap">{j.date}</TableCell>
                      <TableCell className="text-xs font-medium">
                        <Link
                          href={`/sites/${j.siteId}`}
                          className="hover:underline text-primary inline-flex items-center gap-1"
                        >
                          {j.siteName}
                          <ExternalLink className="h-3 w-3" />
                        </Link>
                      </TableCell>
                      <TableCell className="text-xs font-mono text-right">{j.capacityKwp.toFixed(0)}</TableCell>
                      <TableCell className="text-xs">{j.title}</TableCell>
                      <TableCell className="text-xs">{j.technicianName}</TableCell>
                      <TableCell className="text-xs font-mono">{fmtHoursShort(j.durationHours)}</TableCell>
                      <TableCell className="text-xs whitespace-nowrap space-x-1">
                        <Badge variant="outline" className="text-[10px] capitalize">
                          {j.status.replace(/_/g, " ")}
                        </Badge>
                        {j.isOverdue && (
                          <Badge variant="destructive" className="text-[10px]">
                            Overdue
                          </Badge>
                        )}
                        {j.isRepeatVisit && (
                          <Badge variant="outline" className="text-[10px] text-amber-600 border-amber-500/30">
                            Repeat
                          </Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
