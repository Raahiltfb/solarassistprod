"use client";

import React, { useEffect, useState } from "react";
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
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Wrench, Calendar, CheckCircle2, Clock, Phone, Plus } from "lucide-react";
import { toast } from "sonner";
import { formatDate } from "@/lib/utils";

interface ClientSiteOption {
  id: string;
  name: string;
}

interface ClientVisitRequestItem {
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
  created_at: string;
  resolved_at?: string | null;
  sites?: { name?: string | null } | null;
}

function getClientFriendlyStatus(req: ClientVisitRequestItem) {
  if (req.status === "resolved" || req.status === "closed") {
    return {
      label: req.resolution_mode === "remote_resolved" ? "Resolved Remotely" : "Resolved",
      cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
    };
  }
  if (req.troubleshooting_stage === "delegated") {
    return {
      label: "Field Technician Dispatched",
      cls: "bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30",
    };
  }
  if (req.troubleshooting_stage === "physical_inspection_required") {
    return {
      label: "Senior Technician Assigned",
      cls: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30",
    };
  }
  if (req.troubleshooting_stage === "diagnosing") {
    return {
      label: "Handling Remotely",
      cls: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
    };
  }
  return {
    label: "Pending Operations Review",
    cls: "bg-muted text-muted-foreground border-border",
  };
}

export function ClientVisitRequestCard({
  sites,
  initialRequests = [],
}: {
  sites: ClientSiteOption[];
  initialRequests?: ClientVisitRequestItem[];
}) {
  const [requests, setRequests] = useState<ClientVisitRequestItem[]>(initialRequests);
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [siteId, setSiteId] = useState(sites[0]?.id || "");
  const [visitType, setVisitType] = useState("Physical / Roof Inspection");
  const [urgency, setUrgency] = useState<"normal" | "urgent">("normal");
  const [preferredDate, setPreferredDate] = useState("");
  const [phone, setPhone] = useState("");
  const [description, setDescription] = useState("");

  useEffect(() => {
    if (!siteId && sites.length > 0) setSiteId(sites[0].id);
  }, [sites, siteId]);

  async function handleSubmit() {
    if (!siteId) return toast.error("Please select a site.");
    if (!description.trim()) return toast.error("Please describe the issue or visit reason.");

    setSubmitting(true);
    try {
      const res = await fetch("/api/client/visit-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          site_id: siteId,
          visit_type: visitType,
          urgency,
          preferred_date: preferredDate || null,
          phone: phone || null,
          description: description.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to submit visit request");
      }

      setRequests((prev) => [data.request, ...prev]);
      toast.success("Technician visit request submitted. Our O&M team has been notified.");
      setOpen(false);
      setDescription("");
      setPreferredDate("");
      setUrgency("normal");
    } catch (err: any) {
      toast.error(err?.message || "Could not submit visit request");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card className="border shadow-sm">
      <CardHeader className="pb-3 border-b flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <Wrench className="h-4 w-4 text-primary" />
            Request a Technician / Site Visit
          </CardTitle>
          <CardDescription className="text-xs mt-0.5">
            Need a site inspection, cleaning follow-up, or inverter check? Submit a request directly to our O&amp;M Engineering team.
          </CardDescription>
        </div>

        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button size="sm" className="gap-1.5 shrink-0" disabled={sites.length === 0}>
              <Plus className="h-4 w-4" />
              Request Technician Visit
            </Button>
          </DialogTrigger>
          <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Request a Technician / Site Visit</DialogTitle>
              <DialogDescription>
                Your request goes directly to our Admin &amp; Senior Engineering desk for remote diagnosis or field dispatch.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 py-2 text-xs">
              <div className="space-y-1.5">
                <Label>Solar Site *</Label>
                <Select value={siteId} onValueChange={setSiteId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select site" />
                  </SelectTrigger>
                  <SelectContent>
                    {sites.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label>Type of Visit / Issue *</Label>
                <Select value={visitType} onValueChange={setVisitType}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Inverter / Generation Issue">Inverter / Generation Issue</SelectItem>
                    <SelectItem value="Physical / Roof Inspection">Physical / Roof Inspection</SelectItem>
                    <SelectItem value="Panel Cleaning Request">Panel Cleaning Request</SelectItem>
                    <SelectItem value="Electrical / Wiring Check">Electrical / Wiring Check</SelectItem>
                    <SelectItem value="Other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>Urgency</Label>
                  <Select value={urgency} onValueChange={(v) => setUrgency(v as "normal" | "urgent")}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="normal">Normal</SelectItem>
                      <SelectItem value="urgent">Urgent (High Priority)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label>Preferred Date (Optional)</Label>
                  <Input
                    type="date"
                    value={preferredDate}
                    onChange={(e) => setPreferredDate(e.target.value)}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>On-Site Contact Phone (Optional)</Label>
                <Input
                  type="tel"
                  placeholder="e.g. +91 98XXXXXXXX"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                />
              </div>

              <div className="space-y-1.5">
                <Label>Details / Observations *</Label>
                <Textarea
                  rows={3}
                  placeholder="Describe what you observed (e.g., inverter showing red light, low generation, panel shading, gate access timings)..."
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button onClick={handleSubmit} disabled={submitting || !description.trim()}>
                {submitting ? "Submitting..." : "Submit Request"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </CardHeader>

      {requests.length > 0 && (
        <CardContent className="pt-4 space-y-2.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            Your Recent Visit Requests ({requests.length})
          </div>
          <div className="divide-y rounded-lg border">
            {requests.slice(0, 6).map((req) => {
              const st = getClientFriendlyStatus(req);
              return (
                <div key={req.id} className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-foreground">
                        {req.sites?.name || "Solar Site"}
                      </span>
                      <Badge variant="outline" className="text-[10px]">
                        {req.requested_visit_type || "Site Visit"}
                      </Badge>
                      {req.priority === "p1" && (
                        <Badge variant="destructive" className="text-[10px]">
                          Urgent
                        </Badge>
                      )}
                    </div>
                    {req.description && (
                      <p className="text-muted-foreground line-clamp-2">{req.description}</p>
                    )}
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3" /> Submitted {formatDate(req.created_at)}
                      </span>
                      {req.requested_preferred_date && (
                        <span className="inline-flex items-center gap-1">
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

                  <Badge variant="outline" className={`shrink-0 text-[10px] font-semibold ${st.cls}`}>
                    {req.status === "resolved" || req.status === "closed" ? (
                      <CheckCircle2 className="h-3 w-3 mr-1" />
                    ) : null}
                    {st.label}
                  </Badge>
                </div>
              );
            })}
          </div>
        </CardContent>
      )}
    </Card>
  );
}
