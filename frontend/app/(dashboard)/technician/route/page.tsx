"use client";

import { useEffect, useState, Suspense } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  Navigation,
  Calendar,
  Clock,
  MapPin,
  CheckCircle2,
  AlertCircle,
  ChevronRight,
  SprayCan,
  Wrench,
  FileText,
  Wifi,
  WifiOff,
  RefreshCw,
  Play,
  UserCheck,
  Users,
  Building2,
} from "lucide-react";
import { formatDate, formatDateTime } from "@/lib/utils";
import { getTodayIST, diffCalendarDays, toDateIST } from "@/lib/cleaning-schedule-sync";
import type {
  DailyRoute,
  RouteStop,
  WorkOrder,
  WorkOrderType,
  WorkOrderStatus,
  Profile,
} from "@/lib/types";
import { haversineDistanceKm } from "@/lib/cleaning-scheduler";
import {
  getOfflineQueue,
  enqueueOfflineAction,
  processOfflineQueue,
  cacheTodayRoute,
  getCachedTodayRoute,
  QueuedOfflineAction,
} from "@/lib/offline-sync";

const typeLabels: Record<WorkOrderType, string> = {
  cleaning: "Cleaning",
  maintenance: "Maintenance",
  inspection: "Inspection",
  alarm_investigation: "Alarm Investigation",
};

const typeBadges: Record<WorkOrderType, string> = {
  cleaning: "bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950 dark:text-emerald-300",
  maintenance: "bg-blue-100 text-blue-800 border-blue-300 dark:bg-blue-950 dark:text-blue-300",
  inspection: "bg-purple-100 text-purple-800 border-purple-300 dark:bg-purple-950 dark:text-purple-300",
  alarm_investigation: "bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950 dark:text-amber-300",
};

const statusBadges: Record<WorkOrderStatus, string> = {
  draft: "bg-slate-100 text-slate-700 border-slate-300",
  scheduled: "bg-blue-100 text-blue-700 border-blue-300",
  en_route: "bg-indigo-100 text-indigo-700 border-indigo-300 animate-pulse",
  in_progress: "bg-amber-100 text-amber-800 border-amber-300 font-bold",
  completed: "bg-green-100 text-green-800 border-green-300",
  cancelled: "bg-red-100 text-red-700 border-red-300",
};

