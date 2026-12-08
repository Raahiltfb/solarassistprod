"use client";

import { useEffect, useMemo, useState, Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
  AlertTriangle,
  ArrowUpDown,
  Clock,
  RefreshCw,
  Search,
  Wrench,
  ChevronRight,
} from "lucide-react";
import { formatDateTime } from "@/lib/utils";
import { toast } from "sonner";

const PRIORITY_STYLES: Record<string, string> = {
  p1: "bg-red-100 text-red-800 border-red-300 dark:bg-red-950/60 dark:text-red-300",
  p2: "bg-orange-100 text-orange-800 border-orange-300 dark:bg-orange-950/60 dark:text-orange-300",
  p3: "bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300",
  p4: "bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300",
};

const STAGE_LABELS: Record<string, string> = {
  new: "New",
  acknowledged: "Acknowledged",
  diagnosing: "Diagnosing",
  physical_inspection_required: "Physical Required",
  delegated: "Delegated",
  visit_in_progress: "Visit In Progress",
  awaiting_senior_review: "Awaiting Review",
  resolved: "Resolved",
  closed: "Closed",
  escalated: "Escalated",
};

function TroubleshootingQueueContent() {
  const searchParams = useSearchParams();
  const [queue, setQueue] = useState<any[]>([]);
  const [sites, setSites] = useState<Array<{ id: string; name: string }>>([]);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState("");
  const [priorityFilter, setPriorityFilter] = useState(searchParams.get("priority") || "all");
  const [siteFilter, setSiteFilter] = useState("all");
  const [oemFilter, setOemFilter] = useState("all");
  const [issueTypeFilter, setIssueTypeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState(searchParams.get("stage") || "active");
  const [dateFilter, setDateFilter] = useState("all");
  const [sortBy, setSortBy] = useState<"severity_age" | "newest" | "oldest">("severity_age");

  async function load() {
    setLoading(true);
    try {
      const res = await fetch("/api/senior-technician/queue", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Failed to load queue");
      } else {
        setQueue(json.queue ?? []);
        setSites(json.sites ?? []);
      }
    } catch (err: any) {
      toast.error(err?.message || "Network error");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const nowMs = Date.now();
    const prioRank: Record<string, number> = { p1: 1, p2: 2, p3: 3, p4: 4 };

    return queue
      .filter((item) => {
        if (priorityFilter !== "all" && item.priority !== priorityFilter) return false;
        if (siteFilter !== "all" && item.site_id !== siteFilter) return false;
        if (oemFilter !== "all" && item.oem !== oemFilter) return false;
        if (issueTypeFilter !== "all" && item.issue_type !== issueTypeFilter) return false;

        if (statusFilter === "active") {
          if (["resolved", "closed"].includes(item.status)) return false;
        } else if (statusFilter === "overdue") {
          if (!item.is_overdue) return false;
        } else if (statusFilter !== "all") {
          if (item.troubleshooting_stage !== statusFilter && item.status !== statusFilter) return false;
        }

        if (dateFilter !== "all") {
          const ageHours = (nowMs - new Date(item.first_detected_at).getTime()) / 3600_000;
          if (dateFilter === "24h" && ageHours > 24) return false;
          if (dateFilter === "7d" && ageHours > 24 * 7) return false;
          if (dateFilter === "30d" && ageHours > 24 * 30) return false;
        }

        if (q) {
          const hay = [
            item.site_name,
            item.site_location,
            item.title,
            item.inverter_serial,
            item.inverter_model,
            item.fault_code,
            item.oem,
            item.delegated_technician_name,
          ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }

        return true;
      })
      .sort((a, b) => {
        if (sortBy === "newest") {
          return new Date(b.first_detected_at).getTime() - new Date(a.first_detected_at).getTime();
        }
        if (sortBy === "oldest") {
          return new Date(a.first_detected_at).getTime() - new Date(b.first_detected_at).getTime();
        }
        // Default: Severity then oldest first (longest unresolved age)
        const pa = prioRank[a.priority] || 4;
        const pb = prioRank[b.priority] || 4;
        if (pa !== pb) return pa - pb;
        return new Date(a.first_detected_at).getTime() - new Date(b.first_detected_at).getTime();
      });
  }, [queue, search, priorityFilter, siteFilter, oemFilter, issueTypeFilter, statusFilter, dateFilter, sortBy]);

  return (
    <div className="space-y-6 pb-10" data-testid="senior-tech-queue">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-display font-semibold">
            Technical Troubleshooting Queue
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Unified fleet fault &amp; monitoring issue pipeline across Solis, Feston, Growatt, Suryalogix, and Sungrow.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={load} className="gap-1.5">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link href="/senior-technician">← Command Centre</Link>
          </Button>
        </div>
      </div>

      {/* Filters Toolbar */}
      <Card>
        <CardContent className="p-4 space-y-3">
          <div className="flex flex-wrap gap-2.5">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search site name, inverter SN, fault code..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9 h-9 text-xs"
              />
            </div>

            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-44 h-9 text-xs"><SelectValue placeholder="Workflow Status" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="active">All Active Issues</SelectItem>
                <SelectItem value="all">All (Including Closed)</SelectItem>
                <SelectItem value="new">New</SelectItem>
                <SelectItem value="acknowledged">Acknowledged</SelectItem>
                <SelectItem value="diagnosing">Diagnosing</SelectItem>
                <SelectItem value="physical_inspection_required">Physical Required</SelectItem>
                <SelectItem value="delegated">Delegated</SelectItem>
                <SelectItem value="visit_in_progress">Visit In Progress</SelectItem>
                <SelectItem value="awaiting_senior_review">Awaiting Senior Review</SelectItem>
                <SelectItem value="escalated">Escalated</SelectItem>
                <SelectItem value="overdue">Overdue SLA</SelectItem>
                <SelectItem value="resolved">Resolved</SelectItem>
                <SelectItem value="closed">Closed</SelectItem>
              </SelectContent>
            </Select>

            <Select value={priorityFilter} onValueChange={setPriorityFilter}>
              <SelectTrigger className="w-32 h-9 text-xs"><SelectValue placeholder="Priority" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Priorities</SelectItem>
                <SelectItem value="p1">P1 Critical</SelectItem>
                <SelectItem value="p2">P2 High</SelectItem>
                <SelectItem value="p3">P3 Medium</SelectItem>
                <SelectItem value="p4">P4 Low</SelectItem>
              </SelectContent>
            </Select>

            <Select value={oemFilter} onValueChange={setOemFilter}>
              <SelectTrigger className="w-36 h-9 text-xs"><SelectValue placeholder="OEM" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All OEMs</SelectItem>
                <SelectItem value="solis">Solis</SelectItem>
                <SelectItem value="feston">Feston</SelectItem>
                <SelectItem value="growatt">Growatt</SelectItem>
                <SelectItem value="suryalogix">Suryalogix</SelectItem>
                <SelectItem value="sungrow">Sungrow</SelectItem>
              </SelectContent>
            </Select>

            <Select value={issueTypeFilter} onValueChange={setIssueTypeFilter}>
              <SelectTrigger className="w-44 h-9 text-xs"><SelectValue placeholder="Issue Type" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Issue Types</SelectItem>
                <SelectItem value="communication_offline">Offline / Comm Loss</SelectItem>
                <SelectItem value="string_mppt">String / MPPT</SelectItem>
                <SelectItem value="oem_alarm">OEM Fault / Alarm</SelectItem>
                <SelectItem value="abnormal_generation">Abnormal Generation</SelectItem>
                <SelectItem value="hardware">Hardware / Inverter</SelectItem>
              </SelectContent>
            </Select>

            <Select value={siteFilter} onValueChange={setSiteFilter}>
              <SelectTrigger className="w-44 h-9 text-xs"><SelectValue placeholder="Site" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Sites</SelectItem>
                {sites.map((s) => (
                  <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select value={dateFilter} onValueChange={setDateFilter}>
              <SelectTrigger className="w-32 h-9 text-xs"><SelectValue placeholder="Date" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Dates</SelectItem>
                <SelectItem value="24h">Last 24h</SelectItem>
                <SelectItem value="7d">Last 7 Days</SelectItem>
                <SelectItem value="30d">Last 30 Days</SelectItem>
              </SelectContent>
            </Select>

            <Select value={sortBy} onValueChange={(v: any) => setSortBy(v)}>
              <SelectTrigger className="w-44 h-9 text-xs">
                <ArrowUpDown className="h-3.5 w-3.5 mr-1.5" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="severity_age">Severity &amp; Age</SelectItem>
                <SelectItem value="newest">Newest First</SelectItem>
                <SelectItem value="oldest">Oldest First</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="text-xs text-muted-foreground">
            Showing <span className="font-semibold text-foreground">{filtered.length}</span> of {queue.length} technical issue(s)
          </div>
        </CardContent>
      </Card>

      {/* Queue Table */}
      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <Table className="text-xs">
            <TableHeader>
              <TableRow>
                <TableHead>Priority</TableHead>
                <TableHead>Site &amp; Capacity</TableHead>
                <TableHead>OEM / Equipment</TableHead>
                <TableHead>Issue &amp; Fault Code</TableHead>
                <TableHead>Detected / Observed</TableHead>
                <TableHead>Equip Status</TableHead>
                <TableHead>Ownership &amp; Execution</TableHead>
                <TableHead>Workflow &amp; Physical</TableHead>
                <TableHead className="text-right">Open</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={9} className="text-center py-10 text-muted-foreground">
                    Loading troubleshooting queue...
                  </TableCell>
                </TableRow>
              ) : filtered.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={9} className="text-center py-10 text-muted-foreground">
                    No issues match the selected filters.
                  </TableCell>
                </TableRow>
              ) : (
                filtered.map((item) => (
                  <TableRow key={item.id} className="hover:bg-muted/40">
                    <TableCell>
                      <Badge variant="outline" className={`uppercase font-mono text-[10px] ${PRIORITY_STYLES[item.priority] || ""}`}>
                        {item.priority}
                      </Badge>
                      {item.is_overdue && (
                        <div className="text-[10px] text-destructive font-semibold mt-0.5 flex items-center gap-0.5">
                          <Clock className="h-2.5 w-2.5" /> Overdue
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="font-semibold text-foreground">{item.site_name}</div>
                      <div className="text-[10px] text-muted-foreground">
                        {item.site_capacity_kwp ? `${item.site_capacity_kwp} kWp` : "—"}
                        {item.site_location ? ` · ${item.site_location}` : ""}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="secondary" className="uppercase font-mono text-[10px]">
                        {item.oem}
                      </Badge>
                      <div className="text-[10px] font-mono text-muted-foreground mt-0.5">
                        {item.inverter_serial || "Site-level"}
                      </div>
                    </TableCell>
                    <TableCell className="max-w-xs">
                      <div className="font-medium text-foreground line-clamp-2">{item.title}</div>
                      {item.fault_code && (
                        <div className="text-[10px] font-mono text-amber-700 dark:text-amber-400 mt-0.5">
                          Fault: {item.fault_code}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-[11px] text-muted-foreground">
                      <div>1st: {formatDateTime(item.first_detected_at)}</div>
                      <div>Last: {formatDateTime(item.last_observed_at)}</div>
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          item.equipment_status === "ONLINE"
                            ? "success"
                            : item.equipment_status === "STANDBY"
                            ? "secondary"
                            : "destructive"
                        }
                        className="text-[10px]"
                      >
                        {item.equipment_status}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div className="text-[11px]">
                        <span className="text-muted-foreground">Owner: </span>
                        <span className="font-medium">{item.senior_owner_name || "Senior Tech"}</span>
                      </div>
                      {item.delegated_technician_name && (
                        <div className="text-[11px] text-indigo-700 dark:text-indigo-300 font-medium">
                          Exec: {item.delegated_technician_name}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={item.troubleshooting_stage === "awaiting_senior_review" ? "default" : "outline"}
                        className={`text-[10px] ${
                          item.troubleshooting_stage === "awaiting_senior_review" ? "bg-amber-600 text-white" : ""
                        }`}
                      >
                        {STAGE_LABELS[item.troubleshooting_stage] || item.troubleshooting_stage}
                      </Badge>
                      <div className="text-[10px] text-muted-foreground mt-0.5">
                        {item.requires_physical_inspection ? "Physical visit required" : "Remote triage"}
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button asChild size="sm" variant="outline" className="h-7 px-2.5 text-xs">
                        <Link href={`/senior-technician/issues/${item.id}`}>
                          Open <ChevronRight className="h-3.5 w-3.5 ml-0.5" />
                        </Link>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

export default function SeniorTechnicianQueuePage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-sm text-muted-foreground">Loading queue...</div>}>
      <TroubleshootingQueueContent />
    </Suspense>
  );
}
