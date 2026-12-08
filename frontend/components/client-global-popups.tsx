"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/client";
import { toast } from "sonner";
import { CheckCircle2, AlertTriangle, CalendarCheck } from "lucide-react";
import { formatDateTime } from "@/lib/utils";
import { CleaningEvidenceLinks } from "@/components/cleaning-evidence-links";
import { getTodayIST, toDateIST, diffCalendarDays, isWithinAdvanceWindow } from "@/lib/cleaning-schedule-sync";

export function ClientGlobalPopups({ events }: { events: any[] }) {
  const router = useRouter();
  const sb = createClient();
  const [pendingEvents, setPendingEvents] = useState<any[]>([]);
  const [dismissedKeys, setDismissedKeys] = useState<Set<string>>(new Set());
  const [closedForSession, setClosedForSession] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    const todayStr = getTodayIST();
    // Rules:
    // 1. Scheduled cleaning pop-ups ONLY appear 0..2 days in advance (today, tomorrow, or 2 days prior),
    //    NEVER for 3+ days out (e.g. 7 days later), and stop showing once acknowledged/approved.
    // 2. Completed cleaning pop-ups ONLY appear if completed TODAY (IST); past historical cleanings
    //    never pop up (they remain viewable in the Cleaning History / Field Work & Evidence section).
    const unacknowledged = events
      .filter((e) => {
        if (e.actionableStatus !== "pending") return false;
        const key = `${e.actionable}:${e.actionableId}`;
        if (dismissedKeys.has(key)) return false;
        if (e.actionable === "cleaning_ack") {
          return toDateIST(e.timestamp) === todayStr;
        }
        if (e.actionable === "cleaning_schedule_ack") {
          const schDateStr = e.actionableContext?.scheduled_date || e.timestamp;
          const targetStr = (schDateStr || "").slice(0, 10);
          return isWithinAdvanceWindow(targetStr, 2, todayStr);
        }
        return false;
      })
      // Show scheduled cleaning notices first, then today's completed cleanings
      .sort((a, b) => {
        if (a.actionable === b.actionable) return 0;
        return a.actionable === "cleaning_schedule_ack" ? -1 : 1;
      });
    setPendingEvents(unacknowledged);
  }, [events, dismissedKeys]);

  if (!mounted || closedForSession || pendingEvents.length === 0) {
    return null;
  }

  const currentEvent = pendingEvents[0];
  const isSchedule = currentEvent.actionable === "cleaning_schedule_ack";
  const noticeMode: "society_approval" | "resident_info" | "owner_ack" =
    currentEvent.actionableContext?.noticeMode || "owner_ack";
  const societyName: string | undefined = currentEvent.actionableContext?.societyName;
  const schDateStr = currentEvent.actionableContext?.scheduled_date || currentEvent.timestamp;
  const todayStr = getTodayIST();
  const targetStr = (schDateStr || "").slice(0, 10);
  const diffDays = diffCalendarDays(targetStr, todayStr);

  const dayTag =
    diffDays === 0
      ? "Scheduled Today"
      : diffDays === 1
      ? "Scheduled Tomorrow"
      : "Notice: 2 Days in Advance";

  const noticeBadgeText = isSchedule
    ? noticeMode === "society_approval"
      ? `Society Approval · ${dayTag}`
      : noticeMode === "resident_info"
      ? `Society Cleaning Notice · ${dayTag}`
      : dayTag
    : noticeMode === "resident_info"
    ? "Cleaning Completed · Evidence Log"
    : "Service Completed";

  async function handleAcknowledge() {
    setSubmitting(true);
    try {
      const res = await fetch("/api/cleaning/acknowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          actionId: currentEvent.actionableId,
          isSchedule,
          entityType: currentEvent.actionableContext?.entityType,
          noticeMode,
        }),
      });

      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || "Failed to acknowledge");
      }

      toast.success(
        noticeMode === "society_approval"
          ? "Society cleaning access approved"
          : noticeMode === "resident_info"
          ? "Notice dismissed"
          : isSchedule
          ? "Cleaning schedule acknowledged"
          : "Completed cleaning visit acknowledged"
      );
      
      // Mark dismissed immediately so popup disappears cleanly and never flashes back during refresh
      const dismissedKey = `${currentEvent.actionable}:${currentEvent.actionableId}`;
      setDismissedKeys((prev) => {
        const next = new Set(prev);
        next.add(dismissedKey);
        return next;
      });
      setPendingEvents((prev) => prev.filter((ev) => `${ev.actionable}:${ev.actionableId}` !== dismissedKey));
      router.refresh();
    } catch (e: any) {
      console.error("Acknowledge error:", e);
      toast.error(e.message || "Failed to acknowledge");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={true} onOpenChange={(open) => { if (!open) setClosedForSession(true); }}>
      <DialogContent className="max-w-md bg-card border shadow-2xl">
        <DialogHeader>
          <div className="flex items-center justify-between gap-2 mb-1 pr-6">
            <span className={`text-[11px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full ${
              isSchedule ? "bg-blue-500/10 text-blue-600 dark:text-blue-400" : "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
            }`}>
              {noticeBadgeText}
            </span>
            <span className="text-xs text-muted-foreground font-mono">
              {pendingEvents.length > 1 ? `1 of ${pendingEvents.length}` : "Solar Assist Care"}
            </span>
          </div>
          <DialogTitle className="flex items-center gap-2 text-xl font-display">
            {isSchedule ? <CalendarCheck className="h-6 w-6 text-blue-500" /> : <CheckCircle2 className="h-6 w-6 text-emerald-500" />}
            {isSchedule
              ? noticeMode === "society_approval"
                ? `Approve ${societyName || "Society"} Cleaning`
                : noticeMode === "resident_info"
                ? diffDays === 0
                  ? "Society Cleaning Planned Today"
                  : "Society Cleaning Planned"
                : diffDays === 0
                ? "Solar Panel Cleaning Scheduled Today"
                : diffDays === 1
                ? "Solar Panel Cleaning Scheduled Tomorrow"
                : "Solar Panel Cleaning Scheduled"
              : "Solar Panel Cleaning Completed"}
          </DialogTitle>
          <DialogDescription>
            {isSchedule
              ? noticeMode === "society_approval"
                ? "Please confirm rooftop & water access for the scheduled collective society panel cleaning. Individual residents will automatically receive informational notices."
                : noticeMode === "resident_info"
                ? `Informational notice for your installation: collective solar panel cleaning is planned for ${societyName || "your society"}. Society access is coordinated centrally — no approval is needed from you.`
                : diffDays === 0
                ? "We have scheduled solar panel cleaning at your site today. Power generation remains active during cleaning."
                : "Routine preventive panel washing is scheduled for your site shortly. Power generation remains active during cleaning."
              : noticeMode === "resident_info"
              ? "Your solar panels were cleaned as part of the society cleaning cycle. Review the photographic service proof below."
              : "Your solar modules have been washed and inspected by our certified crew."}
          </DialogDescription>
        </DialogHeader>
        
        <div className="space-y-4 text-sm mt-2">
          <div className="bg-muted/70 p-4 rounded-xl border border-border/60 space-y-2">
            <div className="font-semibold text-foreground text-sm flex items-center justify-between">
              <span>{currentEvent.title}</span>
              {currentEvent.actionableContext?.site_name && (
                <span className="text-xs text-muted-foreground font-normal">{currentEvent.actionableContext.site_name}</span>
              )}
            </div>
            <div className="text-xs text-muted-foreground leading-relaxed">{currentEvent.description}</div>
            
            {isSchedule && currentEvent.actionableContext?.scheduled_date && (
              <div className="mt-2 text-xs font-medium text-blue-600 dark:text-blue-400 bg-blue-500/10 border border-blue-500/20 px-2.5 py-1.5 rounded-lg flex items-center justify-between">
                <span>Target Cleaning Date:</span>
                <span className="font-mono font-bold">{currentEvent.actionableContext.scheduled_date}</span>
              </div>
            )}
            
            {!isSchedule && (
              <div className="mt-2 text-xs text-muted-foreground font-mono bg-background/50 px-2.5 py-1 rounded">
                Completed on: {formatDateTime(currentEvent.timestamp)}
              </div>
            )}
          </div>

          {!isSchedule && currentEvent.actionableContext?.damage_observed && (
            <div className="bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-400 p-4 rounded-xl">
              <div className="flex items-center gap-2 font-semibold text-xs">
                <AlertTriangle className="h-4 w-4" />
                Damage / Condition Observation Note
              </div>
              <div className="mt-1.5 text-xs leading-relaxed">
                {currentEvent.actionableContext.damage_type || "A potential surface or roof issue was recorded during the cleaning inspection."}
              </div>
              {currentEvent.actionableContext.remarks && (
                <div className="mt-2 text-xs italic bg-background/50 p-2 rounded border border-amber-500/20">
                  &quot;{currentEvent.actionableContext.remarks}&quot;
                </div>
              )}
            </div>
          )}

          {!isSchedule && (
            <div>
              <div className="font-semibold text-xs uppercase tracking-wider text-muted-foreground mb-2">Service Proof Evidence</div>
              <CleaningEvidenceLinks
                safetyPhotoUrl={currentEvent.safety_photo_url}
                beforePhotoUrl={currentEvent.before_photo_url}
                afterPhotoUrl={currentEvent.after_photo_url}
                damagePhotoUrl={currentEvent.damage_photo_url}
                damageObserved={currentEvent.actionableContext?.damage_observed}
                damageType={currentEvent.actionableContext?.damage_type}
                remarks={currentEvent.actionableContext?.remarks}
              />
            </div>
          )}
        </div>

        <DialogFooter className="mt-6">
          <Button onClick={handleAcknowledge} disabled={submitting} className="w-full h-11 text-sm font-semibold shadow-md">
            {submitting
              ? "Processing..."
              : noticeMode === "society_approval"
              ? "Approve Society Cleaning Access"
              : noticeMode === "resident_info"
              ? "Got It"
              : isSchedule
              ? "Acknowledge Cleaning Schedule"
              : "Acknowledge Cleaning Completed"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
