"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  ShieldAlert,
  CheckCircle2,
  ArrowLeft,
  Settings,
  Rocket,
  Plus,
  Wrench,
  Check,
  AlertTriangle,
  Trash2,
} from "lucide-react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { createClient } from "@/lib/supabase/client";
import { readClientCache, writeClientCache } from "@/lib/client-cache";
import { SubNav } from "@/components/sub-nav";
import {
  Site,
  SiteCleaningRule,
  TechnicianTeam,
  CleaningPlan,
  CleaningPlanAssignment,
  PlanStatus,
} from "@/lib/types";
import { CleaningVisit } from "@/lib/cleaning-domain";
import { PlannerMatrix } from "@/components/cleaning/planner-matrix";
import { SiteRuleDialog } from "@/components/cleaning/site-rule-dialog";
import { BulkRuleDialog } from "@/components/cleaning/bulk-rule-dialog";
import { ConflictsDialog } from "@/components/cleaning/conflicts-dialog";
import { validateAssignmentConstraint } from "@/lib/cleaning-scheduler";

export default function CleaningPlannerPage() {
  const sb = createClient();

  const [currentDate, setCurrentDate] = useState<Date>(new Date());
  const [sites, setSites] = useState<Site[]>([]);
  const [locations, setLocations] = useState<any[]>([]);
  const [rules, setRules] = useState<SiteCleaningRule[]>([]);
  const [teams, setTeams] = useState<TechnicianTeam[]>([]);
  const [plan, setPlan] = useState<CleaningPlan | null>(null);
  const [assignments, setAssignments] = useState<CleaningPlanAssignment[]>([]);
  const [cleaningVisits, setCleaningVisits] = useState<CleaningVisit[]>([]);
  const [serviceRequests, setServiceRequests] = useState<any[]>([]);

  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [publishing, setPublishing] = useState(false);

  // Conflicts Dialog state
  const [conflictsDialogOpen, setConflictsDialogOpen] = useState(false);

  // Results banner state after automatic planning
  const [planResultSummary, setPlanResultSummary] = useState<string | null>(null);

  // Dialogs
  const [singleRuleSite, setSingleRuleSite] = useState<Site | null>(null);
  const [singleRuleOpen, setSingleRuleOpen] = useState(false);
  const [bulkRuleOpen, setBulkRuleOpen] = useState(false);

  const [usePrevMonthTemplate, setUsePrevMonthTemplate] = useState(true);
  const [executionWos, setExecutionWos] = useState<any[]>([]);

  const year = currentDate.getFullYear();
  const month = currentDate.getMonth() + 1;
  const monthName = currentDate.toLocaleString("en-IN", { month: "long" });

  async function loadData(opts?: { silent?: boolean }) {
    if (!opts?.silent) setLoading(true);
    try {
      const cyclePeriod = `${year}-${String(month).padStart(2, "0")}`;

      const [{ data: s }, { data: r }, { data: t }, { data: wo }, { data: cv }, { data: locs }] = await Promise.all([
        sb.from("sites").select("*").order("name"),
        sb.from("site_cleaning_rules").select("*"),
        sb.from("technician_teams").select("*, technician_team_members(*, profiles(*))").eq("is_active", true).order("name"),
        sb.from("work_orders").select("*, sites(name)"),
        sb.from("cleaning_visits").select("*, sites(*), technician_teams(*)").eq("cycle_period", cyclePeriod).order("target_due_date", { ascending: true }),
        sb.from("cleaning_locations").select("*, sites(id, name)").order("name"),
      ]);

      const loadedVisits = (cv as CleaningVisit[]) ?? [];
      const loadedTeams = (t as TechnicianTeam[]) ?? [];
      const nextSites = (s as Site[]) ?? [];
      const nextLocations = (locs as any[]) ?? [];
      const nextRules = (r as SiteCleaningRule[]) ?? [];
      const nextExecWos = wo?.filter((w) => w.type === "cleaning") ?? [];
      const nextServiceReqs = wo?.filter((w) => w.type !== "cleaning" && w.team_id) ?? [];
      setSites(nextSites);
      setLocations(nextLocations);
      setRules(nextRules);
      setTeams(loadedTeams);
      setExecutionWos(nextExecWos);
      setServiceRequests(nextServiceReqs);
      setCleaningVisits(loadedVisits);

      const plannedCount = loadedVisits.filter((v) => v.status === "planned" || v.status === "approved" || v.status === "published").length;
      const unscheduledCount = loadedVisits.filter((v) => v.status === "unscheduled").length;
      const summary = `${monthName} planned: ${plannedCount} cleaning visits · ${loadedTeams.length} teams · ${unscheduledCount} unscheduled`;
      setPlanResultSummary(summary);

      // Fetch or create plan for this month
      const { data: p } = await sb
        .from("cleaning_plans")
        .select("*")
        .eq("year", year)
        .eq("month", month)
        .maybeSingle();

      let nextPlan: CleaningPlan | null = null;
      let nextAssignments: CleaningPlanAssignment[] = [];
      if (p) {
        nextPlan = p as CleaningPlan;
        setPlan(nextPlan);
        const { data: a } = await sb
          .from("cleaning_plan_assignments")
          .select("*, sites(*), technician_teams(*)")
          .eq("plan_id", p.id)
          .order("scheduled_date", { ascending: true })
          .order("sequence_order", { ascending: true });

        nextAssignments = (a as CleaningPlanAssignment[]) ?? [];
        setAssignments(nextAssignments);
      } else {
        setPlan(null);
        setAssignments([]);
      }

      writeClientCache(`cleaning:planner:${cyclePeriod}`, {
        sites: nextSites,
        locations: nextLocations,
        rules: nextRules,
        teams: loadedTeams,
        executionWos: nextExecWos,
        serviceRequests: nextServiceReqs,
        cleaningVisits: loadedVisits,
        plan: nextPlan,
        assignments: nextAssignments,
        planResultSummary: summary,
      });
    } catch (err) {
      console.error("Error loading planner data:", err);
    }
    setLoading(false);
  }

  useEffect(() => {
    const cyclePeriod = `${year}-${String(month).padStart(2, "0")}`;
    const cached = readClientCache<any>(`cleaning:planner:${cyclePeriod}`);
    if (cached) {
      setSites(cached.sites ?? []);
      setLocations(cached.locations ?? []);
      setRules(cached.rules ?? []);
      setTeams(cached.teams ?? []);
      setExecutionWos(cached.executionWos ?? []);
      setServiceRequests(cached.serviceRequests ?? []);
      setCleaningVisits(cached.cleaningVisits ?? []);
      setPlan(cached.plan ?? null);
      setAssignments(cached.assignments ?? []);
      setPlanResultSummary(cached.planResultSummary ?? null);
      setLoading(false);
      loadData({ silent: true });
    } else {
      setPlanResultSummary(null);
      loadData();
    }
  }, [year, month]);

  // Compute Month Performance KPIs (Plan vs Actual)
  const totalPlanned = assignments.length;
  let completedCount = 0;
  let onTimeCount = 0;
  let lateCount = 0;
  let missedCount = 0;
  let totalDelayDays = 0;

  const todayStr = new Date().toISOString().split("T")[0];

  assignments.forEach((assign) => {
    const matchedWo = executionWos.find(
      (wo) => wo.site_id === assign.site_id && (wo.scheduled_date === assign.scheduled_date || wo.scheduled_date === assign.target_date)
    );

    if (matchedWo?.status === "completed") {
      completedCount++;
      if (matchedWo.completed_at && assign.scheduled_date) {
        const compDate = matchedWo.completed_at.split("T")[0];
        if (compDate <= assign.scheduled_date) {
          onTimeCount++;
        } else {
          lateCount++;
          const diffDays = Math.round((new Date(compDate).getTime() - new Date(assign.scheduled_date).getTime()) / 86400_000);
          totalDelayDays += Math.max(0, diffDays);
        }
      } else {
        onTimeCount++;
      }
    } else if (assign.scheduled_date < todayStr) {
      missedCount++;
    }
  });

  const completionRate = totalPlanned > 0 ? Math.round((completedCount / totalPlanned) * 100) : 0;
  const avgDelay = completedCount > 0 ? (totalDelayDays / completedCount).toFixed(1) : "0.0";

  // Rule map lookup
  const ruleMap = new Map<string, SiteCleaningRule>();
  rules.forEach((r) => ruleMap.set(r.site_id, r));

  const unconfiguredSites = sites.filter((s) => {
    const r = ruleMap.get(s.id);
    return !r || !r.is_configured;
  });

  const conflictsCount = assignments.filter((a) => a.constraint_state !== "valid").length;

  // Month navigation range: Dynamic months relative to current date (Aug 2026 - Dec 2026 or dynamic range)
  const baseYear = currentDate.getFullYear();
  const baseMonth = currentDate.getMonth();
  const monthNavItems = [-2, -1, 0, 1, 2].map((offset) => {
    const d = new Date(baseYear, baseMonth + offset, 1);
    const mNum = d.getMonth() + 1;
    const yNum = d.getFullYear();
    const label = d.toLocaleString("en-IN", { month: "short", year: "numeric" });
    return { label, year: yNum, month: mNum };
  });

  // Clear schedule handler
  const [clearing, setClearing] = useState(false);
  const [openClearDialog, setOpenClearDialog] = useState(false);

  async function handleClearSchedule() {
    setClearing(true);
    try {
      const res = await fetch("/api/cleaning/planner/clear", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ year, month }),
      });

      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to clear schedule");
      } else {
        toast.success(data.message || "Schedule cleared!");
        setOpenClearDialog(false);
        loadData();
      }
    } catch (err: any) {
      toast.error(err?.message || "Server error clearing schedule");
    }
    setClearing(false);
  }

  // Trigger Automatic Optimizer
  async function handlePlanAutomatically() {
    setGenerating(true);
    setPlanResultSummary(null);

    try {
      const res = await fetch("/api/cleaning/planner/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          year,
          month,
          planning_capacity_mins: plan?.planning_capacity_mins || 480,
          scheduling_tolerance_days: plan?.scheduling_tolerance_days || 2,
          use_previous_month_template: usePrevMonthTemplate,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to plan month automatically");
      } else {
        const summaryMsg = `${monthName} planned: ${data.assignmentsCount} cleaning visits · ${teams.length} teams · ${data.unscheduledSitesCount} unscheduled`;
        setPlanResultSummary(summaryMsg);
        toast.success(summaryMsg);
        loadData();
      }
    } catch (err: any) {
      toast.error(err?.message || "Server error planning month");
    }
    setGenerating(false);
  }

  // Trigger Idempotent Publish API (full month or rolling 7-day window)
  async function handlePublishSchedule(rollingDays?: number) {
    if (!plan) return;
    setPublishing(true);
    try {
      const payload: Record<string, any> = { plan_id: plan.id };
      if (rollingDays && rollingDays > 0) {
        payload.rolling_days = rollingDays;
      }
      const res = await fetch("/api/cleaning/planner/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to publish schedule");
      } else {
        if (!rollingDays) {
          setPlan((prev) => (prev ? { ...prev, status: "published" } : prev));
        }
        toast.success(data.message || "Schedule published! Today's field work dispatched.");
        await loadData();
      }
    } catch (err: any) {
      toast.error(err?.message || "Server error publishing schedule");
    } finally {
      setPublishing(false);
    }
  }

  async function handleUpdatePlanStatus(newStatus: PlanStatus) {
    if (!plan) return;
    const { error } = await sb.from("cleaning_plans").update({ status: newStatus }).eq("id", plan.id);
    if (error) {
      toast.error(error.message);
    } else {
      toast.success(`Plan moved to ${newStatus.toUpperCase()}`);
      loadData();
    }
  }

  // Handle Manual Assignment Modifications — synced atomically across Planner, Visits, Work Orders, Tech Routes & Client Portal
  async function handleUpdateAssignment(assignmentId: string, newTeamId: string, newDateStr: string) {
    const targetAssign = assignments.find((a) => a.id === assignmentId);
    if (!targetAssign) return;

    try {
      const res = await fetch("/api/cleaning/schedule", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          assignmentId,
          teamId: newTeamId,
          scheduledDate: newDateStr,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        toast.error(data.error || "Failed to update visit");
      } else {
        toast.success(`Updated visit for ${targetAssign.sites?.name || "Site"} (synced to planner, crew & client)`);
        loadData();
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to update visit");
    }
  }

  async function handleRemoveAssignment(assignmentId: string) {
    try {
      const res = await fetch("/api/cleaning/schedule", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assignmentId }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        toast.error(data.error || "Failed to delete visit");
      } else {
        toast.success("Scheduled cleaning deleted from planner, technician routes & client schedule");
        loadData();
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to delete visit");
    }
  }

  async function handleAddManualAssignment(targetId: string, teamId: string, dateStr: string) {
    const isGroup = targetId.startsWith("group:");
    const cleaningLocationId = isGroup ? targetId.slice(6) : undefined;
    const siteId = isGroup ? undefined : targetId;
    const label = isGroup
      ? locations.find((l) => l.id === cleaningLocationId)?.name || "Location Group"
      : sites.find((s) => s.id === siteId)?.name || "Site";

    try {
      const res = await fetch("/api/cleaning/schedule", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          siteId,
          cleaningLocationId,
          teamId,
          scheduledDate: dateStr,
          scheduleType: "planner",
          notes: `Manually scheduled for ${label} on ${dateStr}`,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        toast.error(data.error || "Failed to add scheduled visit");
      } else {
        toast.success(`Scheduled ${label} on ${dateStr} (added to planner, crew route & client schedule)`);
        loadData();
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to add scheduled visit");
    }
  }

  return (
    <div className="space-y-6 pb-12" data-testid="cleaning-planner-page">
      <SubNav hub="cleaning" />

      {/* Header & Multi-Month Selector Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-3">
            <h1 className="text-2xl lg:text-3xl font-display font-bold tracking-tight text-foreground">
              {monthName} {year} Monthly Cleaning Planner
            </h1>
          </div>
          <p className="text-xs text-muted-foreground">
            {sites.length} sites · {assignments.length} planned visits · {teams.length} teams
          </p>
        </div>

        {/* Multi-Month Navigation Strip */}
        <div className="flex items-center gap-1.5 bg-muted/40 p-1 border rounded-xl shadow-sm overflow-x-auto max-w-full no-scrollbar">
          {monthNavItems.map((mItem) => {
            const isSelected = mItem.year === year && mItem.month === month;
            return (
              <button
                key={`${mItem.year}-${mItem.month}`}
                type="button"
                onClick={() => setCurrentDate(new Date(mItem.year, mItem.month - 1, 1))}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold font-mono transition-colors ${
                  isSelected
                    ? "bg-primary text-primary-foreground shadow-sm"
                    : "text-muted-foreground hover:bg-background hover:text-foreground"
                }`}
              >
                {mItem.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* MONTH PERFORMANCE KPI BAR (PLAN vs ACTUAL PERFORMANCE) */}
      <div className="space-y-2">
        <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground flex items-center justify-between">
          <span>Month Performance Metrics ({monthName} {year})</span>
          <span className="font-mono text-xs text-foreground font-normal">
            Status: <strong className="uppercase font-semibold">{plan?.status || "Draft"}</strong>
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
          <Card className="border shadow-sm bg-card">
            <CardContent className="p-3 space-y-1">
              <span className="text-[10px] text-muted-foreground uppercase font-bold">Planned</span>
              <div className="text-xl font-bold font-mono text-foreground">{totalPlanned}</div>
              <span className="text-[10px] text-muted-foreground">Visits</span>
            </CardContent>
          </Card>

          <Card className="border shadow-sm bg-card">
            <CardContent className="p-3 space-y-1">
              <span className="text-[10px] text-muted-foreground uppercase font-bold">Completed</span>
              <div className="text-xl font-bold font-mono text-emerald-600 dark:text-emerald-400">{completedCount}</div>
              <span className="text-[10px] text-emerald-600 font-medium">{completionRate}% rate</span>
            </CardContent>
          </Card>

          <Card className="border shadow-sm bg-card">
            <CardContent className="p-3 space-y-1">
              <span className="text-[10px] text-muted-foreground uppercase font-bold">On-Time</span>
              <div className="text-xl font-bold font-mono text-emerald-600 dark:text-emerald-400">{onTimeCount}</div>
              <span className="text-[10px] text-muted-foreground">Schedule adherence</span>
            </CardContent>
          </Card>

          <Card className="border shadow-sm bg-card">
            <CardContent className="p-3 space-y-1">
              <span className="text-[10px] text-muted-foreground uppercase font-bold">Late Visits</span>
              <div className="text-xl font-bold font-mono text-amber-600 dark:text-amber-400">{lateCount}</div>
              <span className="text-[10px] text-muted-foreground">Delayed execution</span>
            </CardContent>
          </Card>

          <Card className="border shadow-sm bg-card">
            <CardContent className="p-3 space-y-1">
              <span className="text-[10px] text-muted-foreground uppercase font-bold">Missed</span>
              <div className="text-xl font-bold font-mono text-destructive">{missedCount}</div>
              <span className="text-[10px] text-muted-foreground">Outstanding</span>
            </CardContent>
          </Card>

          <Card className="border shadow-sm bg-card">
            <CardContent className="p-3 space-y-1">
              <span className="text-[10px] text-muted-foreground uppercase font-bold">Avg Delay</span>
              <div className="text-xl font-bold font-mono text-foreground">{avgDelay}d</div>
              <span className="text-[10px] text-muted-foreground">Days per visit</span>
            </CardContent>
          </Card>

          <Card
            className="border shadow-sm bg-card cursor-pointer hover:border-amber-500/50 transition"
            onClick={() => setConflictsDialogOpen(true)}
          >
            <CardContent className="p-3 space-y-1">
              <span className="text-[10px] text-muted-foreground uppercase font-bold">Conflicts</span>
              <div className="text-xl font-bold font-mono text-amber-600">{conflictsCount}</div>
              <span className="text-[10px] text-amber-600 underline font-medium flex items-center gap-1">
                <ShieldAlert className="h-3 w-3 inline" /> Inspect ({conflictsCount})
              </span>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Site Cleaning Configuration Warning / Action Banner */}
      {unconfiguredSites.length > 0 && (
        <div className="p-4 bg-amber-500/10 border border-amber-500/30 rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs text-amber-950 dark:text-amber-200">
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="h-5 w-5 text-amber-600 shrink-0" />
            <div>
              <span className="font-bold">Automatic Planning Locked:</span>
              <span className="ml-1.5">
                Every site must have cleaning rules configured before auto-scheduling. Currently <strong>{unconfiguredSites.length} of {sites.length}</strong> sites are unconfigured.
              </span>
            </div>
          </div>
          <Button
            size="sm"
            variant="default"
            className="text-xs h-8 bg-amber-600 hover:bg-amber-700 text-white gap-1.5 shadow-sm font-semibold"
            onClick={() => setBulkRuleOpen(true)}
          >
            <Settings className="h-3.5 w-3.5" />
            Configure All {unconfiguredSites.length} Sites
          </Button>
        </div>
      )}

      {/* Primary Operations Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 bg-muted/30 p-4 rounded-xl border">
        <div className="flex flex-wrap items-center gap-4">
          <Button
            onClick={handlePlanAutomatically}
            disabled={generating || unconfiguredSites.length > 0}
            variant={unconfiguredSites.length > 0 ? "secondary" : "default"}
            size="sm"
            className="text-xs h-9 gap-2 shadow-sm font-semibold"
            title={
              unconfiguredSites.length > 0
                ? `${unconfiguredSites.length} sites require configuration first`
                : plan?.status === "published"
                ? "Plans remaining unscheduled sites while preserving all existing committed visits"
                : undefined
            }
          >
            <Calendar className="h-4 w-4" />
            <span>
              {generating 
                ? "Planning Month..." 
                : unconfiguredSites.length > 0 
                ? `Plan ${monthName} (Locked: ${unconfiguredSites.length} Unconfigured)` 
                : plan?.status === "published"
                ? `Plan ${monthName} (Preserve Committed)`
                : `Plan ${monthName}`}
            </span>
          </Button>

          <Button
            onClick={() => setOpenClearDialog(true)}
            variant="outline"
            size="sm"
            className="text-xs h-9 gap-1.5 border-destructive/40 text-destructive hover:bg-destructive/10"
          >
            <Trash2 className="h-4 w-4" />
            <span>Clear Schedule</span>
          </Button>

          <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
            <input
              type="checkbox"
              checked={usePrevMonthTemplate}
              onChange={(e) => setUsePrevMonthTemplate(e.target.checked)}
              className="rounded text-primary"
            />
            <span>Use previous month as starting point</span>
          </label>
        </div>

        {/* Dispatch Action */}
        {assignments.length > 0 && plan && (
          <div className="flex items-center gap-3 bg-card px-3 py-1.5 rounded-md border">
            <div className="flex items-center gap-2 border-r pr-3">
              <span className="text-xs font-semibold text-muted-foreground uppercase">Status:</span>
              <Badge variant={plan.status === "published" ? "success" : "secondary"} className="uppercase tracking-wide">
                {plan.status}
              </Badge>
            </div>
            {plan.status === "published" ? (
              <Badge className="bg-emerald-600 hover:bg-emerald-600 text-white font-medium text-xs py-1 px-3 gap-1.5 shadow-sm">
                <CheckCircle2 className="h-3.5 w-3.5" /> Published to Workforce
              </Badge>
            ) : (
              <div className="flex items-center gap-2">
                <Button
                  onClick={() => handlePublishSchedule(7)}
                  disabled={publishing}
                  size="sm"
                  variant="outline"
                  className="text-xs h-8 border-emerald-600/40 text-emerald-700 hover:bg-emerald-50 gap-1.5"
                >
                  <Rocket className={`h-3.5 w-3.5 ${publishing ? "animate-spin" : ""}`} />
                  <span>Publish Next 7 Days</span>
                </Button>
                <Button
                  onClick={() => handlePublishSchedule()}
                  disabled={publishing}
                  size="sm"
                  variant="default"
                  className="text-xs h-8 bg-emerald-600 hover:bg-emerald-700 text-white gap-1.5 shadow-sm"
                >
                  <Rocket className={`h-3.5 w-3.5 ${publishing ? "animate-spin" : ""}`} />
                  <span>{publishing ? "Publishing..." : "Publish Full Month"}</span>
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Automatic Planning Result Banner */}
      {planResultSummary && (
        <div className="p-4 bg-emerald-500/10 border border-emerald-500/30 rounded-xl flex items-center justify-between text-xs text-emerald-800 dark:text-emerald-300 font-medium">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
            <span>{planResultSummary}</span>
          </div>
          <button onClick={() => setPlanResultSummary(null)} className="hover:underline text-xs">
            Dismiss
          </button>
        </div>
      )}

      {/* UNSCHEDULED BOTTLENECK BREAKDOWN PANEL */}
      {(() => {
        const unscheduledVisits = cleaningVisits.filter((v) => v.status === "unscheduled");
        const cyclePeriodStr = `${year}-${String(month).padStart(2, "0")}`;

        const bottleneckCounts = {
          team_capacity: 0,
          allowed_weekday: 0,
          blackout_date: 0,
          scheduling_window_exceeded: 0,
          no_available_team: 0,
          admin_cleared: 0,
          other: 0,
        };

        unscheduledVisits.forEach((v) => {
          const reason = (v.unscheduled_reason as keyof typeof bottleneckCounts) || "other";
          if (bottleneckCounts[reason] !== undefined) {
            bottleneckCounts[reason]++;
          } else {
            bottleneckCounts.other++;
          }
        });

        return (
          <Card className="border shadow-sm bg-card overflow-hidden">
            <CardContent className="p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
                <div className="flex items-center gap-2">
                  <AlertTriangle className={`h-4 w-4 ${unscheduledVisits.length > 0 ? "text-amber-500" : "text-emerald-500"}`} />
                  <h3 className="font-bold text-sm text-foreground">
                    Unscheduled Bottleneck Breakdown
                  </h3>
                  <Badge variant={unscheduledVisits.length > 0 ? "warning" : "success"} className="text-[10px]">
                    {unscheduledVisits.length} Unscheduled
                  </Badge>
                </div>
                <span className="text-xs text-muted-foreground font-mono">
                  Cycle: <strong className="text-foreground">{cyclePeriodStr}</strong>
                </span>
              </div>

              {unscheduledVisits.length === 0 ? (
                <div className="p-3 bg-emerald-500/10 border border-emerald-500/20 rounded-lg text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                  <span>All required cleaning visits for cycle {cyclePeriodStr} are planned without bottleneck constraints.</span>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
                    {Object.entries(bottleneckCounts).map(([reason, count]) => (
                      <div key={reason} className="p-2.5 bg-muted/40 rounded-lg border text-center space-y-0.5">
                        <div
                          className="text-[10px] uppercase font-semibold text-muted-foreground break-words leading-tight"
                          title={
                            reason === "admin_cleared"
                              ? "Visits removed from schedule and returned to unscheduled pool"
                              : reason.replace(/_/g, " ")
                          }
                        >
                          {reason.replace(/_/g, " ")}
                        </div>
                        <div className="text-lg font-bold font-mono text-foreground">{count}</div>
                      </div>
                    ))}
                  </div>

                  <div className="border rounded-lg overflow-hidden">
                    <div className="bg-muted/60 p-2.5 font-semibold text-xs border-b grid grid-cols-12 gap-2 text-muted-foreground">
                      <div className="col-span-3">Site</div>
                      <div className="col-span-2">Target Due Date</div>
                      <div className="col-span-3">Bottleneck Reason</div>
                      <div className="col-span-4">Planner Rationale</div>
                    </div>
                    <div className="divide-y max-h-60 overflow-y-auto text-xs">
                      {unscheduledVisits.map((v) => (
                        <div key={v.id} className="p-2.5 grid grid-cols-12 gap-2 items-center hover:bg-muted/20">
                          <div className="col-span-3 font-medium break-words leading-tight text-foreground">
                            {(v as any).sites?.name || v.site_id}
                          </div>
                          <div className="col-span-2 font-mono text-muted-foreground">
                            {v.target_due_date}
                          </div>
                          <div className="col-span-3">
                            <Badge variant="outline" className="text-[10px] uppercase border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 font-mono">
                              {v.unscheduled_reason ? v.unscheduled_reason.replace(/_/g, " ") : "other"}
                            </Badge>
                          </div>
                          <div className="col-span-4 text-muted-foreground break-words leading-tight" title={v.planner_rationale || ""}>
                            {v.planner_rationale || (v.unscheduled_reason === "admin_cleared" ? "Visits removed from schedule and returned to unscheduled pool." : "Capacity constraint exceeded.")}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        );
      })()}

      {/* Main Interactive Matrix Calendar */}
      {loading ? (
        <div className="h-96 border border-dashed rounded-xl flex items-center justify-center bg-card">
          <span className="text-xs text-muted-foreground animate-pulse">Loading monthly cleaning schedule...</span>
        </div>
      ) : (
        <PlannerMatrix
          year={year}
          month={month}
          teams={teams}
          sites={sites}
          locations={locations}
          rules={rules}
          assignments={assignments}
          serviceRequests={serviceRequests}
          planningCapacityMins={plan?.planning_capacity_mins || 480}
          schedulingToleranceDays={plan?.scheduling_tolerance_days || 2}
          onUpdateAssignment={handleUpdateAssignment}
          onRemoveAssignment={handleRemoveAssignment}
          onAddManualAssignment={handleAddManualAssignment}
        />
      )}

      {/* Actionable Conflicts Dialog */}
      <ConflictsDialog
        open={conflictsDialogOpen}
        onOpenChange={setConflictsDialogOpen}
        sites={sites}
        rules={rules}
        teams={teams}
        assignments={assignments}
        unconfiguredSites={unconfiguredSites}
      />

      {/* Bulk Site Rule Dialog */}
      <BulkRuleDialog
        open={bulkRuleOpen}
        onOpenChange={setBulkRuleOpen}
        sites={sites}
        rules={rules}
        onSaved={loadData}
      />

      {/* Individual Site Rule Dialog */}
      <SiteRuleDialog
        open={singleRuleOpen}
        onOpenChange={setSingleRuleOpen}
        site={singleRuleSite}
        rule={singleRuleSite ? ruleMap.get(singleRuleSite.id) || null : null}
        onSaved={loadData}
      />

      {/* Clear Schedule Dialog */}
      <Dialog open={openClearDialog} onOpenChange={setOpenClearDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="text-destructive flex items-center gap-2">
              <AlertTriangle className="h-5 w-5" /> Clear Schedule for {monthName} {year}?
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-xs text-muted-foreground">
            <p>
              This will remove all generated draft/future cleaning visits, assignments, and routes for <strong className="text-foreground">{monthName} {year}</strong>.
            </p>
            <div className="p-3 bg-muted/40 rounded-lg border space-y-1">
              <div className="font-semibold text-foreground">What will be preserved:</div>
              <ul className="list-disc pl-4 space-y-0.5">
                <li>Historical completed cleaning logs and evidence photos</li>
                <li>Completed visits and completed work orders</li>
                <li>Site policy configurations and team settings</li>
              </ul>
            </div>
            {plan?.status === "published" && (
              <p className="text-amber-600 dark:text-amber-400 font-medium border-l-2 border-amber-500 pl-2 py-0.5">
                Warning: This month schedule has already been published to field technicians. Clearing will reset active field dispatch for this month.
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setOpenClearDialog(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={handleClearSchedule}
              disabled={clearing}
            >
              {clearing ? "Clearing..." : "Yes, Clear Schedule"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
