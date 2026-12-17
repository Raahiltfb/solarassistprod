"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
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
  Layers,
  RefreshCw,
  ShieldAlert,
  SprayCan,
  Users,
  WifiOff,
  Wrench,
  ClipboardCheck,
  Building2,
} from "lucide-react";
import { formatDate, formatDateTime } from "@/lib/utils";
import { toast } from "sonner";
import { ClientVisitRequestsPanel } from "@/components/client-visit-requests-panel";
import { CleaningLogDialog } from "@/components/cleaning/cleaning-log-dialog";
import { TechnicalVisitLogDialog } from "@/components/technical-visit-log-dialog";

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

type FeedTab = "all" | "strings" | "offline" | "alerts" | "cleanings";

export default function SeniorTechnicianCommandCentrePage() {
  const router = useRouter();
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [feedTab, setFeedTab] = useState<FeedTab>("all");
  const [creatingKey, setCreatingKey] = useState<string | null>(null);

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

  async function openOrCreateIssue(params: {
    key: string;
    linkedTicketId?: string | null;
    siteId: string;
    inverterId?: string | null;
    title: string;
    description: string;
    priority: "p1" | "p2" | "p3" | "p4";
    rootCause: string;
  }) {
    if (params.linkedTicketId) {
      router.push(`/senior-technician/issues/${params.linkedTicketId}`);
      return;
    }
    setCreatingKey(params.key);
    try {
      const res = await fetch("/api/tickets/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          site_id: params.siteId,
          inverter_id: params.inverterId || null,
          title: params.title,
          description: params.description,
          priority: params.priority,
          root_cause: params.rootCause,
          dispatch_technician: false,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ticket?.id) {
        toast.error(json.error || "Failed to open troubleshooting issue");
        return;
      }
      toast.success("Issue opened in your troubleshooting queue");
      router.push(`/senior-technician/issues/${json.ticket.id}`);
    } catch (err: any) {
      toast.error(err?.message || "Server error");
    } finally {
      setCreatingKey(null);
    }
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

  const {
    priorityOverview: po,
    fleetHealth: fh,
    workload: wl,
    priorityIssues,
    attentionFeed,
    notifications,
  } = data;

  const stringIssues: any[] = attentionFeed?.stringIssues || [];
  const offlineSites: any[] = attentionFeed?.offlineSites || [];
  const activeOemAlerts: any[] = attentionFeed?.activeOemAlerts || [];
  const missedCleanings: any[] = attentionFeed?.missedCleanings || [];
  const totalAttentionCount =
    stringIssues.length + offlineSites.length + activeOemAlerts.length + missedCleanings.length;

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
            Live string anomalies, offline sites, OEM alarms, overdue cleanings, and delegated troubleshooting queue.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => load(true)} disabled={refreshing} className="gap-1.5">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <CleaningLogDialog
            onSubmitted={() => load(true)}
            trigger={
              <Button variant="outline" size="sm" className="gap-1.5">
                <SprayCan className="h-3.5 w-3.5" />
                Log Cleaning
              </Button>
            }
          />
          <TechnicalVisitLogDialog
            onSubmitted={() => load(true)}
            trigger={
              <Button size="sm" className="gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white">
                <ClipboardCheck className="h-3.5 w-3.5" />
                Log Technical Visit
              </Button>
            }
          />
          <Button asChild variant="outline" size="sm" className="gap-1.5">
            <Link href="/senior-technician/queue">
              <Wrench className="h-3.5 w-3.5" />
              Open Full Queue
            </Link>
          </Button>
          <Button asChild variant="outline" size="sm" className="gap-1.5">
            <Link href="/diagnostics">
              <Activity className="h-3.5 w-3.5" />
              Technical Intelligence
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

      {/* CLIENT VISIT / TECHNICIAN REQUESTS */}
      <ClientVisitRequestsPanel />

      {/* SECTION 1: FLEET HEALTH */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Fleet Health (Live Telemetry)
          </h2>
          <Link href="/sites" className="text-xs text-primary hover:underline">
            View Assets &amp; Sites →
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
          <Card className={fh.offlineSites > 0 ? "border-red-200 dark:border-red-900/50" : ""}>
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
          <Card className={fh.stringMpptAbnormalities > 0 ? "border-amber-300 dark:border-amber-800" : ""}>
            <CardContent className="p-3.5">
              <div className="flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-400">
                <Layers className="h-3.5 w-3.5" /> String / MPPT
              </div>
              <div className="text-xl font-bold font-mono mt-1 text-amber-700 dark:text-amber-400">
                {fh.stringMpptAbnormalities}
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* SECTION 2: LIVE FLEET ALERTS & ATTENTION FEED (Matches Admin Command Center) */}
      <Card className="border shadow-sm">
        <CardHeader className="pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b bg-muted/20">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-primary" />
              Live Fleet Alerts &amp; Attention Feed ({totalAttentionCount})
            </CardTitle>
            <CardDescription className="text-xs">
              Real-time string issues from Technical Intelligence, offline sites, active OEM alarms, and overdue cleanings.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {(
              [
                ["all", `All (${totalAttentionCount})`],
                ["strings", `String Issues (${stringIssues.length})`],
                ["offline", `Offline Sites (${offlineSites.length})`],
                ["alerts", `OEM Alerts (${activeOemAlerts.length})`],
                ["cleanings", `Missed Cleanings (${missedCleanings.length})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setFeedTab(key)}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                  feedTab === key
                    ? "bg-primary text-primary-foreground shadow-sm"
                    : "bg-background border text-muted-foreground hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </CardHeader>

        <CardContent className="p-4 space-y-4">
          {totalAttentionCount === 0 && (
            <div className="text-center py-8 text-xs text-muted-foreground">
              All monitored sites, strings, and alarms are currently clear.
            </div>
          )}

          {/* STRING ISSUES FROM TECHNICAL INTELLIGENCE */}
          {(feedTab === "all" || feedTab === "strings") && stringIssues.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5" /> String Issues from Technical Intelligence ({stringIssues.length} site{stringIssues.length === 1 ? "" : "s"})
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {stringIssues.map((si) => {
                  const k = `str-${si.siteId}`;
                  return (
                    <div
                      key={k}
                      className="p-3 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/30 dark:bg-amber-950/15 flex flex-col justify-between gap-2 text-xs"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-sm text-foreground">{si.siteName}</span>
                          <div className="flex items-center gap-1">
                            <Badge variant="outline" className="uppercase font-mono text-[10px]">{si.oem}</Badge>
                            <Badge variant={si.disconnectedCount > 0 ? "destructive" : "warning"} className="text-[10px]">
                              {si.flaggedStringsCount} string{si.flaggedStringsCount === 1 ? "" : "s"}
                            </Badge>
                          </div>
                        </div>
                        <p className="text-foreground mt-1 font-medium">{si.topSummary}</p>
                        <p className="text-[11px] text-muted-foreground mt-0.5 line-clamp-1">
                          {si.inverterSerial ? `Inverter ${si.inverterSerial} · ` : ""}
                          {si.recommendedAction}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 pt-1">
                        <Button asChild size="sm" variant="outline" className="h-7 px-2.5 text-[11px]">
                          <Link href={`/diagnostics?site_id=${si.siteId}&tab=site`}>
                            View in Tech Intel
                          </Link>
                        </Button>
                        <Button
                          size="sm"
                          className="h-7 px-2.5 text-[11px]"
                          disabled={creatingKey === k}
                          onClick={() =>
                            openOrCreateIssue({
                              key: k,
                              linkedTicketId: si.linkedTicketId,
                              siteId: si.siteId,
                              inverterId: si.inverterId,
                              title: `[String Anomaly] ${si.siteName} — ${si.topSummary}`,
                              description: `${si.topSummary}\nFlagged strings: ${si.flaggedStringsCount} (${si.disconnectedCount} disconnected, ${si.underperformingCount} underperforming).\nRecommended Action: ${si.recommendedAction}`,
                              priority: si.disconnectedCount > 0 ? "p1" : "p2",
                              rootCause: "string_anomaly",
                            })
                          }
                        >
                          {creatingKey === k
                            ? "Opening..."
                            : si.linkedTicketId
                            ? "Open Tracked Issue"
                            : "Troubleshoot / Delegate"}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* OFFLINE / PARTIALLY OFFLINE SITES */}
          {(feedTab === "all" || feedTab === "offline") && offlineSites.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wider text-red-700 dark:text-red-400 flex items-center gap-1.5">
                <WifiOff className="h-3.5 w-3.5" /> Offline &amp; Partially Offline Sites ({offlineSites.length})
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {offlineSites.map((os) => {
                  const k = `off-${os.siteId}`;
                  return (
                    <div
                      key={k}
                      className="p-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/30 dark:bg-red-950/15 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-sm text-foreground">{os.siteName}</span>
                          <Badge variant={os.isPartialOutage ? "warning" : "destructive"} className="text-[10px]">
                            {os.isPartialOutage
                              ? `${os.offlineInvertersCount}/${os.totalInvertersCount} Inv Offline`
                              : "Site Offline"}
                          </Badge>
                          <Badge variant="outline" className="uppercase font-mono text-[10px]">{os.oem}</Badge>
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                          {os.capacityKwp} kWp {os.location ? `· ${os.location}` : ""}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <Button asChild size="sm" variant="outline" className="h-7 px-2 text-[11px]">
                          <Link href={`/sites/${os.siteId}`}>Site</Link>
                        </Button>
                        <Button
                          size="sm"
                          className="h-7 px-2.5 text-[11px]"
                          disabled={creatingKey === k}
                          onClick={() =>
                            openOrCreateIssue({
                              key: k,
                              linkedTicketId: os.linkedTicketId,
                              siteId: os.siteId,
                              title: os.isPartialOutage
                                ? `[Partial Outage] ${os.siteName} (${os.offlineInvertersCount}/${os.totalInvertersCount} inverters offline)`
                                : `[Site Offline] ${os.siteName} Inverter Communication Loss`,
                              description: `${os.siteName} (${os.capacityKwp} kWp, ${os.oem.toUpperCase()}) reported ${os.status}. ${os.offlineInvertersCount} of ${os.totalInvertersCount} inverter(s) offline.`,
                              priority: os.isPartialOutage ? "p2" : "p1",
                              rootCause: "inverter_offline",
                            })
                          }
                        >
                          {creatingKey === k ? "Opening..." : os.linkedTicketId ? "Open Issue" : "Troubleshoot"}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ACTIVE OEM ALERTS */}
          {(feedTab === "all" || feedTab === "alerts") && activeOemAlerts.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wider text-orange-700 dark:text-orange-400 flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5" /> Active OEM Alerts ({activeOemAlerts.length})
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {activeOemAlerts.slice(0, feedTab === "alerts" ? 50 : 8).map((al) => {
                  const k = `al-${al.id}`;
                  return (
                    <div
                      key={k}
                      className="p-3 rounded-lg border bg-card flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold text-foreground">{al.siteName}</span>
                          <Badge variant="secondary" className="uppercase font-mono text-[10px]">
                            {al.oem} · {al.code}
                          </Badge>
                          <Badge
                            variant={al.severity === "critical" ? "destructive" : "outline"}
                            className="capitalize text-[10px]"
                          >
                            {al.severity}
                          </Badge>
                        </div>
                        <div className="text-foreground mt-0.5 line-clamp-1">{al.title}</div>
                        <div className="text-[10px] text-muted-foreground mt-0.5">
                          Triggered {formatDateTime(al.triggeredAt)}
                          {al.inverterSerial ? ` · SN: ${al.inverterSerial}` : ""}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2.5 text-[11px] shrink-0"
                        disabled={creatingKey === k}
                        onClick={() =>
                          openOrCreateIssue({
                            key: k,
                            linkedTicketId: al.linkedTicketId,
                            siteId: al.siteId,
                            inverterId: al.inverterId,
                            title: `[${String(al.oem).toUpperCase()} ${al.code}] ${al.title}`,
                            description: `${al.description || al.title}\nRecommended Action: ${al.recommendedAction || "Diagnose inverter alarm."}`,
                            priority: al.severity === "critical" ? "p1" : al.severity === "high" ? "p2" : "p3",
                            rootCause: "inverter_fault",
                          })
                        }
                      >
                        {creatingKey === k ? "Opening..." : al.linkedTicketId ? "Open Issue" : "Diagnose"}
                      </Button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* MISSED / OVERDUE CLEANINGS */}
          {(feedTab === "all" || feedTab === "cleanings") && missedCleanings.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                  <SprayCan className="h-3.5 w-3.5 text-emerald-600" /> Missed / Overdue Cleanings ({missedCleanings.length})
                </div>
                <Link href="/senior-technician/cleaning" className="text-[11px] text-primary hover:underline">
                  View Full Cleaning Schedule →
                </Link>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {missedCleanings.slice(0, feedTab === "cleanings" ? 40 : 6).map((mc) => (
                  <div
                    key={mc.siteId}
                    className="p-2.5 rounded-lg border bg-muted/20 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <Link href={`/sites/${mc.siteId}`} className="font-medium text-foreground truncate block hover:underline">
                        {mc.siteName}
                      </Link>
                      <div className="text-[10px] text-muted-foreground">
                        Last cleaned: {mc.lastCleanedOn ? formatDate(mc.lastCleanedOn) : "—"} · Due {formatDate(mc.dueDate)}
                      </div>
                    </div>
                    <Badge variant="outline" className="text-[10px] font-mono shrink-0 text-red-700 border-red-300 bg-red-50/70 dark:bg-red-950/40 dark:text-red-300">
                      {mc.daysOverdue}d overdue{mc.missedCleanings > 0 ? ` · ${mc.missedCleanings} missed` : ""}
                    </Badge>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* SECTION 3: PRIORITY OVERVIEW */}
      <div className="space-y-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Tracked Troubleshooting Queue Overview
        </h2>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <Link href="/senior-technician/queue?priority=p1" className="block">
            <Card className="border-red-200 dark:border-red-900/50 hover:border-red-400 transition-colors">
              <CardContent className="p-3.5">
                <div className="text-xs font-medium text-red-700 dark:text-red-400">Critical (P1)</div>
                <div className="text-2xl font-bold font-mono mt-0.5 text-red-700 dark:text-red-400">{po.critical}</div>
              </CardContent>
            </Card>
          </Link>
          <Link href="/senior-technician/queue?priority=p2" className="block">
            <Card className="border-orange-200 dark:border-orange-900/50 hover:border-orange-400 transition-colors">
              <CardContent className="p-3.5">
                <div className="text-xs font-medium text-orange-700 dark:text-orange-400">High (P2)</div>
                <div className="text-2xl font-bold font-mono mt-0.5 text-orange-700 dark:text-orange-400">{po.high}</div>
              </CardContent>
            </Card>
          </Link>
          <Link href="/senior-technician/queue?priority=p3" className="block">
            <Card className="hover:border-primary/40 transition-colors">
              <CardContent className="p-3.5">
                <div className="text-xs font-medium text-amber-700 dark:text-amber-400">Medium (P3)</div>
                <div className="text-2xl font-bold font-mono mt-0.5">{po.medium}</div>
              </CardContent>
            </Card>
          </Link>
          <Link href="/senior-technician/queue?priority=p4" className="block">
            <Card className="hover:border-primary/40 transition-colors">
              <CardContent className="p-3.5">
                <div className="text-xs font-medium text-muted-foreground">Low (P4)</div>
                <div className="text-2xl font-bold font-mono mt-0.5">{po.low}</div>
              </CardContent>
            </Card>
          </Link>
          <Link href="/senior-technician/queue?stage=overdue" className="block">
            <Card className={`hover:border-destructive/60 transition-colors ${po.overdue > 0 ? "border-destructive/40 bg-destructive/5" : ""}`}>
              <CardContent className="p-3.5">
                <div className="text-xs font-medium text-destructive">Overdue SLA</div>
                <div className="text-2xl font-bold font-mono mt-0.5 text-destructive">{po.overdue}</div>
              </CardContent>
            </Card>
          </Link>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <Card><CardContent className="p-3"><div className="text-[11px] text-muted-foreground">New / Unassigned</div><div className="text-xl font-bold font-mono mt-0.5">{po.newOrUnassigned}</div></CardContent></Card>
          <Card><CardContent className="p-3"><div className="text-[11px] text-muted-foreground">Awaiting Diagnosis</div><div className="text-xl font-bold font-mono mt-0.5">{po.awaitingDiagnosis}</div></CardContent></Card>
          <Card><CardContent className="p-3"><div className="text-[11px] text-muted-foreground">Physical Inspection Needed</div><div className="text-xl font-bold font-mono mt-0.5">{po.requiringPhysicalInspection}</div></CardContent></Card>
          <Card><CardContent className="p-3"><div className="text-[11px] text-muted-foreground">Delegated to Field Techs</div><div className="text-xl font-bold font-mono mt-0.5 text-indigo-600 dark:text-indigo-400">{po.delegatedToJunior}</div></CardContent></Card>
          <Card><CardContent className="p-3"><div className="text-[11px] text-muted-foreground">Awaiting Review / Closure</div><div className="text-xl font-bold font-mono mt-0.5 text-amber-600 dark:text-amber-400">{po.awaitingReviewOrClosure}</div></CardContent></Card>
        </div>
      </div>

      {/* SECTION 4: TRACKED UNRESOLVED TICKETS + WORKLOAD & NOTIFICATIONS */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="lg:col-span-2">
          <CardHeader className="pb-3 flex flex-row items-center justify-between">
            <div>
              <CardTitle className="text-base">Immediate Unresolved Issues</CardTitle>
              <CardDescription className="text-xs">
                Open troubleshooting tickets sorted by review urgency, severity, and age.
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
                      No open troubleshooting tickets. Use the Live Fleet Alerts feed above to open any live string issue or offline site for diagnosis &amp; delegation.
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
                            issue.troubleshooting_stage === "awaiting_senior_review" ? "bg-amber-600 text-white" : ""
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
