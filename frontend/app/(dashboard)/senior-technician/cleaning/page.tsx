"use client";

import { useEffect, useMemo, useState } from "react";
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
import { Calendar, Eye, Search, SprayCan } from "lucide-react";
import { CleaningEvidenceLinks } from "@/components/cleaning-evidence-links";
import { formatDate, formatDateTime } from "@/lib/utils";
import { toast } from "sonner";

export default function SeniorTechnicianCleaningReadOnlyPage() {
  const [sites, setSites] = useState<any[]>([]);
  const [visits, setVisits] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/senior-technician/cleaning", { cache: "no-store" });
        const json = await res.json();
        if (!res.ok) {
          toast.error(json.error || "Failed to load cleaning history");
        } else {
          setSites(json.sites ?? []);
          setVisits(json.visits ?? []);
          setLogs(json.logs ?? []);
        }
      } catch (err: any) {
        toast.error(err?.message || "Network error");
      } finally {
        setLoading(false);
      }
    })();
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

  return (
    <div className="space-y-6 pb-10" data-testid="senior-tech-cleaning-readonly">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="gap-1 text-[11px]">
              <Eye className="h-3 w-3" /> Read-Only Access
            </Badge>
          </div>
          <h1 className="text-2xl sm:text-3xl font-display font-semibold mt-1">
            Cleaning Schedules &amp; Evidence History
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            View site cleaning dates, scheduled visits, and photographic reports for soiling diagnosis. Schedule changes remain managed by Operations Admins.
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Filter by site or group..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9 h-9 text-xs"
          />
        </div>
      </div>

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
                    <TableHead>Location</TableHead>
                    <TableHead className="text-right">Cycle</TableHead>
                    <TableHead>Last Cleaned</TableHead>
                    <TableHead>Next Planned</TableHead>
                    <TableHead>Schedule Mode</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {loading ? (
                    <TableRow><TableCell colSpan={6} className="text-center py-8 text-muted-foreground">Loading...</TableCell></TableRow>
                  ) : (
                    filteredSites.map((s) => (
                      <TableRow key={s.id}>
                        <TableCell className="font-medium">{s.name}</TableCell>
                        <TableCell className="text-muted-foreground">{s.location || "—"}</TableCell>
                        <TableCell className="text-right font-mono">{s.cleaning_cycle_days || 15}d</TableCell>
                        <TableCell className="font-mono">{s.last_cleaned_on ? formatDate(s.last_cleaned_on) : "—"}</TableCell>
                        <TableCell className="font-mono">{s.next_cleaning_date ? formatDate(s.next_cleaning_date) : "—"}</TableCell>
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
                          {v.cleaning_locations?.name || v.sites?.name || "—"}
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
                        <TableCell className="font-medium">{l.sites?.name || "—"}</TableCell>
                        <TableCell className="text-muted-foreground max-w-md">{l.remarks || "—"}</TableCell>
                        <TableCell>
                          <CleaningEvidenceLinks
                            safetyPhotoUrl={l.safety_photo_url}
                            beforePhotoUrl={l.before_photo_url}
                            afterPhotoUrl={l.after_photo_url}
                            damagePhotoUrl={l.damage_photo_url}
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
