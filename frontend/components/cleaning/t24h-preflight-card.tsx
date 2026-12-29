"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CheckCircle2, Clock, Copy, RefreshCw, ArrowLeftRight, Phone, ShieldCheck } from "lucide-react";
import { toast } from "sonner";

interface PreFlightVisit {
  id: string;
  scheduled_date: string;
  status: string;
  pre_visit_confirmed?: boolean;
  pre_visit_confirmed_at?: string | null;
  assigned_team_id?: string | null;
  site_id?: string | null;
  cleaning_location_id?: string | null;
  sites?: { id: string; name: string; location?: string; gate_contact_name?: string | null; gate_contact_phone?: string | null } | null;
  cleaning_locations?: { id: string; name: string; address?: string; gate_contact_name?: string | null; gate_contact_phone?: string | null } | null;
  technician_teams?: { id: string; name: string } | null;
}

function getTomorrowIST(): string {
  const IST_OFFSET_MS = 5.5 * 3600_000;
  return new Date(Date.now() + IST_OFFSET_MS + 86400_000).toISOString().slice(0, 10);
}

export function T24hPreFlightCard({ compact = false }: { compact?: boolean }) {
  const sb = createClient();
  const [visits, setVisits] = useState<PreFlightVisit[]>([]);
  const [standbyVisits, setStandbyVisits] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const tomorrowStr = getTomorrowIST();

  async function loadPreFlight() {
    setLoading(true);
    try {
      const [tomRes, standbyRes] = await Promise.all([
        sb
          .from("cleaning_visits")
          .select(
            "id, scheduled_date, status, pre_visit_confirmed, pre_visit_confirmed_at, assigned_team_id, site_id, cleaning_location_id, sites(id, name, location, gate_contact_name, gate_contact_phone), cleaning_locations(id, name, address, gate_contact_name, gate_contact_phone), technician_teams(id, name)"
          )
          .eq("scheduled_date", tomorrowStr)
          .in("status", ["planned", "approved", "published"])
          .order("created_at", { ascending: true }),
        sb
          .from("cleaning_visits")
          .select("id, site_id, cleaning_location_id, target_due_date, scheduled_date, status, sites(id, name, is_standby_eligible), cleaning_locations(id, name, is_standby_eligible)")
          .in("status", ["required", "unscheduled", "planned"])
          .neq("scheduled_date", tomorrowStr)
          .limit(40),
      ]);

      setVisits((tomRes.data as any[]) ?? []);
      const eligibleStandbys = ((standbyRes.data as any[]) ?? []).filter(
        (v) => v.sites?.is_standby_eligible || v.cleaning_locations?.is_standby_eligible
      );
      setStandbyVisits(eligibleStandbys);
    } catch (err) {
      console.error("[T24hPreFlightCard] load error:", err);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadPreFlight();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleToggleConfirm(visit: PreFlightVisit) {
    setBusyId(visit.id);
    try {
      const res = await fetch("/api/cleaning/pre-confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visitId: visit.id, confirmed: !visit.pre_visit_confirmed }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error || "Failed to update confirmation");
        return;
      }
      toast.success(visit.pre_visit_confirmed ? "Marked unconfirmed" : "Pre-flight access confirmed");
      loadPreFlight();
    } finally {
      setBusyId(null);
    }
  }

  function handleCopyWhatsApp(visit: PreFlightVisit) {
    const siteName = visit.cleaning_locations?.name || visit.sites?.name || "Solar Site";
    const contactName = visit.cleaning_locations?.gate_contact_name || visit.sites?.gate_contact_name || "Team";
    const msg = `Hello ${contactName}, this is Solar Assist O&M. Our cleaning crew is scheduled for *${siteName}* tomorrow (${visit.scheduled_date}). Please confirm gate & rooftop water access is available so our crew arrives on time.`;
    navigator.clipboard.writeText(msg).then(
      () => toast.success(`WhatsApp reminder copied for ${siteName}`),
      () => toast.error("Unable to copy to clipboard")
    );
  }

  async function handleSwapWithStandby(visit: PreFlightVisit) {
    const replacement = standbyVisits[0];
    if (!replacement) {
      toast.error("No standby-eligible site visits available to swap. Mark sites as Standby-Eligible in Location Groups or Site Policies.");
      return;
    }
    setBusyId(visit.id);
    try {
      const res = await fetch("/api/cleaning/reroute-standby", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          standbyVisitId: replacement.id,
          blockedVisitId: visit.id,
          teamId: visit.assigned_team_id || null,
        }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(d.error || "Failed to swap with standby");
        return;
      }
      toast.success(`Swapped in standby site: ${d.siteName || "Standby Site"}`);
      loadPreFlight();
    } finally {
      setBusyId(null);
    }
  }

  const confirmedCount = visits.filter((v) => v.pre_visit_confirmed).length;
  const unconfirmedCount = visits.length - confirmedCount;

  return (
    <Card className="border-amber-500/30 bg-amber-50/20 dark:bg-amber-950/10 shadow-sm">
      <CardHeader className={compact ? "py-3 px-4" : "pb-3"}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-sm font-bold flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-amber-600" />
              T-24h Pre-Flight Check ({tomorrowStr})
            </CardTitle>
            <CardDescription className="text-xs mt-0.5">
              Verify gate &amp; water access before crews roll out tomorrow.
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20 text-[11px]">
              {confirmedCount} Confirmed
            </Badge>
            <Badge variant="outline" className="bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/20 text-[11px]">
              {unconfirmedCount} Pending
            </Badge>
            <Button variant="ghost" size="icon" className="h-7 w-7" onClick={loadPreFlight} disabled={loading} title="Refresh">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className={compact ? "pt-0 pb-3 px-4" : "pt-0"}>
        {loading && visits.length === 0 ? (
          <div className="text-xs text-muted-foreground py-2">Loading tomorrow&apos;s scheduled visits...</div>
        ) : visits.length === 0 ? (
          <div className="text-xs text-muted-foreground py-2">
            No cleaning visits scheduled for tomorrow ({tomorrowStr}).
          </div>
        ) : (
          <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
            {visits.map((v) => {
              const name = v.cleaning_locations?.name || v.sites?.name || "Scheduled Site";
              const phone = v.cleaning_locations?.gate_contact_phone || v.sites?.gate_contact_phone;
              const isBusy = busyId === v.id;
              return (
                <div
                  key={v.id}
                  className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg border bg-card text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 font-semibold text-foreground">
                      {v.pre_visit_confirmed ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                      ) : (
                        <Clock className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                      )}
                      <span className="truncate">{name}</span>
                      {v.technician_teams?.name && (
                        <Badge variant="secondary" className="text-[10px] shrink-0">
                          {v.technician_teams.name}
                        </Badge>
                      )}
                    </div>
                    {phone && (
                      <div className="text-[11px] text-muted-foreground flex items-center gap-1 mt-0.5">
                        <Phone className="h-3 w-3" /> {phone}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="sm"
                      variant={v.pre_visit_confirmed ? "outline" : "default"}
                      className="h-7 text-[11px] px-2"
                      disabled={isBusy}
                      onClick={() => handleToggleConfirm(v)}
                    >
                      {v.pre_visit_confirmed ? "Confirmed ✓" : "Mark Confirmed"}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-[11px] px-2 gap-1"
                      onClick={() => handleCopyWhatsApp(v)}
                    >
                      <Copy className="h-3 w-3" /> Copy WhatsApp Reminder
                    </Button>
                    {!v.pre_visit_confirmed && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-[11px] px-2 gap-1 text-amber-700 border-amber-300 hover:bg-amber-50"
                        disabled={isBusy}
                        onClick={() => handleSwapWithStandby(v)}
                      >
                        <ArrowLeftRight className="h-3 w-3" /> Swap With Standby
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
