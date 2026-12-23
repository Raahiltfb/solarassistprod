"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { readClientCache, writeClientCache } from "@/lib/client-cache";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectTrigger, SelectContent, SelectItem, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SubNav } from "@/components/sub-nav";
import { computeSiteCleaningOverdue } from "@/lib/cleaning-schedule-sync";
import { formatDate, formatDateTime } from "@/lib/utils";
import { CleaningEvidenceLinks } from "@/components/cleaning-evidence-links";
import { Search, Calendar, Camera, CheckCircle2, Clock, ShieldAlert, ArrowUpRight, MapPin, Building2, Pencil, Trash2, ArrowLeftRight } from "lucide-react";
import { toast } from "sonner";
import type { CleaningVisit, CleaningLog, Site, TechnicianTeam } from "@/lib/types";
import {
  CleaningAttemptStatusBadge,
  CleaningLogCrewInfo,
  CleaningLogGpsLink,
  resolveCleaningLogCrew,
  type TeamWithMembers,
  type VisitTeamRef,
} from "@/components/cleaning/cleaning-log-meta";

export default function CleaningVisitsPage() {
  const sb = createClient();
  const now = new Date();
  const defaultPeriod = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

  const [cyclePeriod, setCyclePeriod] = useState<string>(defaultPeriod);
  const [visits, setVisits] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [teams, setTeams] = useState<TechnicianTeam[]>([]);
  const [allTeams, setAllTeams] = useState<TeamWithMembers[]>([]);
  const [logVisits, setLogVisits] = useState<VisitTeamRef[]>([]);
  const [userRole, setUserRole] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const isAdmin = userRole === "super_admin" || userRole === "epc_admin";
  const isSuperAdmin = userRole === "super_admin";
  const [swappingLogId, setSwappingLogId] = useState<string | null>(null);

  async function handleSwapPhotos(logId: string) {
    setSwappingLogId(logId);
    try {
      const res = await fetch("/api/cleaning/log/swap-photos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ logId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Failed to swap photos");
        return;
      }
      toast.success("Swapped Before and After photos.");
      loadData();
    } catch (err: any) {
      toast.error(err?.message || "Network error swapping photos");
    } finally {
      setSwappingLogId(null);
    }
  }

  // Edit Visit Modal
  const [editVisit, setEditVisit] = useState<any | null>(null);
  const [editForm, setEditForm] = useState({ scheduled_date: "", team_id: "", notes: "" });
  const [savingEdit, setSavingEdit] = useState(false);

  // Dynamic cycle period options around current month
  const periodOptions = [-2, -1, 0, 1, 2].map((offset) => {
    const d = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const label = d.toLocaleString("en-IN", { month: "short", year: "numeric" }) + (offset === 0 ? " (Active)" : "");
    return { value, label };
  });

  // Filters
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [teamFilter, setTeamFilter] = useState("all");

  async function loadData(opts?: { silent?: boolean }) {
    if (!opts?.silent) setLoading(true);
    const { data: { user } } = await sb.auth.getUser();
    const [profRes, { data: vData }, { data: lData }, { data: tData }, { data: lvData }] = await Promise.all([
      user ? sb.from("profiles").select("role").eq("id", user.id).maybeSingle() : Promise.resolve({ data: null }),
      sb
        .from("cleaning_visits")
        .select("*, sites(id, name, location, cleaning_cycle_days, last_cleaned_on), cleaning_locations(id, name, address), technician_teams(id, name, color_code), cleaning_visit_items(id, status)")
        .eq("cycle_period", cyclePeriod)
        .order("target_due_date", { ascending: true }),
      sb
        .from("cleaning_logs")
        .select("*, sites(id, name, location), profiles!cleaning_logs_performed_by_fkey(id, full_name)")
        .order("performed_at", { ascending: false })
        .limit(50),
      sb.from("technician_teams").select("*, technician_team_members(technician_id, profiles(id, full_name))").order("name"),
      sb.from("cleaning_visits").select("id, execution_log_id, assigned_team_id, technician_teams(id, name, color_code)").not("execution_log_id", "is", null),
    ]);

    const fetchedTeams = (tData as any[]) ?? [];
    const nextRole = profRes.data?.role ?? null;
    const nextVisits = vData ?? [];
    const nextLogs = lData ?? [];
    const nextLogVisits = (lvData as VisitTeamRef[]) ?? [];
    setUserRole(nextRole);
    setVisits(nextVisits);
    setLogs(nextLogs);
    setAllTeams(fetchedTeams as TeamWithMembers[]);
    setTeams(fetchedTeams.filter((t) => t.is_active) as TechnicianTeam[]);
    setLogVisits(nextLogVisits);
    writeClientCache(`cleaning:visits:${cyclePeriod}`, {
      userRole: nextRole,
      visits: nextVisits,
      logs: nextLogs,
      allTeams: fetchedTeams,
      logVisits: nextLogVisits,
    });
    setLoading(false);
  }

  useEffect(() => {
    const cached = readClientCache<any>(`cleaning:visits:${cyclePeriod}`);
    if (cached) {
      const cachedTeams = cached.allTeams ?? [];
      setUserRole(cached.userRole ?? null);
      setVisits(cached.visits ?? []);
      setLogs(cached.logs ?? []);
      setAllTeams(cachedTeams as TeamWithMembers[]);
      setTeams(cachedTeams.filter((t: any) => t.is_active) as TechnicianTeam[]);
      setLogVisits(cached.logVisits ?? []);
      setLoading(false);
      loadData({ silent: true });
    } else {
      loadData();
    }
  }, [cyclePeriod]);

  function openEditDialog(cv: any) {
    setEditVisit(cv);
    setEditForm({
      scheduled_date: (cv.scheduled_date || cv.target_due_date || "").slice(0, 10),
      team_id: cv.assigned_team_id || teams[0]?.id || "",
      notes: cv.planner_rationale || "",
    });
  }

  async function handleSaveEdit() {
    if (!editVisit || !editForm.scheduled_date) {
      return toast.error("Scheduled date is required.");
    }
    setSavingEdit(true);
    try {
      const res = await fetch("/api/cleaning/schedule", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          visitId: editVisit.id,
          scheduledDate: editForm.scheduled_date,
          teamId: editForm.team_id || null,
          notes: editForm.notes,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || "Failed to update scheduled cleaning");
      }
      toast.success("Scheduled cleaning updated across Planner, Crew Route & Client Portal.");
      setEditVisit(null);
      loadData();
    } catch (e: any) {
      toast.error(e.message || "Failed to update scheduled cleaning");
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleDeleteVisit(cv: any) {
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
        throw new Error(data.error || "Failed to delete scheduled cleaning");
      }
      toast.success(`Deleted scheduled cleaning for ${label}.`);
      loadData();
    } catch (e: any) {
      toast.error(e.message || "Failed to delete scheduled cleaning");
    }
  }

  const filteredVisits = visits.filter((v) => {
    const siteName = v.cleaning_locations?.name || v.sites?.name || "";
    const siteLoc = v.cleaning_locations?.address || v.sites?.location || "";
    const matchesSearch =
      !search ||
      siteName.toLowerCase().includes(search.toLowerCase()) ||
      siteLoc.toLowerCase().includes(search.toLowerCase());

    const matchesStatus = statusFilter === "all" || v.status === statusFilter;
    const matchesTeam = teamFilter === "all" || v.assigned_team_id === teamFilter;

    return matchesSearch && matchesStatus && matchesTeam;
  });

  const totalVisits = visits.length;
  const completedVisits = visits.filter((v) => v.status === "completed").length;
  const publishedVisits = visits.filter((v) => ["published", "scheduled", "en_route", "in_progress"].includes(v.status)).length;
  const overdueVisits = visits.filter((v) => {
    if (v.status === "completed") return false;
    const targetMs = v.target_due_date ? new Date(v.target_due_date).getTime() : 0;
    return targetMs > 0 && Date.now() > targetMs;
  }).length;

  return (
    <div className="space-y-6 pb-12" data-testid="cleaning-visits-page">
      <SubNav hub="cleaning" />

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-display font-bold tracking-tight text-foreground">
            Cleaning Visits &amp; Execution History
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Track operational visit progress, scheduled field assignments, and verified photographic proof of work.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select value={cyclePeriod} onValueChange={setCyclePeriod}>
            <SelectTrigger className="w-36 text-xs h-9 font-mono">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {periodOptions.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Button asChild variant="default" size="sm" className="text-xs h-9 gap-1.5 shadow-sm">
            <Link href="/cleaning/planner">
              <Calendar className="h-4 w-4" /> Open Monthly Planner
            </Link>
          </Button>
        </div>
      </div>

      {/* Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <Card className="border shadow-sm">
          <CardContent className="p-4 space-y-1">
            <span className="text-[11px] font-bold uppercase text-muted-foreground">Total Cycle Visits</span>
            <div className="text-2xl font-bold font-mono text-foreground">{totalVisits}</div>
            <span className="text-xs text-muted-foreground">Visits planned for {cyclePeriod}</span>
          </CardContent>
        </Card>

        <Card className="border shadow-sm bg-emerald-50/40 dark:bg-emerald-950/20 border-emerald-200/50">
          <CardContent className="p-4 space-y-1">
            <span className="text-[11px] font-bold uppercase text-emerald-700 dark:text-emerald-400">Completed Cleanings</span>
            <div className="text-2xl font-bold font-mono text-emerald-800 dark:text-emerald-300">{completedVisits}</div>
            <span className="text-xs text-emerald-600/80 dark:text-emerald-400/80">
              {totalVisits > 0 ? `${Math.round((completedVisits / totalVisits) * 100)}% cycle completion` : "0% completion"}
            </span>
          </CardContent>
        </Card>

        <Card className="border shadow-sm bg-blue-50/40 dark:bg-blue-950/20 border-blue-200/50">
          <CardContent className="p-4 space-y-1">
            <span className="text-[11px] font-bold uppercase text-blue-700 dark:text-blue-400">Published &amp; Active</span>
            <div className="text-2xl font-bold font-mono text-blue-800 dark:text-blue-300">{publishedVisits}</div>
            <span className="text-xs text-blue-600/80 dark:text-blue-400/80">Dispatched to technician routes</span>
          </CardContent>
        </Card>

        <Card className={`border shadow-sm ${overdueVisits > 0 ? "bg-red-50/50 border-red-300 dark:bg-red-950/20" : ""}`}>
          <CardContent className="p-4 space-y-1">
            <span className="text-[11px] font-bold uppercase text-red-700 dark:text-red-400">Overdue / Delayed</span>
            <div className="text-2xl font-bold font-mono text-red-800 dark:text-red-300">{overdueVisits}</div>
            <span className="text-xs text-red-600/80 dark:text-red-400/80">
              {overdueVisits > 0 ? "Past target maintenance window" : "0 overdue visits"}
            </span>
          </CardContent>
        </Card>
      </div>

      {/* Tabs */}
      <Tabs defaultValue="visits" className="space-y-6">
        <TabsList className="bg-muted p-1">
          <TabsTrigger value="visits" className="text-xs font-semibold px-4">
            Cycle Visits Schedule ({visits.length})
          </TabsTrigger>
          <TabsTrigger value="evidence" className="text-xs font-semibold px-4">
            Photographic Evidence Gallery ({logs.length})
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Visits Schedule */}
        <TabsContent value="visits" className="space-y-4">
          <Card className="border shadow-sm">
            <CardContent className="p-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="relative">
                  <Search className="h-4 w-4 absolute left-3 top-2.5 text-muted-foreground" />
                  <Input
                    placeholder="Search site or location..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="pl-9 text-xs h-9"
                  />
                </div>

                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger className="text-xs h-9">
                    <SelectValue placeholder="All Statuses" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Visit Statuses</SelectItem>
                    <SelectItem value="completed">Completed</SelectItem>
                    <SelectItem value="published">Published</SelectItem>
                    <SelectItem value="scheduled">Scheduled</SelectItem>
                    <SelectItem value="in_progress">In Progress</SelectItem>
                    <SelectItem value="planned">Draft Planned</SelectItem>
                    <SelectItem value="unscheduled">Unscheduled</SelectItem>
                  </SelectContent>
                </Select>

                <Select value={teamFilter} onValueChange={setTeamFilter}>
                  <SelectTrigger className="text-xs h-9">
                    <SelectValue placeholder="All Teams" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Teams</SelectItem>
                    {teams.map((tm) => (
                      <SelectItem key={tm.id} value={tm.id}>
                        {tm.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </CardContent>
          </Card>

          <Card className="border shadow-sm overflow-hidden">
            <CardContent className="p-0">
              <Table className="text-xs">
                <TableHeader className="bg-muted/50 uppercase tracking-wider font-semibold">
                  <TableRow>
                    <TableHead className="py-3 px-6">Site &amp; Location</TableHead>
                    <TableHead className="py-3 px-4">Target Due</TableHead>
                    <TableHead className="py-3 px-4">Scheduled Date</TableHead>
                    <TableHead className="py-3 px-4">Assigned Team</TableHead>
                    <TableHead className="py-3 px-4">Status</TableHead>
                    <TableHead className="py-3 px-4">Overdue Check</TableHead>
                    <TableHead className="py-3 px-4">Planner Notes</TableHead>
                    <TableHead className="py-3 px-6 text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {loading ? (
                    <TableRow>
                      <TableCell colSpan={8} className="text-center py-10 text-muted-foreground">
                        Loading cycle visits...
                      </TableCell>
                    </TableRow>
                  ) : filteredVisits.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={8} className="text-center py-10 text-muted-foreground">
                        No visits match your filter criteria for {cyclePeriod}.
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredVisits.map((cv: any) => {
                      const metrics = computeSiteCleaningOverdue({
                        last_cleaned_on: cv.sites?.last_cleaned_on,
                        next_cleaning_date: cv.target_due_date,
                        cleaning_cycle_days: cv.sites?.cleaning_cycle_days || 15,
                      });
                      const daysOverdue = cv.status === "completed" ? 0 : metrics.daysOverdue;
                      const missedCleanings = cv.status === "completed" ? 0 : metrics.missedCleanings;

                      return (
                        <TableRow key={cv.id} className="hover:bg-muted/30">
                          <TableCell className="py-3.5 px-6 font-semibold">
                            {cv.cleaning_locations ? (
                              <div className="space-y-0.5">
                                <Link href="/cleaning/locations" className="text-foreground hover:underline flex items-center gap-1.5 font-bold">
                                  <Building2 className="h-3.5 w-3.5 text-primary shrink-0" />
                                  <span>{cv.cleaning_locations.name}</span>
                                </Link>
                                <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                                  <Badge variant="outline" className="text-[9px] px-1 py-0 bg-primary/5 text-primary border-primary/20">
                                    Coordinated Group ({cv.cleaning_visit_items?.length || 0} units)
                                  </Badge>
                                  <span>•</span>
                                  <span>{cv.cleaning_locations.address}</span>
                                </div>
                              </div>
                            ) : (
                              <div>
                                {cv.site_id ? (
                                  <Link href={`/sites/${cv.site_id}`} className="text-foreground hover:underline">
                                    {cv.sites?.name || "Solar Site"}
                                  </Link>
                                ) : (
                                  <div className="text-foreground">{cv.sites?.name || "Solar Site"}</div>
                                )}
                                <div className="text-[10px] text-muted-foreground flex items-center gap-1">
                                  <MapPin className="h-3 w-3 shrink-0" />
                                  {cv.sites?.location || "Maharashtra"}
                                </div>
                              </div>
                            )}
                          </TableCell>

                          <TableCell className="py-3.5 px-4 font-mono text-muted-foreground">
                            {cv.target_due_date || "—"}
                          </TableCell>

                          <TableCell className="py-3.5 px-4 font-mono font-semibold text-foreground">
                            {cv.scheduled_date || <span className="text-muted-foreground italic font-normal">Unassigned</span>}
                          </TableCell>

                          <TableCell className="py-3.5 px-4 font-medium">
                            {cv.technician_teams ? (
                              <Badge variant="outline" className="text-[10px]" style={{ borderColor: cv.technician_teams.color_code || "#3b82f6" }}>
                                {cv.technician_teams.name}
                              </Badge>
                            ) : (
                              <span className="text-muted-foreground italic">Unassigned</span>
                            )}
                          </TableCell>

                          <TableCell className="py-3.5 px-4">
                            <Badge
                              variant={
                                cv.status === "completed"
                                  ? "success"
                                  : ["published", "scheduled", "in_progress", "en_route"].includes(cv.status)
                                  ? "default"
                                  : "secondary"
                              }
                              className="text-[10px] uppercase font-semibold"
                            >
                              {cv.status}
                            </Badge>
                          </TableCell>

                          <TableCell className="py-3.5 px-4 font-mono">
                            {daysOverdue > 0 ? (
                              <div className="flex flex-col gap-1 items-start">
                                <Badge variant="destructive" className="text-[10px] px-1.5 py-0.5">
                                  {daysOverdue}d overdue
                                </Badge>
                                {missedCleanings > 0 && (
                                  <span className="text-[10px] font-bold text-red-600 dark:text-red-400">
                                    {missedCleanings} {missedCleanings === 1 ? "cleaning" : "cleanings"} missed
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-emerald-600 font-semibold text-[11px]">On time</span>
                            )}
                          </TableCell>

                          <TableCell className="py-3.5 px-4 text-xs text-muted-foreground max-w-xs break-words leading-tight">
                            {cv.planner_rationale || "—"}
                          </TableCell>

                          <TableCell className="py-3.5 px-6 text-right">
                            {cv.status !== "completed" ? (
                              <div className="flex items-center justify-end gap-1.5">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 px-2 text-xs gap-1"
                                  onClick={() => openEditDialog(cv)}
                                >
                                  <Pencil className="h-3 w-3" /> Edit
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2 text-xs text-destructive hover:bg-destructive/10"
                                  onClick={() => handleDeleteVisit(cv)}
                                  title="Delete scheduled cleaning"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              </div>
                            ) : (
                              <span className="text-[11px] text-muted-foreground">Locked</span>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 2: Photographic Evidence Gallery */}
        <TabsContent value="evidence" className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {logs.map((log: any) => {
              const crew = isAdmin ? resolveCleaningLogCrew(log, [...logVisits, ...visits], allTeams) : null;
              return (
                <Card key={log.id} className="border shadow-sm overflow-hidden flex flex-col justify-between">
                  <div>
                    <CardHeader className="p-4 pb-2.5 border-b bg-muted/20">
                      <div className="flex items-center justify-between">
                        <CardTitle className="text-sm font-bold">
                          {log.site_id ? (
                            <Link href={`/sites/${log.site_id}`} className="hover:underline">
                              {log.sites?.name || "Solar Site"}
                            </Link>
                          ) : (
                            log.sites?.name || "Solar Site"
                          )}
                        </CardTitle>
                        <Badge variant="outline" className="text-[10px] font-mono">
                          {log.performed_at
                            ? isAdmin
                              ? formatDateTime(log.performed_at)
                              : formatDate(log.performed_at)
                            : "Date N/A"}
                        </Badge>
                      </div>
                      <CardDescription className="text-[11px] break-words leading-tight mt-0.5">
                        {log.sites?.location || "Site location"}
                      </CardDescription>
                    </CardHeader>

                    <CardContent className="p-4 space-y-3.5">
                      <CleaningAttemptStatusBadge
                        attemptStatus={log.attempt_status}
                        notDoneReason={log.not_done_reason}
                      />
                      {/* Multi-Photo Preview Grid & Lightbox Trigger Links */}
                      <CleaningEvidenceLinks
                        title={`Cleaning Evidence • ${log.sites?.name || "Solar Site"}`}
                        safetyPhotoUrl={log.safety_photo_url}
                        beforePhotoUrl={log.before_photo_url}
                        afterPhotoUrl={log.after_photo_url}
                        damagePhotoUrl={log.damage_photo_url}
                        damageObserved={log.damage_observed}
                        damageType={log.damage_type}
                        remarks={log.remarks}
                        showPreviewGrid
                        className="border p-2 rounded-lg bg-muted/10 justify-center"
                      />

                      {isAdmin && crew && (
                        <div className="space-y-1.5 rounded-lg border bg-muted/20 p-2.5">
                          <CleaningLogCrewInfo crew={crew} compact />
                          <div className="pt-1 border-t border-border/50">
                            <CleaningLogGpsLink
                              latitude={log.latitude}
                              longitude={log.longitude}
                              gpsAccuracy={log.gps_accuracy}
                            />
                          </div>
                        </div>
                      )}

                      {log.remarks && (
                        <div className="text-xs text-muted-foreground bg-muted/30 p-2.5 rounded-lg border">
                          <span className="font-semibold text-foreground">Technician Notes:</span> {log.remarks}
                        </div>
                      )}
                    </CardContent>
                  </div>

                  <div className="p-3 border-t bg-muted/10 text-[10px] text-muted-foreground flex items-center justify-between gap-2">
                    <span>Logged by: <strong>{log.profiles?.full_name || "Field Tech"}</strong></span>
                    <div className="flex items-center gap-2">
                      {isSuperAdmin &&
                        log.attempt_status !== "attempted_not_completed" &&
                        (log.before_photo_url || log.after_photo_url) && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={swappingLogId === log.id}
                            onClick={() => handleSwapPhotos(log.id)}
                            className="h-6 px-2 text-[10px] gap-1"
                          >
                            <ArrowLeftRight className="h-3 w-3" />
                            {swappingLogId === log.id ? "Swapping..." : "Swap Before/After"}
                          </Button>
                        )}
                      {log.next_due_on && <span>Next Due: <strong>{formatDate(log.next_due_on)}</strong></span>}
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        </TabsContent>
      </Tabs>

      {/* Edit Scheduled Cleaning Dialog */}
      <Dialog open={Boolean(editVisit)} onOpenChange={(o) => !o && setEditVisit(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Edit Scheduled Cleaning</DialogTitle>
            <DialogDescription>
              Reschedule or reassign {editVisit?.cleaning_locations?.name || editVisit?.sites?.name || "this visit"}. Changes sync across the Monthly Planner, Technician Route, and Client Portal.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2 text-xs">
            <div className="space-y-1.5">
              <Label>Scheduled Date *</Label>
              <Input
                type="date"
                value={editForm.scheduled_date}
                onChange={(e) => setEditForm({ ...editForm, scheduled_date: e.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Assigned Team</Label>
              <Select
                value={editForm.team_id}
                onValueChange={(v) => setEditForm({ ...editForm, team_id: v })}
              >
                <SelectTrigger className="h-9 text-xs">
                  <SelectValue placeholder="Select team" />
                </SelectTrigger>
                <SelectContent>
                  {teams.map((tm) => (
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
                value={editForm.notes}
                onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
                rows={3}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditVisit(null)}>
              Cancel
            </Button>
            <Button onClick={handleSaveEdit} disabled={savingEdit}>
              {savingEdit ? "Saving..." : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
