"use client";

import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectTrigger, SelectContent, SelectItem, SelectValue, SelectGroup, SelectLabel } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import {
  AlertCircle,
  Calendar,
  Truck,
  Clock,
  Info,
  MapPin,
  ArrowRight,
  ShieldAlert,
  CheckCircle2,
  UserCheck,
  Wrench,
  Edit3,
  Trash2,
  GripVertical,
  Ban,
  Building2,
} from "lucide-react";

const GROUP_TAG_RE = /^\[GROUP:([^:\]]+):([^:\]]+):(\d+)\]\s*/;

function parseGroupInfo(rationale: string | null | undefined) {
  if (!rationale) return null;
  const m = rationale.match(GROUP_TAG_RE);
  if (!m) return null;
  return { locationId: m[1], locationName: m[2], count: Number(m[3]) || 1, cleanText: rationale.replace(GROUP_TAG_RE, "").trim() };
}

function getTeamMemberNames(team: any): string[] {
  const members = Array.isArray(team?.technician_team_members) ? team.technician_team_members : [];
  return members
    .map((m: any) => m?.profiles?.full_name || m?.profiles?.username || null)
    .filter((n: any): n is string => typeof n === "string" && n.trim().length > 0);
}
import { Site, TechnicianTeam, CleaningPlanAssignment, SiteCleaningRule } from "@/lib/types";
import { validateAssignmentConstraint, getIsoWeekday, validateDragDropCellPlacement, buildGeographicClusters } from "@/lib/cleaning-scheduler";
import { T24hPreFlightCard } from "@/components/cleaning/t24h-preflight-card";

interface PlannerMatrixProps {
  year: number;
  month: number;
  teams: TechnicianTeam[];
  sites: Site[];
  locations?: any[];
  assignments: CleaningPlanAssignment[];
  serviceRequests?: any[];
  rules?: SiteCleaningRule[];
  planningCapacityMins: number;
  schedulingToleranceDays: number;
  onUpdateAssignment: (assignmentId: string, newTeamId: string, newDateStr: string) => void;
  onRemoveAssignment: (assignmentId: string) => void;
  onAddManualAssignment: (siteId: string, teamId: string, dateStr: string) => void;
}

