"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { writeClientCache } from "@/lib/client-cache";
import type { CleaningOverviewPayload } from "@/lib/cleaning-overview-data";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Select, SelectTrigger, SelectContent, SelectItem, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import { Camera, Plus, Calendar, CheckCircle2, AlertCircle, Wrench, Clock, ShieldAlert, Settings, Pencil, Trash2, Building2, ArrowLeftRight } from "lucide-react";
import { formatDate, formatDateTime } from "@/lib/utils";
import type { CleaningLog, CleaningLocation, Site, Profile, SiteCleaningRule } from "@/lib/types";
import { SiteRuleDialog } from "@/components/cleaning/site-rule-dialog";
import { BulkRuleDialog } from "@/components/cleaning/bulk-rule-dialog";
import { SubNav } from "@/components/sub-nav";
import { CleaningEvidenceLinks } from "@/components/cleaning-evidence-links";
import { CleaningLogDialog } from "@/components/cleaning/cleaning-log-dialog";
import { T24hPreFlightCard } from "@/components/cleaning/t24h-preflight-card";
import { syncScheduledCleaning, computeSiteCleaningOverdue } from "@/lib/cleaning-schedule-sync";
import {
  CleaningAttemptStatusBadge,
  CleaningLogCrewInfo,
  CleaningLogGpsLink,
  resolveCleaningLogCrew,
  type TeamWithMembers,
  type VisitTeamRef,
} from "@/components/cleaning/cleaning-log-meta";

