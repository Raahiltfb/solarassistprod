"use client";

import { useEffect, useState } from "react";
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
  AlertTriangle,
  Activity,
  Bell,
  CheckCircle2,
  ChevronRight,
  Clock,
  Cpu,
  RefreshCw,
  ShieldAlert,
  UserCheck,
  Users,
  WifiOff,
  Wrench,
  ClipboardCheck,
  Building2,
} from "lucide-react";
import { formatDateTime } from "@/lib/utils";
import { toast } from "sonner";

const PRIORITY_STYLES: Record<string, string> = {
  p1: "bg-red-100 text-red-800 border-red-300 dark:bg-red-950/60 dark:text-red-300",
  p2: "bg-orange-100 text-orange-800 border-orange-300 dark:bg-orange-950/60 dark:text-orange-300",
  p3: "bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300",
  p4: "bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300",
};

const STAGE_LABELS: Record<string, string> = {
  new: "New",
  acknowledged: "Acknowledged",
  diagnosing: "Diagnosing",
  physical_inspection_required: "Physical Inspection Required",
  delegated: "Delegated to Field Tech",
  visit_in_progress: "Visit In Progress",
  awaiting_senior_review: "Awaiting Senior Review",
  resolved: "Resolved",
  closed: "Closed",
  escalated: "Escalated",
};

