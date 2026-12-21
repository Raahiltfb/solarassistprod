"use client";

import { use, useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Cpu,
  ExternalLink,
  FileText,
  History,
  Layers,
  ShieldAlert,
  SprayCan,
  UserCheck,
  Users,
  Wrench,
  Zap,
} from "lucide-react";
import { CleaningEvidenceLinks } from "@/components/cleaning-evidence-links";
import { TechnicalVisitLogDialog } from "@/components/technical-visit-log-dialog";
import { formatDate, formatDateTime } from "@/lib/utils";
import { toast } from "sonner";

const STAGE_LABELS: Record<string, string> = {
  new: "New",
  acknowledged: "Acknowledged",
  diagnosing: "Diagnosing",
  physical_inspection_required: "Physical Inspection Required",
  delegated: "Delegated to Field Tech",
  visit_in_progress: "Site Visit In Progress",
  awaiting_senior_review: "Awaiting Senior Review",
  resolved: "Resolved",
  closed: "Closed",
  escalated: "Escalated",
};

const DELEGATION_REASONS = [
  "Site requires physical inspection",
  "Minor check / isolator reset",
  "Measurements / photographic evidence needed before diagnosis can continue",
  "Senior Technician focused on higher-priority critical site",
  "Routine physical follow-up verification",
];

export default function SeniorTechnicianIssueDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // Diagnostic note
  const [diagNote, setDiagNote] = useState("");

  // Delegation dialog
  const [delegateOpen, setDelegateOpen] = useState(false);
  const [selectedTechId, setSelectedTechId] = useState("");
  const [delegationReason, setDelegationReason] = useState(DELEGATION_REASONS[0]);
  const [delegationInstructions, setDelegationInstructions] = useState("");
  const [expectedVisitDate, setExpectedVisitDate] = useState(
    new Date().toISOString().slice(0, 10)
  );
  const [workType, setWorkType] = useState("inspection");

  // Remote resolution dialog
  const [remoteResolveOpen, setRemoteResolveOpen] = useState(false);
  const [remoteNotes, setRemoteNotes] = useState("");

  // Escalation dialog
  const [escalateOpen, setEscalateOpen] = useState(false);
  const [escalateReason, setEscalateReason] = useState("");

  // Senior review notes
  const [reviewNotes, setReviewNotes] = useState("");

  async function load() {
    setLoading(true);
    try {
      const res = await fetch(`/api/senior-technician/issues/${id}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Failed to load issue details");
      } else {
        setData(json);
      }
    } catch (err: any) {
      toast.error(err?.message || "Network error");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [id]);

  async function runAction(payload: Record<string, any>) {
    setBusy(true);
    try {
      const res = await fetch(`/api/senior-technician/issues/${id}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Action failed");
        return false;
      }
      toast.success(json.message || "Updated successfully");
      await load();
      return true;
    } catch (err: any) {
      toast.error(err?.message || "Server error");
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="p-8 text-center text-sm text-muted-foreground animate-pulse">
        Loading diagnostic dossier...
      </div>
    );
  }

  if (!data?.ticket) {
    return (
      <div className="p-8 text-center space-y-3">
        <ShieldAlert className="h-8 w-8 text-destructive mx-auto" />
        <p className="text-sm text-muted-foreground">Technical issue not found or access denied.</p>
        <Button asChild variant="outline">
          <Link href="/senior-technician/queue">Back to Queue</Link>
        </Button>
      </div>
    );
  }

  const {
    ticket,
    targetInverter,
    siteInverters,
    historicalTelemetry,
    stringReadings,
    oemIntelligence,
    linkedWorkOrders,
    previousIssues,
    previousMaintenanceVisits,
    cleaningHistory,
    activities,
    remarks,
    availableJuniorTechnicians,
  } = data;

  const latestDelegatedWo = (linkedWorkOrders || []).find((w: any) => w.type !== "cleaning") || null;
  const isClosedOrResolved = ["resolved", "closed"].includes(ticket.status);
  const isAwaitingReview = ticket.troubleshooting_stage === "awaiting_senior_review";

  const chartData = (historicalTelemetry || []).map((t: any) => ({
    time: new Date(t.timestamp).toLocaleTimeString("en-IN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "Asia/Kolkata",
    }),
    ac: Number(t.ac_power_kw || 0),
    dc: Number(t.dc_power_kw || 0),
    gen: Number(t.daily_generation_kwh || 0),
  }));

  const selectedTechObj = (availableJuniorTechnicians || []).find(
    (t: any) => t.id === selectedTechId
  );

  return (
    <div className="space-y-6 pb-12" data-testid="senior-issue-detail">
      {/* Top Breadcrumb & Quick Links */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button asChild variant="ghost" size="sm" className="gap-1.5">
            <Link href="/senior-technician/queue">
              <ArrowLeft className="h-4 w-4" /> Troubleshooting Queue
            </Link>
          </Button>
          <span className="text-muted-foreground">/</span>
          <span className="text-xs font-mono text-muted-foreground">{ticket.id.slice(0, 8)}</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {ticket.site_id && (
            <Button asChild variant="outline" size="sm" className="text-xs gap-1.5">
              <Link href={`/sites/${ticket.site_id}`}>
                <Building2 className="h-3.5 w-3.5" /> Site Dashboard <ExternalLink className="h-3 w-3" />
              </Link>
            </Button>
          )}
          {targetInverter?.id && (
            <Button asChild variant="outline" size="sm" className="text-xs gap-1.5">
              <Link href={`/inverters/${targetInverter.id}`}>
                <Cpu className="h-3.5 w-3.5" /> Inverter View <ExternalLink className="h-3 w-3" />
              </Link>
            </Button>
          )}
          {ticket.site_id && (
            <Button asChild variant="outline" size="sm" className="text-xs gap-1.5">
              <Link href={`/diagnostics?site_id=${ticket.site_id}&tab=site`}>
                <Activity className="h-3.5 w-3.5" /> Deep Diagnostics
              </Link>
            </Button>
          )}
        </div>
      </div>

      {/* Main Header Card */}
      <Card className="border shadow-sm">
        <CardContent className="p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="uppercase font-mono text-xs font-bold">
                  {ticket.priority}
                </Badge>
                <Badge
                  variant={isAwaitingReview ? "default" : "secondary"}
                  className={isAwaitingReview ? "bg-amber-600 text-white" : ""}
                >
                  {STAGE_LABELS[ticket.troubleshooting_stage] || ticket.troubleshooting_stage}
                </Badge>
                {ticket.requires_physical_inspection && (
                  <Badge variant="outline" className="border-indigo-400 text-indigo-700 dark:text-indigo-300">
                    Physical Inspection Required
                  </Badge>
                )}
                {ticket.resolution_mode && (
                  <Badge variant="outline" className="border-emerald-400 text-emerald-700 dark:text-emerald-300 capitalize">
                    {ticket.resolution_mode.replace(/_/g, " ")}
                  </Badge>
                )}
              </div>
              <h1 className="text-xl sm:text-2xl font-display font-semibold">{ticket.title}</h1>
              <div className="text-xs text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1">
                <span><strong>Site:</strong> {ticket.sites?.name || "—"} ({ticket.sites?.capacity_kwp || 0} kWp)</span>
                {ticket.sites?.location && <span><strong>Location:</strong> {ticket.sites.location}</span>}
                <span><strong>Detected:</strong> {formatDateTime(ticket.alerts?.triggered_at || ticket.created_at)}</span>
                {ticket.sla_due_at && <span><strong>SLA Due:</strong> {formatDateTime(ticket.sla_due_at)}</span>}
              </div>
            </div>

            {/* Ownership vs Execution Distinction */}
            <div className="grid grid-cols-2 gap-2.5 text-xs min-w-[260px]">
              <div className="p-2.5 rounded-lg bg-muted/50 border">
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Technical Owner</div>
                <div className="font-semibold mt-0.5">
                  {ticket.senior_owner?.full_name || "Senior Technician"}
                </div>
                <div className="text-[10px] text-muted-foreground">Diagnosis &amp; Verification</div>
              </div>
              <div className="p-2.5 rounded-lg bg-muted/50 border">
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Executing Tech</div>
                <div className="font-semibold mt-0.5 text-indigo-700 dark:text-indigo-300">
                  {ticket.delegated_technician?.full_name || "Not Delegated"}
                </div>
                <div className="text-[10px] text-muted-foreground">
                  {ticket.expected_visit_date ? `Target: ${ticket.expected_visit_date}` : "Remote / Unassigned"}
                </div>
              </div>
            </div>
          </div>

          {/* Workflow Action Toolbar */}
          <div className="pt-3 border-t flex flex-wrap items-center gap-2">
            {!isClosedOrResolved && ticket.troubleshooting_stage === "new" && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => runAction({ action: "acknowledge" })}>
                <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" /> Acknowledge Issue
              </Button>
            )}
            {!isClosedOrResolved && ["new", "acknowledged"].includes(ticket.troubleshooting_stage || "new") && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => runAction({ action: "start_diagnosis" })}>
                <Activity className="h-3.5 w-3.5 mr-1.5" /> Begin Diagnosis
              </Button>
            )}
            {!isClosedOrResolved && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  runAction({
                    action: "mark_physical_required",
                    required: !ticket.requires_physical_inspection,
                  })
                }
              >
                <Wrench className="h-3.5 w-3.5 mr-1.5" />
                {ticket.requires_physical_inspection ? "Clear Physical Flag" : "Mark Physical Inspection Required"}
              </Button>
            )}
            {!isClosedOrResolved && (
              <Button
                size="sm"
                className="bg-indigo-600 hover:bg-indigo-700 text-white"
                disabled={busy}
                onClick={() => {
                  setSelectedTechId(ticket.delegated_technician_id || "");
                  setDelegationInstructions(ticket.delegation_instructions || "");
                  setDelegateOpen(true);
                }}
              >
                <UserCheck className="h-3.5 w-3.5 mr-1.5" />
                {ticket.delegated_technician_id ? "Reassign / Update Delegation" : "Assign to Technician"}
              </Button>
            )}
            {!isClosedOrResolved && (
              <TechnicalVisitLogDialog
                initialSiteId={ticket.site_id}
                initialSiteName={ticket.sites?.name}
                initialInverterId={targetInverter?.id || ticket.inverter_id || null}
                initialInverterLabel={targetInverter ? `${targetInverter.model || "Inverter"} (${targetInverter.serial_number})` : null}
                initialTicketId={ticket.id}
                initialTitle={ticket.title}
                onSubmitted={() => load()}
                trigger={
                  <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700 text-white" disabled={busy}>
                    <ClipboardCheck className="h-3.5 w-3.5 mr-1.5" />
                    Log My Site Visit
                  </Button>
                }
              />
            )}
            {!isClosedOrResolved && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setRemoteResolveOpen(true)}>
                <CheckCircle2 className="h-3.5 w-3.5 mr-1.5 text-emerald-600" /> Resolve Remotely
              </Button>
            )}
            {ticket.status === "resolved" && (
              <Button size="sm" disabled={busy} onClick={() => runAction({ action: "close" })}>
                Close Verified Issue
              </Button>
            )}
            {isClosedOrResolved && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => runAction({ action: "reopen" })}>
                Reopen Issue
              </Button>
            )}
            {!isClosedOrResolved && (
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive hover:bg-destructive/10"
                disabled={busy}
                onClick={() => setEscalateOpen(true)}
              >
                <AlertTriangle className="h-3.5 w-3.5 mr-1.5" /> Escalate
              </Button>
            )}

            {/* Inline Priority Selector */}
            {!isClosedOrResolved && (
              <div className="ml-auto flex items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground">Priority:</span>
                <Select
                  value={ticket.priority}
                  onValueChange={(val) => runAction({ action: "change_priority", priority: val })}
                  disabled={busy}
                >
                  <SelectTrigger className="w-28 h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="p1">P1 Critical</SelectItem>
                    <SelectItem value="p2">P2 High</SelectItem>
                    <SelectItem value="p3">P3 Medium</SelectItem>
                    <SelectItem value="p4">P4 Low</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Delegated Work Review Panel (Shown prominently when Junior Technician has submitted work!) */}
      {isAwaitingReview && latestDelegatedWo && (
        <Card className="border-amber-400 bg-amber-50/70 dark:bg-amber-950/30 shadow-md">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2 text-amber-950 dark:text-amber-100">
              <ClipboardCheck className="h-5 w-5 text-amber-600" />
              Delegated Field Work Submitted — Senior Technician Verification Required
            </CardTitle>
            <CardDescription className="text-xs text-amber-800 dark:text-amber-300">
              Submitted by <strong>{latestDelegatedWo.technician_name || "Site Technician"}</strong> on{" "}
              {formatDateTime(latestDelegatedWo.submitted_for_review_at || latestDelegatedWo.completed_at)}.
              This issue remains open until you verify the findings and decide the next step.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-3 rounded-lg bg-background border space-y-2">
                <div className="font-semibold text-foreground">Findings &amp; Observations</div>
                <pre className="whitespace-pre-wrap font-sans text-xs text-muted-foreground leading-relaxed">
                  {latestDelegatedWo.execution_findings || ticket.technician_remarks || "No findings text recorded."}
                </pre>
                {latestDelegatedWo.measurements_json && Object.keys(latestDelegatedWo.measurements_json).length > 0 && (
                  <div className="pt-2 border-t">
                    <div className="font-semibold text-foreground mb-1">Recorded Measurements</div>
                    <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
                      {Object.entries(latestDelegatedWo.measurements_json).map(([k, v]) => (
                        <div key={k} className="p-1.5 rounded bg-muted/50">
                          <span className="text-muted-foreground">{k}:</span> <strong>{String(v)}</strong>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="p-3 rounded-lg bg-background border space-y-2">
                <div className="font-semibold text-foreground">Submitted Photographic Evidence</div>
                {Array.isArray(latestDelegatedWo.evidence_photos) && latestDelegatedWo.evidence_photos.length > 0 ? (
                  <div className="grid grid-cols-2 gap-2">
                    {latestDelegatedWo.evidence_photos
                      .filter((u: unknown): u is string => typeof u === "string" && u.trim().length > 0)
                      .map((u: string) => {
                        const t = u.trim();
                        if (t.startsWith("/api/storage/media?")) return t;
                        const m = t.match(/\/storage\/v1\/object\/(?:public|sign|authenticated)\/solar-uploads\/([^?#]+)/i);
                        if (m && m[1]) return `/api/storage/media?path=${encodeURIComponent(decodeURIComponent(m[1]))}`;
                        return /^https?:\/\//i.test(t) ? t : "";
                      })
                      .filter(Boolean)
                      .map((url: string, idx: number) => (
                      <a
                        key={idx}
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block rounded-lg overflow-hidden border hover:opacity-90"
                      >
                        <img src={url} alt={`Field evidence ${idx + 1}`} className="w-full h-32 object-cover" />
                      </a>
                    ))}
                  </div>
                ) : (
                  <p className="text-muted-foreground">No photos attached to this submission.</p>
                )}
              </div>
            </div>

            <div className="space-y-2 pt-2 border-t border-amber-300/60">
              <Label className="text-xs font-semibold">Senior Technician Verification / Rework Notes</Label>
              <Textarea
                rows={2}
                placeholder="Confirm telemetry recovery / physical fix, or specify follow-up checks needed..."
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
                className="bg-background text-xs"
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  className="bg-emerald-600 hover:bg-emerald-700 text-white"
                  disabled={busy}
                  onClick={() =>
                    runAction({
                      action: "review_delegated_work",
                      outcome: "approve_and_resolve",
                      review_notes: reviewNotes,
                      close_immediately: false,
                    })
                  }
                >
                  <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" /> Verify &amp; Mark Physically Resolved
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="border-amber-500 text-amber-800 dark:text-amber-300"
                  disabled={busy}
                  onClick={() =>
                    runAction({
                      action: "review_delegated_work",
                      outcome: "request_further_work",
                      review_notes: reviewNotes,
                    })
                  }
                >
                  <Wrench className="h-3.5 w-3.5 mr-1.5" /> Request Further Action
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Deep Technical Diagnosis Tabs */}
      <Tabs defaultValue="telemetry" className="w-full">
        <TabsList className="flex flex-wrap h-auto gap-1 bg-muted/60 p-1">
          <TabsTrigger value="telemetry" className="text-xs gap-1.5">
            <Zap className="h-3.5 w-3.5" /> Telemetry &amp; Strings
          </TabsTrigger>
          <TabsTrigger value="diagnosis" className="text-xs gap-1.5">
            <FileText className="h-3.5 w-3.5" /> Fault &amp; Diagnostic Notes
          </TabsTrigger>
          <TabsTrigger value="history" className="text-xs gap-1.5">
            <SprayCan className="h-3.5 w-3.5" /> Site History &amp; Cleaning ({(cleaningHistory || []).length})
          </TabsTrigger>
          <TabsTrigger value="audit" className="text-xs gap-1.5">
            <History className="h-3.5 w-3.5" /> Audit Trail ({(activities || []).length})
          </TabsTrigger>
        </TabsList>

        {/* TAB 1: Telemetry & String/MPPT */}
        <TabsContent value="telemetry" className="pt-4 space-y-6">
          {/* Site Inverters Summary */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Site Inverters &amp; Live Electrical State</CardTitle>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              <Table className="text-xs">
                <TableHeader>
                  <TableRow>
                    <TableHead>Inverter SN / Model</TableHead>
                    <TableHead>OEM</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">AC / DC Power</TableHead>
                    <TableHead className="text-right">Today Gen</TableHead>
                    <TableHead className="text-right">Temp</TableHead>
                    <TableHead className="text-right">Last Seen</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(siteInverters || []).map((inv: any) => (
                    <TableRow
                      key={inv.id}
                      className={inv.id === targetInverter?.id ? "bg-primary/5 font-medium" : ""}
                    >
                      <TableCell>
                        <div className="font-mono font-semibold">{inv.serial_number}</div>
                        <div className="text-[10px] text-muted-foreground">{inv.model} · {inv.capacity_kw} kW</div>
                      </TableCell>
                      <TableCell className="uppercase font-mono">{inv.oem}</TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            inv.canonical_status === "ONLINE"
                              ? "success"
                              : inv.canonical_status === "STANDBY"
                              ? "secondary"
                              : "destructive"
                          }
                          className="text-[10px]"
                        >
                          {inv.canonical_status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right font-mono">
                        {Number(inv.latest_telemetry?.ac_power_kw || 0).toFixed(2)} /{" "}
                        {Number(inv.latest_telemetry?.dc_power_kw || 0).toFixed(2)} kW
                      </TableCell>
                      <TableCell className="text-right font-mono">
                        {Number(inv.latest_telemetry?.daily_generation_kwh || 0).toFixed(1)} kWh
                      </TableCell>
                      <TableCell className="text-right font-mono">
                        {inv.latest_telemetry?.temperature_c ? `${inv.latest_telemetry.temperature_c}°C` : "—"}
                      </TableCell>
                      <TableCell className="text-right text-[11px] text-muted-foreground">
                        {inv.last_seen_at ? formatDateTime(inv.last_seen_at) : "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          {/* Historical AC/DC Power Chart */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">
                Historical Power Telemetry {targetInverter ? `— ${targetInverter.serial_number}` : ""}
              </CardTitle>
            </CardHeader>
            <CardContent>
              {chartData.length === 0 ? (
                <p className="text-xs text-muted-foreground py-6 text-center">
                  No recent inverter telemetry points available.
                </p>
              ) : (
                <div className="h-[220px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={chartData}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="time" className="text-[10px]" />
                      <YAxis className="text-[10px]" />
                      <Tooltip />
                      <Area type="monotone" dataKey="dc" name="DC Power (kW)" stroke="#f59e0b" fill="#f59e0b" fillOpacity={0.12} />
                      <Area type="monotone" dataKey="ac" name="AC Power (kW)" stroke="#10b981" fill="#10b981" fillOpacity={0.18} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </CardContent>
          </Card>

          {/* String & MPPT Readings */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-1.5">
                <Layers className="h-4 w-4 text-primary" /> String / MPPT Channel Readings ({(stringReadings || []).length})
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              <Table className="text-xs">
                <TableHeader>
                  <TableRow>
                    <TableHead>String #</TableHead>
                    <TableHead className="text-right">Voltage (V)</TableHead>
                    <TableHead className="text-right">Current (A)</TableHead>
                    <TableHead className="text-right">Power (kW)</TableHead>
                    <TableHead className="text-right">Last Reading</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(stringReadings || []).length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={5} className="text-center py-6 text-muted-foreground">
                        No individual string/MPPT telemetry recorded for this inverter.
                      </TableCell>
                    </TableRow>
                  ) : (
                    stringReadings.map((s: any) => (
                      <TableRow key={s.id}>
                        <TableCell className="font-mono font-bold">String #{s.string_index}</TableCell>
                        <TableCell className="text-right font-mono">
                          {s.voltage_v !== null ? `${s.voltage_v.toFixed(1)} V` : "—"}
                        </TableCell>
                        <TableCell className="text-right font-mono">
                          {s.current_a !== null ? `${s.current_a.toFixed(2)} A` : "—"}
                        </TableCell>
                        <TableCell className="text-right font-mono">
                          {s.power_kw !== null ? `${s.power_kw.toFixed(2)} kW` : "—"}
                        </TableCell>
                        <TableCell className="text-right text-[11px] text-muted-foreground">
                          {s.last_reading_at ? formatDateTime(s.last_reading_at) : "—"}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* TAB 2: Fault & Diagnostic Notes */}
        <TabsContent value="diagnosis" className="pt-4 space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Issue &amp; OEM Fault Diagnostic Context</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <pre className="whitespace-pre-wrap font-sans bg-muted/40 p-3 rounded-lg border leading-relaxed">
                  {ticket.description || "No description recorded."}
                </pre>
                {ticket.alerts && (
                  <div className="p-3 rounded-lg border bg-amber-50/40 dark:bg-amber-950/20 space-y-1.5">
                    <div className="font-semibold">
                      OEM Alert: {(ticket.alerts.oem || "").toUpperCase()} · Code{" "}
                      <span className="font-mono">{ticket.alerts.alarm_code || ticket.alerts.code}</span>
                    </div>
                    <p className="text-muted-foreground">{ticket.alerts.description}</p>
                    {ticket.alerts.recommended_action && (
                      <p><strong>Recommended Action:</strong> {ticket.alerts.recommended_action}</p>
                    )}
                  </div>
                )}
                {oemIntelligence && (
                  <div className="p-3 rounded-lg border bg-primary/5 space-y-1">
                    <div className="font-semibold text-primary">OEM Alarm Intelligence</div>
                    <p><strong>Definition:</strong> {oemIntelligence.oem_definition}</p>
                    <p><strong>Guidance:</strong> {oemIntelligence.recommended_action}</p>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Senior Technician Diagnostic Notes</CardTitle>
                <CardDescription className="text-xs">
                  Record remote telemetry findings, hypotheses, and whether physical intervention is needed.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                {ticket.diagnostic_notes && (
                  <pre className="whitespace-pre-wrap font-sans bg-muted/40 p-3 rounded-lg border max-h-56 overflow-y-auto">
                    {ticket.diagnostic_notes}
                  </pre>
                )}
                <Textarea
                  rows={3}
                  placeholder="Enter diagnostic observations, string voltage checks, or remote reset results..."
                  value={diagNote}
                  onChange={(e) => setDiagNote(e.target.value)}
                  className="text-xs"
                />
                <Button
                  size="sm"
                  disabled={busy || !diagNote.trim()}
                  onClick={async () => {
                    const ok = await runAction({ action: "add_diagnostic_note", note: diagNote });
                    if (ok) setDiagNote("");
                  }}
                >
                  Save Diagnostic Note
                </Button>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* TAB 3: Site History & Cleaning (Read-Only) */}
        <TabsContent value="history" className="pt-4 space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Previous Issues at {ticket.sites?.name}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                {(previousIssues || []).length === 0 ? (
                  <p className="text-muted-foreground py-4 text-center">No prior issues logged at this site.</p>
                ) : (
                  previousIssues.map((pi: any) => (
                    <Link
                      key={pi.id}
                      href={`/senior-technician/issues/${pi.id}`}
                      className="flex items-center justify-between p-2.5 rounded-lg border hover:bg-muted/40"
                    >
                      <div>
                        <div className="font-medium">{pi.title}</div>
                        <div className="text-[10px] text-muted-foreground">
                          {formatDateTime(pi.created_at)}
                          {pi.resolution_mode ? ` · ${pi.resolution_mode.replace(/_/g, " ")}` : ""}
                        </div>
                      </div>
                      <Badge variant="outline" className="capitalize text-[10px]">{pi.status}</Badge>
                    </Link>
                  ))
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Previous Maintenance Visits</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                {(previousMaintenanceVisits || []).length === 0 ? (
                  <p className="text-muted-foreground py-4 text-center">No previous maintenance visits recorded.</p>
                ) : (
                  previousMaintenanceVisits.map((v: any) => (
                    <div key={v.id} className="p-2.5 rounded-lg border space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-medium">{v.title}</span>
                        <Badge variant="secondary" className="text-[10px] capitalize">{v.status}</Badge>
                      </div>
                      <div className="text-[10px] text-muted-foreground">
                        {v.technician_name || "Unassigned"} · {v.scheduled_date || "—"}
                      </div>
                      {v.execution_findings && (
                        <p className="text-[11px] text-muted-foreground line-clamp-2">{v.execution_findings}</p>
                      )}
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="pb-2 flex flex-row items-center justify-between">
              <div>
                <CardTitle className="text-sm">Cleaning History &amp; Photographic Evidence</CardTitle>
                <CardDescription className="text-xs">
                  Last cleaned: {ticket.sites?.last_cleaned_on ? formatDate(ticket.sites.last_cleaned_on) : "—"} ·
                  Next planned: {ticket.sites?.next_cleaning_date ? formatDate(ticket.sites.next_cleaning_date) : "—"}
                </CardDescription>
              </div>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              <Table className="text-xs">
                <TableHeader>
                  <TableRow>
                    <TableHead>Performed On</TableHead>
                    <TableHead>Remarks</TableHead>
                    <TableHead>Evidence Photos</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(cleaningHistory || []).length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={3} className="text-center py-6 text-muted-foreground">
                        No cleaning logs recorded for this site.
                      </TableCell>
                    </TableRow>
                  ) : (
                    cleaningHistory.map((c: any) => (
                      <TableRow key={c.id}>
                        <TableCell className="whitespace-nowrap font-mono">
                          {formatDateTime(c.performed_at)}
                        </TableCell>
                        <TableCell className="text-muted-foreground">{c.remarks || "—"}</TableCell>
                        <TableCell>
                          <CleaningEvidenceLinks
                            safetyPhotoUrl={c.safety_photo_url}
                            beforePhotoUrl={c.before_photo_url}
                            afterPhotoUrl={c.after_photo_url}
                            damagePhotoUrl={c.damage_photo_url}
                            damageObserved={c.damage_observed}
                            damageType={c.damage_type}
                            remarks={c.remarks}
                          />
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* TAB 4: Audit Trail */}
        <TabsContent value="audit" className="pt-4">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Complete Assignment &amp; Troubleshooting Audit History</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              {(activities || []).length === 0 && (remarks || []).length === 0 ? (
                <p className="text-muted-foreground py-6 text-center">No audit entries recorded yet.</p>
              ) : (
                (activities || []).map((act: any) => (
                  <div key={act.id} className="flex items-start gap-3 p-3 rounded-lg border bg-card">
                    <Clock className="h-4 w-4 text-primary mt-0.5 shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Badge variant="outline" className="text-[10px] uppercase font-mono">
                          {act.activity_type}
                        </Badge>
                        <span className="text-[10px] text-muted-foreground">
                          {formatDateTime(act.created_at)}
                        </span>
                      </div>
                      <p className="mt-1 text-foreground">{act.message}</p>
                      {(act.actor_name || act.actor_role) && (
                        <div className="text-[10px] text-muted-foreground mt-1">
                          Actor: {act.actor_name || "System"} {act.actor_role ? `(${act.actor_role})` : ""}
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* DIALOG 1: Manual Junior Technician Delegation */}
      <Dialog open={delegateOpen} onOpenChange={setDelegateOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <UserCheck className="h-4 w-4 text-indigo-600" /> Assign Physical Site Visit to Site Technician
            </DialogTitle>
            <DialogDescription className="text-xs">
              Manual delegation preserves you as the Technical Issue Owner while assigning a Site Technician to execute physical checks and submit evidence for your review.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 text-xs py-2">
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Select Site Technician *</Label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto p-1">
                {(availableJuniorTechnicians || []).map((jt: any) => {
                  const selected = selectedTechId === jt.id;
                  return (
                    <button
                      key={jt.id}
                      type="button"
                      onClick={() => setSelectedTechId(jt.id)}
                      className={`text-left p-2.5 rounded-lg border transition-colors ${
                        selected
                          ? "border-indigo-600 bg-indigo-50/70 dark:bg-indigo-950/40"
                          : "hover:bg-muted/40"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-foreground">{jt.full_name}</span>
                        <Badge
                          variant={jt.active_total_jobs === 0 ? "success" : "secondary"}
                          className="text-[10px]"
                        >
                          {jt.availability}
                        </Badge>
                      </div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        Team: {jt.team_name} · Active jobs: {jt.active_total_jobs} ({jt.active_technical_jobs} tech, {jt.active_cleaning_jobs} cleaning)
                      </div>
                    </button>
                  );
                })}
              </div>
              {selectedTechObj && selectedTechObj.assigned_jobs.length > 0 && (
                <div className="p-2.5 rounded-lg bg-muted/40 border space-y-1">
                  <div className="font-semibold text-[11px]">
                    Current Assigned Jobs for {selectedTechObj.full_name}:
                  </div>
                  {selectedTechObj.assigned_jobs.map((j: any) => (
                    <div key={j.id} className="text-[11px] text-muted-foreground">
                      • [{j.type}] {j.site_name} — {j.scheduled_date || "Unscheduled"} ({j.status})
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5 sm:col-span-2">
                <Label className="text-xs font-semibold">Delegation Reason *</Label>
                <Select value={delegationReason} onValueChange={setDelegationReason}>
                  <SelectTrigger className="h-9 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {DELEGATION_REASONS.map((r) => (
                      <SelectItem key={r} value={r}>{r}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Expected Visit Date *</Label>
                <Input
                  type="date"
                  value={expectedVisitDate}
                  onChange={(e) => setExpectedVisitDate(e.target.value)}
                  className="h-9 text-xs"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Visit Type</Label>
              <Select value={workType} onValueChange={setWorkType}>
                <SelectTrigger className="h-9 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="inspection">Physical Inspection &amp; Measurements</SelectItem>
                  <SelectItem value="alarm_investigation">Fault / Alarm Investigation</SelectItem>
                  <SelectItem value="maintenance">Corrective Maintenance</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Instructions &amp; Diagnostic Observations *</Label>
              <Textarea
                rows={4}
                placeholder="Specify exact DC/AC isolator checks, Voc/Isc measurements, photos required, and safety notes..."
                value={delegationInstructions}
                onChange={(e) => setDelegationInstructions(e.target.value)}
                className="text-xs"
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDelegateOpen(false)}>Cancel</Button>
            <Button
              className="bg-indigo-600 hover:bg-indigo-700 text-white"
              disabled={busy || !selectedTechId || !delegationInstructions.trim()}
              onClick={async () => {
                const ok = await runAction({
                  action: "delegate",
                  technician_id: selectedTechId,
                  reason: delegationReason,
                  instructions: delegationInstructions,
                  expected_visit_date: expectedVisitDate,
                  work_type: workType,
                });
                if (ok) setDelegateOpen(false);
              }}
            >
              Confirm Delegation
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* DIALOG 2: Remote Resolution */}
      <Dialog open={remoteResolveOpen} onOpenChange={setRemoteResolveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Resolve Issue Remotely</DialogTitle>
            <DialogDescription className="text-xs">
              This records the issue as <strong>Remotely Resolved</strong> (not physically resolved). Only use when telemetry confirms recovery without a site visit.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label className="text-xs font-semibold">Remote Diagnosis &amp; Resolution Summary *</Label>
            <Textarea
              rows={3}
              placeholder="Explain remote verification / OEM reset / grid restoration..."
              value={remoteNotes}
              onChange={(e) => setRemoteNotes(e.target.value)}
              className="text-xs"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoteResolveOpen(false)}>Cancel</Button>
            <Button
              disabled={busy || !remoteNotes.trim()}
              onClick={async () => {
                const ok = await runAction({ action: "resolve_remote", notes: remoteNotes });
                if (ok) {
                  setRemoteResolveOpen(false);
                  setRemoteNotes("");
                }
              }}
            >
              Confirm Remote Resolution
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* DIALOG 3: Escalate */}
      <Dialog open={escalateOpen} onOpenChange={setEscalateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="text-destructive">Escalate Technical Issue</DialogTitle>
            <DialogDescription className="text-xs">
              Elevates priority to P1 Critical and notifies organisation administrators.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label className="text-xs font-semibold">Escalation Reason *</Label>
            <Textarea
              rows={3}
              placeholder="e.g. Suspected inverter IGBT failure requiring OEM RMA / warranty replacement..."
              value={escalateReason}
              onChange={(e) => setEscalateReason(e.target.value)}
              className="text-xs"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEscalateOpen(false)}>Cancel</Button>
            <Button
              variant="destructive"
              disabled={busy || !escalateReason.trim()}
              onClick={async () => {
                const ok = await runAction({ action: "escalate", reason: escalateReason });
                if (ok) {
                  setEscalateOpen(false);
                  setEscalateReason("");
                }
              }}
            >
              Escalate to P1
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