function TechnicianRouteContent() {
  const sb = createClient();
  const todayStr = getTodayIST();

  const [profile, setProfile] = useState<Profile | null>(null);
  const [dailyRoute, setDailyRoute] = useState<DailyRoute | null>(null);
  const [stops, setStops] = useState<any[]>([]);
  const [upcomingStops, setUpcomingStops] = useState<any[]>([]);
  const [lastLogBySite, setLastLogBySite] = useState<
    Map<string, { performed_at: string; remarks: string | null; attempt_status?: string | null; not_done_reason?: string | null }>
  >(new Map());
  const [teamsMap, setTeamsMap] = useState<Map<string, { id: string; name: string; color: string; members: Array<{ id: string; name: string }> }>>(new Map());
  const [loading, setLoading] = useState(true);

  // Offline PWA State
  const [isOnline, setIsOnline] = useState<boolean>(true);
  const [offlineQueue, setOfflineQueue] = useState<QueuedOfflineAction[]>([]);
  const [syncing, setSyncing] = useState<boolean>(false);

  // GPS Check-in State
  const [activeCheckInStop, setActiveCheckInStop] = useState<any | null>(null);
  const [gpsLoading, setGpsLoading] = useState<boolean>(false);
  const [gpsWarningModal, setGpsWarningModal] = useState<boolean>(false);
  const [gpsDistanceKm, setGpsDistanceKm] = useState<number | null>(null);
  const [userLocation, setUserLocation] = useState<{ lat: number; lng: number } | null>(null);
  const [overrideNotes, setOverrideNotes] = useState<string>("");

  useEffect(() => {
    // Sync online status
    if (typeof window !== "undefined") {
      setIsOnline(navigator.onLine);
      setOfflineQueue(getOfflineQueue());

      const handleOnline = () => {
        setIsOnline(true);
        toast.success("Online mode restored!");
        triggerSync();
      };
      const handleOffline = () => {
        setIsOnline(false);
        toast.warning("Working in Offline Mode. Actions will be saved locally.");
      };

      window.addEventListener("online", handleOnline);
      window.addEventListener("offline", handleOffline);

      return () => {
        window.removeEventListener("online", handleOnline);
        window.removeEventListener("offline", handleOffline);
      };
    }
  }, []);

  useEffect(() => {
    fetchMyRoute();
  }, []);

  async function triggerSync() {
    setSyncing(true);
    try {
      const res = await processOfflineQueue(sb);
      if (res.successCount > 0) {
        toast.success(`Synced ${res.successCount} queued task updates to server!`);
        fetchMyRoute();
      }
      setOfflineQueue(getOfflineQueue());
    } catch (err: any) {
      toast.error(err?.message || "Error processing offline sync queue");
    }
    setSyncing(false);
  }

  async function fetchMyRoute() {
    setLoading(true);
    try {
      const {
        data: { user },
      } = await sb.auth.getUser();

      if (!user) {
        setLoading(false);
        return;
      }

      const { data: prof } = await sb.from("profiles").select("*").eq("id", user.id).single();
      setProfile(prof as Profile);

      // Fetch teams and team members to know partner technicians
      const [teamsRes, membersRes] = await Promise.all([
        sb.from("technician_teams").select("id, name, color_code"),
        sb.from("technician_team_members").select("team_id, technician_id, profiles(id, full_name, username)"),
      ]);

      const tMap = new Map<string, { id: string; name: string; color: string; members: Array<{ id: string; name: string }> }>();
      (teamsRes.data || []).forEach((t: any) => {
        tMap.set(t.id, { id: t.id, name: t.name, color: t.color_code || "#10b981", members: [] });
      });
      (membersRes.data || []).forEach((m: any) => {
        const team = tMap.get(m.team_id);
        if (team && m.profiles) {
          team.members.push({
            id: m.technician_id,
            name: m.profiles.full_name || m.profiles.username || "Technician",
          });
        }
      });
      setTeamsMap(tMap);

      // Fetch published route for today AND technician's teams in parallel
      const [{ data: routeData }, { data: techTeams }] = await Promise.all([
        sb
          .from("daily_routes")
          .select("*")
          .eq("technician_id", user.id)
          .eq("date", todayStr)
          .eq("status", "published")
          .maybeSingle(),
        sb
          .from("technician_team_members")
          .select("team_id")
          .eq("technician_id", user.id),
      ]);

      setDailyRoute(routeData as DailyRoute | null);

      const teamIds = (techTeams || []).map((t: any) => t.team_id).filter(Boolean);
      const woOrFilter =
        teamIds.length > 0
          ? `technician_id.eq.${user.id},team_id.in.(${teamIds.join(",")})`
          : `technician_id.eq.${user.id}`;
      const visitOrFilter =
        teamIds.length > 0
          ? `assigned_technician_id.eq.${user.id},assigned_team_id.in.(${teamIds.join(",")})`
          : `assigned_technician_id.eq.${user.id}`;

      const [stopRes, assignedWoRes, assignedVisitsRes] = await Promise.all([
        routeData
          ? sb
              .from("route_stops")
              .select(`*, work_orders(*, sites(*))`)
              .eq("route_id", routeData.id)
              .order("sequence_order", { ascending: true })
          : Promise.resolve({ data: [] }),
        sb
          .from("work_orders")
          .select(`*, sites(*)`)
          .or(woOrFilter)
          .in("status", ["scheduled", "en_route", "in_progress", "completed"])
          .order("scheduled_date", { ascending: true }),
        sb
          .from("cleaning_visits")
          .select(`*, sites(*), cleaning_locations(id, name, address, required_technicians, estimated_duration_days), cleaning_visit_items(site_id, sites(*))`)
          .or(visitOrFilter)
          .gte("scheduled_date", todayStr)
          .in("status", ["published", "scheduled", "planned", "approved", "en_route", "in_progress", "completed"])
          .order("scheduled_date", { ascending: true }),
      ]);

      // Helper: if a cleaning stop's site was already cleaned & logged on or after its scheduled date
      // (by any team member, senior tech, or admin), treat it as completed even if En Route was skipped.
      const isCleaningAlreadyLogged = (wo: any): boolean => {
        if (!wo || wo.type !== "cleaning") return false;
        const lastCleaned = wo.sites?.last_cleaned_on ? toDateIST(wo.sites.last_cleaned_on) : null;
        if (!lastCleaned) return false;
        const schDate = (wo.scheduled_date || todayStr).slice(0, 10);
        return lastCleaned >= schDate;
      };

      const normalizeWo = (wo: any) => {
        if (wo.status !== "completed" && isCleaningAlreadyLogged(wo)) {
          return {
            ...wo,
            status: "completed" as WorkOrderStatus,
            completed_at: wo.completed_at || `${toDateIST(wo.sites.last_cleaned_on)}T12:00:00+05:30`,
          };
        }
        return wo;
      };

      // Merge today's published route stops + any manually scheduled work_orders/visits for today (deduplicated)
      const todayList: any[] = [];
      const upcomingList: any[] = [];
      const seenWoIds = new Set<string>();
      const seenSiteDateKeys = new Set<string>();

      for (const stop of stopRes.data || []) {
        const rawWo = stop.work_orders;
        if (!rawWo) continue;
        const wo = normalizeWo(rawWo);
        seenWoIds.add(wo.id);
        if (wo.site_id && wo.scheduled_date) {
          seenSiteDateKeys.add(`${wo.site_id}:${wo.scheduled_date.slice(0, 10)}`);
        }
        todayList.push({ ...stop, work_orders: wo });
      }

      const statusWeight: Record<string, number> = {
        in_progress: 1,
        en_route: 2,
        scheduled: 3,
        completed: 4,
        draft: 5,
        cancelled: 6,
      };

      for (const rawWo of assignedWoRes.data || []) {
        if (seenWoIds.has(rawWo.id)) continue;
        const wo = normalizeWo(rawWo);
        const schDate = (wo.scheduled_date || "").slice(0, 10);
        const diff = schDate ? diffCalendarDays(schDate, todayStr) : 0;

        // Today's Tasks: scheduled today (diff === 0), OR actively in_progress / en_route, OR uncompleted past-due
        const isTodayOrActive =
          diff === 0 ||
          wo.status === "in_progress" ||
          wo.status === "en_route" ||
          (diff < 0 && wo.status !== "completed" && diff >= -7);

        // Upcoming window: strictly 1..2 days in advance (never cluttering with 7+ days out)
        const isUpcoming2Days = diff >= 1 && diff <= 2 && wo.status !== "completed";

        if (isTodayOrActive) {
          seenWoIds.add(wo.id);
          if (wo.site_id && schDate) seenSiteDateKeys.add(`${wo.site_id}:${schDate}`);
          todayList.push({
            id: `dynamic-${wo.id}`,
            sequence_order: todayList.length + 1,
            estimated_arrival: null,
            work_orders: wo,
          });
        } else if (isUpcoming2Days) {
          seenWoIds.add(wo.id);
          if (wo.site_id && schDate) seenSiteDateKeys.add(`${wo.site_id}:${schDate}`);
          upcomingList.push({
            id: `upcoming-${wo.id}`,
            daysUntil: diff,
            scheduled_date: schDate,
            work_orders: wo,
          });
        }
      }

      // Fallback merge for any canonical cleaning_visits that don't yet have a work_order (e.g. legacy coordinated visits)
      for (const v of assignedVisitsRes.data || []) {
        const schDate = (v.scheduled_date || "").slice(0, 10);
        if (!schDate) continue;
        const diff = diffCalendarDays(schDate, todayStr);
        if (diff < 0 || diff > 2) continue;

        const firstItemSite = v.cleaning_visit_items?.[0]?.sites || null;
        const refSite = v.sites || firstItemSite;
        const refSiteId = v.site_id || firstItemSite?.id || null;
        const siteKey = refSiteId ? `${refSiteId}:${schDate}` : `visit:${v.id}`;
        if (seenSiteDateKeys.has(siteKey)) continue;
        seenSiteDateKeys.add(siteKey);

        // Check if group or single site is already cleaned on or after schDate
        const itemSites = (v.cleaning_visit_items || []).map((i: any) => i.sites).filter(Boolean);
        const alreadyCleaned =
          v.status === "completed" ||
          (itemSites.length > 0
            ? itemSites.every((s: any) => s.last_cleaned_on && toDateIST(s.last_cleaned_on) >= schDate)
            : Boolean(refSite?.last_cleaned_on && toDateIST(refSite.last_cleaned_on) >= schDate));

        const syntheticWo = {
          id: v.id,
          isSyntheticVisit: true,
          site_id: refSiteId,
          cleaning_location_id: v.cleaning_location_id || null,
          team_id: v.assigned_team_id,
          type: "cleaning" as WorkOrderType,
          status: alreadyCleaned
            ? ("completed" as WorkOrderStatus)
            : v.status === "in_progress"
            ? ("in_progress" as WorkOrderStatus)
            : v.status === "en_route"
            ? ("en_route" as WorkOrderStatus)
            : ("scheduled" as WorkOrderStatus),
          scheduled_date: schDate,
          completed_at: alreadyCleaned ? v.completed_at || `${schDate}T12:00:00+05:30` : null,
          title: v.cleaning_locations
            ? `Coordinated Cleaning: ${v.cleaning_locations.name} (${v.cleaning_visit_items?.length || 0} sites)`
            : `Module Cleaning: ${refSite?.name || "Solar Site"}`,
          estimated_duration_mins: v.estimated_cleaning_mins || 90,
          sites: refSite || { name: v.cleaning_locations?.name || "Location Group", location: v.cleaning_locations?.address || "Site" },
        };

        if (diff === 0) {
          todayList.push({
            id: `visit-${v.id}`,
            sequence_order: todayList.length + 1,
            estimated_arrival: null,
            work_orders: syntheticWo,
          });
        } else if (!alreadyCleaned) {
          upcomingList.push({
            id: `upcoming-visit-${v.id}`,
            daysUntil: diff,
            scheduled_date: schDate,
            work_orders: syntheticWo,
          });
        }
      }

      // Sort today's list keeping active work first, then published sequence
      todayList.sort((a, b) => {
        const wA = statusWeight[a.work_orders?.status] || 99;
        const wB = statusWeight[b.work_orders?.status] || 99;
        if (wA !== wB) return wA - wB;
        return (a.sequence_order || 99) - (b.sequence_order || 99);
      });

      upcomingList.sort((a, b) => a.daysUntil - b.daysUntil);

      // Fetch latest cleaning log (date + previous remark) for every cleaning site on route
      const cleaningSiteIds = Array.from(
        new Set(
          [...todayList, ...upcomingList]
            .map((item) => item.work_orders?.site_id)
            .filter(Boolean)
        )
      );
      if (cleaningSiteIds.length > 0) {
        const { data: recentLogs } = await sb
          .from("cleaning_logs")
          .select("site_id, performed_at, remarks, attempt_status, not_done_reason")
          .in("site_id", cleaningSiteIds)
          .order("performed_at", { ascending: false })
          .limit(100);
        const logMap = new Map<
          string,
          { performed_at: string; remarks: string | null; attempt_status?: string | null; not_done_reason?: string | null }
        >();
        for (const l of recentLogs || []) {
          if (l.site_id && !logMap.has(l.site_id)) {
            logMap.set(l.site_id, {
              performed_at: l.performed_at,
              remarks: l.remarks || null,
              attempt_status: l.attempt_status || null,
              not_done_reason: l.not_done_reason || null,
            });
          }
        }
        setLastLogBySite(logMap);
      }

      setStops(todayList);
      setUpcomingStops(upcomingList);
      cacheTodayRoute(todayList);
    } catch (err) {
      console.error("Fetch route error, falling back to local cache:", err);
      const cached = getCachedTodayRoute();
      if (cached) {
        setStops(cached);
        toast.info("Displaying cached route data from offline storage.");
      }
    }
    setLoading(false);
  }

  // Action 1: Start Travel (Status: Scheduled -> En Route)
  async function handleStartTravel(stop: any) {
    const wo = stop.work_orders;
    if (!wo) return;

    const newStatus: WorkOrderStatus = "en_route";

    // Update local state immediately for instant feedback
    setStops((prevStops) =>
      prevStops.map((s) =>
        s.id === stop.id ? { ...s, work_orders: { ...s.work_orders, status: newStatus } } : s
      )
    );

    if (!isOnline) {
      enqueueOfflineAction("status_change", { work_order_id: wo.id, site_id: wo.site_id, status: newStatus });
      setOfflineQueue(getOfflineQueue());
      toast.warning("Saved 'Start Travel' offline. Will sync when reconnected.");
      return;
    }

    try {
      if (!wo.isSyntheticVisit) {
        await sb.from("work_orders").update({ status: newStatus, updated_at: new Date().toISOString() }).eq("id", wo.id);
      }
      if (wo.site_id) {
        await sb.from("cleaning_visits").update({ status: "en_route", updated_at: new Date().toISOString() }).eq("site_id", wo.site_id).in("status", ["published", "planned", "approved"]);
      }
      const locId = wo.cleaning_location_id || wo.sites?.cleaning_location_id;
      if (locId) {
        await sb.from("cleaning_visits").update({ status: "en_route", updated_at: new Date().toISOString() }).eq("cleaning_location_id", locId).in("status", ["published", "planned", "approved"]);
      }
      toast.success(`En Route to ${wo.sites?.name || "site"}! Travel started.`);
    } catch (err: any) {
      enqueueOfflineAction("status_change", { work_order_id: wo.id, site_id: wo.site_id, status: newStatus });
      setOfflineQueue(getOfflineQueue());
      toast.info("Network request delayed; queued status update offline.");
    }
  }

  // Action 2: Check-In / Start Work
  async function handleCheckIn(stop: any) {
    const wo = stop.work_orders;
    if (!wo) return;

    const checkInIso = new Date().toISOString();

    setStops((prevStops) =>
      prevStops.map((s) =>
        s.id === stop.id
          ? {
              ...s,
              work_orders: {
                ...s.work_orders,
                status: "in_progress",
                check_in_at: checkInIso,
              },
            }
          : s
      )
    );

    if (!isOnline) {
      enqueueOfflineAction("status_change", {
        work_order_id: wo.id,
        site_id: wo.site_id,
        status: "in_progress",
        timestamp: checkInIso,
      });
      setOfflineQueue(getOfflineQueue());
      toast.warning("Checked in offline. Status update queued for sync!");
      return;
    }

    try {
      if (!wo.isSyntheticVisit) {
        await sb
          .from("work_orders")
          .update({
            status: "in_progress",
            check_in_at: checkInIso,
            updated_at: checkInIso,
          })
          .eq("id", wo.id);
      }

      if (wo.site_id) {
        await sb
          .from("cleaning_visits")
          .update({
            status: "in_progress",
            started_at: checkInIso,
            updated_at: checkInIso,
          })
          .eq("site_id", wo.site_id)
          .in("status", ["published", "en_route", "planned", "approved"]);
      }
      const locId = wo.cleaning_location_id || wo.sites?.cleaning_location_id;
      if (locId) {
        await sb
          .from("cleaning_visits")
          .update({
            status: "in_progress",
            started_at: checkInIso,
            updated_at: checkInIso,
          })
          .eq("cleaning_location_id", locId)
          .in("status", ["published", "en_route", "planned", "approved"]);
      }

      toast.success(`Checked in at ${wo.sites?.name || "site"}! Work in progress.`);
    } catch (err: any) {
      enqueueOfflineAction("status_change", {
        work_order_id: wo.id,
        site_id: wo.site_id,
        status: "in_progress",
        timestamp: checkInIso,
      });
      setOfflineQueue(getOfflineQueue());
      toast.info("Check-in saved to offline queue.");
    }
  }

  if (loading) {
    return (
      <div className="p-8 text-center space-y-2">
        <p className="text-muted-foreground animate-pulse font-medium">
          Loading Today's Work & Route...
        </p>
      </div>
    );
  }

  const completedCount = stops.filter((s) => s.work_orders?.status === "completed").length;

  return (
    <div className="space-y-6 max-w-xl mx-auto pb-16" data-testid="technician-my-route">
      {/* Header & Connectivity Status Bar */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-display font-bold tracking-tight">Today's Work</h1>
            <p className="text-xs text-muted-foreground">
              Sequential route & execution workspace
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Badge
              variant="outline"
              className={`text-xs px-2.5 py-1 flex items-center gap-1.5 ${isOnline
                  ? "bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950 dark:text-emerald-300"
                  : "bg-amber-100 text-amber-800 border-amber-400 font-bold dark:bg-amber-950 dark:text-amber-300"
                }`}
            >
              {isOnline ? (
                <>
                  <Wifi className="h-3.5 w-3.5 text-emerald-600" /> Online
                </>
              ) : (
                <>
                  <WifiOff className="h-3.5 w-3.5 text-amber-600" /> Offline Mode
                </>
              )}
            </Badge>
            <Badge variant="outline" className="font-mono text-xs px-2.5 py-1 bg-primary/5">
              {todayStr}
            </Badge>
          </div>
        </div>

        {/* Offline Queued Items Banner */}
        {offlineQueue.length > 0 && (
          <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-xl flex items-center justify-between text-xs text-amber-800 dark:text-amber-300">
            <div className="flex items-center gap-2">
              <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin text-amber-600" : "text-amber-600"}`} />
              <span>
                <strong>{offlineQueue.length} offline action(s)</strong> waiting to sync.
              </span>
            </div>
            <Button
              onClick={triggerSync}
              disabled={syncing || !isOnline}
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-[11px] font-semibold border-amber-400 hover:bg-amber-100"
            >
              {syncing ? "Syncing..." : "Sync Now"}
            </Button>
          </div>
        )}
      </div>

      {/* Progress Card Header */}
      <Card className="bg-gradient-to-r from-primary/10 via-primary/5 to-background border-primary/20 shadow-sm">
        <CardContent className="p-4 flex items-center justify-between">
          <div>
            <span className="text-[10px] text-muted-foreground uppercase font-bold tracking-wider">
              Route Execution Progress
            </span>
            <p className="text-xl font-bold font-mono text-foreground mt-0.5">
              {completedCount} of {stops.length} Stops Completed
            </p>
          </div>
          <Badge variant="outline" className="bg-emerald-100 text-emerald-800 border-emerald-300 uppercase font-mono text-xs">
            {completedCount === stops.length && stops.length > 0 ? "Route Completed" : "In Progress"}
          </Badge>
        </CardContent>
      </Card>

      {/* Sequential Route Stops List */}
      {stops.length === 0 ? (
        <Card className="border-dashed p-8 text-center space-y-3">
          <Navigation className="h-10 w-10 text-muted-foreground mx-auto" />
          <h2 className="text-base font-semibold">No Scheduled Tasks for Today</h2>
          <p className="text-xs text-muted-foreground max-w-xs mx-auto">
            You currently have no active service requests or assigned cleaning stops for today.
          </p>
          <Link href="/service-requests" className="block pt-2">
            <Button variant="outline" size="sm">
              View All Service Requests
            </Button>
          </Link>
        </Card>
      ) : (
        <div className="space-y-4">
          {stops.map((stop, index) => {
            const wo: WorkOrder | any = stop.work_orders;
            const isDone = wo?.status === "completed";
            const isEnRoute = wo?.status === "en_route";
            const isInProgress = wo?.status === "in_progress";
            const isScheduled = wo?.status === "scheduled" || wo?.status === "published" || wo?.status === "draft";

            return (
              <Card
                key={stop.id}
                className={`transition shadow-sm overflow-hidden ${isInProgress
                    ? "border-amber-400 bg-amber-50/50 dark:bg-amber-950/20 ring-2 ring-amber-400"
                    : isEnRoute
                      ? "border-indigo-400 bg-indigo-50/50 dark:bg-indigo-950/20 ring-1 ring-indigo-400"
                      : isDone
                        ? "bg-muted/40 opacity-90 border-emerald-500/30"
                        : "hover:border-primary/50"
                  }`}
              >
                <CardContent className="p-4 space-y-3">
                  {/* Top Bar: Sequence Number, Work Order Type, Status */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <span
                        className={`h-9 w-9 rounded-xl flex items-center justify-center font-mono font-bold text-sm shadow-sm ${isDone
                            ? "bg-emerald-600 text-white"
                            : isInProgress
                              ? "bg-amber-500 text-white animate-pulse"
                              : isEnRoute
                                ? "bg-indigo-600 text-white"
                                : "bg-primary/10 text-primary border border-primary/20"
                          }`}
                      >
                        {stop.sequence_order || index + 1}
                      </span>

                      <div>
                        <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded border ${typeBadges[wo?.type as WorkOrderType] || "bg-muted text-foreground"}`}>
                          {typeLabels[wo?.type as WorkOrderType] || wo?.type}
                        </span>
                        <h3 className="font-bold text-base mt-1 leading-snug text-foreground">
                          {wo?.title}
                        </h3>
                      </div>
                    </div>

                    <Badge variant="outline" className={`capitalize font-mono text-[11px] ${statusBadges[wo?.status as WorkOrderStatus] || ""}`}>
                      {wo?.status?.replace("_", " ")}
                    </Badge>
                  </div>

                  {/* Site Address & Details */}
                  <div className="text-xs text-muted-foreground space-y-1 pl-12">
                    <div className="flex items-center gap-1.5 font-medium text-foreground">
                      <MapPin className="h-3.5 w-3.5 text-primary shrink-0" />
                      <span>{wo?.sites?.name}</span>
                      <span className="text-muted-foreground">({wo?.sites?.location || "Site"})</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-4 text-xs pt-1">
                      {wo?.sites?.capacity_kwp && (
                        <span className="font-mono text-foreground font-semibold">
                          Capacity: {wo.sites.capacity_kwp} kWp
                        </span>
                      )}
                      <span>Est. Duration: {wo?.estimated_duration_mins || 60}m</span>
                      {wo?.check_in_at && (
                        <span className="text-amber-700 dark:text-amber-300 font-mono flex items-center gap-1">
                          <CheckCircle2 className="h-3 w-3 text-emerald-600" /> Checked in: {new Date(wo.check_in_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      )}
                    </div>

                    {/* Team & Partner Information */}
                    {(() => {
                      const teamId = wo?.team_id || wo?.assigned_team_id;
                      const team = teamId ? teamsMap.get(teamId) : null;
                      const partners = team
                        ? team.members.filter((m) => m.id !== profile?.id).map((m) => m.name)
                        : [];

                      if (!team) return null;

                      const displayTeamLabel = /^team\b/i.test(team.name.trim())
                        ? team.name.trim()
                        : `Team ${team.name.trim()}`;

                      return (
                        <div className="pt-1">
                          <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-800 dark:text-emerald-300">
                            <Users className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                            <span>
                              <strong>{displayTeamLabel}</strong>
                              {partners.length > 0 ? (
                                <> · Clean with: <strong className="text-foreground">{partners.join(", ")}</strong></>
                              ) : (
                                <span className="text-muted-foreground ml-1">(Solo assignment)</span>
                              )}
                            </span>
                          </div>
                        </div>
                      );
                    })()}
                    {wo?.type === "cleaning" && (() => {
                      const prevLog = wo?.site_id ? lastLogBySite.get(wo.site_id) : null;
                      const lastCleanedDate = wo?.sites?.last_cleaned_on || prevLog?.performed_at || null;
                      const prevRemark = prevLog?.remarks?.trim() || null;
                      if (!lastCleanedDate && !prevRemark) return null;
                      return (
                        <div className="pt-1">
                          <div className="px-2.5 py-2 rounded-lg bg-muted/40 border text-xs space-y-1">
                            <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                              <span className="font-medium">Last Cleaned</span>
                              <span className="font-mono font-semibold text-foreground">
                                {lastCleanedDate ? formatDate(lastCleanedDate) : "Never"}
                              </span>
                            </div>
                            {prevRemark && (
                              <div className="text-[11px] text-muted-foreground leading-snug pt-0.5 border-t border-border/60">
                                <span className="font-medium text-foreground">Previous Remark: </span>
                                <span>{prevRemark}</span>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })()}
                    {wo?.type !== "cleaning" && wo?.delegation_instructions && (
                      <div className="pt-1">
                        <div className="px-2.5 py-1.5 rounded-lg bg-indigo-500/10 border border-indigo-500/25 text-xs text-indigo-900 dark:text-indigo-200">
                          <span className="font-semibold block text-[10px] uppercase tracking-wider text-indigo-700 dark:text-indigo-400">
                            Delegated by Senior Technician — Instructions
                          </span>
                          <p className="mt-0.5 line-clamp-2">{wo.delegation_instructions}</p>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Workflow Action Buttons */}
                  <div className="pl-12 pt-2 flex flex-col sm:flex-row items-center gap-2">
                    {wo?.type !== "cleaning" && !isDone ? (
                      <Link href={`/service-requests/${wo?.id}`} className="w-full">
                        <Button className="w-full gap-2 font-semibold h-10 bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm">
                          <Wrench className="h-4 w-4" />
                          <span>Open Delegated Technical Job</span>
                        </Button>
                      </Link>
                    ) : (
                      <>
                    {/* State 1: Scheduled -> Start Travel */}
                    {isScheduled && (
                      <Button
                        onClick={() => handleStartTravel(stop)}
                        className="w-full gap-2 font-semibold h-10 bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm"
                      >
                        <Play className="h-4 w-4" />
                        <span>Start Travel (En Route)</span>
                      </Button>
                    )}

                    {/* State 2: En Route -> Check In / Start Work */}
                    {isEnRoute && (
                      <Button
                        onClick={() => handleCheckIn(stop)}
                        className="w-full gap-2 font-semibold h-10 bg-amber-600 hover:bg-amber-700 text-white shadow-sm"
                      >
                        <UserCheck className="h-4 w-4" />
                        <span>Check In / Start Work</span>
                      </Button>
                    )}

                    {/* State 3: In Progress -> Log Execution & Complete */}
                    {isInProgress && (
                      <Link
                        href={
                          wo?.type === "cleaning"
                            ? wo?.isSyntheticVisit
                              ? `/technician/cleaning?site_id=${wo?.site_id || ""}`
                              : `/technician/cleaning?work_order_id=${wo?.id}&site_id=${wo?.site_id}`
                            : `/service-requests/${wo?.id}`
                        }
                        className="w-full"
                      >
                        <Button className="w-full gap-2 font-semibold h-10 bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm">
                          <SprayCan className="h-4 w-4" />
                          <span>Log Execution & Complete</span>
                        </Button>
                      </Link>
                    )}
                      </>
                    )}

                    {/* State 4: Completed -> Confirmation Banner */}
                    {isDone && (
                      <div className="w-full flex items-center justify-between p-2.5 bg-emerald-500/10 border border-emerald-500/30 rounded-lg text-xs text-emerald-800 dark:text-emerald-300">
                        <div className="flex items-center gap-2 font-semibold">
                          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                          <span>{wo?.type !== "cleaning" ? "Submitted for Senior Review" : "Task Completed"}</span>
                        </div>
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Upcoming Scheduled Tasks (Next 2 Days Advance Notice) */}
      {upcomingStops.length > 0 && (
        <div className="space-y-3 pt-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
              <Calendar className="h-4 w-4 text-blue-600" />
              Upcoming Scheduled (Next 2 Days)
            </h2>
            <Badge variant="outline" className="text-[11px] font-mono">
              {upcomingStops.length} upcoming
            </Badge>
          </div>
          <div className="space-y-3">
            {upcomingStops.map((item) => {
              const wo = item.work_orders;
              const teamId = wo?.team_id || wo?.assigned_team_id;
              const team = teamId ? teamsMap.get(teamId) : null;
              const partners = team
                ? team.members.filter((m) => m.id !== profile?.id).map((m) => m.name)
                : [];
              const dayLabel = item.daysUntil === 1 ? "Tomorrow" : `In ${item.daysUntil} Days`;

              return (
                <Card key={item.id} className="border-blue-500/30 bg-blue-50/30 dark:bg-blue-950/15 shadow-sm">
                  <CardContent className="p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <Badge className="bg-blue-600 hover:bg-blue-600 text-white text-[10px]">
                            {dayLabel} · {item.scheduled_date}
                          </Badge>
                          <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded border ${typeBadges[wo?.type as WorkOrderType] || "bg-muted text-foreground"}`}>
                            {typeLabels[wo?.type as WorkOrderType] || wo?.type}
                          </span>
                        </div>
                        <h3 className="font-bold text-sm text-foreground leading-snug">
                          {wo?.title}
                        </h3>
                      </div>
                    </div>

                    <div className="text-xs text-muted-foreground space-y-1">
                      <div className="flex items-center gap-1.5 text-foreground font-medium">
                        <MapPin className="h-3.5 w-3.5 text-primary shrink-0" />
                        <span>{wo?.sites?.name}</span>
                        {wo?.sites?.location && <span className="text-muted-foreground">({wo.sites.location})</span>}
                      </div>
                      {team && (
                        <div className="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400">
                          <Users className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            Team: <strong>{team.name}</strong>
                            {partners.length > 0 && <> · With: <strong>{partners.join(", ")}</strong></>}
                          </span>
                        </div>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export default function TechnicianRoutePage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-muted-foreground animate-pulse">Loading My Work...</div>}>
      <TechnicianRouteContent />
    </Suspense>
  );
}