export function CleaningOverviewClient({
  initialData,
}: {
  initialData: CleaningOverviewPayload;
}) {
  const initialTeams = (initialData.teams as TeamWithMembers[]) ?? [];
  const [logs, setLogs] = useState<(CleaningLog & { sites?: { name: string; cleaning_cycle_days: number; last_cleaned_on: string | null }; profiles?: { id: string; full_name: string | null } | null })[]>((initialData.logs as any) ?? []);
  const [sites, setSites] = useState<Site[]>((initialData.sites as Site[]) ?? []);
  const [locations, setLocations] = useState<CleaningLocation[]>((initialData.locations as CleaningLocation[]) ?? []);
  const [rules, setRules] = useState<SiteCleaningRule[]>((initialData.rules as SiteCleaningRule[]) ?? []);
  const [technicians, setTechnicians] = useState<Profile[]>((initialData.technicians as Profile[]) ?? []);
  const [teams, setTeams] = useState<any[]>(initialTeams.filter((t: any) => t.is_active));
  const [allTeams, setAllTeams] = useState<TeamWithMembers[]>(initialTeams);
  const [logVisits, setLogVisits] = useState<VisitTeamRef[]>((initialData.logVisits as VisitTeamRef[]) ?? []);
  const [userRole, setUserRole] = useState<string | null>(initialData.role ?? null);
  const [canonicalVisits, setCanonicalVisits] = useState<any[]>(initialData.canonicalVisits ?? []);
  const [loading, setLoading] = useState(false);
  const [openLogDialog, setOpenLogDialog] = useState(false);
  const [openScheduleDialog, setOpenScheduleDialog] = useState(false);
  const [openWorkOrderDialog, setOpenWorkOrderDialog] = useState(false);
  const [overdueOnlyFilter, setOverdueOnlyFilter] = useState(false);

  // Policy Dialogs
  const [bulkRuleOpen, setBulkRuleOpen] = useState(false);
  const [singleRuleOpen, setSingleRuleOpen] = useState(false);
  const [singleRuleSite, setSingleRuleSite] = useState<Site | null>(null);

  const [selectedSite, setSelectedSite] = useState<Site | null>(null);

  // Manual Schedule Form
  const [scheduleForm, setScheduleForm] = useState({
    next_date: "",
    team_id: "",
    schedule_notes: "",
  });

  // Edit Existing Visit Modal
  const [editVisit, setEditVisit] = useState<any | null>(null);
  const [editVisitForm, setEditVisitForm] = useState({
    scheduled_date: "",
    team_id: "",
    notes: "",
  });
  const [savingEditVisit, setSavingEditVisit] = useState(false);

  // Service Request Creation Form
  const [woForm, setWoForm] = useState({
    assignment_type: "technician" as "technician" | "team",
    technician_id: "",
    team_id: "",
    scheduled_date: "",
    notes: "",
  });

  const sb = createClient();
  const isAdmin = userRole === "super_admin" || userRole === "epc_admin";
  const isSuperAdmin = userRole === "super_admin";
  const [swappingKey, setSwappingKey] = useState<string | null>(null);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);

  async function handleDeleteCleaningLog(key: string, logIds: string[], label: string) {
    if (!window.confirm(`Delete this cleaning log for "${label}"? This cannot be undone.`)) {
      return;
    }
    setDeletingKey(key);
    try {
      const res = await fetch("/api/cleaning/log", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ logIds }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Failed to delete cleaning log");
        return;
      }
      toast.success(`Deleted cleaning log for ${label}.`);
      load();
    } catch (err: any) {
      toast.error(err?.message || "Network error deleting cleaning log");
    } finally {
      setDeletingKey(null);
    }
  }

  async function handleSwapBeforeAfter(key: string, logIds: string[]) {
    setSwappingKey(key);
    try {
      const res = await fetch("/api/cleaning/log/swap-photos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ logIds }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Failed to swap photos");
        return;
      }
      toast.success("Swapped Before and After photos.");
      load();
    } catch (err: any) {
      toast.error(err?.message || "Network error swapping photos");
    } finally {
      setSwappingKey(null);
    }
  }

  function applyOverviewPayload(data: any) {
    const fetchedTeams = (data.teams as TeamWithMembers[]) ?? [];
    setUserRole(data.role ?? null);
    setLogs((data.logs as any) ?? []);
    setSites((data.sites as Site[]) ?? []);
    setLocations((data.locations as CleaningLocation[]) ?? []);
    setTechnicians((data.technicians as Profile[]) ?? []);
    setAllTeams(fetchedTeams);
    setTeams(fetchedTeams.filter((t: any) => t.is_active));
    setRules((data.rules as SiteCleaningRule[]) ?? []);
    setCanonicalVisits(data.canonicalVisits ?? []);
    setLogVisits((data.logVisits as VisitTeamRef[]) ?? []);
  }

  async function load(options?: { silent?: boolean }) {
    const now = new Date();
    const cyclePeriod = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const cacheKey = `cleaning:overview:${cyclePeriod}`;

    try {
      const res = await fetch(`/api/cleaning/overview?cycle_period=${encodeURIComponent(cyclePeriod)}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        if (!options?.silent) {
          const errJson = await res.json().catch(() => ({}));
          toast.error(errJson.error || "Failed to load cleaning overview");
        }
        return;
      }
      const data = await res.json();
      applyOverviewPayload(data);
      writeClientCache(cacheKey, data);
    } catch {
      if (!options?.silent) {
        toast.error("Network error loading cleaning overview");
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    // Sync freshly server-rendered payload into the user-scoped client cache.
    if (initialData?.cyclePeriod) {
      writeClientCache(`cleaning:overview:${initialData.cyclePeriod}`, initialData);
    }
  }, [initialData]);

  // Calculate Suggested Date for a site strictly based on rule
  function getSuggestedDate(site: Site): { date: string | null; reason: string } {
    if (!site.last_cleaned_on) {
      return {
        date: null,
        reason: "Unable to suggest schedule: No prior cleaning log recorded for this site.",
      };
    }

    const lastCleanedMs = new Date(site.last_cleaned_on).getTime();
    if (isNaN(lastCleanedMs) || !site.cleaning_cycle_days) {
      return {
        date: null,
        reason: "Unable to suggest schedule: Invalid last cleaning date or cycle configuration.",
      };
    }

    const suggestedMs = lastCleanedMs + site.cleaning_cycle_days * 86400_000;
    const suggestedDateStr = new Date(suggestedMs).toISOString().split("T")[0];

    return {
      date: suggestedDateStr,
      reason: `Calculated automatically: Last cleaned on ${site.last_cleaned_on} + ${site.cleaning_cycle_days} day cycle.`,
    };
  }

  // Handle Option A: Save Manual Schedule Date
  async function handleSaveManualSchedule() {
    if (!selectedSite || !scheduleForm.next_date) {
      return toast.error("Please select a target cleaning date.");
    }

    try {
      await syncScheduledCleaning(sb, {
        siteId: selectedSite.id,
        scheduledDate: scheduleForm.next_date,
        teamId: scheduleForm.team_id || teams[0]?.id || null,
        scheduleType: "manual",
        notes: scheduleForm.schedule_notes || "Manually scheduled by Admin",
      });

      toast.success(`Scheduled ${selectedSite.name} on ${scheduleForm.next_date} (synced to Monthly Planner, Technician Route & Client Portal)`);
      setOpenScheduleDialog(false);
      setSelectedSite(null);
      load();
    } catch (err: any) {
      toast.error(err.message || "Failed to save cleaning schedule");
    }
  }

  function openEditVisitDialog(cv: any) {
    setEditVisit(cv);
    setEditVisitForm({
      scheduled_date: (cv.scheduled_date || cv.target_due_date || "").slice(0, 10),
      team_id: cv.assigned_team_id || teams[0]?.id || "",
      notes: cv.planner_rationale || "",
    });
  }

  async function handleSaveEditVisit() {
    if (!editVisit || !editVisitForm.scheduled_date) {
      return toast.error("Scheduled date is required.");
    }
    setSavingEditVisit(true);
    try {
      const res = await fetch("/api/cleaning/schedule", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          visitId: editVisit.id,
          scheduledDate: editVisitForm.scheduled_date,
          teamId: editVisitForm.team_id || null,
          notes: editVisitForm.notes,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || "Failed to update scheduled visit");
      }
      toast.success("Scheduled cleaning updated across Monthly Planner, Technician Route & Client Portal.");
      setEditVisit(null);
      load();
    } catch (err: any) {
      toast.error(err.message || "Failed to update scheduled visit");
    } finally {
      setSavingEditVisit(false);
    }
  }

  async function handleDeleteCanonicalVisit(cv: any) {
    const label = cv.cleaning_locations?.name || cv.sites?.name || "this visit";
    if (!confirm(`Delete scheduled cleaning for "${label}" on ${cv.scheduled_date || cv.target_due_date}? This removes it from the Monthly Planner, Technician Routes, and Client Portal.`)) {
      return;
    }
    try {
      const res = await fetch("/api/cleaning/schedule", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visitId: cv.id }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || "Failed to delete scheduled visit");
      }
      toast.success(`Deleted scheduled cleaning for ${label}.`);
      load();
    } catch (err: any) {
      toast.error(err.message || "Failed to delete scheduled visit");
    }
  }

  // Handle Option B: Approve Suggested Schedule Date
  async function handleApproveSuggestedSchedule(site: Site, suggestedDate: string) {
    try {
      await syncScheduledCleaning(sb, {
        siteId: site.id,
        scheduledDate: suggestedDate,
        scheduleType: "approved",
        notes: `Suggested cycle date approved by Admin on ${new Date().toISOString().split("T")[0]}`,
      });

      toast.success(`Suggested cleaning date approved for ${site.name}`);
      load();
    } catch (err: any) {
      toast.error(err.message || "Failed to approve cleaning schedule");
    }
  }

  // Create Service Request from Schedule
  async function handleCreateWorkOrder() {
    if (!selectedSite || !woForm.scheduled_date) {
      return toast.error("Scheduled date is required.");
    }

    const {
      data: { user },
    } = await sb.auth.getUser();

    try {
      await syncScheduledCleaning(sb, {
        siteId: selectedSite.id,
        scheduledDate: woForm.scheduled_date,
        scheduleType: "work_order",
        notes: woForm.notes || `Scheduled solar panel module cleaning service request.`,
        teamId: woForm.assignment_type === "team" && woForm.team_id !== "unassigned" ? woForm.team_id || null : null,
        technicianId: woForm.assignment_type === "technician" && woForm.technician_id !== "unassigned" ? woForm.technician_id || null : null,
        userId: user?.id || null,
      });

      toast.success(`Cleaning service request created for ${selectedSite.name}`);
      setOpenWorkOrderDialog(false);
      setSelectedSite(null);
      load();
    } catch (err: any) {
      toast.error(err.message || "Failed to create cleaning request");
    }
  }

  return (
    <div className="space-y-6 pb-12" data-testid="cleaning-page">
      <SubNav hub="cleaning" />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-foreground">
            Cleaning Operations Overview
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Fleet-wide preventive maintenance overview, monthly schedule tracking, and execution compliance.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <Button asChild variant="outline" className="text-xs h-9 gap-1.5 border-primary/40 text-primary hover:bg-primary/10">
            <Link href="/cleaning/policies">
              <Settings className="h-4 w-4 text-primary" />
              <span className="hidden sm:inline">Site Cleaning Policies</span>
              <span className="sm:hidden">Policies</span>
            </Link>
          </Button>

          <Button asChild variant="outline" className="text-xs h-9 gap-1.5 border-muted-foreground/30 text-foreground">
            <Link href="/cleaning/planner">
              <Calendar className="h-4 w-4 text-amber-500" />
              <span className="hidden sm:inline">Open Monthly Planner</span>
              <span className="sm:hidden">Planner</span>
            </Link>
          </Button>

          <CleaningLogDialog
            open={openLogDialog}
            onOpenChange={setOpenLogDialog}
            sites={sites}
            onSubmitted={load}
            trigger={
              <Button data-testid="new-cleaning-btn" variant="default" className="text-xs h-9">
                <Plus className="h-4 w-4 mr-1.5" />
                <span className="hidden sm:inline">Log Cleaning Execution</span>
                <span className="sm:hidden">Log Cleaning</span>
              </Button>
            }
          />
        </div>
      </div>

      {/* High-Level Cleaning KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <Card className="border shadow-sm">
          <CardContent className="p-4 space-y-1">
            <span className="text-[11px] font-bold uppercase text-muted-foreground">Fleet Assets</span>
            {loading ? (
              <div className="h-8 w-24 rounded bg-muted animate-pulse" />
            ) : (
              <div className="text-2xl font-bold font-mono text-foreground">{sites.length} Sites</div>
            )}
            <span className="text-xs text-muted-foreground">Operating solar plants</span>
          </CardContent>
        </Card>

        <Card className="border shadow-sm bg-emerald-50/40 dark:bg-emerald-950/20 border-emerald-200/50">
          <CardContent className="p-4 space-y-1">
            <span className="text-[11px] font-bold uppercase text-emerald-700 dark:text-emerald-400">Current Month Planned</span>
            {loading ? (
              <div className="h-8 w-24 rounded bg-emerald-500/15 animate-pulse" />
            ) : (
              <div className="text-2xl font-bold font-mono text-emerald-800 dark:text-emerald-300">
                {canonicalVisits.length} Visits
              </div>
            )}
            <span className="text-xs text-emerald-600/80 dark:text-emerald-400/80">
              {loading ? "Loading schedule..." : `${canonicalVisits.filter((v: any) => v.status === "completed").length} completed`}
            </span>
          </CardContent>
        </Card>

        <Card className="border shadow-sm bg-blue-50/40 dark:bg-blue-950/20 border-blue-200/50">
          <CardContent className="p-4 space-y-1">
            <span className="text-[11px] font-bold uppercase text-blue-700 dark:text-blue-400">Field Crews</span>
            {loading ? (
              <div className="h-8 w-24 rounded bg-blue-500/15 animate-pulse" />
            ) : (
              <div className="text-2xl font-bold font-mono text-blue-800 dark:text-blue-300">
                {teams.length} {teams.length === 1 ? "Team" : "Teams"}
              </div>
            )}
            <span className="text-xs text-blue-600/80 dark:text-blue-400/80">
              {loading ? "Loading crews..." : `${technicians.length} Field Technicians`}
            </span>
          </CardContent>
        </Card>

        <Card className={`border shadow-sm ${!loading && rules.filter(r => !r.is_configured).length > 0 ? "bg-amber-50/50 border-amber-300 dark:bg-amber-950/20" : ""}`}>
          <CardContent className="p-4 space-y-1">
            <span className="text-[11px] font-bold uppercase text-amber-700 dark:text-amber-400">Policy Coverage</span>
            {loading ? (
              <div className="h-8 w-24 rounded bg-amber-500/15 animate-pulse" />
            ) : (
              <div className="text-2xl font-bold font-mono text-amber-800 dark:text-amber-300">
                {rules.filter(r => r.is_configured).length} / {sites.length}
              </div>
            )}
            <span className="text-xs text-amber-600/80 dark:text-amber-400/80">
              {loading
                ? "Loading policies..."
                : sites.length - rules.filter(r => r.is_configured).length > 0
                  ? "Sites requiring rule configuration"
                  : "100% Policy Configured"}
            </span>
          </CardContent>
        </Card>
      </div>

      {/* T-24h Pre-Flight Confirmation Check */}
      <T24hPreFlightCard />

      {/* Main Tabs */}
      <Tabs defaultValue="canonical" className="space-y-6">
        <TabsList className="bg-muted p-1 max-w-full overflow-x-auto no-scrollbar justify-start sm:justify-center w-full">
          <TabsTrigger value="canonical" className="text-xs font-semibold px-3 sm:px-4 shrink-0 whitespace-nowrap">
            <span className="hidden sm:inline">Current Month Scheduled Visits ({canonicalVisits.length})</span>
            <span className="sm:hidden">Scheduled Visits ({canonicalVisits.length})</span>
          </TabsTrigger>
          <TabsTrigger value="overdue" className="text-xs font-semibold px-3 sm:px-4 shrink-0 whitespace-nowrap">
            <span className="hidden sm:inline">Overdue &amp; Missed Tracker</span>
            <span className="sm:hidden">Overdue Tracker</span>
          </TabsTrigger>
          <TabsTrigger value="schedules" className="text-xs font-semibold px-3 sm:px-4 shrink-0 whitespace-nowrap">
            <span className="hidden sm:inline">Site Policy Quick View ({sites.length})</span>
            <span className="sm:hidden">Policy Quick View ({sites.length})</span>
          </TabsTrigger>
          <TabsTrigger value="history" className="text-xs font-semibold px-3 sm:px-4 shrink-0 whitespace-nowrap">
            <span className="hidden sm:inline">Recent Execution Logs</span>
            <span className="sm:hidden">Execution Logs</span>
          </TabsTrigger>
        </TabsList>

        {/* Tab 0: Current Month Scheduled Visits */}
        <TabsContent value="canonical" className="space-y-6">
          <Card className="border shadow-sm">
            <CardHeader className="p-6 pb-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <CardTitle className="text-lg font-bold">Current Month Scheduled Visits</CardTitle>
                  <CardDescription className="text-sm mt-1">
                    Operational scheduled visits for the active monthly cycle.
                  </CardDescription>
                </div>
                <Button asChild variant="default" size="sm" className="text-xs gap-1.5">
                  <Link href="/cleaning/planner">
                    <Calendar className="h-3.5 w-3.5" />
                    <span>Open Monthly Planner</span>
                  </Link>
                </Button>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              <Table className="text-xs">
                <TableHeader className="bg-muted/50 uppercase tracking-wider font-semibold">
                  <TableRow>
                    <TableHead className="py-3 px-6">Site</TableHead>
                    <TableHead className="py-3 px-4">Last Cleaned</TableHead>
                    <TableHead className="py-3 px-4">Cycle Length</TableHead>
                    <TableHead className="py-3 px-4">Days Overdue</TableHead>
                    <TableHead className="py-3 px-4">Cleanings Missed</TableHead>
                    <TableHead className="py-3 px-4">Target Due</TableHead>
                    <TableHead className="py-3 px-4">Scheduled Date</TableHead>
                    <TableHead className="py-3 px-4">Assigned Team</TableHead>
                    <TableHead className="py-3 px-4">Status</TableHead>
                    <TableHead className="py-3 px-4">Planner Rationale</TableHead>
                    <TableHead className="py-3 px-6 text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {canonicalVisits.map((cv: any) => {
                    const groupMemberSites = cv.cleaning_location_id
                      ? sites.filter((s: any) => s.cleaning_location_id === cv.cleaning_location_id)
                      : [];
                    const groupLastCleaned =
                      groupMemberSites
                        .map((s: any) => s.last_cleaned_on)
                        .filter(Boolean)
                        .sort()
                        .reverse()[0] || null;
                    const lastCleanedStr = cv.sites?.last_cleaned_on || groupLastCleaned;
                    const cycleDays =
                      cv.sites?.cleaning_cycle_days ||
                      groupMemberSites[0]?.cleaning_cycle_days ||
                      15;
                    const siteMetrics = computeSiteCleaningOverdue({
                      last_cleaned_on: lastCleanedStr,
                      next_cleaning_date: cv.target_due_date,
                      cleaning_cycle_days: cycleDays,
                    });
                    const daysOverdue = cv.status === "completed" || cv.status === "acknowledged" ? 0 : siteMetrics.daysOverdue;
                    const missedCleanings = cv.status === "completed" || cv.status === "acknowledged" ? 0 : siteMetrics.missedCleanings;

                    return (
                      <TableRow key={cv.id} className="hover:bg-muted/30">
                        <TableCell className="py-3.5 px-6 font-semibold">
                          {cv.cleaning_locations ? (
                            <Link
                              href="/cleaning/locations"
                              className="inline-flex items-center gap-1.5 hover:underline text-foreground"
                            >
                              <Building2 className="h-3.5 w-3.5 text-primary shrink-0" />
                              {cv.cleaning_locations.name}
                            </Link>
                          ) : cv.site_id ? (
                            <Link
                              href={`/sites/${cv.site_id}`}
                              className="hover:underline text-foreground"
                            >
                              {cv.sites?.name || "Solar Site"}
                            </Link>
                          ) : (
                            cv.sites?.name || "Solar Site"
                          )}
                        </TableCell>
                        <TableCell className="py-3.5 px-4 font-mono">
                          {lastCleanedStr ? formatDate(lastCleanedStr) : <span className="text-muted-foreground italic">Never</span>}
                        </TableCell>
                        <TableCell className="py-3.5 px-4 font-mono">{cycleDays} days</TableCell>
                        <TableCell className="py-3.5 px-4 font-mono">
                          {daysOverdue > 0 ? (
                            <Badge variant="destructive" className="text-[10px] px-1.5 py-0.5 font-medium">
                              {daysOverdue}d overdue
                            </Badge>
                          ) : (
                            <span className="text-muted-foreground font-mono">0d</span>
                          )}
                        </TableCell>
                        <TableCell className="py-3.5 px-4 font-mono">
                          {missedCleanings > 0 ? (
                            <span className="font-bold text-destructive">
                              {missedCleanings} missed
                            </span>
                          ) : (
                            <span className="text-muted-foreground">0</span>
                          )}
                        </TableCell>
                        <TableCell className="py-3.5 px-4 font-mono">{cv.target_due_date}</TableCell>
                        <TableCell className="py-3.5 px-4 font-mono">{cv.scheduled_date || "—"}</TableCell>
                        <TableCell className="py-3.5 px-4">{cv.technician_teams?.name || "Unassigned"}</TableCell>
                        <TableCell className="py-3.5 px-4">
                          <Badge
                            variant={
                              cv.status === "completed"
                                ? "success"
                                : cv.status === "published" || cv.status === "en_route" || cv.status === "in_progress"
                                  ? "default"
                                  : cv.status === "unscheduled"
                                    ? "destructive"
                                    : "secondary"
                            }
                            className="capitalize text-[10px]"
                          >
                            {cv.status.replace("_", " ")}
                          </Badge>
                        </TableCell>
                        <TableCell className="py-3.5 px-4 text-muted-foreground max-w-xs break-words leading-tight" title={cv.planner_rationale || ""}>
                          {cv.planner_rationale || cv.constraint_notes || "—"}
                        </TableCell>
                        <TableCell className="py-3.5 px-6 text-right">
                          {cv.status !== "completed" ? (
                            <div className="flex items-center justify-end gap-1.5">
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2 text-xs gap-1"
                                onClick={() => openEditVisitDialog(cv)}
                              >
                                <Pencil className="h-3 w-3" /> Edit
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-7 px-2 text-xs text-destructive hover:bg-destructive/10"
                                onClick={() => handleDeleteCanonicalVisit(cv)}
                                title="Delete scheduled cleaning"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          ) : (
                            <span className="text-[11px] text-muted-foreground">Done</span>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {canonicalVisits.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={11} className="text-center py-10 text-muted-foreground">
                        {loading
                          ? "Loading scheduled visits..."
                          : "No active cycle visits found. Open Monthly Planner to generate schedule."}
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 1: Site Cleaning Overdue & Missed Cycle Tracker (Grouped by Site Groups) */}
        <TabsContent value="overdue" className="space-y-6">
          {(() => {
            const sitesByLocation = new Map<string, Site[]>();
            for (const s of sites) {
              if (s.cleaning_location_id) {
                const list = sitesByLocation.get(s.cleaning_location_id) || [];
                list.push(s);
                sitesByLocation.set(s.cleaning_location_id, list);
              }
            }

            const statusRank: Record<string, number> = {
              OVERDUE: 4,
              DUE_TODAY: 3,
              DUE_SOON: 2,
              ON_TRACK: 1,
              NO_LOG: 0,
            };

            type ComplianceRow = {
              key: string;
              label: string;
              siteId: string | null;
              memberSites: Array<{ id: string; name: string }>;
              subtitle: string | null;
              isGroup: boolean;
              siteCount: number;
              metrics: ReturnType<typeof computeSiteCleaningOverdue>;
            };

            const groupedRows: ComplianceRow[] = [];
            const activeLocIds = new Set<string>();

            for (const loc of locations) {
              const members = (sitesByLocation.get(loc.id) || []).sort((a, b) => a.name.localeCompare(b.name));
              if (members.length === 0) continue;
              activeLocIds.add(loc.id);

              const memberMetrics = members.map((m) => {
                const rule = rules.find((r) => r.site_id === m.id);
                return computeSiteCleaningOverdue(m, {
                  ruleIntervalDays: rule?.normal_interval_days || loc.cleaning_cycle_days,
                });
              });

              memberMetrics.sort((a, b) => {
                if (b.daysOverdue !== a.daysOverdue) return b.daysOverdue - a.daysOverdue;
                if (b.missedCleanings !== a.missedCleanings) return b.missedCleanings - a.missedCleanings;
                if (statusRank[b.status] !== statusRank[a.status]) return statusRank[b.status] - statusRank[a.status];
                if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate);
                return 0;
              });

              groupedRows.push({
                key: `group-${loc.id}`,
                label: loc.name,
                siteId: null,
                memberSites: members.map((m) => ({ id: m.id, name: m.name })),
                subtitle: null,
                isGroup: true,
                siteCount: members.length,
                metrics: memberMetrics[0],
              });
            }

            for (const site of sites) {
              if (site.cleaning_location_id && activeLocIds.has(site.cleaning_location_id)) continue;
              const rule = rules.find((r) => r.site_id === site.id);
              groupedRows.push({
                key: `site-${site.id}`,
                label: site.name,
                siteId: site.id,
                memberSites: [],
                subtitle: site.location || null,
                isGroup: false,
                siteCount: 1,
                metrics: computeSiteCleaningOverdue(site, {
                  ruleIntervalDays: rule?.normal_interval_days,
                }),
              });
            }

            groupedRows.sort((a, b) => {
              if (b.metrics.daysOverdue !== a.metrics.daysOverdue) {
                return b.metrics.daysOverdue - a.metrics.daysOverdue;
              }
              if (b.metrics.missedCleanings !== a.metrics.missedCleanings) {
                return b.metrics.missedCleanings - a.metrics.missedCleanings;
              }
              return a.label.localeCompare(b.label);
            });

            const overdueRows = groupedRows.filter((r) => r.metrics.daysOverdue > 0);
            const totalMissedCount = overdueRows.reduce((acc, r) => acc + r.metrics.missedCleanings, 0);
            const visibleRows = overdueOnlyFilter ? overdueRows : groupedRows;

            return (
              <Card className="border shadow-sm overflow-hidden">
                <CardHeader className="p-6 pb-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <CardTitle className="text-lg font-bold">
                        Site Cleaning Overdue &amp; Missed Cycle Tracker
                      </CardTitle>
                      <CardDescription className="text-sm mt-1">
                        Grouped by site groups (plus standalone sites) showing due dates, days overdue, and cleanings missed.
                      </CardDescription>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        variant={overdueRows.length > 0 ? "destructive" : "success"}
                        className="text-xs font-mono px-2.5 py-1"
                      >
                        {overdueRows.length} Overdue · {totalMissedCount} Missed
                      </Badge>
                      <div className="inline-flex rounded-lg border bg-muted/40 p-0.5 text-xs">
                        <button
                          type="button"
                          onClick={() => setOverdueOnlyFilter(false)}
                          className={`px-2.5 py-1 rounded-md font-medium transition-colors ${!overdueOnlyFilter
                              ? "bg-background text-foreground shadow-sm"
                              : "text-muted-foreground hover:text-foreground"
                            }`}
                        >
                          All ({groupedRows.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => setOverdueOnlyFilter(true)}
                          className={`px-2.5 py-1 rounded-md font-medium transition-colors ${overdueOnlyFilter
                              ? "bg-background text-destructive shadow-sm"
                              : "text-muted-foreground hover:text-foreground"
                            }`}
                        >
                          Overdue ({overdueRows.length})
                        </button>
                      </div>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="p-0">
                  <div className="overflow-x-auto">
                    <Table className="text-xs">
                      <TableHeader className="bg-muted/50 font-semibold">
                        <TableRow>
                          <TableHead className="py-3 px-6">Site Group / Site</TableHead>
                          <TableHead className="py-3 px-4">Status</TableHead>
                          <TableHead className="py-3 px-4">Last Cleaned Date</TableHead>
                          <TableHead className="py-3 px-4">Due Date</TableHead>
                          <TableHead className="py-3 px-4 text-center">Cycle (Days)</TableHead>
                          <TableHead className="py-3 px-4 text-right">Days Overdue</TableHead>
                          <TableHead className="py-3 px-6 text-right">Cleanings Missed</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {visibleRows.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={7} className="text-center py-8 text-muted-foreground">
                              {overdueOnlyFilter
                                ? "All site groups are currently on track with zero overdue cleanings."
                                : "No site groups found."}
                            </TableCell>
                          </TableRow>
                        ) : (
                          visibleRows.map(({ key, label, siteId, memberSites, subtitle, isGroup, metrics }) => (
                            <TableRow key={key} className="hover:bg-muted/30">
                              <TableCell className="py-3.5 px-6 font-medium text-foreground">
                                <div className="flex items-center gap-1.5">
                                  {isGroup ? (
                                    <Link
                                      href="/cleaning/locations"
                                      className="inline-flex items-center gap-1.5 font-semibold hover:underline"
                                    >
                                      <Building2 className="h-3.5 w-3.5 text-primary shrink-0" />
                                      <span>{label}</span>
                                    </Link>
                                  ) : siteId ? (
                                    <Link href={`/sites/${siteId}`} className="font-semibold hover:underline">
                                      {label}
                                    </Link>
                                  ) : (
                                    <span className="font-semibold">{label}</span>
                                  )}
                                </div>
                                {isGroup && memberSites.length > 0 && (
                                  <div className="text-[11px] text-muted-foreground font-normal mt-0.5 flex flex-wrap items-center gap-x-1 gap-y-0.5">
                                    <span>
                                      {memberSites.length} {memberSites.length === 1 ? "site" : "sites"}:
                                    </span>
                                    {memberSites.map((ms, idx) => (
                                      <span key={ms.id}>
                                        <Link
                                          href={`/sites/${ms.id}`}
                                          className="hover:underline hover:text-foreground"
                                        >
                                          {ms.name}
                                        </Link>
                                        {idx < memberSites.length - 1 ? "," : ""}
                                      </span>
                                    ))}
                                  </div>
                                )}
                                {!isGroup && subtitle && (
                                  <div className="text-[11px] text-muted-foreground font-normal mt-0.5 line-clamp-1">
                                    {subtitle}
                                  </div>
                                )}
                              </TableCell>
                              <TableCell className="py-3.5 px-4">
                                {metrics.status === "OVERDUE" ? (
                                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-[11px] font-bold tracking-wide bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300">
                                    OVERDUE
                                  </span>
                                ) : metrics.status === "DUE_TODAY" ? (
                                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-[11px] font-bold tracking-wide bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                                    DUE TODAY
                                  </span>
                                ) : metrics.status === "DUE_SOON" ? (
                                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-[11px] font-bold tracking-wide bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                                    DUE SOON
                                  </span>
                                ) : metrics.status === "ON_TRACK" ? (
                                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-[11px] font-bold tracking-wide bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                    ON TRACK
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-[11px] font-semibold bg-muted text-muted-foreground">
                                    NO LOG
                                  </span>
                                )}
                              </TableCell>
                              <TableCell className="py-3.5 px-4 font-mono">
                                {metrics.lastCleanedOn ? (
                                  formatDate(metrics.lastCleanedOn)
                                ) : (
                                  <span className="text-muted-foreground italic">Never</span>
                                )}
                              </TableCell>
                              <TableCell className="py-3.5 px-4 font-mono">
                                {metrics.dueDate ? formatDate(metrics.dueDate) : "—"}
                              </TableCell>
                              <TableCell className="py-3.5 px-4 text-center font-mono">
                                {metrics.cycleDays}
                              </TableCell>
                              <TableCell className="py-3.5 px-4 text-right font-mono">
                                {metrics.daysOverdue > 0 ? (
                                  <span className="font-bold text-red-600 dark:text-red-400">
                                    {metrics.daysOverdue}
                                  </span>
                                ) : (
                                  <span className="text-muted-foreground">0</span>
                                )}
                              </TableCell>
                              <TableCell className="py-3.5 px-6 text-right font-mono">
                                {metrics.missedCleanings > 0 ? (
                                  <span className="inline-flex items-center px-2 py-0.5 rounded-md font-bold bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300">
                                    {metrics.missedCleanings}
                                  </span>
                                ) : (
                                  <span className="text-muted-foreground">0</span>
                                )}
                              </TableCell>
                            </TableRow>
                          ))
                        )}
                      </TableBody>
                    </Table>
                  </div>
                </CardContent>
              </Card>
            );
          })()}
        </TabsContent>

        {/* Tab 2: Fleet Site Cleaning Schedules & Policies */}
        <TabsContent value="schedules" className="space-y-6">
          <Card className="border shadow-sm">
            <CardHeader className="p-6 pb-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <CardTitle className="text-lg font-bold">Fleet Site Cleaning Schedules</CardTitle>
                  <CardDescription className="text-sm mt-1">
                    Manage cleaning schedule dates for all operational sites. Distinguish between Manual, Suggested, and Approved schedules.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <Table className="text-xs">
                  <TableHeader className="bg-muted/50 uppercase tracking-wider font-semibold">
                    <TableRow>
                      <TableHead className="py-3 px-6">Site</TableHead>
                      <TableHead className="py-3 px-4">Last Cleaned</TableHead>
                      <TableHead className="py-3 px-4">Policy Config</TableHead>
                      <TableHead className="py-3 px-4">Intervals</TableHead>
                      <TableHead className="py-3 px-4">Allowed Days</TableHead>
                      <TableHead className="py-3 px-6 text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sites.map((site) => {
                      const rule = rules.find((r) => r.site_id === site.id);
                      return (
                        <TableRow key={site.id} className="hover:bg-muted/30">
                          <TableCell className="py-3.5 px-6 font-semibold">
                            <div className="space-y-0.5">
                              <Link href={`/sites/${site.id}`} className="text-foreground hover:underline">
                                {site.name}
                              </Link>
                              <div className="text-muted-foreground text-[11px] font-normal">{site.location}</div>
                            </div>
                          </TableCell>

                          <TableCell className="py-3.5 px-4 font-mono">
                            {site.last_cleaned_on ? (
                              formatDate(site.last_cleaned_on)
                            ) : (
                              <span className="text-muted-foreground italic">Never recorded</span>
                            )}
                          </TableCell>

                          <TableCell className="py-3.5 px-4">
                            {rule && rule.is_configured ? (
                              <Badge variant="success" className="text-[10px] px-2 py-0.5 font-medium">Configured</Badge>
                            ) : (
                              <Badge variant="secondary" className="text-[10px] px-2 py-0.5 font-medium">Unconfigured</Badge>
                            )}
                          </TableCell>

                          <TableCell className="py-3.5 px-4 font-mono text-xs space-y-1">
                            {rule ? (
                              <>
                                <div>Normal: <span className="font-semibold">{rule.normal_interval_days}d</span></div>
                                <div>Monsoon: <span className="font-semibold">{rule.monsoon_interval_days}d</span></div>
                              </>
                            ) : (
                              <span className="text-muted-foreground italic">Not set</span>
                            )}
                          </TableCell>

                          <TableCell className="py-3.5 px-4 text-xs">
                            {rule && rule.allowed_weekdays ? (
                              <div className="font-medium text-muted-foreground">
                                {rule.allowed_weekdays.length === 7 ? "Any day" :
                                  rule.allowed_weekdays.length === 5 && rule.allowed_weekdays.every((d: number, i: number) => d === i + 1) ? "Mon - Fri" :
                                    `${rule.allowed_weekdays.length} days selected`}
                              </div>
                            ) : (
                              <span className="text-muted-foreground italic">Not set</span>
                            )}
                          </TableCell>

                          <TableCell className="py-3.5 px-6 text-right">
                            <div className="flex items-center justify-end gap-2">
                              {/* Configure Policy CTA */}
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs gap-1"
                                onClick={() => {
                                  setSingleRuleSite(site);
                                  setSingleRuleOpen(true);
                                }}
                              >
                                <Settings className="h-3 w-3" />
                                <span>Configure Policy</span>
                              </Button>

                              {/* Option A: Manual Schedule CTA */}
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs gap-1"
                                onClick={() => {
                                  setSelectedSite(site);
                                  setScheduleForm({
                                    next_date: site.next_cleaning_date || "",
                                    team_id: teams[0]?.id || "",
                                    schedule_notes: site.cleaning_schedule_notes || "",
                                  });
                                  setOpenScheduleDialog(true);
                                }}
                              >
                                <Calendar className="h-3 w-3" />
                                <span>Manual Date</span>
                              </Button>

                              {/* Dispatch Service Request CTA */}
                              <Button
                                size="sm"
                                variant="default"
                                className="h-7 text-xs gap-1"
                                onClick={() => {
                                  setSelectedSite(site);
                                  setWoForm({
                                    assignment_type: "technician",
                                    technician_id: technicians[0]?.id || "",
                                    team_id: "",
                                    scheduled_date: site.next_cleaning_date || new Date().toISOString().split("T")[0],
                                    notes: `Solar panel module cleaning service request for ${site.name}`,
                                  });
                                  setOpenWorkOrderDialog(true);
                                }}
                              >
                                <Wrench className="h-3 w-3" />
                                <span>Create Service Request</span>
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 2: Execution Logs History */}
        <TabsContent value="history">
          <Card className="border shadow-sm">
            <CardHeader className="p-6 pb-4">
              <CardTitle className="text-lg font-bold">Historical Cleaning Execution Logs</CardTitle>
              <CardDescription className="text-sm">
                Verified technician cleaning records with evidence photos and remarks.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <Table className="text-xs">
                <TableHeader className="bg-muted/50 uppercase tracking-wider font-semibold">
                  <TableRow>
                    <TableHead className="py-3 px-6">Site</TableHead>
                    <TableHead className="py-3 px-4">{isAdmin ? "Performed At" : "Performed Date"}</TableHead>
                    {isAdmin && <TableHead className="py-3 px-4">Team &amp; Technicians</TableHead>}
                    {isAdmin && <TableHead className="py-3 px-4">GPS Verification</TableHead>}
                    <TableHead className="py-3 px-4">Remarks & Evidence</TableHead>
                    <TableHead className="py-3 px-6 text-right">Evidence Photos</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(() => {
                    // Consolidate multi-site Site Group logs (same group + same cleaning event) into a single row
                    const siteToLocation = new Map<string, { id: string; name: string }>();
                    const locById = new Map(locations.map((loc) => [loc.id, loc]));
                    for (const s of sites) {
                      if (s.cleaning_location_id && locById.has(s.cleaning_location_id)) {
                        const loc = locById.get(s.cleaning_location_id)!;
                        siteToLocation.set(s.id, { id: loc.id, name: loc.name });
                      }
                    }

                    type GroupedLogEntry = {
                      key: string;
                      log: (typeof logs)[number];
                      logIds: string[];
                      isGroup: boolean;
                      groupName: string | null;
                      siteCount: number;
                    };

                    const consolidated: GroupedLogEntry[] = [];
                    const seenGroupEvents = new Map<string, GroupedLogEntry>();

                    for (const l of logs) {
                      const remarkGroupMatch = l.remarks?.match(/\[Group:\s*([^\]]+)\]/i);
                      const remarkGroupName = remarkGroupMatch ? remarkGroupMatch[1].trim() : null;
                      const mappedLoc = l.site_id ? siteToLocation.get(l.site_id) : null;
                      const groupName = remarkGroupName || mappedLoc?.name || null;

                      if (groupName) {
                        // Bucket by group + performer + minute (or same day if exact timestamp matches within minute)
                        const minuteKey = l.performed_at ? String(l.performed_at).slice(0, 16) : "unknown";
                        const eventKey = `${groupName.toLowerCase()}::${l.performed_by || ""}::${minuteKey}`;
                        const existing = seenGroupEvents.get(eventKey);
                        if (existing) {
                          existing.siteCount += 1;
                          existing.logIds.push(l.id);
                          continue;
                        }
                        const entry: GroupedLogEntry = {
                          key: `grp-${l.id}`,
                          log: l,
                          logIds: [l.id],
                          isGroup: true,
                          groupName,
                          siteCount: 1,
                        };
                        seenGroupEvents.set(eventKey, entry);
                        consolidated.push(entry);
                      } else {
                        consolidated.push({
                          key: l.id,
                          log: l,
                          logIds: [l.id],
                          isGroup: false,
                          groupName: null,
                          siteCount: 1,
                        });
                      }
                    }

                    return consolidated.map(({ key, log: l, logIds, isGroup, groupName, siteCount }) => {
                      const crew = isAdmin
                        ? resolveCleaningLogCrew(l, [...logVisits, ...canonicalVisits], allTeams)
                        : null;
                      return (
                        <TableRow key={key} className="hover:bg-muted/30">
                          <TableCell className="py-3.5 px-6 font-semibold">
                            {isGroup && groupName ? (
                              <div className="space-y-0.5">
                                <Link
                                  href="/cleaning/locations"
                                  className="inline-flex items-center gap-1.5 hover:underline text-foreground"
                                >
                                  <Building2 className="h-3.5 w-3.5 text-primary shrink-0" />
                                  <span>{groupName}</span>
                                </Link>
                                <div className="text-[11px] text-muted-foreground font-normal">
                                  Site Group{siteCount > 1 ? ` · ${siteCount} sites` : ""}
                                </div>
                              </div>
                            ) : l.site_id ? (
                              <Link href={`/sites/${l.site_id}`} className="hover:underline text-foreground">
                                {l.sites?.name ?? "—"}
                              </Link>
                            ) : (
                              l.sites?.name ?? "—"
                            )}
                          </TableCell>
                          <TableCell className="py-3.5 px-4 font-mono">
                            {isAdmin ? formatDateTime(l.performed_at) : formatDate(l.performed_at)}
                          </TableCell>
                          {isAdmin && crew && (
                            <TableCell className="py-3.5 px-4">
                              <div className="space-y-1">
                                <CleaningLogCrewInfo crew={crew} />
                                {((l as any).profiles?.username || (l as any).profiles?.full_name) && (
                                  <div className="text-[11px] text-muted-foreground">
                                    Logged by:{" "}
                                    <span className="font-mono font-medium text-foreground">
                                      {(l as any).profiles?.username
                                        ? `@${(l as any).profiles.username}`
                                        : (l as any).profiles?.full_name}
                                    </span>
                                  </div>
                                )}
                              </div>
                            </TableCell>
                          )}
                          {isAdmin && (
                            <TableCell className="py-3.5 px-4">
                              <CleaningLogGpsLink
                                latitude={l.latitude}
                                longitude={l.longitude}
                                gpsAccuracy={l.gps_accuracy}
                              />
                            </TableCell>
                          )}
                          <TableCell className="py-3.5 px-4 text-muted-foreground max-w-sm">
                            <div className="space-y-1">
                              <CleaningAttemptStatusBadge
                                attemptStatus={(l as any).attempt_status}
                                notDoneReason={(l as any).not_done_reason}
                              />
                              <p>{l.remarks ?? "Cleaned as per schedule."}</p>
                              {(l as any).damage_observed && (
                                <p className="text-destructive font-medium text-[10px]">
                                  Damage Observed: {(l as any).damage_type}
                                </p>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="py-3.5 px-6 text-right">
                            <div className="flex flex-col items-end gap-1.5">
                              <CleaningEvidenceLinks
                                safetyPhotoUrl={(l as any).safety_photo_url}
                                beforePhotoUrl={l.before_photo_url}
                                afterPhotoUrl={l.after_photo_url}
                                damagePhotoUrl={(l as any).damage_photo_url}
                                damageObserved={(l as any).damage_observed}
                                damageType={(l as any).damage_type}
                                remarks={l.remarks}
                                className="justify-end"
                              />
                              <div className="flex items-center justify-end gap-1 flex-wrap">
                                {isSuperAdmin &&
                                  (l as any).attempt_status !== "attempted_not_completed" &&
                                  (l.before_photo_url || l.after_photo_url) && (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      disabled={swappingKey === key}
                                      onClick={() => handleSwapBeforeAfter(key, logIds)}
                                      className="h-6 px-2 text-[10px] text-muted-foreground hover:text-foreground gap-1"
                                      title="Swap Before and After photos"
                                    >
                                      <ArrowLeftRight className="h-3 w-3" />
                                      {swappingKey === key ? "Swapping..." : "Swap Before/After"}
                                    </Button>
                                  )}
                                {isAdmin && (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    disabled={deletingKey === key}
                                    onClick={() =>
                                      handleDeleteCleaningLog(
                                        key,
                                        logIds,
                                        isGroup && groupName ? groupName : (l.sites?.name ?? "this site")
                                      )
                                    }
                                    className="h-6 px-2 text-[10px] text-destructive hover:text-destructive hover:bg-destructive/10 gap-1"
                                    title="Delete this cleaning log"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                    {deletingKey === key ? "Deleting..." : "Delete"}
                                  </Button>
                                )}
                              </div>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    });
                  })()}
                  {logs.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={isAdmin ? 6 : 4} className="text-center py-10 text-muted-foreground">
                        No historical cleaning logs recorded yet.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Manual Schedule Dialog (Option A) */}
      <Dialog open={openScheduleDialog} onOpenChange={setOpenScheduleDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Option A: Manual Schedule Selection</DialogTitle>
          </DialogHeader>
          {selectedSite && (
            <div className="space-y-4 text-xs">
              <div className="p-3 bg-muted/40 rounded-lg border space-y-1">
                <div className="font-bold text-sm text-foreground">{selectedSite.name}</div>
                <div className="text-muted-foreground">{selectedSite.location}</div>
                <div className="text-muted-foreground">
                  Last Cleaned: {selectedSite.last_cleaned_on ? formatDate(selectedSite.last_cleaned_on) : "Never recorded"}
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>Target Cleaning Date (Manual)</Label>
                <Input
                  type="date"
                  value={scheduleForm.next_date}
                  onChange={(e) => setScheduleForm({ ...scheduleForm, next_date: e.target.value })}
                />
              </div>

              <div className="space-y-1.5">
                <Label>Assigned Cleaning Team</Label>
                <Select
                  value={scheduleForm.team_id}
                  onValueChange={(v) => setScheduleForm({ ...scheduleForm, team_id: v })}
                >
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue placeholder="Select team" />
                  </SelectTrigger>
                  <SelectContent>
                    {teams.map((tm: any) => (
                      <SelectItem key={tm.id} value={tm.id}>
                        {tm.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label>Schedule Notes / Justification</Label>
                <Textarea
                  value={scheduleForm.schedule_notes}
                  onChange={(e) => setScheduleForm({ ...scheduleForm, schedule_notes: e.target.value })}
                  placeholder="e.g. Scheduled for monsoon post-cleaning or special dust alert"
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button onClick={handleSaveManualSchedule} variant="default">
              Save Manual Schedule
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Existing Scheduled Cleaning Dialog */}
      <Dialog open={Boolean(editVisit)} onOpenChange={(o) => !o && setEditVisit(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Edit Scheduled Cleaning</DialogTitle>
          </DialogHeader>
          {editVisit && (
            <div className="space-y-4 text-xs">
              <div className="p-3 bg-muted/40 rounded-lg border">
                <div className="font-bold text-sm text-foreground">
                  {editVisit.cleaning_locations?.name || editVisit.sites?.name || "Solar Site"}
                </div>
                <div className="text-muted-foreground mt-0.5">
                  Updates sync automatically to Monthly Planner, Technician Route, and Client Portal.
                </div>
              </div>
              <div className="space-y-1.5">
                <Label>Scheduled Date *</Label>
                <Input
                  type="date"
                  value={editVisitForm.scheduled_date}
                  onChange={(e) => setEditVisitForm({ ...editVisitForm, scheduled_date: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Assigned Team</Label>
                <Select
                  value={editVisitForm.team_id}
                  onValueChange={(v) => setEditVisitForm({ ...editVisitForm, team_id: v })}
                >
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue placeholder="Select team" />
                  </SelectTrigger>
                  <SelectContent>
                    {teams.map((tm: any) => (
                      <SelectItem key={tm.id} value={tm.id}>
                        {tm.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Notes</Label>
                <Textarea
                  value={editVisitForm.notes}
                  onChange={(e) => setEditVisitForm({ ...editVisitForm, notes: e.target.value })}
                  rows={3}
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditVisit(null)}>
              Cancel
            </Button>
            <Button onClick={handleSaveEditVisit} disabled={savingEditVisit}>
              {savingEditVisit ? "Saving..." : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Create Service Request Dialog */}
      <Dialog open={openWorkOrderDialog} onOpenChange={setOpenWorkOrderDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create Cleaning Service Request</DialogTitle>
          </DialogHeader>
          {selectedSite && (
            <div className="space-y-4 text-xs">
              <div className="p-3 bg-muted/40 rounded-lg border space-y-1">
                <div className="font-bold text-sm text-foreground">{selectedSite.name}</div>
                <div className="text-muted-foreground">Formal service request dispatch for execution</div>
              </div>

              <div className="space-y-1.5">
                <Label>Scheduled Date</Label>
                <Input
                  type="date"
                  value={woForm.scheduled_date}
                  onChange={(e) => setWoForm({ ...woForm, scheduled_date: e.target.value })}
                />
              </div>

              <div className="space-y-1.5">
                <Label>Assign Cleaning Responsibility</Label>
                <div className="grid grid-cols-2 gap-2 pb-1">
                  <Button
                    type="button"
                    size="sm"
                    variant={woForm.assignment_type === "technician" ? "default" : "outline"}
                    className="h-8 text-xs"
                    onClick={() => setWoForm({ ...woForm, assignment_type: "technician" })}
                  >
                    Individual Technician
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={woForm.assignment_type === "team" ? "default" : "outline"}
                    className="h-8 text-xs"
                    onClick={() => setWoForm({ ...woForm, assignment_type: "team" })}
                  >
                    Field Workforce Team
                  </Button>
                </div>

                {woForm.assignment_type === "technician" ? (
                  <Select
                    value={woForm.technician_id}
                    onValueChange={(v) => setWoForm({ ...woForm, technician_id: v })}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select technician" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unassigned">Unassigned (Queue)</SelectItem>
                      {technicians.map((t) => (
                        <SelectItem key={t.id} value={t.id}>
                          {t.full_name || t.username || "Technician"}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Select
                    value={woForm.team_id}
                    onValueChange={(v) => setWoForm({ ...woForm, team_id: v })}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select team" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unassigned">Unassigned (Queue)</SelectItem>
                      {teams.map((t) => (
                        <SelectItem key={t.id} value={t.id}>
                          {t.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>

              <div className="space-y-1.5">
                <Label>Service Request Instructions</Label>
                <Textarea
                  value={woForm.notes}
                  onChange={(e) => setWoForm({ ...woForm, notes: e.target.value })}
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button onClick={handleCreateWorkOrder} variant="default">
              Create Service Request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk Site Rule Dialog */}
      <BulkRuleDialog
        open={bulkRuleOpen}
        onOpenChange={setBulkRuleOpen}
        sites={sites}
        rules={rules}
        onSaved={load}
      />

      {/* Individual Site Rule Dialog */}
      <SiteRuleDialog
        open={singleRuleOpen}
        onOpenChange={setSingleRuleOpen}
        site={singleRuleSite}
        rule={singleRuleSite ? rules.find((r) => r.site_id === singleRuleSite.id) || null : null}
        onSaved={load}
      />
    </div>
  );
}
