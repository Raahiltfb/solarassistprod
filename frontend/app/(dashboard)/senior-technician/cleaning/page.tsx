"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Calendar, Plus, Search, SprayCan } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CleaningEvidenceLinks } from "@/components/cleaning-evidence-links";
import { CleaningLogDialog } from "@/components/cleaning/cleaning-log-dialog";
import { CleaningAttemptStatusBadge } from "@/components/cleaning/cleaning-log-meta";
import { computeSiteCleaningOverdue } from "@/lib/cleaning-schedule-sync";
import { formatDate, formatDateTime } from "@/lib/utils";
import { toast } from "sonner";

export default function SeniorTechnicianCleaningReadOnlyPage() {
  const [sites, setSites] = useState<any[]>([]);
  const [visits, setVisits] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [contractQuotas, setContractQuotas] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);

  async function loadCleaning() {
    try {
      const res = await fetch("/api/senior-technician/cleaning", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Failed to load cleaning history");
      } else {
        setSites(json.sites ?? []);
        setVisits(json.visits ?? []);
        setLogs(json.logs ?? []);
        setContractQuotas(json.contractQuotas ?? []);
      }
    } catch (err: any) {
      toast.error(err?.message || "Network error");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadCleaning();
  }, []);

  const q = search.trim().toLowerCase();
  const filteredSites = useMemo(
    () =>
      sites.filter(
        (s) =>
          !q ||
          (s.name || "").toLowerCase().includes(q) ||
          (s.location || "").toLowerCase().includes(q)
      ),
    [sites, q]
  );

  const filteredVisits = useMemo(
    () =>
      visits.filter(
        (v) =>
          !q ||
          (v.sites?.name || "").toLowerCase().includes(q) ||
          (v.cleaning_locations?.name || "").toLowerCase().includes(q)
      ),
    [visits, q]
  );

  const filteredLogs = useMemo(
    () =>
      logs.filter(
        (l) =>
          !q ||
          (l.sites?.name || "").toLowerCase().includes(q) ||
          (l.remarks || "").toLowerCase().includes(q)
      ),
    [logs, q]
  );

  const filteredQuotas = useMemo(
    () =>
      contractQuotas.filter(
        (c) =>
          !q ||
          (c.site_name || "").toLowerCase().includes(q) ||
          (c.site_location || "").toLowerCase().includes(q)
      ),
    [contractQuotas, q]
  );

  return (
    <div className="space-y-6 pb-10" data-testid="senior-tech-cleaning-readonly">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-display font-semibold">
            Cleaning Schedules &amp; Evidence History
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Site cleaning dates, scheduled visits, and photographic reports across the fleet.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
          <div className="relative flex-1 sm:w-72">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Filter by site or group..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 h-9 text-xs"
            />
          </div>
          <CleaningLogDialog
            onSubmitted={loadCleaning}
            trigger={
              <Button data-testid="new-cleaning-btn" variant="default" className="text-xs h-9 shrink-0">
                <Plus className="h-4 w-4 mr-1.5" />
                Log Cleaning
              </Button>
            }
          />
        </div>
      </div>

      {filteredQuotas.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Contract Cleaning Cycle Progress</CardTitle>
            <CardDescription className="text-xs">
              Completed cleanings vs. pending cleanings remaining in each active AMC contract cycle.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {filteredQuotas.map((cq) => (
              <div key={cq.id} className="rounded-lg border p-3.5 space-y-2 bg-card">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Link href={`/sites/${cq.site_id}`} className="font-semibold text-sm truncate block hover:underline">
                      {cq.site_name}
                    </Link>
                    <div className="text-[11px] text-muted-foreground font-mono">
                      {formatDate(cq.start_date)} – {formatDate(cq.end_date)}
                    </div>
                  </div>
                  <Badge variant="outline" className="text-[10px] font-mono shrink-0">
                    {cq.pct}%
                  </Badge>
                </div>
                <div className="w-full h-2 rounded-full bg-muted overflow-hidden">
                  <div
                    className={`h-full rounded-full ${cq.pending === 0 ? "bg-emerald-500" : "bg-primary"}`}
                    style={{ width: `${Math.min(100, cq.pct)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-xs pt-0.5">
                  <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                    {cq.completed} / {cq.contracted} completed
                  </span>
                  <span className="font-semibold text-amber-700 dark:text-amber-400">
                    {cq.pending} pending
                  </span>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Tabs defaultValue="schedules">
        <TabsList>
          <TabsTrigger value="schedules" className="text-xs gap-1.5">
            <Calendar className="h-3.5 w-3.5" /> Site Cleaning Status ({filteredSites.length})
          </TabsTrigger>
          <TabsTrigger value="visits" className="text-xs gap-1.5">
            <SprayCan className="h-3.5 w-3.5" /> Scheduled Visits ({filteredVisits.length})
          </TabsTrigger>
          <TabsTrigger value="logs" className="text-xs gap-1.5">
            Completed Logs &amp; Photos ({filteredLogs.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="schedules" className="pt-4">
          <Card>
            <CardContent className="p-0 overflow-x-auto">
              <Table className="text-xs">
                <TableHeader>
                  <TableRow>
                    <TableHead>Site</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Last Cleaned Date</TableHead>
                    <TableHead>Due Date</TableHead>
                    <TableHead className="text-center">Cycle (Days)</TableHead>
                    <TableHead className="text-right">Days Overdue</TableHead>
                    <TableHead className="text-right">Cleanings Missed</TableHead>
                    <TableHead>Schedule Mode</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {loading ? (
                    <TableRow><TableCell colSpan={8} className="text-center py-8 text-muted-foreground">Loading...</TableCell></TableRow>
                  ) : (
                    filteredSites
                      .map((s) => ({ site: s, metrics: computeSiteCleaningOverdue(s) }))
                      .sort((a, b) => b.metrics.daysOverdue - a.metrics.daysOverdue)
                      .map(({ site: s, metrics }) => (
                        <TableRow key={s.id}>
                          <TableCell className="font-medium">
                            <Link href={`/sites/${s.id}`} className="hover:underline text-foreground">
                              {s.name}
                            </Link>
                            {s.location && <div className="text-[11px] text-muted-foreground font-normal">{s.location}</div>}
                          </TableCell>
                          <TableCell>
                            {metrics.status === "OVERDUE" ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300">
                                OVERDUE
                              </span>
                            ) : metrics.status === "DUE_TODAY" ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                                DUE TODAY
                              </span>
                            ) : metrics.status === "DUE_SOON" ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                                DUE SOON
                              </span>
                            ) : metrics.status === "ON_TRACK" ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                ON TRACK
                              </span>
                            ) : (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold bg-muted text-muted-foreground">
                                NO LOG
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="font-mono">{metrics.lastCleanedOn ? formatDate(metrics.lastCleanedOn) : "—"}</TableCell>
                          <TableCell className="font-mono">{metrics.dueDate ? formatDate(metrics.dueDate) : "—"}</TableCell>
                          <TableCell className="text-center font-mono">{metrics.cycleDays}</TableCell>
                          <TableCell className="text-right font-mono">
                            {metrics.daysOverdue > 0 ? (
                              <span className="font-bold text-red-600 dark:text-red-400">{metrics.daysOverdue}</span>
                            ) : (
                              <span className="text-muted-foreground">0</span>
                            )}
                          </TableCell>
                          <TableCell className="text-right font-mono">
                            {metrics.missedCleanings > 0 ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md font-bold bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300">
                                {metrics.missedCleanings}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">0</span>
                            )}
                          </TableCell>
                          <TableCell>
                            <Badge variant="secondary" className="text-[10px] capitalize">
                              {s.cleaning_schedule_type || "suggested"}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="visits" className="pt-4">
          <Card>
            <CardContent className="p-0 overflow-x-auto">
              <Table className="text-xs">
                <TableHeader>
                  <TableRow>
                    <TableHead>Scheduled Date</TableHead>
                    <TableHead>Site / Group</TableHead>
                    <TableHead>Cleaning Team</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredVisits.length === 0 ? (
                    <TableRow><TableCell colSpan={4} className="text-center py-8 text-muted-foreground">No scheduled visits found.</TableCell></TableRow>
                  ) : (
                    filteredVisits.map((v) => (
                      <TableRow key={v.id}>
                        <TableCell className="font-mono">{v.scheduled_date ? formatDate(v.scheduled_date) : "—"}</TableCell>
                        <TableCell className="font-medium">
                          {v.cleaning_locations?.name ? (
                            v.cleaning_locations.name
                          ) : v.site_id ? (
                            <Link href={`/sites/${v.site_id}`} className="hover:underline text-foreground">
                              {v.sites?.name || "—"}
                            </Link>
                          ) : (
                            v.sites?.name || "—"
                          )}
                        </TableCell>
                        <TableCell className="text-muted-foreground">{v.technician_teams?.name || "—"}</TableCell>
                        <TableCell>
                          <Badge variant="outline" className="capitalize text-[10px]">{v.status}</Badge>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="logs" className="pt-4">
          <Card>
            <CardContent className="p-0 overflow-x-auto">
              <Table className="text-xs">
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Site</TableHead>
                    <TableHead>Remarks</TableHead>
                    <TableHead>Evidence</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredLogs.length === 0 ? (
                    <TableRow><TableCell colSpan={4} className="text-center py-8 text-muted-foreground">No completed logs found.</TableCell></TableRow>
                  ) : (
                    filteredLogs.map((l) => (
                      <TableRow key={l.id}>
                        <TableCell className="font-mono whitespace-nowrap">{formatDateTime(l.performed_at)}</TableCell>
                        <TableCell className="font-medium">
                          <div className="flex flex-col gap-1">
                            {l.site_id ? (
                              <Link href={`/sites/${l.site_id}`} className="hover:underline text-foreground">
                                {l.sites?.name || "—"}
                              </Link>
                            ) : (
                              <span>{l.sites?.name || "—"}</span>
                            )}
                            <CleaningAttemptStatusBadge
                              attemptStatus={l.attempt_status}
                              notDoneReason={l.not_done_reason}
                            />
                          </div>
                        </TableCell>
                        <TableCell className="text-muted-foreground max-w-md">{l.remarks || "—"}</TableCell>
                        <TableCell>
                          <CleaningEvidenceLinks
                            safetyPhotoUrl={l.safety_photo_url}
                            beforePhotoUrl={l.before_photo_url}
                            afterPhotoUrl={l.after_photo_url}
                            damagePhotoUrl={l.damage_photo_url}
                            damageObserved={l.damage_observed}
                            damageType={l.damage_type}
                            remarks={l.remarks}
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
      </Tabs>
    </div>
  );
}
