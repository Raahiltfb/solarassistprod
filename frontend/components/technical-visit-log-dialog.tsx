"use client";

import React, { useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { CleaningPhotoUploader } from "@/components/cleaning-photo-uploader";
import { getTodayIST } from "@/lib/cleaning-schedule-sync";
import { toast } from "sonner";
import {
  Wrench,
  Calendar,
  MapPin,
  Loader2,
  Eye,
  EyeOff,
  CheckCircle2,
  Zap,
} from "lucide-react";

const VISIT_CATEGORIES = [
  { label: "Fault Resolution & Repair", type: "maintenance" },
  { label: "String / DCDB / Isolator Work", type: "maintenance" },
  { label: "Inverter Servicing / Reset / Replacement", type: "maintenance" },
  { label: "Logger / Wi-Fi / Communication Fix", type: "maintenance" },
  { label: "Preventive Technical Inspection", type: "inspection" },
  { label: "Alarm / Telemetry Investigation", type: "alarm_investigation" },
  { label: "Earthing / ACDB / Safety Check", type: "inspection" },
] as const;

export interface TechnicalVisitLogDialogProps {
  trigger?: React.ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  initialSiteId?: string;
  initialSiteName?: string;
  initialInverterId?: string | null;
  initialInverterLabel?: string | null;
  initialTicketId?: string | null;
  initialTitle?: string;
  onSubmitted?: () => void;
}

export function TechnicalVisitLogDialog({
  trigger,
  open: controlledOpen,
  onOpenChange,
  initialSiteId = "",
  initialSiteName,
  initialInverterId = null,
  initialInverterLabel = null,
  initialTicketId = null,
  initialTitle = "",
  onSubmitted,
}: TechnicalVisitLogDialogProps) {
  const sb = useMemo(() => createClient(), []);
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen !== undefined ? controlledOpen : internalOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };

  const [sites, setSites] = useState<Array<{ id: string; name: string; location?: string }>>([]);
  const [inverters, setInverters] = useState<Array<{ id: string; serial_number: string; model?: string; site_id: string }>>([]);
  const [openTickets, setOpenTickets] = useState<Array<{ id: string; title: string; site_id: string; status: string }>>([]);
  const [loadingMeta, setLoadingMeta] = useState(false);

  const [siteId, setSiteId] = useState(initialSiteId);
  const [inverterId, setInverterId] = useState(initialInverterId || "none");
  const [ticketId, setTicketId] = useState(initialTicketId || "none");
  const [visitDate, setVisitDate] = useState(getTodayIST());
  const [visitCategory, setVisitCategory] = useState<string>(VISIT_CATEGORIES[0].label);
  const [title, setTitle] = useState(initialTitle);
  const [workDone, setWorkDone] = useState("");
  const [partsReplaced, setPartsReplaced] = useState("");
  const [equipmentObservations, setEquipmentObservations] = useState("");
  const [followUpRecommendation, setFollowUpRecommendation] = useState("");
  const [dcVoltage, setDcVoltage] = useState("");
  const [acVoltage, setAcVoltage] = useState("");
  const [stringCurrent, setStringCurrent] = useState("");
  const [beforePhotos, setBeforePhotos] = useState<string[]>([]);
  const [afterPhotos, setAfterPhotos] = useState<string[]>([]);
  const [visibleToClient, setVisibleToClient] = useState(true);
  const [resolveLinkedTicket, setResolveLinkedTicket] = useState(true);
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [capturingGps, setCapturingGps] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (initialSiteId) setSiteId(initialSiteId);
    if (initialInverterId) setInverterId(initialInverterId);
    if (initialTicketId) setTicketId(initialTicketId);
    if (initialTitle && !title) setTitle(initialTitle);

    let cancelled = false;
    setLoadingMeta(true);
    Promise.all([
      sb.from("sites").select("id, name, location").order("name"),
      sb.from("inverters").select("id, serial_number, model, site_id").order("serial_number"),
      sb
        .from("tickets")
        .select("id, title, site_id, status")
        .not("status", "in", "(resolved,closed)")
        .order("created_at", { ascending: false })
        .limit(100),
    ])
      .then(([sRes, iRes, tRes]) => {
        if (cancelled) return;
        setSites((sRes.data ?? []) as any);
        setInverters((iRes.data ?? []) as any);
        setOpenTickets((tRes.data ?? []) as any);
      })
      .finally(() => {
        if (!cancelled) setLoadingMeta(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, initialSiteId, initialInverterId, initialTicketId, initialTitle, sb]);

  const siteInverters = useMemo(
    () => inverters.filter((i) => i.site_id === siteId),
    [inverters, siteId]
  );

  const siteOpenTickets = useMemo(
    () => openTickets.filter((t) => t.site_id === siteId),
    [openTickets, siteId]
  );

  function captureGps() {
    if (!navigator.geolocation) {
      toast.error("Geolocation is not supported on this device.");
      return;
    }
    setCapturingGps(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setCapturingGps(false);
        toast.success("GPS location captured.");
      },
      (err) => {
        setCapturingGps(false);
        toast.error(err.message || "Unable to fetch GPS location.");
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  function resetForm() {
    setSiteId(initialSiteId || "");
    setInverterId(initialInverterId || "none");
    setTicketId(initialTicketId || "none");
    setVisitDate(getTodayIST());
    setVisitCategory(VISIT_CATEGORIES[0].label);
    setTitle(initialTitle || "");
    setWorkDone("");
    setPartsReplaced("");
    setEquipmentObservations("");
    setFollowUpRecommendation("");
    setDcVoltage("");
    setAcVoltage("");
    setStringCurrent("");
    setBeforePhotos([]);
    setAfterPhotos([]);
    setVisibleToClient(true);
    setResolveLinkedTicket(true);
    setCoords(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!siteId) {
      toast.error("Please select a site.");
      return;
    }
    if (!title.trim()) {
      toast.error("Please enter a brief title of the work performed.");
      return;
    }
    if (!workDone.trim()) {
      toast.error("Please describe the work done and findings.");
      return;
    }

    const catObj = VISIT_CATEGORIES.find((c) => c.label === visitCategory) || VISIT_CATEGORIES[0];
    const selectedInv = siteInverters.find((i) => i.id === inverterId);
    const invLabel = selectedInv
      ? `${selectedInv.model || "Inverter"} (${selectedInv.serial_number})`
      : initialInverterLabel || null;

    setSubmitting(true);
    try {
      const res = await fetch("/api/technical-visits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          site_id: siteId,
          inverter_id: inverterId !== "none" ? inverterId : null,
          inverter_label: invLabel,
          ticket_id: ticketId !== "none" ? ticketId : null,
          visit_date: visitDate,
          visit_category: visitCategory,
          visit_type: catObj.type,
          title: title.trim(),
          work_done: workDone.trim(),
          parts_replaced: partsReplaced.trim() || undefined,
          equipment_observations: equipmentObservations.trim() || undefined,
          follow_up_recommendation: followUpRecommendation.trim() || undefined,
          dc_voltage: dcVoltage.trim() || undefined,
          ac_voltage: acVoltage.trim() || undefined,
          string_current: stringCurrent.trim() || undefined,
          before_photos: beforePhotos,
          after_photos: afterPhotos,
          visible_to_client: visibleToClient,
          resolve_linked_ticket: resolveLinkedTicket,
          latitude: coords?.lat ?? null,
          longitude: coords?.lng ?? null,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Failed to log technical visit.");
        return;
      }
      toast.success(json.message || "Technical visit logged successfully.");
      resetForm();
      setOpen(false);
      onSubmitted?.();
    } catch (err: any) {
      toast.error(err?.message || "Network error while saving visit.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {trigger ? (
        <DialogTrigger asChild>{trigger}</DialogTrigger>
      ) : controlledOpen === undefined ? (
        <DialogTrigger asChild>
          <Button size="sm" variant="default" className="gap-1.5 text-xs">
            <Wrench className="h-3.5 w-3.5" />
            Log Technical Visit
          </Button>
        </DialogTrigger>
      ) : null}

      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Wrench className="h-4 w-4 text-primary" />
            Log Technical Site Visit
          </DialogTitle>
          <DialogDescription className="text-xs">
            Record field troubleshooting, repairs, inspections, and photographic evidence. Published visits appear in the Client Portal and Monthly Reports.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 pt-1">
          {/* Site + Date */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2 space-y-1.5">
              <Label className="text-xs font-semibold">Site *</Label>
              {initialSiteId && initialSiteName ? (
                <Input value={initialSiteName} disabled className="text-xs bg-muted/50" />
              ) : (
                <Select
                  value={siteId}
                  onValueChange={(val) => {
                    setSiteId(val);
                    setInverterId("none");
                    if (!initialTicketId) setTicketId("none");
                  }}
                  disabled={loadingMeta}
                >
                  <SelectTrigger className="text-xs">
                    <SelectValue placeholder={loadingMeta ? "Loading sites..." : "Select site"} />
                  </SelectTrigger>
                  <SelectContent className="max-h-64">
                    {sites.map((s) => (
                      <SelectItem key={s.id} value={s.id} className="text-xs">
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-semibold flex items-center gap-1">
                <Calendar className="h-3 w-3" /> Visit Date *
              </Label>
              <Input
                type="date"
                value={visitDate}
                max={getTodayIST()}
                onChange={(e) => setVisitDate(e.target.value)}
                className="text-xs"
                required
              />
            </div>
          </div>

          {/* Visit Category + Inverter */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Work Category *</Label>
              <Select value={visitCategory} onValueChange={setVisitCategory}>
                <SelectTrigger className="text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {VISIT_CATEGORIES.map((c) => (
                    <SelectItem key={c.label} value={c.label} className="text-xs">
                      {c.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Inverter / Equipment (Optional)</Label>
              <Select value={inverterId} onValueChange={setInverterId} disabled={!siteId || siteInverters.length === 0}>
                <SelectTrigger className="text-xs">
                  <SelectValue placeholder={siteInverters.length === 0 ? "Site-wide / N/A" : "Select inverter"} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none" className="text-xs">Site-wide / General</SelectItem>
                  {siteInverters.map((inv) => (
                    <SelectItem key={inv.id} value={inv.id} className="text-xs font-mono">
                      {inv.serial_number} {inv.model ? `(${inv.model})` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Optional linked Open Issue / Client Visit Request */}
          {(initialTicketId || siteOpenTickets.length > 0) && (
            <div className="p-3 rounded-lg bg-muted/40 border space-y-2">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Link to Open Issue / Client Request (Optional)</Label>
                <Select
                  value={ticketId}
                  onValueChange={setTicketId}
                  disabled={Boolean(initialTicketId)}
                >
                  <SelectTrigger className="text-xs bg-background">
                    <SelectValue placeholder="Standalone proactive visit (no ticket)" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none" className="text-xs">Standalone proactive visit</SelectItem>
                    {siteOpenTickets.map((t) => (
                      <SelectItem key={t.id} value={t.id} className="text-xs">
                        {t.title} ({t.status})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {ticketId !== "none" && (
                <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={resolveLinkedTicket}
                    onChange={(e) => setResolveLinkedTicket(e.target.checked)}
                    className="rounded border-border"
                  />
                  <span>Mark linked issue / request as <strong>Physically Resolved</strong></span>
                </label>
              )}
            </div>
          )}

          {/* Visit Title */}
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold">Work Summary / Title *</Label>
            <Input
              placeholder="e.g., Replaced blown String #3 DC fuse & checked MC4 connectors"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="text-xs"
              required
            />
          </div>

          {/* Detailed Work Done */}
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold">Work Done &amp; Technical Findings *</Label>
            <Textarea
              rows={3}
              placeholder="Describe what was inspected, fault found, corrective action taken, and post-repair status..."
              value={workDone}
              onChange={(e) => setWorkDone(e.target.value)}
              className="text-xs"
              required
            />
          </div>

          {/* Parts Replaced + Observations */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Parts Replaced / Materials Used (Optional)</Label>
              <Input
                placeholder="e.g., 15A 1000V DC fuse, 2x MC4 connectors"
                value={partsReplaced}
                onChange={(e) => setPartsReplaced(e.target.value)}
                className="text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Follow-up / Recommendation (Optional)</Label>
              <Input
                placeholder="e.g., Monitor string current for 48h"
                value={followUpRecommendation}
                onChange={(e) => setFollowUpRecommendation(e.target.value)}
                className="text-xs"
              />
            </div>
          </div>

          {/* Optional Electrical Measurements */}
          <div className="p-3 rounded-lg border bg-muted/20 space-y-2">
            <div className="text-xs font-semibold flex items-center gap-1.5 text-foreground">
              <Zap className="h-3.5 w-3.5 text-amber-500" />
              Electrical Readings (Optional)
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1">
                <Label className="text-[11px] text-muted-foreground">DC Voltage (V)</Label>
                <Input
                  placeholder="e.g., 580 V"
                  value={dcVoltage}
                  onChange={(e) => setDcVoltage(e.target.value)}
                  className="text-xs h-8"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-[11px] text-muted-foreground">AC Voltage (V)</Label>
                <Input
                  placeholder="e.g., 415 V"
                  value={acVoltage}
                  onChange={(e) => setAcVoltage(e.target.value)}
                  className="text-xs h-8"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-[11px] text-muted-foreground">String Current (A)</Label>
                <Input
                  placeholder="e.g., 9.4 A"
                  value={stringCurrent}
                  onChange={(e) => setStringCurrent(e.target.value)}
                  className="text-xs h-8"
                />
              </div>
            </div>
          </div>

          {/* Before & After Photos */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <CleaningPhotoUploader
              label="Before Work Photos"
              photos={beforePhotos}
              onChange={setBeforePhotos}
              kind="before"
              category="work-orders"
              siteId={siteId || null}
              sb={sb}
              optionalHint="Optional · multiple photos allowed"
              allowOfflineFallback={false}
            />
            <CleaningPhotoUploader
              label="After Work Photos"
              photos={afterPhotos}
              onChange={setAfterPhotos}
              kind="after"
              category="work-orders"
              siteId={siteId || null}
              sb={sb}
              optionalHint="Optional · multiple photos allowed"
              allowOfflineFallback={false}
            />
          </div>

          {/* GPS + Client Visibility */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-lg border bg-muted/30">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={captureGps}
                disabled={capturingGps}
                className="text-xs h-8 gap-1.5"
              >
                {capturingGps ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <MapPin className="h-3.5 w-3.5 text-emerald-600" />
                )}
                {coords
                  ? `GPS: ${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}`
                  : "Tag GPS Location"}
              </Button>
            </div>

            <button
              type="button"
              onClick={() => setVisibleToClient((v) => !v)}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-md border text-xs font-medium transition-colors ${
                visibleToClient
                  ? "bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800"
                  : "bg-muted text-muted-foreground border-border"
              }`}
            >
              {visibleToClient ? (
                <>
                  <Eye className="h-3.5 w-3.5" />
                  Visible on Client Login &amp; Report
                </>
              ) : (
                <>
                  <EyeOff className="h-3.5 w-3.5" />
                  Internal Only (Hidden from Client)
                </>
              )}
            </button>
          </div>

          <DialogFooter className="pt-2 border-t gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={submitting} className="gap-1.5">
              {submitting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Saving Visit...
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" /> Save Technical Visit
                </>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