export function PlannerMatrix({
  year,
  month,
  teams,
  sites,
  locations = [],
  assignments,
  serviceRequests = [],
  rules = [],
  planningCapacityMins,
  schedulingToleranceDays,
  onUpdateAssignment,
  onRemoveAssignment,
  onAddManualAssignment,
}: PlannerMatrixProps) {
  const [selectedAssignment, setSelectedAssignment] = useState<CleaningPlanAssignment | null>(null);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [targetTeamIds, setTargetTeamIds] = useState<string[]>([]);
  const [targetDateStr, setTargetDateStr] = useState("");

  const [manualDialogOpen, setManualDialogOpen] = useState(false);
  const [manualSiteId, setManualSiteId] = useState("");
  const [manualTeamIds, setManualTeamIds] = useState<string[]>([]);
  const [manualDateStr, setManualDateStr] = useState("");

  // Drag & Drop Rescheduling State
  const [draggedAssignment, setDraggedAssignment] = useState<CleaningPlanAssignment | null>(null);
  const [hoveredCellKey, setHoveredCellKey] = useState<string | null>(null);

  // Calculate days in target month
  const daysInMonth = new Date(year, month, 0).getDate();
  const daysArray = Array.from({ length: daysInMonth }, (_, i) => i + 1);

  const monthName = new Date(year, month - 1, 1).toLocaleString("en-IN", { month: "long" });

  const ruleMap = new Map<string, SiteCleaningRule>();
  rules.forEach((r) => ruleMap.set(r.site_id, r));

  const siteMap = new Map<string, Site>();
  sites.forEach((s) => siteMap.set(s.id, s));

  // Map assignments by key `${team_id}:${dateStr}`
  const assignmentGrid = new Map<string, CleaningPlanAssignment[]>();
  assignments.forEach((a) => {
    const dateStr = a.scheduled_date.split("T")[0];
    const key = `${a.team_id}:${dateStr}`;
    const list = assignmentGrid.get(key) || [];
    list.push(a);
    assignmentGrid.set(key, list);
  });

  const srGrid = new Map<string, any[]>();
  serviceRequests.forEach((sr) => {
    const dateStr = (sr.scheduled_date || sr.created_at).split("T")[0];
    const day = parseInt(dateStr.split("-")[2], 10);
    const key = `${sr.team_id}:${day}`;
    const list = srGrid.get(key) || [];
    list.push(sr);
    srGrid.set(key, list);
  });

  // Calculate team monthly summary metrics
  const teamSummaries = teams.map((team) => {
    const teamAssigns = assignments.filter((a) => a.team_id === team.id);
    const totalVisits = teamAssigns.length;

    let totalMins = 0;
    let totalKm = 0;
    const overloadedDays = new Set<number>();

    const dayWorkloadMap = new Map<number, number>();
    teamAssigns.forEach((a) => {
      const dateStr = a.scheduled_date.split("T")[0];
      const day = parseInt(dateStr.split("-")[2], 10);
      const current = dayWorkloadMap.get(day) || 0;
      const mins = (a.estimated_cleaning_mins || 90) + (a.estimated_travel_mins || 0);
      dayWorkloadMap.set(day, current + mins);
      totalMins += mins;
      totalKm += Number(a.estimated_distance_km || 0);
    });

    dayWorkloadMap.forEach((mins, day) => {
      if (mins > planningCapacityMins) {
        overloadedDays.add(day);
      }
    });

    return {
      team,
      totalVisits,
      totalHours: (totalMins / 60).toFixed(1),
      totalKm: totalKm.toFixed(0),
      overloadedDaysCount: overloadedDays.size,
    };
  });

  // Pre-Drop Validation Helper for Drag & Drop
  function validateDragTarget(targetTeamId: string, targetDateStr: string): { isValid: boolean; reason: string } {
    if (!draggedAssignment) return { isValid: true, reason: "" };
    return validateDragDropCellPlacement(
      draggedAssignment,
      targetTeamId,
      targetDateStr,
      assignments,
      sites,
      rules,
      planningCapacityMins
    );
  }

  // Drag & Drop Handlers
  function handleDragStart(e: React.DragEvent, assign: CleaningPlanAssignment) {
    setDraggedAssignment(assign);
    e.dataTransfer.setData("text/plain", assign.id);
    e.dataTransfer.effectAllowed = "move";
  }

  function handleDragOver(e: React.DragEvent, teamId: string, dateStr: string) {
    e.preventDefault();
    const cellKey = `${teamId}:${dateStr}`;
    if (hoveredCellKey !== cellKey) {
      setHoveredCellKey(cellKey);
    }
  }

  function handleDrop(e: React.DragEvent, targetTeamId: string, targetDateStr: string) {
    e.preventDefault();
    if (!draggedAssignment) return;

    const validation = validateDragTarget(targetTeamId, targetDateStr);
    if (!validation.isValid) {
      toast.error(validation.reason);
      setDraggedAssignment(null);
      setHoveredCellKey(null);
      return;
    }

    // Move this assignment
    onUpdateAssignment(draggedAssignment.id, targetTeamId, targetDateStr);

    // Auto-move other wings in the same location cluster cycle!
    const site = siteMap.get(draggedAssignment.site_id) || draggedAssignment.sites;
    if (site) {
      const clusters = buildGeographicClusters(sites);
      const cluster = clusters.find((c) => c.sites.some((s) => s.id === site.id));
      if (cluster && cluster.sites.length > 1) {
        // Find other wings of this cluster scheduled on the SAME original target/date
        const otherWings = assignments.filter(
          (a) =>
            a.id !== draggedAssignment.id &&
            a.target_date === draggedAssignment.target_date &&
            cluster.sites.some((cs) => cs.id === a.site_id && cs.id !== site.id)
        );
        otherWings.forEach((otherWing) => {
          onUpdateAssignment(otherWing.id, targetTeamId, targetDateStr);
        });
      }
    }

    toast.success(`Rescheduled ${draggedAssignment.sites?.name || "Visit"} to ${targetDateStr}`);
    setDraggedAssignment(null);
    setHoveredCellKey(null);
  }

  function getRequiredTeamsForTarget(siteOrGroupId: string): number {
    if (!siteOrGroupId) return 1;
    if (siteOrGroupId.startsWith("group:")) {
      const locId = siteOrGroupId.slice(6);
      const loc = locations.find((l) => l.id === locId);
      const memberSites: Site[] = loc?.sites || sites.filter((s) => s.cleaning_location_id === locId);
      const maxRuleTeams = memberSites.reduce(
        (max, s) => Math.max(max, Number(ruleMap.get(s.id)?.required_teams || 1)),
        1
      );
      const fromTechs = loc?.required_technicians ? Math.ceil(Number(loc.required_technicians) / 2) : 1;
      return Math.max(1, maxRuleTeams, fromTechs);
    }
    const site = siteMap.get(siteOrGroupId);
    const ruleTeams = Number(ruleMap.get(siteOrGroupId)?.required_teams || 1);
    const loc = site?.cleaning_location_id
      ? locations.find((l) => l.id === site.cleaning_location_id)
      : null;
    const fromTechs = loc?.required_technicians ? Math.ceil(Number(loc.required_technicians) / 2) : 1;
    return Math.max(1, ruleTeams, fromTechs);
  }

  function getSiblingTeamAssignments(assign: CleaningPlanAssignment): CleaningPlanAssignment[] {
    const cleanDate = assign.scheduled_date.split("T")[0];
    const grp = parseGroupInfo(assign.scheduler_rationale);
    return assignments.filter((a) => {
      if (a.scheduled_date.split("T")[0] !== cleanDate) return false;
      if (grp) {
        const aGrp = parseGroupInfo(a.scheduler_rationale);
        return aGrp?.locationId === grp.locationId;
      }
      return a.site_id === assign.site_id;
    });
  }

  function handleOpenEdit(assign: CleaningPlanAssignment) {
    setSelectedAssignment(assign);
    const siblings = getSiblingTeamAssignments(assign);
    const existingTeamIds = Array.from(new Set(siblings.map((s) => s.team_id).filter(Boolean)));
    setTargetTeamIds(existingTeamIds.length > 0 ? existingTeamIds : [assign.team_id]);
    setTargetDateStr(assign.scheduled_date);
    setEditDialogOpen(true);
  }

  function handleSaveEdit() {
    if (!selectedAssignment || targetTeamIds.length === 0 || !targetDateStr) {
      toast.error("Please select at least one team and a scheduled date.");
      return;
    }

    const cleanDate = targetDateStr.split("T")[0];
    const grp = parseGroupInfo(selectedAssignment.scheduler_rationale);
    const targetRef = grp ? `group:${grp.locationId}` : selectedAssignment.site_id;
    const siblings = getSiblingTeamAssignments(selectedAssignment);
    const siblingByTeam = new Map(siblings.map((s) => [s.team_id, s]));

    // Case 1: User replaced 1 team with 1 different team -> update in place
    if (siblings.length === 1 && targetTeamIds.length === 1) {
      onUpdateAssignment(siblings[0].id, targetTeamIds[0], cleanDate);
    } else {
      // Update any retained team assignments (e.g. if date changed)
      for (const s of siblings) {
        if (targetTeamIds.includes(s.team_id)) {
          if (s.scheduled_date.split("T")[0] !== cleanDate) {
            onUpdateAssignment(s.id, s.team_id, cleanDate);
          }
        } else {
          onRemoveAssignment(s.id);
        }
      }
      // Add any newly selected teams on the same site + date
      for (const tId of targetTeamIds) {
        if (!siblingByTeam.has(tId)) {
          onAddManualAssignment(targetRef, tId, cleanDate);
        }
      }
    }

    setEditDialogOpen(false);
    setSelectedAssignment(null);
  }

  function handleOpenManual(teamId?: string, day?: number) {
    setManualSiteId(sites[0]?.id || "");
    const initialTeam = teamId || teams[0]?.id || "";
    setManualTeamIds(initialTeam ? [initialTeam] : []);

    const dayStr = day ? String(day).padStart(2, "0") : "01";
    const mStr = String(month).padStart(2, "0");
    setManualDateStr(`${year}-${mStr}-${dayStr}`);
    setManualDialogOpen(true);
  }

  function handleSaveManual() {
    if (!manualSiteId || manualTeamIds.length === 0 || !manualDateStr) {
      toast.error("Please select a site/group, at least one team, and a date.");
      return;
    }
    for (const tId of manualTeamIds) {
      onAddManualAssignment(manualSiteId, tId, manualDateStr);
    }
    setManualDialogOpen(false);
  }

  return (
    <div className="space-y-6" data-testid="planner-matrix">
      {/* T-24h Pre-Flight Check */}
      <T24hPreFlightCard compact />

      {/* Team Monthly Summary Workload Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {teamSummaries.map(({ team, totalVisits, totalHours, totalKm, overloadedDaysCount }) => (
          <Card key={team.id} className="hover:shadow-sm transition-shadow border">
            <CardContent className="p-4 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <div
                    className="h-3 w-3 rounded-full shrink-0"
                    style={{ backgroundColor: team.color_code || "#3b82f6" }}
                  />
                  <span className="font-bold text-sm text-foreground">{team.name}</span>
                </div>
                {overloadedDaysCount > 0 ? (
                  <Badge variant="warning" className="text-[10px] px-1.5 py-0">
                    {overloadedDaysCount} Overload
                  </Badge>
                ) : (
                  <Badge variant="success" className="text-[10px] px-1.5 py-0">
                    Normal
                  </Badge>
                )}
              </div>

              {getTeamMemberNames(team).length > 0 && (
                <div className="text-[11px] text-muted-foreground leading-snug">
                  {getTeamMemberNames(team).join(", ")}
                </div>
              )}

              <div className="grid grid-cols-3 gap-2 text-xs font-mono border-t pt-2 text-muted-foreground">
                <div>
                  <div className="text-[10px] uppercase font-sans">Visits</div>
                  <div className="font-bold text-foreground">{totalVisits}</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase font-sans">Hours</div>
                  <div className="font-bold text-foreground">{totalHours}h</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase font-sans">Travel</div>
                  <div className="font-bold text-foreground">{totalKm} km</div>
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Main Interactive Matrix Calendar - High End Full-Screen Planning Board */}
      <Card className="border shadow-md overflow-hidden h-[80vh] flex flex-col">
        <CardHeader className="p-4 pb-3 border-b bg-card shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <CardTitle className="text-base font-bold flex items-center gap-2">
                <Calendar className="h-4 w-4 text-primary" />
                {monthName} {year} Master Workforce Planning Board
              </CardTitle>
              <CardDescription className="text-xs mt-0.5">
                Drag and drop cleaning cards between dates & teams to reschedule. Pre-drop safety rules prevent constraint violations.
              </CardDescription>
            </div>
            <Button size="sm" variant="default" className="text-xs h-8 gap-1.5" onClick={() => handleOpenManual()}>
              <Calendar className="h-3.5 w-3.5" />
              <span>+ Add Manual Visit</span>
            </Button>
          </div>
        </CardHeader>

        <CardContent className="p-0 flex-1 overflow-hidden flex flex-col">
          {teams.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center p-12 text-center bg-card/60">
              <div className="h-16 w-16 rounded-2xl bg-primary/10 text-primary flex items-center justify-center mb-4 shadow-sm">
                <UserCheck className="h-8 w-8" />
              </div>
              <h3 className="text-base font-bold text-foreground">No Operational Cleaning Teams</h3>
              <p className="text-xs text-muted-foreground max-w-md mt-1 mb-5">
                To schedule and dispatch monthly cleaning visits across your solar portfolio, active field teams must be configured in Workforce.
              </p>
              <a href="/workforce">
                <Button size="sm" className="gap-2 text-xs h-8">
                  <Wrench className="h-3.5 w-3.5" /> Manage Teams in Workforce
                </Button>
              </a>
            </div>
          ) : (
            <>
              {assignments.length === 0 && (
                <div className="mx-4 mt-3 mb-1 p-3.5 bg-muted/40 border border-dashed rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2.5">
                    <Calendar className="h-4 w-4 text-primary shrink-0" />
                    <div>
                      <span className="font-semibold text-foreground">No cleaning visits scheduled for {monthName} {year} yet.</span>
                      <span className="text-muted-foreground ml-1.5">
                        Configure site cleaning rules above to run automatic planning, or click any day cell below to place manual visits.
                      </span>
                    </div>
                  </div>
                  <Button size="sm" variant="outline" className="text-xs h-7 gap-1" onClick={() => handleOpenManual()}>
                    + Add Manual Visit
                  </Button>
                </div>
              )}

              <div className="w-full flex-1 overflow-auto max-h-full">
                <table className="w-full border-collapse text-xs select-none">
                  <thead className="sticky top-0 z-30 bg-card border-b shadow-[0_2px_5px_rgba(0,0,0,0.05)] text-muted-foreground font-semibold">
                    <tr>
                      <th className="sticky left-0 z-40 bg-card p-4 min-w-[200px] border-r border-b shadow-[2px_0_5px_-2px_rgba(0,0,0,0.1)] text-left uppercase tracking-wider text-[11px]">
                        Team / Date
                      </th>
                      {daysArray.map((day) => {
                        const dateObj = new Date(year, month - 1, day);
                        const dayOfWeek = dateObj.toLocaleString("en-IN", { weekday: "short" });
                        const isWeekend = dateObj.getDay() === 0 || dateObj.getDay() === 6;

                        return (
                          <th
                            key={day}
                            className={`py-2.5 px-3 min-w-[170px] text-center border-r border-b ${
                              isWeekend ? "bg-muted/70 text-muted-foreground font-normal" : "bg-card"
                            }`}
                          >
                            <div className="text-[11px] uppercase tracking-wider font-semibold text-muted-foreground">{dayOfWeek}</div>
                            <div className="font-bold text-base text-foreground mt-0.5">{day}</div>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                {teams.map((team) => (
                  <tr key={team.id} className="hover:bg-muted/10 transition-colors">
                    {/* Sticky Team Header Column */}
                    <td className="sticky left-0 z-20 bg-card py-3 px-4 font-semibold border-r border-b space-y-1 shadow-[2px_0_5px_-2px_rgba(0,0,0,0.1)]">
                      <div className="flex items-center gap-2">
                        <div
                          className="h-3 w-3 rounded-full shrink-0"
                          style={{ backgroundColor: team.color_code || "#3b82f6" }}
                        />
                        <span className="text-foreground font-bold text-sm break-words leading-tight">{team.name}</span>
                      </div>
                      {getTeamMemberNames(team).length > 0 && (
                        <div className="pl-5 text-[11px] font-normal text-muted-foreground leading-snug">
                          {getTeamMemberNames(team).join(", ")}
                        </div>
                      )}
                    </td>

                    {/* Generous Width Day Cells */}
                    {daysArray.map((day) => {
                      const dateStr = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
                      const cellKey = `${team.id}:${dateStr}`;
                      const cellAssigns = assignmentGrid.get(cellKey) || [];
                      const cellSr = srGrid.get(`${team.id}:${day}`) || [];

                      let totalDayMins = 0;
                      cellAssigns.forEach(
                        (a) => (totalDayMins += (a.estimated_cleaning_mins || 90) + (a.estimated_travel_mins || 0))
                      );

                      const isOverloaded = totalDayMins > planningCapacityMins;
                      const hasBlocking = cellAssigns.some((a) => a.constraint_state === "blocking");

                      // Drag over validation state
                      const isHovered = hoveredCellKey === cellKey;
                      const validation = draggedAssignment ? validateDragTarget(team.id, dateStr) : { isValid: true, reason: "" };
                      const isValidTarget = draggedAssignment && validation.isValid;
                      const isBlockedTarget = draggedAssignment && !validation.isValid;

                      return (
                        <td
                          key={day}
                          title={isBlockedTarget ? validation.reason : undefined}
                          onDragOver={(e) => handleDragOver(e, team.id, dateStr)}
                          onDrop={(e) => handleDrop(e, team.id, dateStr)}
                          onClick={() => {
                            handleOpenManual(team.id, day);
                          }}
                          className={`relative p-2 border-r border-b text-center align-top cursor-pointer transition-all min-w-[200px] ${
                            isHovered && isValidTarget
                              ? "bg-emerald-500/20 border-emerald-500 ring-2 ring-emerald-500/50"
                              : isHovered && isBlockedTarget
                              ? "bg-red-500/15 border-red-500/50 ring-2 ring-red-500/50"
                              : draggedAssignment && isValidTarget
                              ? "bg-emerald-500/5 border-dashed border-emerald-500/40"
                              : draggedAssignment && isBlockedTarget
                              ? "bg-red-500/10 text-red-600 cursor-not-allowed"
                              : isOverloaded
                              ? "bg-amber-500/10"
                              : "hover:bg-muted/20"
                          }`}
                        >
                          {/* Visual X Background for Blocked Drops */}
                          {draggedAssignment && isBlockedTarget && (
                            <div className="absolute inset-0 flex items-center justify-center opacity-10 pointer-events-none overflow-hidden">
                              <span className="text-8xl font-black text-red-600 select-none">X</span>
                            </div>
                          )}
                          <div className="min-h-[120px] h-full flex flex-col items-center justify-start gap-2 relative z-10">
                            {/* Drag status indicator */}
                            {isHovered && isBlockedTarget && (
                              <div className="w-full p-1 bg-red-600 text-white font-semibold text-[10px] rounded flex items-center justify-center gap-1 shadow-sm">
                                <Ban className="h-3 w-3 shrink-0" />
                                <span className="break-words leading-tight">{validation.reason}</span>
                              </div>
                            )}

                            {cellAssigns.length > 0 &&
                              cellAssigns.map((assign) => {
                                const groupInfo = parseGroupInfo(assign.scheduler_rationale);
                                const cardTitle = groupInfo ? groupInfo.locationName : (assign.sites?.name || "Solar Site");
                                return (
                                <div
                                  key={assign.id}
                                  draggable={true}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleOpenEdit(assign);
                                  }}
                                  onDragStart={(e) => handleDragStart(e, assign)}
                                  className={`w-full p-2.5 rounded-lg text-xs text-left shadow-sm border transition-all transform hover:-translate-y-0.5 cursor-grab active:cursor-grabbing ${
                                    hasBlocking
                                      ? "bg-destructive/10 border-destructive/30 text-destructive-foreground"
                                      : isOverloaded
                                      ? "bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-300"
                                      : "bg-card border-emerald-500/30 text-foreground hover:border-emerald-500"
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="font-bold text-sm text-foreground break-words leading-tight flex items-center gap-1" title={cardTitle}>
                                      {groupInfo && <Building2 className="h-3.5 w-3.5 text-primary shrink-0" />}
                                      <span>{cardTitle}</span>
                                    </span>
                                    <GripVertical className="h-3.5 w-3.5 text-muted-foreground/60 shrink-0" />
                                  </div>
                                  {groupInfo && (
                                    <div className="mt-1">
                                      <span className="inline-block px-1.5 py-0.5 rounded text-[9px] font-semibold bg-primary/10 text-primary border border-primary/20">
                                        Location Group · {groupInfo.count} sites
                                      </span>
                                    </div>
                                  )}
                                  <div className="flex items-center justify-between text-[11px] mt-1 text-muted-foreground font-mono">
                                    <span>
                                      {(assign.estimated_cleaning_mins || 90) >= 480
                                        ? `${Math.round(((assign.estimated_cleaning_mins || 480) / 480) * 10) / 10}d cleaning`
                                        : `${assign.estimated_cleaning_mins || 90}m cleaning`}
                                    </span>
                                    <span>{assign.estimated_distance_km || 0} km</span>
                                  </div>
                                  {assign.scheduler_rationale?.includes("Multi-team") && (
                                    <div className="mt-1 flex items-center">
                                      <span className="inline-block px-1.5 py-0.5 rounded text-[9px] font-semibold bg-primary/10 text-primary border border-primary/20">
                                        Multi-Team Crew
                                      </span>
                                    </div>
                                  )}
                                </div>
                              );
                              })}

                            {cellSr.length > 0 &&
                              cellSr.map((sr, idx) => (
                                <div
                                  key={idx}
                                  className="w-full p-2 rounded-lg text-xs text-left shadow-sm border bg-purple-500/10 border-purple-500/30 text-purple-900 dark:text-purple-300"
                                >
                                  <div className="font-bold text-xs break-words leading-tight" title={sr.sites?.name}>
                                    {sr.sites?.name}
                                  </div>
                                  <div className="text-[10px] mt-0.5 font-medium opacity-80">Service Request</div>
                                </div>
                              ))}

                            {cellAssigns.length === 0 && cellSr.length === 0 ? (
                              <span className="text-xs text-muted-foreground/30 hover:text-muted-foreground py-6 font-mono">
                                + Add
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleOpenManual(team.id, day);
                                }}
                                className="w-full py-1 px-2 mt-auto rounded-md border border-dashed border-border/70 text-[11px] font-mono text-muted-foreground hover:text-primary hover:border-primary/50 hover:bg-primary/5 transition-colors"
                              >
                                + Add another
                              </button>
                            )}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </CardContent>
      </Card>

      {/* Edit / Reassign Assignment Dialog */}
      <Dialog open={editDialogOpen} onOpenChange={setEditDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Modify Visit Assignment</DialogTitle>
          </DialogHeader>
          {selectedAssignment && (
            <div className="space-y-4 text-xs">
              <div className="p-3 bg-muted/40 rounded-lg border space-y-1">
                <div className="font-bold text-sm text-foreground">
                  {parseGroupInfo(selectedAssignment.scheduler_rationale)?.locationName || selectedAssignment.sites?.name || "Site Visit"}
                </div>
                {parseGroupInfo(selectedAssignment.scheduler_rationale) && (
                  <div className="text-[11px] text-primary font-medium">
                    Coordinated Location Group ({parseGroupInfo(selectedAssignment.scheduler_rationale)!.count} sites)
                  </div>
                )}
                <div className="text-muted-foreground">
                  Ideal Target Date: <strong className="font-mono text-foreground">{selectedAssignment.target_date}</strong>
                </div>
              </div>

              {selectedAssignment.scheduler_rationale && (
                <div className="p-3 bg-primary/5 border border-primary/20 rounded-lg text-xs space-y-1">
                  <div className="font-semibold text-primary flex items-center gap-1.5">
                    <Info className="h-3.5 w-3.5" /> Placement Rationale
                  </div>
                  <p className="text-muted-foreground leading-relaxed">
                    {parseGroupInfo(selectedAssignment.scheduler_rationale)?.cleanText || selectedAssignment.scheduler_rationale}
                  </p>
                </div>
              )}

              {selectedAssignment.constraint_notes && (
                <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-lg text-xs space-y-1 text-amber-700 dark:text-amber-300">
                  <div className="font-semibold flex items-center gap-1.5">
                    <ShieldAlert className="h-3.5 w-3.5 text-amber-500" /> Constraint Warning
                  </div>
                  <p className="leading-relaxed">{selectedAssignment.constraint_notes}</p>
                </div>
              )}

              {(() => {
                const grp = parseGroupInfo(selectedAssignment.scheduler_rationale);
                const reqTeams = getRequiredTeamsForTarget(
                  grp ? `group:${grp.locationId}` : selectedAssignment.site_id
                );
                return (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <Label>Assigned Team{reqTeams > 1 ? "s" : ""}</Label>
                      <span
                        className={`text-[11px] font-mono px-2 py-0.5 rounded-full border ${
                          targetTeamIds.length >= reqTeams
                            ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                            : "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30"
                        }`}
                      >
                        {targetTeamIds.length} / {reqTeams} {reqTeams === 1 ? "team" : "teams"} selected
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      {teams.map((t) => {
                        const checked = targetTeamIds.includes(t.id);
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => {
                              setTargetTeamIds((prev) =>
                                prev.includes(t.id)
                                  ? prev.filter((id) => id !== t.id)
                                  : [...prev, t.id]
                              );
                            }}
                            className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs font-medium transition-colors text-left ${
                              checked
                                ? "bg-primary/10 border-primary text-foreground ring-1 ring-primary/30"
                                : "bg-background border-border text-muted-foreground hover:bg-muted/40"
                            }`}
                          >
                            <span
                              className="h-2.5 w-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: t.color_code || "#10b981" }}
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate">{t.name}</span>
                              {getTeamMemberNames(t).length > 0 && (
                                <span className="block truncate text-[10px] font-normal text-muted-foreground">
                                  {getTeamMemberNames(t).join(", ")}
                                </span>
                              )}
                            </span>
                            {checked && <CheckCircle2 className="h-3.5 w-3.5 text-primary shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                    {reqTeams > 1 && targetTeamIds.length < reqTeams && (
                      <p className="text-[11px] text-amber-700 dark:text-amber-300">
                        This site is configured to require {reqTeams} teams. Select {reqTeams - targetTeamIds.length} more team{reqTeams - targetTeamIds.length === 1 ? "" : "s"}.
                      </p>
                    )}
                  </div>
                );
              })()}

              <div className="space-y-2">
                <Label>Scheduled Date</Label>
                <Input
                  type="date"
                  value={targetDateStr.split("T")[0]}
                  onChange={(e) => setTargetDateStr(e.target.value)}
                  className="text-xs h-9 font-mono"
                />
              </div>

              <DialogFooter className="flex justify-between items-center gap-2 pt-2 border-t">
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => {
                    if (selectedAssignment) {
                      onRemoveAssignment(selectedAssignment.id);
                      setEditDialogOpen(false);
                      setSelectedAssignment(null);
                    }
                  }}
                  className="text-xs h-8"
                >
                  <Trash2 className="h-3.5 w-3.5 mr-1" /> Clear Visit
                </Button>

                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => setEditDialogOpen(false)} className="text-xs h-8">
                    Cancel
                  </Button>
                  <Button size="sm" onClick={handleSaveEdit} className="text-xs h-8">
                    Save Changes
                  </Button>
                </div>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Manual Visit Addition Dialog */}
      <Dialog open={manualDialogOpen} onOpenChange={setManualDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add Manual Cleaning Visit</DialogTitle>
          </DialogHeader>

          <div className="space-y-4 text-xs">
            <div className="space-y-2">
              <Label>Select Location Group or Solar Site</Label>
              <Select value={manualSiteId} onValueChange={setManualSiteId}>
                <SelectTrigger className="text-xs h-9">
                  <SelectValue placeholder="Select Location Group or Site" />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  {locations.filter((l) => (l.sites?.length || 0) > 0).length > 0 && (
                    <SelectGroup>
                      <SelectLabel>Location Groups (Coordinated)</SelectLabel>
                      {locations
                        .filter((l) => (l.sites?.length || 0) > 0)
                        .map((l) => (
                          <SelectItem key={`group:${l.id}`} value={`group:${l.id}`} className="text-xs font-medium">
                            {l.name} ({l.sites.length} sites)
                          </SelectItem>
                        ))}
                    </SelectGroup>
                  )}
                  <SelectGroup>
                    <SelectLabel>Individual Solar Sites</SelectLabel>
                    {sites.map((s) => (
                      <SelectItem key={s.id} value={s.id} className="text-xs">
                        {s.name} ({s.location})
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>

            {(() => {
              const reqTeams = getRequiredTeamsForTarget(manualSiteId);
              return (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <Label>Assigned Team{reqTeams > 1 ? "s" : ""}</Label>
                    <span
                      className={`text-[11px] font-mono px-2 py-0.5 rounded-full border ${
                        manualTeamIds.length >= reqTeams
                          ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                          : "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30"
                      }`}
                    >
                      {manualTeamIds.length} / {reqTeams} {reqTeams === 1 ? "team" : "teams"} selected
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {teams.map((t) => {
                      const checked = manualTeamIds.includes(t.id);
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => {
                            setManualTeamIds((prev) =>
                              prev.includes(t.id)
                                ? prev.filter((id) => id !== t.id)
                                : [...prev, t.id]
                            );
                          }}
                          className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs font-medium transition-colors text-left ${
                            checked
                              ? "bg-primary/10 border-primary text-foreground ring-1 ring-primary/30"
                              : "bg-background border-border text-muted-foreground hover:bg-muted/40"
                          }`}
                        >
                          <span
                            className="h-2.5 w-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: t.color_code || "#10b981" }}
                          />
                          <span className="truncate flex-1">{t.name}</span>
                          {checked && <CheckCircle2 className="h-3.5 w-3.5 text-primary shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                  {reqTeams > 1 && manualTeamIds.length < reqTeams && (
                    <p className="text-[11px] text-amber-700 dark:text-amber-300">
                      This site requires {reqTeams} teams. Select {reqTeams - manualTeamIds.length} more team{reqTeams - manualTeamIds.length === 1 ? "" : "s"}.
                    </p>
                  )}
                </div>
              );
            })()}

            <div className="space-y-2">
              <Label>Scheduled Date</Label>
              <Input
                type="date"
                value={manualDateStr}
                onChange={(e) => setManualDateStr(e.target.value)}
                className="text-xs h-9 font-mono"
              />
            </div>

            <DialogFooter className="pt-2">
              <Button variant="outline" size="sm" onClick={() => setManualDialogOpen(false)} className="text-xs h-8">
                Cancel
              </Button>
              <Button size="sm" onClick={handleSaveManual} className="text-xs h-8">
                Add Visit
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
