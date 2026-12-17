import { notFound } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { KpiCard } from "@/components/kpi-card";
import { PerformanceAnalyticsSection } from "@/components/performance-analytics-section";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Zap, Activity, Thermometer, Sun, AlertTriangle, Clock, Ticket } from "lucide-react";
import { kWh, pct, formatDate, formatDateTime } from "@/lib/utils";
import { getInverterStatus } from "@/lib/status-utils";
import { expectedDailyGeneration } from "@/lib/integrations/solcast";
import { SiteCleaningConfigButton } from "@/components/sites/site-cleaning-config-button";
import { CleaningEvidenceLinks } from "@/components/cleaning-evidence-links";
import { CleaningAttemptStatusBadge, CleaningLogCrewInfo, CleaningLogGpsLink } from "@/components/cleaning/cleaning-log-meta";
import { TechnicalVisitLogDialog } from "@/components/technical-visit-log-dialog";
import { resolveCleaningLogCrew, type TeamWithMembers } from "@/lib/cleaning-log-helpers";

export default async function SiteDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ tab?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const defaultTab = sp?.tab === "alerts" ? "alerts" : "inverters";
  const sb = await createClient();

  const { data: site } = await sb.from("sites").select("*").eq("id", id).single();
  if (!site) notFound();

  const { data: { user } } = await sb.auth.getUser();
  const { data: currentProfile } = user
    ? await sb.from("profiles").select("role").eq("id", user.id).maybeSingle()
    : { data: null };
  const isAdmin = currentProfile?.role === "super_admin" || currentProfile?.role === "epc_admin";
  const canLogTechVisit = isAdmin || currentProfile?.role === "senior_technician";

  // Parallel data fetching for site detail aggregates & related collections
  const [invRes, alertsRes, cleaningRes, ticketsRes, ruleRes, canonicalVisitsRes, teamsRes, techVisitsRes] = await Promise.all([
    sb.from("inverters").select("*").eq("site_id", id).order("oem_device_id"),
    sb.from("alerts").select("*").eq("site_id", id).order("triggered_at", { ascending: false }),
    sb.from("cleaning_logs").select("*, profiles!cleaning_logs_performed_by_fkey(id, full_name)").eq("site_id", id).order("performed_at", { ascending: false }).limit(20),
    sb.from("tickets").select("*").eq("site_id", id).order("created_at", { ascending: false }),
    sb.from("site_cleaning_rules").select("*").eq("site_id", id).maybeSingle(),
    sb.from("cleaning_visits").select("*, technician_teams(id, name, color_code)").eq("site_id", id).order("target_due_date", { ascending: false }).limit(20),
    isAdmin
      ? sb.from("technician_teams").select("*, technician_team_members(technician_id, profiles(id, full_name))").order("name")
      : Promise.resolve({ data: [] }),
    sb.from("work_orders").select("*, profiles:technician_id(id, full_name)").eq("site_id", id).neq("type", "cleaning").eq("status", "completed").order("completed_at", { ascending: false }).limit(30),
  ]);

  const inverters = invRes.data ?? [];
  const alerts = alertsRes.data ?? [];
  const cleaning = cleaningRes.data ?? [];
  const tickets = ticketsRes.data ?? [];
  const rule = ruleRes.data ?? null;
  const canonicalVisits = canonicalVisitsRes.data ?? [];
  const allTeams = (teamsRes.data ?? []) as TeamWithMembers[];
  const technicalVisits = techVisitsRes.data ?? [];

  const inverterIds = inverters.map((i) => i.id);

  let strings: any[] = [];
  let latestStringTelemetry = new Map<string, any>();
  let latestTelemetryMap = new Map<string, any>();

  if (inverterIds.length > 0) {
    const [strRes, latestTelRes] = await Promise.all([
      sb.from("strings").select("*").in("inverter_id", inverterIds),
      sb.rpc("get_latest_telemetry", { inverter_ids: inverterIds })
    ]);

    strings = strRes.data ?? [];
    const latestTel = latestTelRes.data ?? [];
    for (const t of latestTel) {
      latestTelemetryMap.set(t.inverter_id, t);
    }

    const stringIds = strings.map((s) => s.id);
    if (stringIds.length > 0) {
      const { data: stData } = await sb
        .from("string_telemetry")
        .select("string_id, voltage_v, current_a, power_kw, status, timestamp")
        .in("string_id", stringIds)
        .order("timestamp", { ascending: false })
        .limit(Math.max(stringIds.length * 2, 64));
      
      for (const st of stData ?? []) {
        if (!latestStringTelemetry.has(st.string_id)) {
          latestStringTelemetry.set(st.string_id, st);
        }
      }
    }
  }

  // Aggregate Site Metrics
  let currentPower = 0;
  let todayGeneration = 0;
  let totalGeneration = 0;
  for (const inv of inverters) {
    const tel = latestTelemetryMap.get(inv.id);
    if (tel) {
      currentPower += Number(tel.ac_power_kw || 0);
      todayGeneration += Number(tel.daily_generation_kwh || 0);
      totalGeneration += Number(tel.total_generation_kwh || 0);
    }
  }

  // Format lifetime generation helper
  function formatLifetimeGeneration(kwh: number) {
    if (kwh >= 1000) {
      return `${(kwh / 1000.0).toFixed(2)} MWh`;
    }
    return `${kwh.toFixed(1)} kWh`;
  }

  const specificYieldVal = Number(site.capacity_kwp) > 0 ? (todayGeneration / Number(site.capacity_kwp)) : 0;
  const expectedKw = expectedDailyGeneration(Number(site.capacity_kwp), Number(site.latitude)) / 24;
  const expectedGenerationDaily = expectedDailyGeneration(Number(site.capacity_kwp), Number(site.latitude));
  const performance = expectedGenerationDaily > 0 ? Math.min(100, (todayGeneration / expectedGenerationDaily) * 100) : 0;
  
  let communicatingCount = 0;
  for (const inv of inverters) {
    const tel = latestTelemetryMap.get(inv.id);
    const status = getInverterStatus(inv, tel);
    if (status !== "OFFLINE") {
      communicatingCount++;
    }
  }
  const healthScore = inverters.length > 0 ? Math.round((communicatingCount / inverters.length) * 100) : 100;

  const lastCleaned = site.last_cleaned_on ? new Date(site.last_cleaned_on) : null;
  const daysSinceClean = lastCleaned ? Math.floor((Date.now() - lastCleaned.getTime()) / 86400_000) : null;

  const activeAlertsCount = alerts.filter((a) => a.status === "open").length;
  const openTicketsCount = tickets.filter((t) => ["open", "in_progress", "on_hold"].includes(t.status)).length;
  const closedTicketsCount = tickets.filter((t) => t.status === "closed" || t.status === "resolved").length;

  return (
    <div className="space-y-6" data-testid="site-detail">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="text-xs text-muted-foreground uppercase tracking-wider mb-1">Site</div>
          <h1 className="text-3xl font-display font-semibold">{site.name}</h1>
          <p className="text-sm text-muted-foreground">
            {site.location} · {Number(site.capacity_kwp).toLocaleString()} kWp · commissioned {formatDate(site.commissioned_on)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canLogTechVisit && (
            <TechnicalVisitLogDialog
              initialSiteId={site.id}
              initialSiteName={site.name}
            />
          )}
          <SiteCleaningConfigButton site={site} rule={rule} variant="default" />
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard label="Current Power" value={`${currentPower.toFixed(2)} kW`} sub="Active fleet output" icon={Zap} accent="primary" />
        <KpiCard label="Today's generation" value={kWh(todayGeneration)} sub={`Expected: ${kWh(expectedGenerationDaily)}`} icon={Sun} accent={performance > 85 ? "success" : "warning"} />
        <KpiCard label="Health score" value={`${healthScore}%`} sub={`${communicatingCount}/${inverters.length} communicating`} icon={Activity} accent={healthScore > 90 ? "success" : "warning"} />
        <KpiCard
          label="Cleaning"
          value={daysSinceClean !== null ? `${daysSinceClean}d ago` : "—"}
          sub={site.last_cleaned_on ? `Last: ${formatDate(site.last_cleaned_on)} · Cycle: ${site.cleaning_cycle_days}d` : "Never recorded"}
          icon={Thermometer}
          accent={daysSinceClean !== null && daysSinceClean > site.cleaning_cycle_days ? "destructive" : "success"}
        />
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard label="Lifetime Generation" value={formatLifetimeGeneration(totalGeneration)} sub="Total yield over system lifetime" icon={Zap} />
        <KpiCard label="Specific Yield" value={`${specificYieldVal.toFixed(2)} kWh/kWp`} sub="Today's yield ratio" icon={Activity} accent="success" />
        <KpiCard label="Active alerts" value={activeAlertsCount} sub="Awaiting review" icon={AlertTriangle} accent={activeAlertsCount > 0 ? "warning" : "success"} />
        <KpiCard label="Ticket summary" value={`${openTicketsCount} Open`} sub={`${closedTicketsCount} resolved/closed`} icon={Clock} accent={openTicketsCount > 0 ? "warning" : "success"} />
      </div>

      <Card>
        <CardContent className="pt-6">
          <PerformanceAnalyticsSection
            siteId={id}
            isSite={true}
            initialInverterIds={inverterIds}
            initialTotalCapacity={Number(site.capacity_kwp || 0)}
          />
        </CardContent>
      </Card>

      <Tabs defaultValue={defaultTab}>
        <TabsList>
          <TabsTrigger value="inverters" data-testid="tab-inverters">Inverters ({inverters.length})</TabsTrigger>
          <TabsTrigger value="alerts" data-testid="tab-alerts">Alerts ({alerts.length})</TabsTrigger>
          <TabsTrigger value="cleaning" data-testid="tab-cleaning">Cleaning ({cleaning.length})</TabsTrigger>
          <TabsTrigger value="technical-visits" data-testid="tab-technical-visits">Technical Visits ({technicalVisits.length})</TabsTrigger>
          <TabsTrigger value="tickets" data-testid="tab-tickets">Tickets ({tickets.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="inverters">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {inverters.map((inv) => {
              const tel = latestTelemetryMap.get(inv.id);
              const invStatus = getInverterStatus(inv, tel);
              const invStrings = strings
                .filter((s) => s.inverter_id === inv.id)
                .sort((a, b) => Number(a.string_index) - Number(b.string_index));

              return (
                <Card key={inv.id} className="overflow-hidden">
                  <CardHeader className="pb-3 border-b flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <CardTitle className="text-base font-mono font-medium">
                        {inv.serial_number || inv.oem_device_id}
                      </CardTitle>
                      <p className="text-xs text-muted-foreground uppercase mt-0.5">
                        {inv.oem} · {inv.model}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant={invStatus === "ONLINE" ? "success" : invStatus === "OFFLINE" ? "destructive" : "warning"} className="capitalize">
                        {invStatus === "NO GRID" ? "Online (No Grid)" : invStatus.toLowerCase()}
                      </Badge>
                      <Link href={`/inverters/${inv.id}`}>
                        <Button variant="outline" size="sm" className="text-xs gap-1 py-1 h-7">
                          View Inverter Details →
                        </Button>
                      </Link>
                    </div>
                  </CardHeader>
                  <CardContent className="pt-4 space-y-4">
                    <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 text-sm">
                      <div>
                        <div className="text-muted-foreground text-xs">Current Power</div>
                        <div className="font-semibold font-mono">{invStatus === "OFFLINE" ? "0.00 kW" : tel ? `${Number(tel.ac_power_kw).toFixed(2)} kW` : "—"}</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground text-xs">Daily Generation</div>
                        <div className="font-semibold font-mono">{tel ? `${Number(tel.daily_generation_kwh || 0).toFixed(1)} kWh` : "—"}</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground text-xs">Total Generation</div>
                        <div className="font-semibold font-mono">
                          {tel ? `${Number(tel.total_generation_kwh || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })} kWh` : "—"}
                        </div>
                      </div>
                      <div>
                        <div className="text-muted-foreground text-xs">Temperature</div>
                        <div className="font-semibold font-mono">{tel ? `${Number(tel.temperature_c).toFixed(1)} °C` : "—"}</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground text-xs">Efficiency</div>
                        <div className="font-semibold font-mono">{tel ? `${Number(tel.efficiency_pct).toFixed(1)}%` : "—"}</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground text-xs">Last Updated</div>
                        <div className="font-semibold font-mono text-xs">{tel ? formatDateTime(tel.timestamp) : "—"}</div>
                      </div>
                    </div>

                    {invStrings.length > 0 && (
                      <details className="group border-t pt-3">
                        <summary className="text-xs text-primary font-medium cursor-pointer list-none flex items-center justify-between select-none hover:underline">
                          <span>Strings Diagnostic ({invStrings.length})</span>
                          <span className="transition-transform group-open:rotate-180">▼</span>
                        </summary>
                        <div className="mt-3 overflow-x-auto">
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead className="py-1 text-xs">String</TableHead>
                                <TableHead className="py-1 text-xs text-right">Voltage</TableHead>
                                <TableHead className="py-1 text-xs text-right">Current</TableHead>
                                <TableHead className="py-1 text-xs text-right">Power</TableHead>
                                <TableHead className="py-1 text-xs">Status</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {invStrings.map((str) => {
                                const st = latestStringTelemetry.get(str.id);
                                const hasV = st && st.voltage_v !== null && st.voltage_v !== undefined;
                                const hasC = st && st.current_a !== null && st.current_a !== undefined;
                                const hasP = st && st.power_kw !== null && st.power_kw !== undefined;
                                const stStatus = st?.status || str.status || "ok";
                                const isMissing = !st || stStatus === "missing_measurement" || (!hasV && !hasC);

                                return (
                                  <TableRow key={str.id}>
                                    <TableCell className="py-1.5 text-xs font-medium">#{str.string_index}</TableCell>
                                    <TableCell className="py-1.5 text-xs text-right font-mono">{hasV ? `${Number(st.voltage_v).toFixed(1)} V` : "—"}</TableCell>
                                    <TableCell className="py-1.5 text-xs text-right font-mono">{hasC ? `${Number(st.current_a).toFixed(2)} A` : "—"}</TableCell>
                                    <TableCell className="py-1.5 text-xs text-right font-mono">{hasP ? `${Number(st.power_kw).toFixed(2)} kW` : "—"}</TableCell>
                                    <TableCell className="py-1.5 text-xs">
                                      <Badge 
                                        variant={
                                          isMissing ? "secondary" : 
                                          stStatus === "normal" || stStatus === "ok" ? "success" : 
                                          stStatus === "low_current" ? "warning" : 
                                          "destructive"
                                        } 
                                        className="text-[10px] py-0 px-1.5 capitalize font-normal"
                                      >
                                        {isMissing ? "Unavailable" : stStatus.replace("_", " ")}
                                      </Badge>
                                    </TableCell>
                                  </TableRow>
                                );
                              })}
                            </TableBody>
                          </Table>
                        </div>
                      </details>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </TabsContent>

        <TabsContent value="alerts">
          <Card><CardContent className="p-0">
            <Table>
              <TableHeader><TableRow><TableHead>Code</TableHead><TableHead>Title</TableHead><TableHead>Severity</TableHead><TableHead>Status</TableHead><TableHead>Triggered</TableHead></TableRow></TableHeader>
              <TableBody>
                {alerts.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell className="font-mono text-xs">{a.code}</TableCell>
                    <TableCell>
                      {a.code === "STRING_PERFORMANCE_DEVIATION" || a.title?.toUpperCase().includes("STRING") || a.code?.toUpperCase().includes("STRING") ? (
                        <Link href={`/diagnostics?site_id=${id}&tab=site`} className="text-primary hover:underline font-medium inline-flex items-center gap-1">
                          <span>{a.title}</span>
                          <span className="text-[10px] text-muted-foreground">(View Deviation →)</span>
                        </Link>
                      ) : (
                        a.title
                      )}
                    </TableCell>
                    <TableCell><Badge variant={a.severity === "critical" ? "destructive" : a.severity === "high" ? "warning" : "secondary"} className="capitalize">{a.severity}</Badge></TableCell>
                    <TableCell className="capitalize">{a.status}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{formatDateTime(a.triggered_at)}</TableCell>
                  </TableRow>
                ))}
                {alerts.length === 0 && <TableRow><TableCell colSpan={5} className="text-center py-6 text-muted-foreground">No alerts for this site.</TableCell></TableRow>}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>

        <TabsContent value="cleaning" className="space-y-6">
          {/* Canonical Cleaning Visit Schedule & State */}
          <Card>
            <CardHeader className="py-3 border-b flex flex-row items-center justify-between">
              <div>
                <CardTitle className="text-base font-semibold">Canonical Cleaning Schedule & Visits</CardTitle>
                <p className="text-xs text-muted-foreground">Lifecycle tracking for planned, published, and completed site visits.</p>
              </div>
              <SiteCleaningConfigButton site={site} rule={rule} variant="outline" size="sm" />
            </CardHeader>
            <CardContent className="p-0">
              <Table className="text-xs">
                <TableHeader>
                  <TableRow>
                    <TableHead>Target Due</TableHead>
                    <TableHead>Scheduled Date</TableHead>
                    <TableHead>Assigned Team</TableHead>
                    <TableHead>Visit Status</TableHead>
                    <TableHead>Planner Rationale</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {canonicalVisits.map((cv: any) => (
                    <TableRow key={cv.id}>
                      <TableCell className="font-mono font-medium">{cv.target_due_date}</TableCell>
                      <TableCell className="font-mono">{cv.scheduled_date || "—"}</TableCell>
                      <TableCell>{cv.technician_teams?.name || "Unassigned"}</TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            cv.status === "completed"
                              ? "success"
                              : cv.status === "published" || cv.status === "en_route" || cv.status === "in_progress"
                              ? "default"
                              : cv.status === "unscheduled"
                              ? "destructive"
                              : "secondary"
                          }
                          className="capitalize text-[10px]"
                        >
                          {cv.status.replace("_", " ")}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-muted-foreground max-w-sm break-words leading-tight" title={cv.planner_rationale || ""}>
                        {cv.planner_rationale || cv.constraint_notes || "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                  {canonicalVisits.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={5} className="text-center py-6 text-muted-foreground">
                        No canonical cleaning visits recorded for this site yet.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          {/* Historical Cleaning Execution Logs */}
          <Card>
            <CardHeader className="py-3 border-b">
              <CardTitle className="text-base font-semibold">Historical Execution Logs & Evidence</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <Table className="text-xs">
                <TableHeader>
                  <TableRow>
                    <TableHead>Performed At</TableHead>
                    {isAdmin && <TableHead>Team &amp; Technicians</TableHead>}
                    {isAdmin && <TableHead>GPS Verification</TableHead>}
                    <TableHead>Remarks</TableHead>
                    <TableHead className="text-right">Evidence Records</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {cleaning.map((c) => {
                    const crew = isAdmin ? resolveCleaningLogCrew(c, canonicalVisits, allTeams) : null;
                    return (
                      <TableRow key={c.id}>
                        <TableCell className="font-mono">
                          {isAdmin ? formatDateTime(c.performed_at) : formatDate(c.performed_at)}
                        </TableCell>
                        {isAdmin && crew && (
                          <TableCell>
                            <CleaningLogCrewInfo crew={crew} compact />
                          </TableCell>
                        )}
                        {isAdmin && (
                          <TableCell>
                            <CleaningLogGpsLink
                              latitude={c.latitude}
                              longitude={c.longitude}
                              gpsAccuracy={c.gps_accuracy}
                            />
                          </TableCell>
                        )}
                        <TableCell className="text-sm">
                          <div className="space-y-1">
                            <CleaningAttemptStatusBadge
                              attemptStatus={c.attempt_status}
                              notDoneReason={c.not_done_reason}
                            />
                            <div>{c.remarks ?? "—"}</div>
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          <CleaningEvidenceLinks
                            safetyPhotoUrl={c.safety_photo_url}
                            beforePhotoUrl={c.before_photo_url}
                            afterPhotoUrl={c.after_photo_url}
                            damagePhotoUrl={c.damage_photo_url}
                            damageObserved={c.damage_observed}
                            damageType={c.damage_type}
                            remarks={c.remarks}
                            className="justify-end"
                          />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {cleaning.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={isAdmin ? 5 : 3} className="text-center py-6 text-muted-foreground">
                        No execution logs recorded yet.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="technical-visits">
          <Card>
            <CardHeader className="py-3 border-b flex flex-row items-center justify-between">
              <CardTitle className="text-base font-semibold">Technical Visits &amp; Field Maintenance Logs</CardTitle>
              {canLogTechVisit && (
                <TechnicalVisitLogDialog
                  initialSiteId={site.id}
                  initialSiteName={site.name}
                />
              )}
            </CardHeader>
            <CardContent className="p-0">
              <Table className="text-xs">
                <TableHeader>
                  <TableRow>
                    <TableHead>Visit Date</TableHead>
                    <TableHead>Engineer</TableHead>
                    <TableHead>Category &amp; Work Summary</TableHead>
                    <TableHead>Findings / Parts</TableHead>
                    <TableHead className="text-right">Photos</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {technicalVisits.map((tv: any) => {
                    const m = tv.measurements_json || {};
                    const beforeList: string[] = Array.isArray(m.before_photos) ? m.before_photos : [];
                    const afterList: string[] = Array.isArray(m.after_photos) ? m.after_photos : [];
                    const fallbackPhotos: string[] = Array.isArray(tv.evidence_photos) ? tv.evidence_photos : [];
                    const beforeVal = beforeList.length > 0 ? JSON.stringify(beforeList) : (fallbackPhotos.length > 0 ? JSON.stringify(fallbackPhotos) : null);
                    const afterVal = afterList.length > 0 ? JSON.stringify(afterList) : null;
                    return (
                      <TableRow key={tv.id}>
                        <TableCell className="font-mono whitespace-nowrap">
                          {formatDate(tv.completed_at || tv.scheduled_date || tv.created_at)}
                        </TableCell>
                        <TableCell>
                          <div className="font-medium">{m.logged_by_name || tv.profiles?.full_name || "Technical Engineer"}</div>
                          <Badge variant="outline" className="text-[10px] mt-0.5">
                            {m.visible_to_client === false ? "Internal Only" : "Client Visible"}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div className="font-semibold text-foreground">{tv.title}</div>
                          <div className="text-[11px] text-muted-foreground">{m.visit_category || tv.type}</div>
                          {m.inverter_label && (
                            <div className="text-[10px] font-mono text-muted-foreground mt-0.5">{m.inverter_label}</div>
                          )}
                        </TableCell>
                        <TableCell className="max-w-xs">
                          <div className="whitespace-pre-wrap text-foreground/90">{tv.execution_findings || tv.description || "—"}</div>
                          {m.parts_replaced && (
                            <div className="text-[11px] text-muted-foreground mt-1">
                              <strong>Parts:</strong> {m.parts_replaced}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          <CleaningEvidenceLinks
                            beforePhotoUrl={beforeVal}
                            afterPhotoUrl={afterVal}
                            remarks={tv.execution_findings || tv.description}
                            className="justify-end"
                          />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {technicalVisits.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={5} className="text-center py-6 text-muted-foreground">
                        No technical maintenance visits logged for this site yet.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="tickets">
          <Card><CardContent className="p-0">
            <Table>
              <TableHeader><TableRow><TableHead>Title</TableHead><TableHead>Priority</TableHead><TableHead>Status</TableHead><TableHead>SLA due</TableHead><TableHead>Created</TableHead></TableRow></TableHeader>
              <TableBody>
                {tickets.map((t) => (
                  <TableRow key={t.id}>
                    <TableCell className="font-medium">{t.title}</TableCell>
                    <TableCell><Badge variant="outline" className="uppercase text-[10px]">{t.priority}</Badge></TableCell>
                    <TableCell><Badge variant={t.status === "resolved" || t.status === "closed" ? "success" : t.status === "on_hold" ? "warning" : "secondary"} className="capitalize">{t.status.replace("_"," ")}</Badge></TableCell>
                    <TableCell className="text-xs text-muted-foreground">{t.sla_due_at ? formatDateTime(t.sla_due_at) : "—"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{formatDateTime(t.created_at)}</TableCell>
                  </TableRow>
                ))}
                {tickets.length === 0 && <TableRow><TableCell colSpan={5} className="text-center py-6 text-muted-foreground">No tickets for this site.</TableCell></TableRow>}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
