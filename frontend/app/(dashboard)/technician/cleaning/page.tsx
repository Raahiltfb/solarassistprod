"use client";

import { useSearchParams, useRouter } from "next/navigation";
import { useEffect, useMemo, useState, Suspense } from "react";
import { createClient } from "@/lib/supabase/client";

import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";

import {
  Select,
  SelectGroup,
  SelectLabel,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectValue,
} from "@/components/ui/select";

import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

import { toast } from "sonner";
import { Camera, Image as ImageIcon, AlertTriangle, ArrowLeft, Calendar, Info, CheckCircle2, Users, MapPin, Loader2, RefreshCw, Layers } from "lucide-react";

import type { Site, CleaningLocation } from "@/lib/types";
import { isValidStateTransition } from "@/lib/cleaning-domain";
import { enqueueOfflineAction } from "@/lib/offline-sync";
import { getTodayIST, diffCalendarDays } from "@/lib/cleaning-schedule-sync";

function CleaningFormContent() {
  const sb = createClient();
  const searchParams = useSearchParams();
  const router = useRouter();

  const queryWoId = searchParams.get("work_order_id");
  const querySiteId = searchParams.get("site_id");

  const [sites, setSites] = useState<Site[]>([]);
  const [locations, setLocations] = useState<CleaningLocation[]>([]);
  const [open, setOpen] = useState(Boolean(queryWoId));

  const [form, setForm] = useState({
    site_id: querySiteId || "",
    remarks: "",
    safety: "",
    before: "",
    after: "",
    damageObserved: false,
    damageType: "",
    damagePhoto: "",
  });

  // Multi-day cleaning progress (auto-enabled when a Location Group has estimated_duration_days > 1)
  const [dayNumber, setDayNumber] = useState<number>(1);
  const [isCycleComplete, setIsCycleComplete] = useState<boolean>(true);
  const [loggedDaysInCurrentCycle, setLoggedDaysInCurrentCycle] = useState<number>(0);

  const [currentTime, setCurrentTime] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);

  const [gpsLocation, setGpsLocation] = useState<{
    latitude: number;
    longitude: number;
    accuracy: number;
    timestamp: string;
  } | null>(null);
  const [gpsStatus, setGpsStatus] = useState<"idle" | "acquiring" | "success" | "error">("idle");
  const [gpsError, setGpsError] = useState<string | null>(null);

  function acquireGpsLocation() {
    if (typeof window === "undefined" || !navigator.geolocation) {
      setGpsStatus("error");
      setGpsError("GPS is not supported on this device/browser.");
      return;
    }
    setGpsStatus("acquiring");
    setGpsError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsLocation({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          timestamp: new Date(pos.timestamp).toISOString(),
        });
        setGpsStatus("success");
      },
      (err) => {
        let msg = "Unable to retrieve GPS location";
        if (err.code === 1) msg = "Location permission denied. Please allow GPS access.";
        else if (err.code === 2) msg = "GPS position unavailable.";
        else if (err.code === 3) msg = "GPS request timed out.";
        setGpsStatus("error");
        setGpsError(msg);
      },
      {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 30000,
      }
    );
  }

  const [targetWo, setTargetWo] = useState<any | null>(null);
  const [currentUser, setCurrentUser] = useState<any | null>(null);
  const [teamsMap, setTeamsMap] = useState<Map<string, { id: string; name: string; color: string; members: Array<{ id: string; name: string }> }>>(new Map());
  const [siteTeamMap, setSiteTeamMap] = useState<Map<string, string>>(new Map());
  const [locationTeamMap, setLocationTeamMap] = useState<Map<string, string>>(new Map());
  const [myScheduledJobs, setMyScheduledJobs] = useState<any[]>([]);

  async function loadSites() {
    const [{ data: sitesData }, { data: locsData }] = await Promise.all([
      sb.from("sites").select("*").order("name"),
      sb.from("cleaning_locations").select("*").order("name"),
    ]);

    const loadedSites = (sitesData as Site[]) ?? [];
    const loadedLocs = (locsData as CleaningLocation[]) ?? [];
    setSites(loadedSites);
    setLocations(loadedLocs);

    // If a site_id was passed via URL and belongs to a cleaning location group, auto-select the group
    if (querySiteId) {
      const matched = loadedSites.find((s) => s.id === querySiteId);
      if (matched?.cleaning_location_id && loadedLocs.some((l) => l.id === matched.cleaning_location_id)) {
        setForm((f) => ({ ...f, site_id: `group:${matched.cleaning_location_id}` }));
      }
    }
  }

  useEffect(() => {
    loadSites();
    setCurrentTime(new Date().toLocaleString());

    sb.auth.getUser().then(async ({ data }) => {
      const user = data.user;
      setCurrentUser(user);
      if (!user) return;

      const todayStr = getTodayIST();
      const { data: myTeams } = await sb
        .from("technician_team_members")
        .select("team_id")
        .eq("technician_id", user.id);
      const myTeamIds = (myTeams || []).map((t: any) => t.team_id).filter(Boolean);
      const woOr = myTeamIds.length > 0
        ? `technician_id.eq.${user.id},team_id.in.(${myTeamIds.join(",")})`
        : `technician_id.eq.${user.id}`;

      const { data: wos } = await sb
        .from("work_orders")
        .select("*, sites(id, name, location, cleaning_location_id)")
        .eq("type", "cleaning")
        .or(woOr)
        .in("status", ["scheduled", "en_route", "in_progress"])
        .order("scheduled_date", { ascending: true });

      const relevant = (wos || [])
        .filter((w: any) => {
          if (!w.scheduled_date) return false;
          const d = diffCalendarDays(w.scheduled_date, todayStr);
          return d >= 0 && d <= 2;
        })
        .map((w: any) => ({
          ...w,
          daysUntil: diffCalendarDays(w.scheduled_date, todayStr),
        }));
      setMyScheduledJobs(relevant);
    });

    Promise.all([
      sb.from("technician_teams").select("id, name, color_code"),
      sb.from("technician_team_members").select("team_id, technician_id, profiles(id, full_name, username)"),
      sb.from("cleaning_visits").select("site_id, cleaning_location_id, assigned_team_id, team_id, scheduled_date").in("status", ["published", "planned", "approved"]),
    ]).then(([teamsRes, membersRes, visitsRes]) => {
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

      const sMap = new Map<string, string>();
      const lMap = new Map<string, string>();
      (visitsRes.data || []).forEach((v: any) => {
        const teamId = v.assigned_team_id || v.team_id;
        if (v.site_id && teamId) {
          sMap.set(v.site_id, teamId);
        }
        if (v.cleaning_location_id && teamId) {
          lMap.set(v.cleaning_location_id, teamId);
        }
      });
      setSiteTeamMap(sMap);
      setLocationTeamMap(lMap);
    });

    if (querySiteId) {
      setForm((f) => ({ ...f, site_id: querySiteId }));
    }
    if (queryWoId) {
      setOpen(true);
      acquireGpsLocation();
      sb.from("work_orders")
        .select("*, sites(*), technician_teams(*)")
        .eq("id", queryWoId)
        .single()
        .then(({ data }) => {
          if (data) setTargetWo(data);
        });
    } else {
      acquireGpsLocation();
    }
    const timer = setInterval(() => {
      setCurrentTime(new Date().toLocaleString());
    }, 10000);
    return () => clearInterval(timer);
  }, [querySiteId, queryWoId]);

  useEffect(() => {
    if (open) {
      acquireGpsLocation();
    }
  }, [open]);

  const isFormValid = Boolean(form.site_id && form.safety && form.before && form.after);

  async function uploadPhoto(
    file: File,
    kind: "safety" | "before" | "after" | "damagePhoto"
  ) {
    if (!navigator.onLine) {
      // Read file as base64 for offline storage
      const reader = new FileReader();
      reader.onloadend = () => {
        const base64Url = reader.result as string;
        setForm((f) => ({ ...f, [kind]: base64Url }));
        toast.info(`${kind} photo saved locally (Offline Mode)`);
      };
      reader.readAsDataURL(file);
      return;
    }

    try {
      const path = `cleaning/${crypto.randomUUID()}-${kind}-${file.name}`;
      const { error } = await sb.storage
        .from("solar-uploads")
        .upload(path, file, { upsert: true });

      if (error) {
        // Fallback to base64 if network fails
        const reader = new FileReader();
        reader.onloadend = () => {
          setForm((f) => ({ ...f, [kind]: reader.result as string }));
          toast.warning(`${kind} photo saved locally`);
        };
        reader.readAsDataURL(file);
        return;
      }

      const { data } = sb.storage.from("solar-uploads").getPublicUrl(path);
      setForm((f) => ({ ...f, [kind]: data.publicUrl }));
      toast.success(`${kind} photo uploaded`);
    } catch (err: any) {
      const reader = new FileReader();
      reader.onloadend = () => {
        setForm((f) => ({ ...f, [kind]: reader.result as string }));
        toast.info(`${kind} photo saved locally`);
      };
      reader.readAsDataURL(file);
    }
  }

  async function submit() {
    if (!form.site_id) {
      return toast.error("Site name is mandatory");
    }

    if (!form.safety) {
      return toast.error("Safety gear photo is mandatory");
    }

    if (!form.before) {
      return toast.error("Before cleaning photo is mandatory");
    }

    if (!form.after) {
      return toast.error("After cleaning photo is mandatory");
    }

    setSubmitting(true);
    const completedAtIso = new Date().toISOString();

    const isGroupSelection = form.site_id.startsWith("group:");
    const selectedGroupId = isGroupSelection ? form.site_id.slice(6) : null;
    const selectedGroup = selectedGroupId
      ? locations.find((l) => l.id === selectedGroupId) || null
      : null;
    const targetSites: Site[] = isGroupSelection
      ? sites.filter((s) => s.cleaning_location_id === selectedGroupId)
      : sites.filter((s) => s.id === form.site_id);

    if (targetSites.length === 0) {
      setSubmitting(false);
      return toast.error("Selected site or group has no installations configured");
    }

    const groupTotalDays = selectedGroup
      ? Math.ceil(Number(selectedGroup.estimated_duration_days ?? 1))
      : 1;
    const isMultiDay = groupTotalDays > 1;
    const effectiveCycleComplete = isMultiDay ? isCycleComplete : true;
    const effectiveDayNum = isMultiDay ? Math.max(1, dayNumber) : null;

    const groupRemark = selectedGroup ? ` [Group: ${selectedGroup.name}]` : "";
    const multiDayRemark = isMultiDay
      ? ` [Day ${effectiveDayNum}/${groupTotalDays} — ${effectiveCycleComplete ? "Completed" : "In Progress"}]`
      : "";
    const gpsRemark = gpsLocation
      ? ` [GPS: ${gpsLocation.latitude.toFixed(5)}, ${gpsLocation.longitude.toFixed(5)} (±${Math.round(gpsLocation.accuracy)}m)]`
      : "";
    const metaSuffix = `${groupRemark}${multiDayRemark}${gpsRemark}`;
    const finalRemarks = form.remarks ? `${form.remarks}${metaSuffix}` : metaSuffix.trim();
    const targetSiteIds = targetSites.map((s) => s.id);
    const targetSiteCycles: Record<string, number> = {};
    targetSites.forEach((s) => {
      targetSiteCycles[s.id] = s.cleaning_cycle_days || 15;
    });

    if (!navigator.onLine) {
      const { data: { user } } = await sb.auth.getUser().catch(() => ({ data: { user: null } }));
      enqueueOfflineAction("cleaning_submission", {
        ...form,
        site_id: targetSiteIds[0],
        target_site_ids: targetSiteIds,
        target_site_cycles: targetSiteCycles,
        cleaning_location_id: selectedGroupId,
        group_name: selectedGroup?.name || null,
        remarks: finalRemarks,
        latitude: gpsLocation?.latitude || null,
        longitude: gpsLocation?.longitude || null,
        gps_accuracy: gpsLocation?.accuracy || null,
        geo_tagged_at: gpsLocation ? (gpsLocation.timestamp || completedAtIso) : null,
        work_order_id: queryWoId || null,
        performed_by: user?.id || null,
        completedAt: completedAtIso,
      });
      toast.warning("Cleaning report saved offline! Will auto-sync when online.");
      setOpen(false);
      setSubmitting(false);
      if (queryWoId) {
        router.push(`/technician/route`);
      }
      return;
    }

    try {
      const {
        data: { user },
      } = await sb.auth.getUser();

      const todayDate = completedAtIso.slice(0, 10);
      const logRows = targetSites.map((site) => {
        const nextDue = new Date(Date.now() + (site.cleaning_cycle_days || 15) * 86400_000)
          .toISOString()
          .slice(0, 10);
        return {
          site_id: site.id,
          work_order_id: queryWoId || null,
          performed_by: user?.id ?? null,
          performed_at: completedAtIso,
          next_due_on: nextDue,
          remarks: finalRemarks,
          day_number: effectiveDayNum,
          total_days: isMultiDay ? groupTotalDays : null,
          is_cycle_complete: effectiveCycleComplete,
          safety_photo_url: form.safety,
          before_photo_url: form.before,
          after_photo_url: form.after,
          damage_observed: form.damageObserved,
          damage_type: form.damageObserved ? form.damageType : null,
          damage_photo_url: form.damageObserved ? form.damagePhoto : null,
          latitude: gpsLocation?.latitude || null,
          longitude: gpsLocation?.longitude || null,
          gps_accuracy: gpsLocation?.accuracy || null,
          geo_tagged_at: gpsLocation ? (gpsLocation.timestamp || completedAtIso) : null,
        };
      });

      const { data: insertedLogs, error } = await sb
        .from("cleaning_logs")
        .insert(logRows)
        .select("id, site_id");

      if (error || !insertedLogs || insertedLogs.length === 0) {
        enqueueOfflineAction("cleaning_submission", {
          ...form,
          site_id: targetSiteIds[0],
          target_site_ids: targetSiteIds,
          target_site_cycles: targetSiteCycles,
          cleaning_location_id: selectedGroupId,
          group_name: selectedGroup?.name || null,
          remarks: finalRemarks,
          latitude: gpsLocation?.latitude || null,
          longitude: gpsLocation?.longitude || null,
          gps_accuracy: gpsLocation?.accuracy || null,
          geo_tagged_at: gpsLocation ? (gpsLocation.timestamp || completedAtIso) : null,
          work_order_id: queryWoId || null,
          performed_by: user?.id || null,
          completedAt: completedAtIso,
        });
        toast.warning("Saved report to offline queue due to network delay.");
        setOpen(false);
        setSubmitting(false);
        if (queryWoId) router.push(`/technician/route`);
        return;
      }

      // Only advance last_cleaned_on & mark visits completed when the full cycle is completed.
      // For intermediate days of multi-day sites (e.g. Day 1..5 of 6), keep visits in_progress and preserve last_cleaned_on.
      if (effectiveCycleComplete) {
        const sitesByNextDue = new Map<string, string[]>();
        for (const site of targetSites) {
          const nextDue = new Date(Date.now() + (site.cleaning_cycle_days || 15) * 86400_000)
            .toISOString()
            .slice(0, 10);
          const list = sitesByNextDue.get(nextDue) || [];
          list.push(site.id);
          sitesByNextDue.set(nextDue, list);
        }

        await Promise.all(
          Array.from(sitesByNextDue.entries()).map(([nextDue, ids]) =>
            sb
              .from("sites")
              .update({
                last_cleaned_on: todayDate,
                next_cleaning_date: nextDue,
                cleaning_schedule_type: "suggested",
              })
              .in("id", ids)
          )
        );
      }

      // Sync coordinated cleaning_visits (if logging a group)
      if (selectedGroupId) {
        const { data: coordVisits } = await sb
          .from("cleaning_visits")
          .select("*")
          .eq("cleaning_location_id", selectedGroupId)
          .in("status", ["published", "en_route", "in_progress", "planned", "approved"])
          .order("target_due_date", { ascending: false });

        for (const cv of coordVisits || []) {
          if (effectiveCycleComplete) {
            await sb
              .from("cleaning_visit_items")
              .update({
                status: "completed",
                completed_at: completedAtIso,
              })
              .eq("cleaning_visit_id", cv.id);

            if (isValidStateTransition(cv.status, "completed")) {
              await sb
                .from("cleaning_visits")
                .update({
                  status: "completed",
                  execution_log_id: insertedLogs[0].id,
                  completed_at: completedAtIso,
                  updated_at: completedAtIso,
                })
                .eq("id", cv.id);
            }
          } else if (cv.status !== "in_progress" && isValidStateTransition(cv.status, "in_progress")) {
            await sb
              .from("cleaning_visits")
              .update({
                status: "in_progress",
                updated_at: completedAtIso,
              })
              .eq("id", cv.id);
          }
        }
      }

      // Sync canonical per-site cleaning_visits records
      const logBySiteId = new Map(insertedLogs.map((l: any) => [l.site_id, l.id]));
      const { data: activeVisits } = await sb
        .from("cleaning_visits")
        .select("*")
        .in("site_id", targetSiteIds)
        .in("status", ["published", "en_route", "in_progress", "planned", "approved"])
        .order("target_due_date", { ascending: false });

      for (const activeVisit of activeVisits || []) {
        if (effectiveCycleComplete) {
          if (isValidStateTransition(activeVisit.status, "completed")) {
            await sb
              .from("cleaning_visits")
              .update({
                status: "completed",
                execution_log_id: logBySiteId.get(activeVisit.site_id) || insertedLogs[0].id,
                completed_at: completedAtIso,
                updated_at: completedAtIso,
              })
              .eq("id", activeVisit.id);
          }
        } else if (activeVisit.status !== "in_progress" && isValidStateTransition(activeVisit.status, "in_progress")) {
          await sb
            .from("cleaning_visits")
            .update({
              status: "in_progress",
              updated_at: completedAtIso,
            })
            .eq("id", activeVisit.id);
        }
      }

      // If originated from a Work Order, mark completed only when cycle is complete
      if (queryWoId && effectiveCycleComplete) {
        await sb
          .from("work_orders")
          .update({
            status: "completed",
            completed_at: completedAtIso,
            updated_at: completedAtIso,
          })
          .eq("id", queryWoId);

        toast.success("Task completed!");
      }

      toast.success(
        isMultiDay && !effectiveCycleComplete
          ? `Day ${effectiveDayNum} of ${groupTotalDays} photo proof saved for ${selectedGroup?.name || "site"} (Cycle In Progress)`
          : selectedGroup
          ? `Cleaning completed for ${selectedGroup.name} (${targetSites.length} sites)`
          : "Cleaning logged successfully"
      );

      setOpen(false);
      setForm({
        site_id: "",
        remarks: "",
        safety: "",
        before: "",
        after: "",
        damageObserved: false,
        damageType: "",
        damagePhoto: "",
      });

      loadSites();

      if (queryWoId) {
        router.push(`/technician/route`);
      }
    } finally {
      setSubmitting(false);
    }
  }

  // Build grouped location options (for sites belonging to a cleaning_location) + ungrouped individual sites
  const { groupOptions, individualSites, selectedGroupOption } = useMemo(() => {
    const sitesByLoc = new Map<string, Site[]>();
    for (const s of sites) {
      if (s.cleaning_location_id) {
        const list = sitesByLoc.get(s.cleaning_location_id) || [];
        list.push(s);
        sitesByLoc.set(s.cleaning_location_id, list);
      }
    }

    const activeGroups = locations
      .map((loc) => ({
        location: loc,
        memberSites: (sitesByLoc.get(loc.id) || []).sort((a, b) => a.name.localeCompare(b.name)),
      }))
      .filter((g) => g.memberSites.length > 0)
      .sort((a, b) => a.location.name.localeCompare(b.location.name));

    const activeGroupIds = new Set(activeGroups.map((g) => g.location.id));

    const ungrouped = sites
      .filter((s) => !s.cleaning_location_id || !activeGroupIds.has(s.cleaning_location_id))
      .sort((a, b) => a.name.localeCompare(b.name));

    const currentGroup = form.site_id.startsWith("group:")
      ? activeGroups.find((g) => g.location.id === form.site_id.slice(6)) || null
      : null;

    return {
      groupOptions: activeGroups,
      individualSites: ungrouped,
      selectedGroupOption: currentGroup,
    };
  }, [sites, locations, form.site_id]);

  const selectedGroupTotalDays = selectedGroupOption
    ? Math.ceil(Number(selectedGroupOption.location.estimated_duration_days ?? 1))
    : 1;
  const isMultiDaySelected = selectedGroupTotalDays > 1;

  // Auto-detect current day number in an active multi-day cleaning cycle
  useEffect(() => {
    if (!selectedGroupOption || selectedGroupTotalDays <= 1) {
      setDayNumber(1);
      setIsCycleComplete(true);
      setLoggedDaysInCurrentCycle(0);
      return;
    }

    const sampleSiteId = selectedGroupOption.memberSites[0]?.id;
    if (!sampleSiteId) return;

    const cutoffIso = new Date(Date.now() - 21 * 86400_000).toISOString();
    sb.from("cleaning_logs")
      .select("performed_at, is_cycle_complete, day_number")
      .eq("site_id", sampleSiteId)
      .gte("performed_at", cutoffIso)
      .order("performed_at", { ascending: false })
      .limit(20)
      .then(({ data }) => {
        // Count consecutive in-progress daily logs since the last completed cycle
        let inProgressCount = 0;
        for (const row of data ?? []) {
          if (row.is_cycle_complete === false) {
            inProgressCount++;
          } else {
            break;
          }
        }
        const nextDay = Math.min(selectedGroupTotalDays, inProgressCount + 1);
        setLoggedDaysInCurrentCycle(inProgressCount);
        setDayNumber(nextDay);
        setIsCycleComplete(nextDay >= selectedGroupTotalDays);
      });
  }, [selectedGroupOption?.location.id, selectedGroupTotalDays]);

  const activeTeamId = (() => {
    if (targetWo?.team_id) return targetWo.team_id;
    if (!form.site_id) return null;
    if (form.site_id.startsWith("group:")) {
      const gid = form.site_id.slice(6);
      const locTeam = locationTeamMap.get(gid);
      if (locTeam) return locTeam;
      if (selectedGroupOption) {
        for (const ms of selectedGroupOption.memberSites) {
          const st = siteTeamMap.get(ms.id);
          if (st) return st;
        }
      }
      return null;
    }
    return siteTeamMap.get(form.site_id) || null;
  })();
  const activeTeam = activeTeamId ? teamsMap.get(activeTeamId) : null;
  const teamPartners = activeTeam
    ? activeTeam.members.filter((m) => m.id !== currentUser?.id).map((m) => m.name)
    : [];

  return (
    <div className="p-4 space-y-4 max-w-xl mx-auto">
      <div>
        <h1 className="text-2xl font-semibold">
          Technician Cleaning
        </h1>

        <p className="text-sm text-muted-foreground mt-1">
          Log completed cleanings and report
          site issues.
        </p>
      </div>

      {activeTeam && (
        <Card className="border-emerald-300/80 bg-emerald-50/50 dark:bg-emerald-950/20">
          <CardContent className="p-3.5 flex items-center gap-3">
            <div className="h-9 w-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-sm">
              <Users className="h-4 w-4" />
            </div>
            <div>
              <p className="font-semibold text-sm text-foreground">
                Assigned Team: <span className="text-emerald-700 dark:text-emerald-400">{activeTeam.name}</span>
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {teamPartners.length > 0 ? (
                  <>You are cleaning this site with: <strong className="text-foreground">{teamPartners.join(", ")}</strong></>
                ) : (
                  "Solo assignment (no other teammates assigned)"
                )}
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {myScheduledJobs.length > 0 && (
        <Card className="border-blue-500/30 bg-blue-50/30 dark:bg-blue-950/15">
          <CardContent className="p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400 flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5" />
                Scheduled Cleanings (Today &amp; Next 2 Days)
              </span>
              <span className="text-[11px] font-mono text-muted-foreground">{myScheduledJobs.length} assigned</span>
            </div>
            <div className="space-y-2">
              {myScheduledJobs.map((job) => {
                const isToday = job.daysUntil === 0;
                const targetVal = job.sites?.cleaning_location_id
                  ? `group:${job.sites.cleaning_location_id}`
                  : job.site_id;
                return (
                  <div
                    key={job.id}
                    className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-card border text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-foreground truncate">{job.title}</div>
                      <div className="text-[11px] text-muted-foreground flex items-center gap-1.5 mt-0.5">
                        <span className={`font-semibold ${isToday ? "text-emerald-600 dark:text-emerald-400" : "text-blue-600 dark:text-blue-400"}`}>
                          {isToday ? "Today" : job.daysUntil === 1 ? "Tomorrow" : `In ${job.daysUntil} days`}
                        </span>
                        <span>•</span>
                        <span className="font-mono">{job.scheduled_date}</span>
                      </div>
                    </div>
                    {isToday && (
                      <Button
                        size="sm"
                        className="h-7 text-xs shrink-0"
                        onClick={() => {
                          setTargetWo(job);
                          setForm((f) => ({ ...f, site_id: targetVal || "" }));
                          setOpen(true);
                        }}
                      >
                        Log Now
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button className="w-full h-12 text-base">
            <Camera className="h-4 w-4 mr-2" />
            Log Cleaning
          </Button>
        </DialogTrigger>

        <DialogContent className="max-h-[90vh] overflow-y-auto">
          {(() => {
            const todayStr = getTodayIST();
            const isFutureJob = targetWo?.scheduled_date && targetWo.scheduled_date > todayStr && targetWo?.status !== "completed";
            const isCompletedJob = targetWo?.status === "completed";

            if (isFutureJob) {
              return (
                <>
                  <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                      <Calendar className="h-5 w-5 text-blue-600" /> Scheduled Service Detail
                    </DialogTitle>
                  </DialogHeader>
                  <div className="space-y-4 pt-2">
                    <div className="p-3.5 bg-blue-500/10 border border-blue-500/30 rounded-xl space-y-1.5 text-xs text-blue-800 dark:text-blue-300">
                      <div className="font-semibold text-sm flex items-center gap-1.5">
                        <Info className="h-4 w-4 text-blue-600" /> Future Scheduled Service
                      </div>
                      <p className="leading-relaxed">
                        This cleaning service is scheduled for <strong className="text-foreground">{targetWo.scheduled_date}</strong>. The execution and completion form will open on the day of service.
                      </p>
                    </div>

                    <div className="space-y-2 text-xs border rounded-lg p-4 bg-card/50">
                      <div className="flex justify-between py-1 border-b">
                        <span className="text-muted-foreground font-medium">Site:</span>
                        <span className="font-semibold text-foreground">{targetWo.sites?.name} ({targetWo.sites?.location || "Site"})</span>
                      </div>
                      <div className="flex justify-between py-1 border-b">
                        <span className="text-muted-foreground font-medium">Scheduled Date:</span>
                        <span className="font-mono font-bold text-foreground">{targetWo.scheduled_date}</span>
                      </div>
                      <div className="flex justify-between py-1 border-b">
                        <span className="text-muted-foreground font-medium">Assigned Team:</span>
                        <span className="font-semibold text-foreground">
                          {activeTeam?.name || targetWo.technician_teams?.name || "Team Dispatched"}
                          {teamPartners.length > 0 ? ` (Clean with: ${teamPartners.join(", ")})` : ""}
                        </span>
                      </div>
                      <div className="flex justify-between py-1 border-b">
                        <span className="text-muted-foreground font-medium">Estimated Duration:</span>
                        <span className="font-mono">{targetWo.estimated_duration_mins || 90} minutes</span>
                      </div>
                      <div className="flex justify-between py-1 border-b">
                        <span className="text-muted-foreground font-medium">Service Type:</span>
                        <span className="capitalize font-semibold text-emerald-600">{targetWo.type || "Cleaning"}</span>
                      </div>
                      <div className="pt-2">
                        <span className="text-muted-foreground font-medium block mb-1">Service Instructions & Evidence Requirements:</span>
                        <ul className="list-disc list-inside text-muted-foreground space-y-1 pl-1">
                          <li>1x Safety Gear Verification Photo</li>
                          <li>1x Pre-Cleaning Panel Condition Photo</li>
                          <li>1x Post-Cleaning Panel Condition Photo</li>
                          <li>Record any damage observations or module issues immediately</li>
                        </ul>
                      </div>
                    </div>

                    <DialogFooter>
                      <Button onClick={() => setOpen(false)} variant="outline" className="w-full">
                        Close Details
                      </Button>
                    </DialogFooter>
                  </div>
                </>
              );
            }

            if (isCompletedJob) {
              return (
                <>
                  <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                      <CheckCircle2 className="h-5 w-5 text-emerald-600" /> Completed Service Record
                    </DialogTitle>
                  </DialogHeader>
                  <div className="space-y-4 pt-2">
                    <div className="p-3.5 bg-emerald-500/10 border border-emerald-500/30 rounded-xl space-y-1 text-xs text-emerald-800 dark:text-emerald-300">
                      <div className="font-semibold text-sm">Service Successfully Completed</div>
                      <p>Completed on {targetWo.completed_at ? new Date(targetWo.completed_at).toLocaleString() : targetWo.scheduled_date}.</p>
                    </div>

                    <div className="space-y-2 text-xs border rounded-lg p-4 bg-card/50">
                      <div className="flex justify-between py-1 border-b">
                        <span className="text-muted-foreground font-medium">Site:</span>
                        <span className="font-semibold">{targetWo.sites?.name}</span>
                      </div>
                      <div className="flex justify-between py-1 border-b">
                        <span className="text-muted-foreground font-medium">Completed Date:</span>
                        <span className="font-mono">{targetWo.completed_at || targetWo.scheduled_date}</span>
                      </div>
                    </div>

                    <DialogFooter>
                      <Button onClick={() => setOpen(false)} variant="outline" className="w-full">
                        Close Record
                      </Button>
                    </DialogFooter>
                  </div>
                </>
              );
            }

            return (
              <>
                <DialogHeader>
                  <DialogTitle>
                    Submit Cleaning
                  </DialogTitle>
                </DialogHeader>

                <div className="space-y-4">
            {/* Auto set & uneditable Date & Time of Cleaning */}
            <div className="space-y-2">
              <Label>Date & Time of Cleaning</Label>
              <Input
                type="text"
                value={currentTime || new Date().toLocaleString()}
                disabled
                className="bg-muted text-muted-foreground cursor-not-allowed font-mono text-sm"
              />
              <p className="text-xs text-muted-foreground">Automatically set to current date and time</p>
            </div>

            {/* Auto GPS Geo-tagging Status */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <Label className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <MapPin className="h-3.5 w-3.5 text-emerald-600" />
                  Auto GPS Geo-Tag
                </Label>
                {gpsStatus !== "acquiring" && (
                  <button
                    type="button"
                    onClick={acquireGpsLocation}
                    className="flex items-center gap-1 text-[11px] text-emerald-700 dark:text-emerald-400 hover:underline font-medium cursor-pointer"
                  >
                    <RefreshCw className="h-3 w-3" /> Re-scan GPS
                  </button>
                )}
              </div>

              {gpsStatus === "acquiring" && (
                <div className="p-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 flex items-center justify-between text-xs text-amber-800 dark:text-amber-300">
                  <div className="flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin text-amber-600 shrink-0" />
                    <span>Auto-detecting current GPS coordinates...</span>
                  </div>
                </div>
              )}

              {gpsStatus === "success" && gpsLocation && (
                <div className="p-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 flex items-center justify-between text-xs text-emerald-800 dark:text-emerald-300">
                  <div className="flex items-center gap-2">
                    <div className="h-2 w-2 rounded-full bg-emerald-600 animate-pulse shrink-0" />
                    <div>
                      <p className="font-semibold text-foreground">
                        📍 {gpsLocation.latitude.toFixed(5)}°, {gpsLocation.longitude.toFixed(5)}°
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Accuracy: ±{Math.round(gpsLocation.accuracy)}m · Auto-tagged for audit
                      </p>
                    </div>
                  </div>
                  <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300">
                    Verified
                  </span>
                </div>
              )}

              {gpsStatus === "error" && (
                <div className="p-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 flex items-center justify-between text-xs text-amber-800 dark:text-amber-300">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                    <div>
                      <p className="font-medium text-amber-900 dark:text-amber-200">GPS not locked</p>
                      <p className="text-[11px] text-muted-foreground">{gpsError || "Click Re-scan GPS to retry"}</p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={acquireGpsLocation}
                    className="h-7 text-xs border-amber-500/40"
                  >
                    Retry
                  </Button>
                </div>
              )}

              {gpsStatus === "idle" && (
                <div className="p-2.5 rounded-lg border bg-muted/40 flex items-center justify-between text-xs text-muted-foreground">
                  <span>GPS ready to capture</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={acquireGpsLocation}
                    className="h-7 text-xs"
                  >
                    Acquire GPS
                  </Button>
                </div>
              )}
            </div>

            <div className="space-y-2">
              <Label>Site / Group Name <span className="text-red-500">*</span></Label>

              <Select
                value={form.site_id}
                onValueChange={(v) =>
                  setForm({
                    ...form,
                    site_id: v,
                  })
                }
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select site or group" />
                </SelectTrigger>

                <SelectContent>
                  {groupOptions.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>Site Groups</SelectLabel>
                      {groupOptions.map((g) => (
                        <SelectItem
                          key={`group:${g.location.id}`}
                          value={`group:${g.location.id}`}
                        >
                          {g.location.name} (Group · {g.memberSites.length} {g.memberSites.length === 1 ? "site" : "sites"})
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  )}

                  {individualSites.length > 0 && (
                    <SelectGroup>
                      {groupOptions.length > 0 && <SelectLabel>Individual Sites</SelectLabel>}
                      {individualSites.map((s) => (
                        <SelectItem
                          key={s.id}
                          value={s.id}
                        >
                          {s.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  )}
                </SelectContent>
              </Select>

              {selectedGroupOption && (
                <div className="p-2.5 rounded-lg bg-blue-500/10 border border-blue-500/25 text-xs text-blue-900 dark:text-blue-200 flex items-start gap-2">
                  <Layers className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-semibold">
                      Group Cleaning: {selectedGroupOption.location.name} ({selectedGroupOption.memberSites.length} sites)
                    </p>
                    <p className="text-[11px] font-medium text-blue-800 dark:text-blue-300">
                      Crew: {Number(selectedGroupOption.location.required_technicians ?? 2)}{" "}
                      {Number(selectedGroupOption.location.required_technicians ?? 2) === 1 ? "person" : "people"} · Est.{" "}
                      {Number(selectedGroupOption.location.estimated_duration_days ?? 1)}{" "}
                      {Number(selectedGroupOption.location.estimated_duration_days ?? 1) === 1 ? "day" : "days"}
                      {selectedGroupOption.location.preferred_time_window
                        ? ` · ${selectedGroupOption.location.preferred_time_window}`
                        : ""}
                    </p>
                    {(selectedGroupOption.location.equipment_requirements ||
                      selectedGroupOption.location.water_source_notes ||
                      selectedGroupOption.location.notes) && (
                      <p className="text-[11px] text-muted-foreground">
                        {[
                          selectedGroupOption.location.water_source_notes
                            ? `Water: ${selectedGroupOption.location.water_source_notes}`
                            : null,
                          selectedGroupOption.location.equipment_requirements
                            ? `Equipment: ${selectedGroupOption.location.equipment_requirements}`
                            : null,
                          selectedGroupOption.location.notes
                            ? `Notes: ${selectedGroupOption.location.notes}`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    )}
                    <p className="text-[11px] text-muted-foreground">
                      {isMultiDaySelected
                        ? `Daily photo proof is recorded across all ${selectedGroupOption.memberSites.length} sites. The cycle stays In Progress until Final Day is submitted.`
                        : `Submitting this form will log cleaning across all ${selectedGroupOption.memberSites.length} sites in this group.`}
                    </p>
                  </div>
                </div>
              )}

              {isMultiDaySelected && selectedGroupOption && (
                <div className="p-3 rounded-lg border border-amber-500/35 bg-amber-500/10 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-amber-900 dark:text-amber-200">
                      Multi-Day Cleaning Progress ({selectedGroupTotalDays}-Day Cycle)
                    </span>
                    {loggedDaysInCurrentCycle > 0 && (
                      <span className="text-[11px] font-mono text-amber-800 dark:text-amber-300">
                        {loggedDaysInCurrentCycle} {loggedDaysInCurrentCycle === 1 ? "day" : "days"} logged so far
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {Array.from({ length: selectedGroupTotalDays }, (_, idx) => idx + 1).map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => {
                          setDayNumber(d);
                          setIsCycleComplete(d >= selectedGroupTotalDays);
                        }}
                        className={`px-2.5 py-1 rounded-md text-xs font-semibold border transition-colors ${
                          dayNumber === d
                            ? "bg-primary text-primary-foreground border-primary"
                            : "bg-background text-foreground hover:bg-muted"
                        }`}
                      >
                        Day {d}
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setIsCycleComplete(false)}
                      className={`p-2 rounded-md border text-left transition-colors ${
                        !isCycleComplete
                          ? "bg-amber-600 text-white border-amber-600 font-semibold"
                          : "bg-background text-foreground hover:bg-muted"
                      }`}
                    >
                      <div className="text-xs">Daily Progress Only</div>
                      <div className={`text-[10px] ${!isCycleComplete ? "text-amber-100" : "text-muted-foreground"}`}>
                        Keep cycle In Progress
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsCycleComplete(true)}
                      className={`p-2 rounded-md border text-left transition-colors ${
                        isCycleComplete
                          ? "bg-emerald-600 text-white border-emerald-600 font-semibold"
                          : "bg-background text-foreground hover:bg-muted"
                      }`}
                    >
                      <div className="text-xs">Final Day — Complete</div>
                      <div className={`text-[10px] ${isCycleComplete ? "text-emerald-100" : "text-muted-foreground"}`}>
                        Close &amp; update next due date
                      </div>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {activeTeam && (
              <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
                <Users className="h-4 w-4 text-emerald-600 shrink-0" />
                <div>
                  <span className="font-semibold">{activeTeam.name}</span>
                  {teamPartners.length > 0 ? (
                    <span className="ml-1 text-muted-foreground">
                      · Clean with: <strong className="text-foreground">{teamPartners.join(", ")}</strong>
                    </span>
                  ) : (
                    <span className="ml-1 text-muted-foreground">(Solo team assignment)</span>
                  )}
                </div>
              </div>
            )}

            <div className="space-y-2">
              <Label>
                Safety Gear Photo <span className="text-red-500">*</span>
              </Label>
              <div className="grid grid-cols-2 gap-2">
                <label className="flex items-center justify-center gap-1.5 px-3 py-2 bg-muted hover:bg-muted/80 rounded-lg text-xs font-medium cursor-pointer border text-foreground">
                  <Camera className="h-4 w-4 shrink-0 text-primary" />
                  <span>Take Photo</span>
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="hidden"
                    onChange={(e) =>
                      e.target.files?.[0] && uploadPhoto(e.target.files[0], "safety")
                    }
                  />
                </label>
                <label className="flex items-center justify-center gap-1.5 px-3 py-2 bg-muted hover:bg-muted/80 rounded-lg text-xs font-medium cursor-pointer border text-foreground">
                  <ImageIcon className="h-4 w-4 shrink-0 text-primary" />
                  <span>Choose Gallery</span>
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) =>
                      e.target.files?.[0] && uploadPhoto(e.target.files[0], "safety")
                    }
                  />
                </label>
              </div>
              {form.safety ? (
                <p className="text-xs text-green-600 font-medium">
                  ✓ Safety gear photo uploaded
                </p>
              ) : (
                <p className="text-xs text-amber-600">
                  Required: Upload photo of safety gear
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label>
                Before Cleaning Photo <span className="text-red-500">*</span>
              </Label>
              <div className="grid grid-cols-2 gap-2">
                <label className="flex items-center justify-center gap-1.5 px-3 py-2 bg-muted hover:bg-muted/80 rounded-lg text-xs font-medium cursor-pointer border text-foreground">
                  <Camera className="h-4 w-4 shrink-0 text-primary" />
                  <span>Take Photo</span>
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="hidden"
                    onChange={(e) =>
                      e.target.files?.[0] && uploadPhoto(e.target.files[0], "before")
                    }
                  />
                </label>
                <label className="flex items-center justify-center gap-1.5 px-3 py-2 bg-muted hover:bg-muted/80 rounded-lg text-xs font-medium cursor-pointer border text-foreground">
                  <ImageIcon className="h-4 w-4 shrink-0 text-primary" />
                  <span>Choose Gallery</span>
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) =>
                      e.target.files?.[0] && uploadPhoto(e.target.files[0], "before")
                    }
                  />
                </label>
              </div>
              {form.before ? (
                <p className="text-xs text-green-600 font-medium">
                  ✓ Before cleaning photo uploaded
                </p>
              ) : (
                <p className="text-xs text-amber-600">
                  Required: Upload photo of panels before cleaning
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label>
                After Cleaning Photo <span className="text-red-500">*</span>
              </Label>
              <div className="grid grid-cols-2 gap-2">
                <label className="flex items-center justify-center gap-1.5 px-3 py-2 bg-muted hover:bg-muted/80 rounded-lg text-xs font-medium cursor-pointer border text-foreground">
                  <Camera className="h-4 w-4 shrink-0 text-primary" />
                  <span>Take Photo</span>
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="hidden"
                    onChange={(e) =>
                      e.target.files?.[0] && uploadPhoto(e.target.files[0], "after")
                    }
                  />
                </label>
                <label className="flex items-center justify-center gap-1.5 px-3 py-2 bg-muted hover:bg-muted/80 rounded-lg text-xs font-medium cursor-pointer border text-foreground">
                  <ImageIcon className="h-4 w-4 shrink-0 text-primary" />
                  <span>Choose Gallery</span>
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) =>
                      e.target.files?.[0] && uploadPhoto(e.target.files[0], "after")
                    }
                  />
                </label>
              </div>
              {form.after ? (
                <p className="text-xs text-green-600 font-medium">
                  ✓ After cleaning photo uploaded
                </p>
              ) : (
                <p className="text-xs text-amber-600">
                  Required: Upload photo of panels after cleaning
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label>
                Damage Observed? (Optional)
              </Label>

              <Select
                value={
                  form.damageObserved
                    ? "yes"
                    : "no"
                }
                onValueChange={(v) =>
                  setForm({
                    ...form,
                    damageObserved:
                      v === "yes",
                  })
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>

                <SelectContent>
                  <SelectItem value="no">
                    No
                  </SelectItem>

                  <SelectItem value="yes">
                    Yes
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            {form.damageObserved && (
              <>
                <div className="space-y-2">
                  <Label>Type of Damage</Label>

                  <Select
                    value={form.damageType}
                    onValueChange={(v) =>
                      setForm({
                        ...form,
                        damageType: v,
                      })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select issue" />
                    </SelectTrigger>

                    <SelectContent>
                      <SelectItem value="broken_panel">
                        Broken Panel
                      </SelectItem>

                      <SelectItem value="broken_wire">
                        Broken Wire
                      </SelectItem>

                      <SelectItem value="rusting">
                        Rusting
                      </SelectItem>

                      <SelectItem value="beehive">
                        Beehive
                      </SelectItem>

                      <SelectItem value="unsafe_access">
                        Unsafe Access
                      </SelectItem>

                      <SelectItem value="other">
                        Other
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label>
                    Damage Photo
                  </Label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex items-center justify-center gap-1.5 px-3 py-2 bg-muted hover:bg-muted/80 rounded-lg text-xs font-medium cursor-pointer border text-foreground">
                      <Camera className="h-4 w-4 shrink-0 text-primary" />
                      <span>Take Photo</span>
                      <input
                        type="file"
                        accept="image/*"
                        capture="environment"
                        className="hidden"
                        onChange={(e) =>
                          e.target.files?.[0] && uploadPhoto(e.target.files[0], "damagePhoto")
                        }
                      />
                    </label>
                    <label className="flex items-center justify-center gap-1.5 px-3 py-2 bg-muted hover:bg-muted/80 rounded-lg text-xs font-medium cursor-pointer border text-foreground">
                      <ImageIcon className="h-4 w-4 shrink-0 text-primary" />
                      <span>Choose Gallery</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) =>
                          e.target.files?.[0] && uploadPhoto(e.target.files[0], "damagePhoto")
                        }
                      />
                    </label>
                  </div>

                  {form.damagePhoto && (
                    <p className="text-xs text-green-600 font-medium">
                      ✓ Damage photo uploaded
                    </p>
                  )}
                </div>
              </>
            )}

            <div className="space-y-2">
              <Label>Remarks</Label>

              <Textarea
                placeholder="Add site observations..."
                value={form.remarks}
                onChange={(e) =>
                  setForm({
                    ...form,
                    remarks: e.target.value,
                  })
                }
              />
            </div>
          </div>

          <DialogFooter className="flex flex-col gap-2 sm:flex-col pt-4 border-t">
            <Button
              onClick={submit}
              disabled={!isFormValid || submitting}
              className="w-full"
            >
              {submitting ? "Submitting..." : "Log Cleaning"}
            </Button>
            {!isFormValid && (
              <p className="text-xs text-center text-muted-foreground">
                Site selection and all 3 photos (Safety, Before, After) are mandatory to enable submission.
              </p>
            )}
          </DialogFooter>
        </>
      );
    })()}
  </DialogContent>
      </Dialog>
    </div>
  );
}

export default function TechnicianCleaningPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-muted-foreground animate-pulse">Loading cleaning form...</div>}>
      <CleaningFormContent />
    </Suspense>
  );
}