export default function SeniorTechnicianCommandCentrePage() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  async function load(silent = false) {
    if (!silent) setLoading(true);
    else setRefreshing(true);
    try {
      const res = await fetch("/api/senior-technician/overview", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Failed to load Command Centre");
      } else {
        setData(json);
      }
    } catch (err: any) {
      toast.error(err?.message || "Network error loading dashboard");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function markAllNotificationsRead() {
    await fetch("/api/notifications/read", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mark_all: true }),
    });
    load(true);
  }

  if (loading) {
    return (
      <div className="p-8 text-center text-sm text-muted-foreground animate-pulse">
        Loading Senior Technician Command Centre...
      </div>
    );
  }

  if (!data) {
    return (
      <div className="p-8 text-center space-y-3">
        <ShieldAlert className="h-8 w-8 text-destructive mx-auto" />
        <p className="text-sm text-muted-foreground">Unable to load troubleshooting overview.</p>
        <Button onClick={() => load()}>Retry</Button>
      </div>
    );
  }

  const { priorityOverview: po, fleetHealth: fh, workload: wl, priorityIssues, notifications } = data;
  const unreadNotifs = (notifications || []).filter((n: any) => !n.is_read);
  const awaitingReviewList = (priorityIssues || []).filter(
    (i: any) => i.troubleshooting_stage === "awaiting_senior_review"
  );

  return (
    <div className="space-y-6 pb-8" data-testid="senior-tech-command-centre">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Badge variant="secondary" className="text-[11px] font-semibold">
              Technical Troubleshooting Command Centre
            </Badge>
            {unreadNotifs.length > 0 && (
              <Badge className="bg-amber-500 text-white text-[11px]">
                {unreadNotifs.length} Unread Alert{unreadNotifs.length === 1 ? "" : "s"}
              </Badge>
            )}
          </div>
          <h1 className="text-2xl sm:text-3xl font-display font-semibold tracking-tight mt-1">
            Fleet Troubleshooting Operations
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Primary owner of technical fault diagnosis, remote verification, and delegated field inspections.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => load(true)} disabled={refreshing} className="gap-1.5">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button asChild size="sm" className="gap-1.5">
            <Link href="/senior-technician/queue">
              <Wrench className="h-3.5 w-3.5" />
              Open Full Queue
            </Link>
          </Button>
          <Button asChild variant="outline" size="sm" className="gap-1.5">
            <Link href="/diagnostics">
              <Activity className="h-3.5 w-3.5" />
              String &amp; Inverter Diagnostics
            </Link>
          </Button>
        </div>
      </div>

      {/* Prominent Awaiting Senior Review Alert Banner */}
      {awaitingReviewList.length > 0 && (
        <Card className="border-amber-400 bg-amber-50/70 dark:bg-amber-950/30 shadow-sm">
          <CardContent className="p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-amber-500/20 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
                <ClipboardCheck className="h-5 w-5" />
              </div>
              <div>
                <div className="font-semibold text-sm text-amber-950 dark:text-amber-100">
                  {awaitingReviewList.length} Delegated Site Visit{awaitingReviewList.length === 1 ? "" : "s"} Awaiting Your Verification
                </div>
                <p className="text-xs text-amber-800 dark:text-amber-300">
                  Field technicians have submitted inspection evidence. Review findings before resolving or requesting rework.
                </p>
              </div>
            </div>
            <Button asChild size="sm" className="bg-amber-600 hover:bg-amber-700 text-white">
              <Link href={`/senior-technician/issues/${awaitingReviewList[0].id}`}>
                Review Now <ChevronRight className="h-4 w-4 ml-1" />
              </Link>
            </Button>
          </CardContent>
        </Card>
      )}

      {/* SECTION 1: PRIORITY OVERVIEW */}
      <div className="space-y-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Priority Overview
        </h2>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <Link href="/senior-technician/queue?priority=p1" className="block">
            <Card className="border-red-200 dark:border-red-900/50 hover:border-red-400 transition-colors">
              <CardContent className="p-4">
                <div className="text-xs font-medium text-red-700 dark:text-red-400">Critical (P1)</div>
                <div className="text-2xl font-bold font-mono mt-1 text-red-700 dark:text-red-400">{po.critical}</div>
              </CardContent>
            </Card>
          </Link>
          <Link href="/senior-technician/queue?priority=p2" className="block">
            <Card className="border-orange-200 dark:border-orange-900/50 hover:border-orange-400 transition-colors">
              <CardContent className="p-4">
                <div className="text-xs font-medium text-orange-700 dark:text-orange-400">High (P2)</div>
                <div className="text-2xl font-bold font-mono mt-1 text-orange-700 dark:text-orange-400">{po.high}</div>
              </CardContent>
            </Card>
          </Link>
          <Link href="/senior-technician/queue?priority=p3" className="block">
            <Card className="hover:border-primary/40 transition-colors">
              <CardContent className="p-4">
                <div className="text-xs font-medium text-amber-700 dark:text-amber-400">Medium (P3)</div>
                <div className="text-2xl font-bold font-mono mt-1">{po.medium}</div>
              </CardContent>
            </Card>
          </Link>
          <Link href="/senior-technician/queue?priority=p4" className="block">
            <Card className="hover:border-primary/40 transition-colors">
              <CardContent className="p-4">
                <div className="text-xs font-medium text-muted-foreground">Low (P4)</div>
                <div className="text-2xl font-bold font-mono mt-1">{po.low}</div>
              </CardContent>
            </Card>
          </Link>
          <Link href="/senior-technician/queue?stage=overdue" className="block">
            <Card className={`hover:border-destructive/60 transition-colors ${po.overdue > 0 ? "border-destructive/40 bg-destructive/5" : ""}`}>
              <CardContent className="p-4">
                <div className="text-xs font-medium text-destructive">Overdue SLA</div>
                <div className="text-2xl font-bold font-mono mt-1 text-destructive">{po.overdue}</div>
              </CardContent>
            </Card>
          </Link>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <Card>
            <CardContent className="p-3.5">
              <div className="text-[11px] text-muted-foreground">New / Unassigned</div>
              <div className="text-xl font-bold font-mono mt-0.5">{po.newOrUnassigned}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="text-[11px] text-muted-foreground">Awaiting Diagnosis</div>
              <div className="text-xl font-bold font-mono mt-0.5">{po.awaitingDiagnosis}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="text-[11px] text-muted-foreground">Physical Inspection Needed</div>
              <div className="text-xl font-bold font-mono mt-0.5">{po.requiringPhysicalInspection}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="text-[11px] text-muted-foreground">Delegated to Field Techs</div>
              <div className="text-xl font-bold font-mono mt-0.5 text-indigo-600 dark:text-indigo-400">{po.delegatedToJunior}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="text-[11px] text-muted-foreground">Awaiting Review / Closure</div>
              <div className="text-xl font-bold font-mono mt-0.5 text-amber-600 dark:text-amber-400">{po.awaitingReviewOrClosure}</div>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* SECTION 2: FLEET HEALTH (Technical Only — No Commercial/Revenue KPIs) */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Fleet Health (Monitored Assets)
          </h2>
          <Link href="/overview" className="text-xs text-primary hover:underline">
            View Fleet Monitoring →
          </Link>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
          <Card>
            <CardContent className="p-3.5">
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <Building2 className="h-3.5 w-3.5" /> Monitored Sites
              </div>
              <div className="text-xl font-bold font-mono mt-1">{fh.totalMonitoredSites}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="flex items-center gap-1.5 text-[11px] text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5" /> Online Sites
              </div>
              <div className="text-xl font-bold font-mono mt-1 text-emerald-600 dark:text-emerald-400">{fh.onlineSites}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="flex items-center gap-1.5 text-[11px] text-red-600 dark:text-red-400">
                <WifiOff className="h-3.5 w-3.5" /> Offline Sites
              </div>
              <div className="text-xl font-bold font-mono mt-1 text-red-600 dark:text-red-400">{fh.offlineSites}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="flex items-center gap-1.5 text-[11px] text-orange-600 dark:text-orange-400">
                <AlertTriangle className="h-3.5 w-3.5" /> Active Fault Sites
              </div>
              <div className="text-xl font-bold font-mono mt-1">{fh.sitesWithActiveFaults}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="flex items-center gap-1.5 text-[11px] text-amber-600 dark:text-amber-400">
                <Activity className="h-3.5 w-3.5" /> Abnormal Gen
              </div>
              <div className="text-xl font-bold font-mono mt-1">{fh.sitesWithAbnormalGeneration}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <Cpu className="h-3.5 w-3.5" /> Inv Comm Issues
              </div>
              <div className="text-xl font-bold font-mono mt-1">{fh.invertersWithCommIssues}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <ShieldAlert className="h-3.5 w-3.5" /> String / MPPT
              </div>
              <div className="text-xl font-bold font-mono mt-1">{fh.stringMpptAbnormalities}</div>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* SECTION 3: PRIORITY UNRESOLVED ISSUES + WORKLOAD & NOTIFICATIONS */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Top Priority Unresolved Issues */}
        <Card className="lg:col-span-2">
          <CardHeader className="pb-3 flex flex-row items-center justify-between">
            <div>
              <CardTitle className="text-base">Immediate Unresolved Issues</CardTitle>
              <CardDescription className="text-xs">
                Sorted by review urgency, severity, and age. Click any row to diagnose or delegate.
              </CardDescription>
            </div>
            <Button asChild variant="ghost" size="sm" className="text-xs">
              <Link href="/senior-technician/queue">View All →</Link>
            </Button>
          </CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            <Table className="text-xs">
              <TableHeader>
                <TableRow>
                  <TableHead>Priority</TableHead>
                  <TableHead>Site &amp; Issue</TableHead>
                  <TableHead>OEM</TableHead>
                  <TableHead>Workflow Stage</TableHead>
                  <TableHead>Executing Tech</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {priorityIssues.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center py-8 text-muted-foreground">
                      No open technical issues in the troubleshooting queue.
                    </TableCell>
                  </TableRow>
                ) : (
                  priorityIssues.map((issue: any) => (
                    <TableRow key={issue.id} className="hover:bg-muted/40">
                      <TableCell>
                        <Badge variant="outline" className={`uppercase font-mono text-[10px] ${PRIORITY_STYLES[issue.priority] || ""}`}>
                          {issue.priority}
                        </Badge>
                        {issue.is_overdue && (
                          <div className="text-[10px] text-destructive font-semibold mt-0.5 flex items-center gap-0.5">
                            <Clock className="h-2.5 w-2.5" /> Overdue
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="font-semibold text-foreground">{issue.site_name}</div>
                        <div className="text-muted-foreground line-clamp-1">{issue.title}</div>
                        <div className="text-[10px] text-muted-foreground font-mono mt-0.5">
                          {issue.fault_code ? `Code: ${issue.fault_code}` : ""}
                          {issue.inverter_serial ? ` · SN: ${issue.inverter_serial}` : ""}
                        </div>
                      </TableCell>
                      <TableCell className="uppercase font-mono text-[11px]">{issue.oem}</TableCell>
                      <TableCell>
                        <Badge
                          variant={issue.troubleshooting_stage === "awaiting_senior_review" ? "default" : "secondary"}
                          className={`text-[10px] ${
                            issue.troubleshooting_stage === "awaiting_senior_review"
                              ? "bg-amber-600 text-white"
                              : ""
                          }`}
                        >
                          {STAGE_LABELS[issue.troubleshooting_stage] || issue.troubleshooting_stage}
                        </Badge>
                        {issue.requires_physical_inspection && (
                          <div className="text-[10px] text-indigo-600 dark:text-indigo-400 font-medium mt-0.5">
                            Physical Visit Flagged
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        {issue.delegated_tech_name ? (
                          <span className="font-medium text-indigo-700 dark:text-indigo-300">
                            {issue.delegated_tech_name}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">Senior Tech Only</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button asChild size="sm" variant="outline" className="h-7 px-2.5 text-xs">
                          <Link href={`/senior-technician/issues/${issue.id}`}>
                            {issue.troubleshooting_stage === "awaiting_senior_review" ? "Review" : "Diagnose"}
                          </Link>
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        {/* Right Column: Workload Summary + Junior Technician Capacity + Notifications */}
        <div className="space-y-6">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <Users className="h-4 w-4 text-primary" /> Operational Workload
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div className="p-2.5 rounded-lg bg-muted/50">
                  <div className="text-muted-foreground">My Active Queue</div>
                  <div className="text-lg font-bold font-mono">{wl.assignedToSenior}</div>
                </div>
                <div className="p-2.5 rounded-lg bg-muted/50">
                  <div className="text-muted-foreground">Delegated Active</div>
                  <div className="text-lg font-bold font-mono text-indigo-600 dark:text-indigo-400">{wl.delegatedToJuniors}</div>
                </div>
                <div className="p-2.5 rounded-lg bg-muted/50">
                  <div className="text-muted-foreground">Pending Site Visits</div>
                  <div className="text-lg font-bold font-mono">{wl.pendingSiteVisits}</div>
                </div>
                <div className="p-2.5 rounded-lg bg-muted/50">
                  <div className="text-muted-foreground">Awaiting Evidence</div>
                  <div className="text-lg font-bold font-mono">{wl.awaitingCompletionEvidence}</div>
                </div>
              </div>

              <div className="pt-2 border-t space-y-2">
                <div className="font-semibold text-[11px] uppercase tracking-wider text-muted-foreground">
                  Site Technicians (Delegation Pool)
                </div>
                <div className="space-y-1.5 max-h-60 overflow-y-auto">
                  {(wl.juniorTechnicians || []).map((jt: any) => (
                    <div
                      key={jt.id}
                      className="flex items-center justify-between p-2 rounded-md border bg-card"
                    >
                      <div>
                        <div className="font-medium text-foreground">{jt.full_name}</div>
                        <div className="text-[10px] text-muted-foreground">
                          {jt.team_name ? `Team ${jt.team_name}` : "Site Technician"}
                        </div>
                      </div>
                      <div className="text-right">
                        <Badge variant={jt.active_jobs === 0 ? "secondary" : "outline"} className="text-[10px] font-mono">
                          {jt.active_jobs} tech job{jt.active_jobs === 1 ? "" : "s"}
                        </Badge>
                        {jt.awaiting_review > 0 && (
                          <div className="text-[10px] text-amber-600 font-semibold">
                            {jt.awaiting_review} for review
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Notifications Feed */}
          <Card>
            <CardHeader className="pb-2 flex flex-row items-center justify-between">
              <CardTitle className="text-base flex items-center gap-2">
                <Bell className="h-4 w-4 text-primary" /> Notifications
              </CardTitle>
              {unreadNotifs.length > 0 && (
                <Button variant="ghost" size="sm" onClick={markAllNotificationsRead} className="h-7 text-[11px]">
                  Mark all read
                </Button>
              )}
            </CardHeader>
            <CardContent className="space-y-2 max-h-72 overflow-y-auto text-xs">
              {(notifications || []).length === 0 ? (
                <p className="text-muted-foreground py-4 text-center">No recent troubleshooting notifications.</p>
              ) : (
                notifications.slice(0, 12).map((n: any) => (
                  <Link
                    key={n.id}
                    href={n.ticket_id ? `/senior-technician/issues/${n.ticket_id}` : "/senior-technician/queue"}
                    className={`block p-2.5 rounded-lg border transition-colors hover:bg-muted/40 ${
                      !n.is_read ? "border-primary/40 bg-primary/5" : "bg-card"
                    }`}
                  >
                    <div className="font-semibold text-foreground flex items-center justify-between gap-2">
                      <span className="truncate">{n.title}</span>
                      {!n.is_read && <span className="h-2 w-2 rounded-full bg-primary shrink-0" />}
                    </div>
                    <p className="text-muted-foreground mt-0.5 line-clamp-2">{n.message}</p>
                    <div className="text-[10px] text-muted-foreground mt-1">{formatDateTime(n.created_at)}</div>
                  </Link>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
