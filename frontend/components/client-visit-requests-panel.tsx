"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Phone, Calendar, UserCheck, Laptop, Wrench, HardHat, Clock } from "lucide-react";
import { toast } from "sonner";
import { formatDate } from "@/lib/utils";
import { readClientCache, writeClientCache } from "@/lib/client-cache";

interface StaffOption {
  id: string;
  full_name: string | null;
  username?: string | null;
  role: string;
}

interface VisitRequestRow {
  id: string;
  site_id: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  troubleshooting_stage?: string | null;
  resolution_mode?: string | null;
  requested_visit_type?: string | null;
  requested_preferred_date?: string | null;
  requester_phone?: string | null;
  assignee_id?: string | null;
  created_at: string;
  sites?: { id?: string; name?: string | null; location?: string | null } | null;
}

export function ClientVisitRequestsPanel() {
  const [requests, setRequests] = useState<VisitRequestRow[]>([]);
  const [seniorTechs, setSeniorTechs] = useState<StaffOption[]>([]);
  const [juniorTechs, setJuniorTechs] = useState<StaffOption[]>([]);
  const [loading, setLoading] = useState(true);

  const [selectedReq, setSelectedReq] = useState<VisitRequestRow | null>(null);
  const [triageMode, setTriageMode] = useState<"handle_remotely" | "assign_senior_tech" | "assign_junior_tech">("handle_remotely");
  const [selectedTechId, setSelectedTechId] = useState("");
  const [scheduledDate, setScheduledDate] = useState(new Date().toISOString().slice(0, 10));
  const [resolveNow, setResolveNow] = useState(false);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  async function loadRequests(opts?: { silent?: boolean }) {
    if (!opts?.silent) setLoading(true);
    try {
      const res = await fetch("/api/client/visit-requests");
      if (!res.ok) return;
      const data = await res.json();
      const nextRequests = data.requests ?? [];
      const nextSeniorTechs = data.seniorTechs ?? [];
      const nextJuniorTechs = data.juniorTechs ?? [];
      setRequests(nextRequests);
      setSeniorTechs(nextSeniorTechs);
      setJuniorTechs(nextJuniorTechs);
      writeClientCache("client:visit-requests:v1", {
        requests: nextRequests,
        seniorTechs: nextSeniorTechs,
        juniorTechs: nextJuniorTechs,
      });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const cached = readClientCache<{
      requests: VisitRequestRow[];
      seniorTechs: StaffOption[];
      juniorTechs: StaffOption[];
    }>("client:visit-requests:v1");
    if (cached) {
      setRequests(cached.requests ?? []);
      setSeniorTechs(cached.seniorTechs ?? []);
      setJuniorTechs(cached.juniorTechs ?? []);
      setLoading(false);
      loadRequests({ silent: true });
    } else {
      loadRequests();
    }
  }, []);

  const openRequests = requests.filter((r) => r.status !== "resolved" && r.status !== "closed");

  // Never render an empty "(0)" banner while loading or when no open requests exist.
  if (openRequests.length === 0) {
    return null;
  }

  function openTriage(req: VisitRequestRow, mode: "handle_remotely" | "assign_senior_tech" | "assign_junior_tech") {
    setSelectedReq(req);
    setTriageMode(mode);
    setScheduledDate(req.requested_preferred_date || new Date().toISOString().slice(0, 10));
    setResolveNow(false);
    setNotes("");
    if (mode === "assign_senior_tech") {
      setSelectedTechId(seniorTechs[0]?.id || "");
    } else if (mode === "assign_junior_tech") {
      setSelectedTechId(juniorTechs[0]?.id || "");
    } else {
      setSelectedTechId("");
    }
  }

  async function handleTriageSubmit() {
    if (!selectedReq) return;
    if ((triageMode === "assign_senior_tech" || triageMode === "assign_junior_tech") && !selectedTechId) {
      return toast.error("Please select a technician.");
    }

    setSaving(true);
    try {
      const res = await fetch("/api/client/visit-requests", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ticket_id: selectedReq.id,
          action: triageMode,
          technician_id: selectedTechId || null,
          scheduled_date: scheduledDate || null,
          resolve_now: resolveNow,
          notes,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to process client visit request");
      }
      toast.success(data.message || "Request updated.");
      setSelectedReq(null);
      loadRequests();
    } catch (err: any) {
      toast.error(err?.message || "Failed to update request");
    } finally {
      setSaving(false);
    }
  }

  const techPool = triageMode === "assign_senior_tech" ? seniorTechs : juniorTechs;

  return (
    <>
      <Card className="border-amber-500/30 bg-amber-500/5 shadow-sm">
        <CardHeader className="pb-3 border-b border-amber-500/20">
          <div className="flex items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base font-bold flex items-center gap-2">
                <UserCheck className="h-4 w-4 text-amber-600" />
                Client Technician / Visit Requests ({openRequests.length})
              </CardTitle>
              <CardDescription className="text-xs mt-0.5">
                Direct visit requests submitted from the Client Portal — triage remotely or dispatch a Senior / Field Technician.
              </CardDescription>
            </div>
            <Badge variant="outline" className="border-amber-500/40 text-amber-700 dark:text-amber-300 text-[10px]">
              Action Needed
            </Badge>
          </div>
        </CardHeader>

        <CardContent className="pt-4 space-y-3">
          {openRequests.map((req) => (
            <div
              key={req.id}
              className="rounded-xl border bg-card p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
            >
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  {req.site_id ? (
                    <Link href={`/sites/${req.site_id}`} className="font-semibold text-sm text-foreground hover:underline">
                      {req.sites?.name || "Solar Site"}
                    </Link>
                  ) : (
                    <span className="font-semibold text-sm text-foreground">
                      {req.sites?.name || "Solar Site"}
                    </span>
                  )}
                  <Badge variant="outline" className="text-[10px]">
                    {req.requested_visit_type || "Site Visit"}
                  </Badge>
                  {req.priority === "p1" && (
                    <Badge variant="destructive" className="text-[10px]">
                      Urgent
                    </Badge>
                  )}
                  {req.troubleshooting_stage && req.troubleshooting_stage !== "new" && (
                    <Badge variant="secondary" className="text-[10px] uppercase">
                      {req.troubleshooting_stage.replace(/_/g, " ")}
                    </Badge>
                  )}
                </div>

                {req.description && (
                  <p className="text-xs text-muted-foreground">{req.description}</p>
                )}

                <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3 w-3" /> {formatDate(req.created_at)}
                  </span>
                  {req.requested_preferred_date && (
                    <span className="inline-flex items-center gap-1 font-medium text-foreground">
                      <Calendar className="h-3 w-3" /> Preferred: {formatDate(req.requested_preferred_date)}
                    </span>
                  )}
                  {req.requester_phone && (
                    <span className="inline-flex items-center gap-1">
                      <Phone className="h-3 w-3" /> {req.requester_phone}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs gap-1"
                  onClick={() => openTriage(req, "handle_remotely")}
                >
                  <Laptop className="h-3.5 w-3.5" />
                  Handle Remotely
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs gap-1"
                  onClick={() => openTriage(req, "assign_senior_tech")}
                >
                  <Wrench className="h-3.5 w-3.5" />
                  Assign Senior Tech
                </Button>
                <Button
                  size="sm"
                  className="h-8 text-xs gap-1"
                  onClick={() => openTriage(req, "assign_junior_tech")}
                >
                  <HardHat className="h-3.5 w-3.5" />
                  Assign Field Tech
                </Button>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      <Dialog open={Boolean(selectedReq)} onOpenChange={(o) => !o && setSelectedReq(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {triageMode === "handle_remotely"
                ? "Handle Request Remotely"
                : triageMode === "assign_senior_tech"
                ? "Assign Senior Technician for Visit"
                : "Assign Field / Junior Technician for Visit"}
            </DialogTitle>
            <DialogDescription>
              {selectedReq?.sites?.name} — {selectedReq?.requested_visit_type || "Site Visit"}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2 text-xs">
            {(triageMode === "assign_senior_tech" || triageMode === "assign_junior_tech") && (
              <>
                <div className="space-y-1.5">
                  <Label>
                    Select {triageMode === "assign_senior_tech" ? "Senior Technician" : "Field Technician"} *
                  </Label>
                  <Select value={selectedTechId} onValueChange={setSelectedTechId}>
                    <SelectTrigger>
                      <SelectValue placeholder="Choose technician" />
                    </SelectTrigger>
                    <SelectContent>
                      {techPool.map((t) => (
                        <SelectItem key={t.id} value={t.id}>
                          {t.full_name || t.username || "Technician"}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label>Scheduled Visit Date *</Label>
                  <Input
                    type="date"
                    value={scheduledDate}
                    onChange={(e) => setScheduledDate(e.target.value)}
                  />
                </div>
              </>
            )}

            {triageMode === "handle_remotely" && (
              <label className="flex items-center gap-2 cursor-pointer p-2.5 rounded-lg border bg-muted/30">
                <input
                  type="checkbox"
                  checked={resolveNow}
                  onChange={(e) => setResolveNow(e.target.checked)}
                />
                <span className="font-medium text-foreground">
                  Mark request as Remotely Resolved immediately
                </span>
              </label>
            )}

            <div className="space-y-1.5">
              <Label>Dispatch / Diagnostic Notes</Label>
              <Textarea
                rows={3}
                placeholder={
                  triageMode === "handle_remotely"
                    ? "Enter remote diagnosis findings or resolution details..."
                    : "Enter visit instructions, tools needed, or site access notes..."
                }
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setSelectedReq(null)}>
              Cancel
            </Button>
            <Button onClick={handleTriageSubmit} disabled={saving}>
              {saving ? "Saving..." : "Confirm"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
