"use client";

import React, { useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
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
import {
  Camera,
  AlertTriangle,
  Calendar,
  Info,
  CheckCircle2,
  Users,
  MapPin,
  Loader2,
  RefreshCw,
  Layers,
} from "lucide-react";
import type { Site, CleaningLocation } from "@/lib/types";
import { enqueueOfflineAction } from "@/lib/offline-sync";
import { getTodayIST } from "@/lib/cleaning-schedule-sync";
import { formatDate } from "@/lib/utils";
import { serializePhotoUrls } from "@/lib/photo-evidence";
import { CleaningPhotoUploader } from "@/components/cleaning-photo-uploader";

export interface CleaningLogDialogProps {
  /** Controlled open state (optional) */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Custom trigger element; if omitted, renders a default "Log Cleaning" button */
  trigger?: React.ReactNode;
  /** Optional pre-selected site id or `group:<locationId>` */
  initialSiteId?: string;
  /** Optional work order id when launched from a route job */
  workOrderId?: string | null;
  /** Optional work order record (used to render Future/Completed WO guard screens) */
  targetWo?: any | null;
  /** Optional preloaded sites (will still fetch cleaning_locations/teams if needed) */
  sites?: Site[];
  /** Callback fired after successful submission */
  onSubmitted?: (result?: any) => void;
}

const EMPTY_FORM = {
  site_id: "",
  attemptStatus: "completed" as "completed" | "attempted_not_completed",
  notDoneReason: "",
  attemptEvidence: [] as string[],
  remarks: "",
  safety: [] as string[],
  before: [] as string[],
  after: [] as string[],
  damageObserved: false,
  damageType: "",
  damagePhoto: [] as string[],
};

export function CleaningLogDialog({
  open: controlledOpen,
  onOpenChange,
  trigger,
  initialSiteId = "",
  workOrderId = null,
  targetWo = null,
  sites: externalSites,
  onSubmitted,
}: CleaningLogDialogProps) {
  const sb = useMemo(() => createClient(), []);

  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen !== undefined ? controlledOpen : internalOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };

  const [sites, setSites] = useState<Site[]>(externalSites ?? []);
  const [locations, setLocations] = useState<CleaningLocation[]>([]);
  const [currentUser, setCurrentUser] = useState<any | null>(null);
  const [teamsMap, setTeamsMap] = useState<
    Map<string, { id: string; name: string; color: string; members: Array<{ id: string; name: string }> }>
  >(new Map());
  const [siteTeamMap, setSiteTeamMap] = useState<Map<string, string>>(new Map());
  const [locationTeamMap, setLocationTeamMap] = useState<Map<string, string>>(new Map());

  const [form, setForm] = useState({
    ...EMPTY_FORM,
    site_id: initialSiteId || "",
  });

  // Multi-day cleaning progress (auto-enabled when a Location Group has estimated_duration_days > 1)
  const [dayNumber, setDayNumber] = useState<number>(1);
  const [isCycleComplete, setIsCycleComplete] = useState<boolean>(true);
  const [loggedDaysInCurrentCycle, setLoggedDaysInCurrentCycle] = useState<number>(0);

  // Previous cleaning reference (last date + previous remark) for the selected site/group
  const [previousLog, setPreviousLog] = useState<{
    performed_at: string | null;
    remarks: string | null;
  } | null>(null);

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

  // Keep synced with externalSites if provided
  useEffect(() => {
    if (externalSites && externalSites.length > 0) {
      setSites(externalSites);
    }
  }, [externalSites]);

  // Sync initialSiteId when it changes (e.g. clicking "Log Now" on a specific job)
  useEffect(() => {
    if (initialSiteId) {
      setForm((f) => ({ ...f, site_id: initialSiteId }));
    }
  }, [initialSiteId]);

  async function loadMetadata() {
    const [userRes, sitesRes, locsRes, teamsRes, membersRes, visitsRes] = await Promise.all([
      sb.auth.getUser(),
      externalSites && externalSites.length > 0
        ? Promise.resolve({ data: externalSites })
        : sb.from("sites").select("*").order("name"),
      sb.from("cleaning_locations").select("*").order("name"),
      sb.from("technician_teams").select("id, name, color_code"),
      sb.from("technician_team_members").select("team_id, technician_id, profiles(id, full_name, username)"),
      sb
        .from("cleaning_visits")
        .select("site_id, cleaning_location_id, assigned_team_id, scheduled_date")
        .in("status", ["published", "planned", "approved"]),
    ]);

    setCurrentUser(userRes.data.user ?? null);

    const loadedSites = (sitesRes.data as Site[]) ?? [];
    const loadedLocs = (locsRes.data as CleaningLocation[]) ?? [];
    setSites(loadedSites);
    setLocations(loadedLocs);

    // If initialSiteId is a raw site id that belongs to a group, auto-select the group
    if (initialSiteId && !initialSiteId.startsWith("group:")) {
      const matched = loadedSites.find((s) => s.id === initialSiteId);
      if (matched?.cleaning_location_id && loadedLocs.some((l) => l.id === matched.cleaning_location_id)) {
        setForm((f) => ({ ...f, site_id: `group:${matched.cleaning_location_id}` }));
      }
    }

    const tMap = new Map<
      string,
      { id: string; name: string; color: string; members: Array<{ id: string; name: string }> }
    >();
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
      if (v.site_id && teamId) sMap.set(v.site_id, teamId);
      if (v.cleaning_location_id && teamId) lMap.set(v.cleaning_location_id, teamId);
    });
    setSiteTeamMap(sMap);
    setLocationTeamMap(lMap);
  }

  useEffect(() => {
    if (!open) return;
    setCurrentTime(new Date().toLocaleString());
    acquireGpsLocation();
    loadMetadata();

    const timer = setInterval(() => {
      setCurrentTime(new Date().toLocaleString());
    }, 10000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Build grouped location options + ungrouped individual sites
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

  // Fetch most recent cleaning log (last cleaned date + previous remark) for the selected site or group
  useEffect(() => {
    if (!open || !form.site_id) {
      setPreviousLog(null);
      return;
    }

    const targetIds = form.site_id.startsWith("group:")
      ? (selectedGroupOption?.memberSites ?? []).map((s) => s.id)
      : [form.site_id];

    if (targetIds.length === 0) {
      setPreviousLog(null);
      return;
    }

    const fallbackSite = form.site_id.startsWith("group:")
      ? selectedGroupOption?.memberSites?.[0]
      : sites.find((s) => s.id === form.site_id);

    sb.from("cleaning_logs")
      .select("performed_at, remarks")
      .in("site_id", targetIds)
      .order("performed_at", { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(({ data }) => {
        const lastDate = data?.performed_at || fallbackSite?.last_cleaned_on || null;
        const remark = data?.remarks?.trim() || null;
        if (lastDate || remark) {
          setPreviousLog({ performed_at: lastDate, remarks: remark });
        } else {
          setPreviousLog(null);
        }
      });
  }, [open, form.site_id, selectedGroupOption, sites, sb]);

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
  }, [selectedGroupOption?.location.id, selectedGroupTotalDays, sb]);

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

  const selectedPrimarySite = useMemo(() => {
    if (!form.site_id) return null;
    if (form.site_id.startsWith("group:")) {
      return selectedGroupOption?.memberSites?.[0] ?? null;
    }
    return sites.find((s) => s.id === form.site_id) ?? null;
  }, [form.site_id, selectedGroupOption, sites]);

  const selectedUploadSiteId = selectedPrimarySite?.id ?? null;
  const selectedUploadOrgId = selectedPrimarySite?.org_id ?? selectedGroupOption?.location?.org_id ?? null;

  const isNotDone = form.attemptStatus === "attempted_not_completed";
  const hasValidGps = Boolean(
    gpsLocation &&
      Number.isFinite(gpsLocation.latitude) &&
      Number.isFinite(gpsLocation.longitude) &&
      !(gpsLocation.latitude === 0 && gpsLocation.longitude === 0)
  );

  const isFormValid = isNotDone
    ? Boolean(
        hasValidGps &&
          form.site_id &&
          form.notDoneReason &&
          form.attemptEvidence.length > 0 &&
          form.remarks.trim().length > 0
      )
    : Boolean(
        hasValidGps &&
          form.site_id &&
          form.safety.length > 0 &&
          form.before.length > 0 &&
          form.after.length > 0
      );

  async function submit() {
    if (!hasValidGps) {
      acquireGpsLocation();
      return toast.error("GPS location is mandatory to log a cleaning. Please enable location access and try again.");
    }
    if (!form.site_id) {
      return toast.error("Site name is mandatory");
    }

    if (isNotDone) {
      if (!form.notDoneReason) {
        return toast.error("Please select the reason cleaning could not be completed");
      }
      if (form.attemptEvidence.length === 0) {
        return toast.error("At least 1 evidence photo is mandatory when cleaning is not done");
      }
      if (!form.remarks.trim()) {
        return toast.error("Please enter remarks explaining why cleaning could not be completed");
      }
    } else {
      if (form.safety.length === 0) {
        return toast.error("At least 1 safety gear photo is mandatory");
      }
      if (form.before.length === 0) {
        return toast.error("At least 1 before cleaning photo is mandatory");
      }
      if (form.after.length === 0) {
        return toast.error("At least 1 after cleaning photo is mandatory");
      }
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
    const isMultiDay = !isNotDone && groupTotalDays > 1;
    const effectiveCycleComplete = isNotDone ? false : isMultiDay ? isCycleComplete : true;
    const effectiveDayNum = isMultiDay ? Math.max(1, dayNumber) : null;

    const attemptPrefix = isNotDone
      ? `[Attempted — Not Completed: ${form.notDoneReason}] `
      : "";
    const groupRemark = selectedGroup ? ` [Group: ${selectedGroup.name}]` : "";
    const multiDayRemark = isMultiDay
      ? ` [Day ${effectiveDayNum}/${groupTotalDays} — ${effectiveCycleComplete ? "Completed" : "In Progress"}]`
      : "";
    const gpsRemark = gpsLocation
      ? ` [GPS: ${gpsLocation.latitude.toFixed(5)}, ${gpsLocation.longitude.toFixed(5)} (±${Math.round(gpsLocation.accuracy)}m)]`
      : "";
    const metaSuffix = `${groupRemark}${multiDayRemark}${gpsRemark}`;
    const finalRemarks = `${attemptPrefix}${form.remarks ? form.remarks : ""}${metaSuffix}`.trim();

    const targetSiteIds = targetSites.map((s) => s.id);
    const targetSiteCycles: Record<string, number> = {};
    targetSites.forEach((s) => {
      targetSiteCycles[s.id] = s.cleaning_cycle_days || 15;
    });

    if (!navigator.onLine) {
      const {
        data: { user },
      } = await sb.auth.getUser().catch(() => ({ data: { user: null } }));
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
        geo_tagged_at: gpsLocation ? gpsLocation.timestamp || completedAtIso : null,
        work_order_id: workOrderId || null,
        performed_by: user?.id || null,
        completedAt: completedAtIso,
      });
      toast.warning("Cleaning report saved offline! Will auto-sync when online.");
      setOpen(false);
      setSubmitting(false);
      onSubmitted?.();
      return;
    }

    try {
      // If any photos were saved locally as data:image/... while briefly offline,
      // upload them via /api/storage/upload first so we never hit Vercel's 4.5 MB JSON body limit.
      const uploadAnyPendingDataUrls = async (
        list: string[],
        kind: "safety" | "before" | "after" | "damage"
      ): Promise<string[]> => {
        const resolved: string[] = [];
        const { uploadEvidencePhotoViaApi } = await import("@/lib/photo-evidence");
        for (const item of list) {
          if (!item.startsWith("data:image/")) {
            resolved.push(item);
            continue;
          }
          const resp = await fetch(item);
          const blob = await resp.blob();
          const tmpFile = new File([blob], `${kind}.jpg`, { type: blob.type || "image/jpeg" });
          const up = await uploadEvidencePhotoViaApi(tmpFile, {
            category: "cleaning",
            kind,
            siteId: targetSiteIds[0] || null,
            orgId: targetSites[0]?.org_id || null,
          });
          if (!up.ok) {
            throw new Error(`Could not upload ${kind} photo: ${up.error}`);
          }
          resolved.push(up.url);
        }
        return resolved;
      };

      const uploadedSafety = isNotDone ? [] : await uploadAnyPendingDataUrls(form.safety, "safety");
      const uploadedBefore = isNotDone
        ? await uploadAnyPendingDataUrls(form.attemptEvidence, "before")
        : await uploadAnyPendingDataUrls(form.before, "before");
      const uploadedAfter = isNotDone ? [] : await uploadAnyPendingDataUrls(form.after, "after");
      const uploadedDamage =
        !isNotDone && form.damageObserved
          ? await uploadAnyPendingDataUrls(form.damagePhoto, "damage")
          : [];

      const res = await fetch("/api/cleaning/log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetSiteIds,
          selectedGroupId,
          workOrderId: workOrderId || null,
          attemptStatus: form.attemptStatus,
          notDoneReason: isNotDone ? form.notDoneReason : null,
          remarks: finalRemarks,
          dayNumber: effectiveDayNum,
          totalDays: isMultiDay ? groupTotalDays : null,
          isCycleComplete: effectiveCycleComplete,
          safetyPhotoUrl: isNotDone ? null : serializePhotoUrls(uploadedSafety),
          beforePhotoUrl: serializePhotoUrls(uploadedBefore),
          afterPhotoUrl: isNotDone ? null : serializePhotoUrls(uploadedAfter),
          damageObserved: isNotDone ? false : form.damageObserved,
          damageType: !isNotDone && form.damageObserved ? form.damageType : null,
          damagePhotoUrl: !isNotDone && form.damageObserved ? serializePhotoUrls(uploadedDamage) : null,
          latitude: gpsLocation?.latitude || null,
          longitude: gpsLocation?.longitude || null,
          gpsAccuracy: gpsLocation?.accuracy || null,
          geoTaggedAt: gpsLocation ? gpsLocation.timestamp || completedAtIso : null,
          performedAt: completedAtIso,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg =
          data.error ||
          (res.status === 413
            ? "Upload payload too large — please re-select photos so they compress automatically."
            : `Failed to log cleaning execution (HTTP ${res.status})`);
        toast.error(msg);
        return;
      }

      if (workOrderId && effectiveCycleComplete) {
        toast.success("Task completed!");
      }

      toast.success(
        isNotDone
          ? `Logged as Cleaning Attempted — Not Complete (${form.notDoneReason})`
          : isMultiDay && !effectiveCycleComplete
          ? `Day ${effectiveDayNum} of ${groupTotalDays} photo proof saved for ${selectedGroup?.name || "site"} (Cycle In Progress)`
          : selectedGroup
          ? `Cleaning completed for ${selectedGroup.name} (${targetSites.length} sites)`
          : "Cleaning logged successfully"
      );

      setOpen(false);
      setForm({ ...EMPTY_FORM });
      onSubmitted?.(data);
    } catch {
      const {
        data: { user },
      } = await sb.auth.getUser().catch(() => ({ data: { user: null } }));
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
        geo_tagged_at: gpsLocation ? gpsLocation.timestamp || completedAtIso : null,
        work_order_id: workOrderId || null,
        performed_by: user?.id || null,
        completedAt: completedAtIso,
      });
      toast.warning("Saved report to offline queue due to network delay.");
      setOpen(false);
      onSubmitted?.();
    } finally {
      setSubmitting(false);
    }
  }

  const todayStr = getTodayIST();
  const isFutureJob =
    targetWo?.scheduled_date && targetWo.scheduled_date > todayStr && targetWo?.status !== "completed";
  const isCompletedJob = targetWo?.status === "completed";

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {trigger !== undefined ? (
        trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>
      ) : (
        <DialogTrigger asChild>
          <Button data-testid="new-cleaning-btn" variant="default" className="text-xs h-9">
            <Camera className="h-4 w-4 mr-1.5" />
            Log Cleaning
          </Button>
        </DialogTrigger>
      )}

      <DialogContent className="max-h-[90vh] overflow-y-auto">
        {isFutureJob ? (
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
                  <span className="font-semibold text-foreground">
                    {targetWo.sites?.name} ({targetWo.sites?.location || "Site"})
                  </span>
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
                  <span className="text-muted-foreground font-medium block mb-1">
                    Service Instructions &amp; Evidence Requirements:
                  </span>
                  <ul className="list-disc list-inside text-muted-foreground space-y-1 pl-1">
                    <li>1+ Safety Gear Verification Photos</li>
                    <li>1+ Pre-Cleaning Panel Condition Photos</li>
                    <li>1+ Post-Cleaning Panel Condition Photos</li>
                    <li>Record any damage observations with photos immediately</li>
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
        ) : isCompletedJob ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <CheckCircle2 className="h-5 w-5 text-emerald-600" /> Completed Service Record
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-4 pt-2">
              <div className="p-3.5 bg-emerald-500/10 border border-emerald-500/30 rounded-xl space-y-1 text-xs text-emerald-800 dark:text-emerald-300">
                <div className="font-semibold text-sm">Service Successfully Completed</div>
                <p>
                  Completed on {targetWo.completed_at ? new Date(targetWo.completed_at).toLocaleString() : targetWo.scheduled_date}.
                </p>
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
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Submit Cleaning</DialogTitle>
            </DialogHeader>

            <div className="space-y-4">
              {/* Auto set & uneditable Date & Time of Cleaning */}
              <div className="space-y-2">
                <Label>Date &amp; Time of Cleaning</Label>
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

              {/* Site / Group Selector */}
              <div className="space-y-2">
                <Label>
                  Site / Group Name <span className="text-red-500">*</span>
                </Label>

                <Select
                  value={form.site_id}
                  onValueChange={(v) => setForm({ ...form, site_id: v })}
                >
                  <SelectTrigger data-testid="cleaning-site">
                    <SelectValue placeholder="Select site or group" />
                  </SelectTrigger>

                  <SelectContent>
                    {groupOptions.length > 0 && (
                      <SelectGroup>
                        <SelectLabel>Site Groups</SelectLabel>
                        {groupOptions.map((g) => (
                          <SelectItem key={`group:${g.location.id}`} value={`group:${g.location.id}`}>
                            {g.location.name} (Group · {g.memberSites.length}{" "}
                            {g.memberSites.length === 1 ? "site" : "sites"})
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    )}

                    {individualSites.length > 0 && (
                      <SelectGroup>
                        {groupOptions.length > 0 && <SelectLabel>Individual Sites</SelectLabel>}
                        {individualSites.map((s) => (
                          <SelectItem key={s.id} value={s.id}>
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

                {isMultiDaySelected && selectedGroupOption && !isNotDone && (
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
                    <span className="font-semibold">
                      {/^team\b/i.test(activeTeam.name.trim()) ? activeTeam.name.trim() : `Team ${activeTeam.name.trim()}`}
                    </span>
                    {teamPartners.length > 0 ? (
                      <span className="ml-1 text-muted-foreground">
                        · Clean with: <strong className="text-foreground">{teamPartners.join(", ")}</strong>
                      </span>
                    ) : (
                      <span className="ml-1 text-muted-foreground">(Solo assignment)</span>
                    )}
                  </div>
                </div>
              )}

              {previousLog && (
                <div className="p-2.5 rounded-lg bg-muted/40 border text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <span className="font-medium">Last Cleaned Date</span>
                    <span className="font-mono font-semibold text-foreground">
                      {previousLog.performed_at ? formatDate(previousLog.performed_at) : "Never"}
                    </span>
                  </div>
                  {previousLog.remarks && (
                    <div className="text-[11px] text-muted-foreground pt-1 border-t border-border/60 leading-snug">
                      <span className="font-medium text-foreground">Previous Remark: </span>
                      <span>{previousLog.remarks}</span>
                    </div>
                  )}
                </div>
              )}

              {/* Cleaning Outcome Toggle: Completed vs Attempted / Not Done */}
              <div className="space-y-2">
                <Label>
                  Cleaning Outcome <span className="text-red-500">*</span>
                </Label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setForm((f) => ({ ...f, attemptStatus: "completed" }))}
                    className={`p-2.5 rounded-lg border text-left transition-colors ${
                      !isNotDone
                        ? "bg-emerald-600 text-white border-emerald-600 font-semibold"
                        : "bg-background text-foreground hover:bg-muted"
                    }`}
                  >
                    <div className="text-xs">Cleaning Completed</div>
                    <div className={`text-[10px] ${!isNotDone ? "text-emerald-100" : "text-muted-foreground"}`}>
                      Safety, Before &amp; After photos
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setForm((f) => ({ ...f, attemptStatus: "attempted_not_completed" }))}
                    className={`p-2.5 rounded-lg border text-left transition-colors ${
                      isNotDone
                        ? "bg-amber-600 text-white border-amber-600 font-semibold"
                        : "bg-background text-foreground hover:bg-muted"
                    }`}
                  >
                    <div className="text-xs">Not Done (Attempted)</div>
                    <div className={`text-[10px] ${isNotDone ? "text-amber-100" : "text-muted-foreground"}`}>
                      Log reason + site photo proof
                    </div>
                  </button>
                </div>
              </div>

              {isNotDone ? (
                <>
                  <div className="space-y-2">
                    <Label>
                      Reason Cleaning Could Not Be Done <span className="text-red-500">*</span>
                    </Label>
                    <Select
                      value={form.notDoneReason}
                      onValueChange={(v) => setForm((f) => ({ ...f, notDoneReason: v }))}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Select reason" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="Roof Access Locked / Denied">Roof Access Locked / Denied</SelectItem>
                        <SelectItem value="No Water Supply Available">No Water Supply Available</SelectItem>
                        <SelectItem value="Heavy Rain / Unsafe Weather">Heavy Rain / Unsafe Weather</SelectItem>
                        <SelectItem value="Client Requested Reschedule">Client Requested Reschedule</SelectItem>
                        <SelectItem value="Site Under Maintenance / Construction">
                          Site Under Maintenance / Construction
                        </SelectItem>
                        <SelectItem value="Electrical / Safety Hazard">Electrical / Safety Hazard</SelectItem>
                        <SelectItem value="Other">Other</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <CleaningPhotoUploader
                    label="Evidence Photos (Site / Reason Proof)"
                    required
                    kind="before"
                    category="cleaning"
                    siteId={selectedUploadSiteId}
                    orgId={selectedUploadOrgId}
                    photos={form.attemptEvidence}
                    onChange={(next) => setForm((f) => ({ ...f, attemptEvidence: next }))}
                    sb={sb}
                    requiredHint="Required: Upload at least 1 photo showing why cleaning could not be performed"
                  />
                </>
              ) : (
                <>
                  <CleaningPhotoUploader
                    label="Safety Gear Photos"
                    required
                    kind="safety"
                    category="cleaning"
                    siteId={selectedUploadSiteId}
                    orgId={selectedUploadOrgId}
                    photos={form.safety}
                    onChange={(next) => setForm((f) => ({ ...f, safety: next }))}
                    sb={sb}
                    requiredHint="Required: Upload at least 1 photo of safety gear (multiple allowed)"
                  />

                  <CleaningPhotoUploader
                    label="Before Cleaning Photos"
                    required
                    kind="before"
                    category="cleaning"
                    siteId={selectedUploadSiteId}
                    orgId={selectedUploadOrgId}
                    photos={form.before}
                    onChange={(next) => setForm((f) => ({ ...f, before: next }))}
                    sb={sb}
                    requiredHint="Required: Upload at least 1 photo of panels before cleaning (multiple allowed)"
                  />

                  <CleaningPhotoUploader
                    label="After Cleaning Photos"
                    required
                    kind="after"
                    category="cleaning"
                    siteId={selectedUploadSiteId}
                    orgId={selectedUploadOrgId}
                    photos={form.after}
                    onChange={(next) => setForm((f) => ({ ...f, after: next }))}
                    sb={sb}
                    requiredHint="Required: Upload at least 1 photo of panels after cleaning (multiple allowed)"
                  />
                </>
              )}

              <div className="space-y-2">
                <Label>Damage Observed? (Optional)</Label>

                <Select
                  value={form.damageObserved ? "yes" : "no"}
                  onValueChange={(v) => setForm({ ...form, damageObserved: v === "yes" })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>

                  <SelectContent>
                    <SelectItem value="no">No</SelectItem>
                    <SelectItem value="yes">Yes</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {form.damageObserved && (
                <>
                  <div className="space-y-2">
                    <Label>Type of Damage</Label>

                    <Select
                      value={form.damageType}
                      onValueChange={(v) => setForm({ ...form, damageType: v })}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Select issue" />
                      </SelectTrigger>

                      <SelectContent>
                        <SelectItem value="broken_panel">Broken Panel</SelectItem>
                        <SelectItem value="broken_wire">Broken Wire</SelectItem>
                        <SelectItem value="rusting">Rusting</SelectItem>
                        <SelectItem value="beehive">Beehive</SelectItem>
                        <SelectItem value="unsafe_access">Unsafe Access</SelectItem>
                        <SelectItem value="other">Other</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <CleaningPhotoUploader
                    label="Damage Photos"
                    kind="damage"
                    category="cleaning"
                    siteId={selectedUploadSiteId}
                    orgId={selectedUploadOrgId}
                    photos={form.damagePhoto}
                    onChange={(next) => setForm((f) => ({ ...f, damagePhoto: next }))}
                    sb={sb}
                    optionalHint="Optional: Upload one or more photos of observed damage"
                  />
                </>
              )}

              <div className="space-y-2">
                <Label>
                  Remarks {isNotDone && <span className="text-red-500">*</span>}
                </Label>

                <Textarea
                  placeholder={
                    isNotDone
                      ? "Explain clearly why cleaning could not be completed (e.g., terrace gate locked, security contact unavailable)..."
                      : "Add site observations..."
                  }
                  value={form.remarks}
                  onChange={(e) => setForm({ ...form, remarks: e.target.value })}
                />
              </div>
            </div>

            <DialogFooter className="flex flex-col gap-2 sm:flex-col pt-4 border-t">
              <Button
                data-testid="cleaning-submit"
                onClick={submit}
                disabled={!isFormValid || submitting}
                className={`w-full ${isNotDone ? "bg-amber-600 hover:bg-amber-700 text-white" : ""}`}
              >
                {submitting
                  ? "Submitting..."
                  : isNotDone
                  ? "Log Cleaning Attempted (Not Complete)"
                  : "Log Cleaning"}
              </Button>
              {!isFormValid && (
                <p className="text-xs text-center text-muted-foreground">
                  {!hasValidGps
                    ? "GPS location is mandatory — please allow location access on your device and wait for GPS lock to submit."
                    : isNotDone
                    ? "Site selection, GPS lock, reason, remarks, and at least 1 evidence photo are mandatory."
                    : "Site selection, GPS lock, and at least 1 photo in each category (Safety, Before, After) are mandatory to enable submission."}
                </p>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
