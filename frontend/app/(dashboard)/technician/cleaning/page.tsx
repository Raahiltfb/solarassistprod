"use client";

import { useSearchParams, useRouter } from "next/navigation";
import { useEffect, useState, Suspense } from "react";
import { createClient } from "@/lib/supabase/client";

import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Camera, Calendar, Users, Navigation, MapPin, ShieldCheck, X } from "lucide-react";
import { toast } from "sonner";

import { getTodayIST, diffCalendarDays, toDateIST } from "@/lib/cleaning-schedule-sync";
import { CleaningLogDialog } from "@/components/cleaning/cleaning-log-dialog";

function CleaningFormContent() {
  const sb = createClient();
  const searchParams = useSearchParams();
  const router = useRouter();

  const queryWoId = searchParams.get("work_order_id");
  const querySiteId = searchParams.get("site_id");

  const [open, setOpen] = useState(Boolean(queryWoId));
  const [selectedSiteId, setSelectedSiteId] = useState<string>(querySiteId || "");
  const [targetWo, setTargetWo] = useState<any | null>(null);
  const [currentUser, setCurrentUser] = useState<any | null>(null);
  const [teamsMap, setTeamsMap] = useState<
    Map<string, { id: string; name: string; color: string; members: Array<{ id: string; name: string }> }>
  >(new Map());
  const [siteTeamMap, setSiteTeamMap] = useState<Map<string, string>>(new Map());
  const [locationTeamMap, setLocationTeamMap] = useState<Map<string, string>>(new Map());
  const [myScheduledJobs, setMyScheduledJobs] = useState<any[]>([]);
  const [standbyPivotOffer, setStandbyPivotOffer] = useState<{
    blockedVisitId: string | null;
    rescheduledSpilloverDate: string | null;
    standbyOptions: any[];
  } | null>(null);
  const [acceptingStandbyId, setAcceptingStandbyId] = useState<string | null>(null);

  async function handleAcceptStandby(candidate: any) {
    setAcceptingStandbyId(candidate.visit_id);
    try {
      const res = await fetch("/api/cleaning/reroute-standby", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          standbyVisitId: candidate.visit_id,
          blockedVisitId: standbyPivotOffer?.blockedVisitId || null,
          teamId: activeTeamId || null,
          distanceKm: candidate.distance_km,
          estimatedTravelMins: candidate.estimated_travel_mins,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Failed to accept standby site");
        return;
      }
      toast.success(`Dispatched to standby site: ${candidate.name}`);
      setStandbyPivotOffer(null);
      loadScheduledJobs();
      if (typeof candidate.latitude === "number" && typeof candidate.longitude === "number") {
        window.open(
          `https://www.google.com/maps/dir/?api=1&destination=${candidate.latitude},${candidate.longitude}`,
          "_blank",
          "noopener,noreferrer"
        );
      }
    } finally {
      setAcceptingStandbyId(null);
    }
  }

  async function loadScheduledJobs() {
    const { data } = await sb.auth.getUser();
    const user = data.user;
    setCurrentUser(user);
    if (!user) return;

    const todayStr = getTodayIST();
    const { data: myTeams } = await sb
      .from("technician_team_members")
      .select("team_id")
      .eq("technician_id", user.id);
    const myTeamIds = (myTeams || []).map((t: any) => t.team_id).filter(Boolean);
    const woOr =
      myTeamIds.length > 0
        ? `technician_id.eq.${user.id},team_id.in.(${myTeamIds.join(",")})`
        : `technician_id.eq.${user.id}`;

    const { data: wos } = await sb
      .from("work_orders")
      .select("*, sites(id, name, location, cleaning_location_id, last_cleaned_on)")
      .eq("type", "cleaning")
      .or(woOr)
      .in("status", ["scheduled", "en_route", "in_progress"])
      .order("scheduled_date", { ascending: true });

    const relevant = (wos || [])
      .filter((w: any) => {
        if (!w.scheduled_date) return false;
        const schYmd = String(w.scheduled_date).slice(0, 10);
        if (w.sites?.last_cleaned_on && toDateIST(w.sites.last_cleaned_on) >= schYmd) {
          return false;
        }
        const d = diffCalendarDays(w.scheduled_date, todayStr);
        return d >= 0 && d <= 2;
      })
      .map((w: any) => ({
        ...w,
        daysUntil: diffCalendarDays(w.scheduled_date, todayStr),
      }));
    setMyScheduledJobs(relevant);
  }

  useEffect(() => {
    loadScheduledJobs();

    Promise.all([
      sb.from("technician_teams").select("id, name, color_code"),
      sb.from("technician_team_members").select("team_id, technician_id, profiles(id, full_name, username)"),
      sb
        .from("cleaning_visits")
        .select("site_id, cleaning_location_id, assigned_team_id, team_id, scheduled_date")
        .in("status", ["published", "planned", "approved"]),
    ]).then(([teamsRes, membersRes, visitsRes]) => {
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
    });

    if (querySiteId) {
      setSelectedSiteId(querySiteId);
    }
    if (queryWoId) {
      setOpen(true);
      sb.from("work_orders")
        .select("*, sites(*), technician_teams(*)")
        .eq("id", queryWoId)
        .single()
        .then(({ data }) => {
          if (data) setTargetWo(data);
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [querySiteId, queryWoId]);

  const activeTeamId = (() => {
    if (targetWo?.team_id) return targetWo.team_id;
    if (!selectedSiteId) return null;
    if (selectedSiteId.startsWith("group:")) {
      return locationTeamMap.get(selectedSiteId.slice(6)) || null;
    }
    return siteTeamMap.get(selectedSiteId) || null;
  })();
  const activeTeam = activeTeamId ? teamsMap.get(activeTeamId) : null;
  const teamPartners = activeTeam
    ? activeTeam.members.filter((m) => m.id !== currentUser?.id).map((m) => m.name)
    : [];

  return (
    <div className="p-4 space-y-4 max-w-xl mx-auto">
      <div>
        <h1 className="text-2xl font-semibold">Technician Cleaning</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Log completed cleanings and report site issues.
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
                  <>
                    You are cleaning this site with:{" "}
                    <strong className="text-foreground">{teamPartners.join(", ")}</strong>
                  </>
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
              <span className="text-[11px] font-mono text-muted-foreground">
                {myScheduledJobs.length} assigned
              </span>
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
                        <span
                          className={`font-semibold ${
                            isToday
                              ? "text-emerald-600 dark:text-emerald-400"
                              : "text-blue-600 dark:text-blue-400"
                          }`}
                        >
                          {isToday
                            ? "Today"
                            : job.daysUntil === 1
                            ? "Tomorrow"
                            : `In ${job.daysUntil} days`}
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
                          setSelectedSiteId(targetVal || "");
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

      {standbyPivotOffer && standbyPivotOffer.standbyOptions.length > 0 && (
        <Card className="border-emerald-500/50 bg-emerald-50/70 dark:bg-emerald-950/30 shadow-md">
          <CardContent className="p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                  <ShieldCheck className="h-4 w-4" />
                  Nearest Pre-Approved Standby Site (≤ 6 km)
                </div>
                {standbyPivotOffer.rescheduledSpilloverDate && (
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Blocked site moved to Spillover Buffer ({standbyPivotOffer.rescheduledSpilloverDate}). Pivot now to save the day:
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setStandbyPivotOffer(null)}
                className="text-muted-foreground hover:text-foreground p-1"
                aria-label="Dismiss standby suggestion"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2">
              {standbyPivotOffer.standbyOptions.map((opt, idx) => (
                <div
                  key={opt.visit_id}
                  className="p-3 rounded-lg bg-card border flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5 font-semibold text-sm text-foreground">
                      {idx === 0 && (
                        <Badge className="bg-emerald-600 text-white text-[10px] px-1.5 py-0">
                          Closest
                        </Badge>
                      )}
                      <span className="truncate">{opt.name}</span>
                    </div>
                    <div className="text-xs text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
                        <MapPin className="h-3 w-3" /> {opt.distance_km} km (~{opt.estimated_travel_mins}m drive)
                      </span>
                      <span>·</span>
                      <span>Est. {opt.estimated_cleaning_mins}m wash</span>
                      {opt.corridor_tag && (
                        <>
                          <span>·</span>
                          <span>{opt.corridor_tag}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    className="bg-emerald-600 hover:bg-emerald-700 text-white gap-1.5 shrink-0"
                    disabled={acceptingStandbyId === opt.visit_id}
                    onClick={() => handleAcceptStandby(opt)}
                  >
                    <Navigation className="h-3.5 w-3.5" />
                    {acceptingStandbyId === opt.visit_id ? "Dispatching..." : "Accept & Navigate"}
                  </Button>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <CleaningLogDialog
        open={open}
        onOpenChange={setOpen}
        initialSiteId={selectedSiteId}
        workOrderId={targetWo?.id || queryWoId || null}
        targetWo={targetWo}
        trigger={
          <Button className="w-full h-12 text-base">
            <Camera className="h-4 w-4 mr-2" />
            Log Cleaning
          </Button>
        }
        onSubmitted={(result) => {
          loadScheduledJobs();
          if (result?.standbyOptions && result.standbyOptions.length > 0) {
            setStandbyPivotOffer({
              blockedVisitId: result.blockedVisitId || null,
              rescheduledSpilloverDate: result.rescheduledSpilloverDate || null,
              standbyOptions: result.standbyOptions,
            });
            return;
          }
          if (queryWoId) {
            router.push(`/technician/route`);
          }
        }}
      />
    </div>
  );
}

export default function TechnicianCleaningPage() {
  return (
    <Suspense
      fallback={
        <div className="p-8 text-center text-muted-foreground animate-pulse">
          Loading cleaning form...
        </div>
      }
    >
      <CleaningFormContent />
    </Suspense>
  );
}
