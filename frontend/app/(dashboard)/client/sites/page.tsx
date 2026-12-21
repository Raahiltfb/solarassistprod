import { createClient, createServiceClient } from "@/lib/supabase/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MapPin, ArrowUpRight, Building2, Zap, ShieldCheck, Sun, Activity, Info, Coins, BarChart3, SprayCan } from "lucide-react";
import { getSiteStatus } from "@/lib/status-utils";
import { calculateFinancialSavings, sanitizeServiceEvents, type LocationGovernanceInfo } from "@/lib/client-sanitizer";
import { formatDate } from "@/lib/utils";
import { resolveSiteCleaning, getTodayIST } from "@/lib/cleaning-schedule-sync";
import { ClientGlobalPopups } from "@/components/client-global-popups";

export default async function ClientSitesListPage() {
  const sb = await createClient();
  const serviceClient = createServiceClient();

  const {
    data: { user },
  } = await sb.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: profile } = await serviceClient
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .single();

  if (!profile) {
    redirect("/login");
  }

  const { data: approverLocs } = await serviceClient
    .from("cleaning_locations")
    .select("id")
    .eq("approver_client_id", profile.id);
  const approverLocIds = (approverLocs ?? []).map((l: any) => l.id);

  let sitesQuery = serviceClient.from("sites").select("*").order("name");
  if (profile.role === "client") {
    const orClauses: string[] = [`client_id.eq.${profile.id}`];
    if (profile.org_id) {
      orClauses.push(`client_org_id.eq.${profile.org_id}`);
    }
    if (approverLocIds.length > 0) {
      orClauses.push(`cleaning_location_id.in.(${approverLocIds.join(",")})`);
    }
    sitesQuery = sitesQuery.or(orClauses.join(",")).limit(100);
  } else if (profile.role === "super_admin") {
    sitesQuery = sitesQuery.neq("org_id", "d0000000-0000-4000-a000-000000000001").limit(100);
  } else if (profile.org_id) {
    sitesQuery = sitesQuery.eq("org_id", profile.org_id).limit(100);
  } else {
    redirect("/login");
  }
  const { data: sitesRes } = await sitesQuery;

  const sites = sitesRes ?? [];
  const siteIds = sites.map((s) => s.id);
  const locationIds = Array.from(new Set([
    ...sites.map((s) => s.cleaning_location_id).filter(Boolean),
    ...approverLocIds,
  ])) as string[];

  let inverters: any[] = [];
  let upcomingVisits: any[] = [];
  let workOrders: any[] = [];
  let cleaningLogs: any[] = [];
  let alerts: any[] = [];
  const todayStr = getTodayIST();

  const locationGovernanceMap = new Map<string, LocationGovernanceInfo>();
  const readReceiptKeys = new Set<string>();

  if (siteIds.length > 0) {
    let visitsQuery = serviceClient
      .from("cleaning_visits")
      .select("*, sites(name), cleaning_locations(id, name)")
      .gte("scheduled_date", todayStr)
      .in("status", ["published", "planned", "approved", "en_route", "in_progress"])
      .order("scheduled_date", { ascending: true });
    if (locationIds.length > 0) {
      visitsQuery = visitsQuery.or(`site_id.in.(${siteIds.join(",")}),cleaning_location_id.in.(${locationIds.join(",")})`);
    } else {
      visitsQuery = visitsQuery.in("site_id", siteIds);
    }

    const [invsRes, visRes, woRes, clnRes, altRes, locGovRes, readsRes] = await Promise.all([
      serviceClient.from("inverters").select("*").in("site_id", siteIds),
      visitsQuery,
      serviceClient.from("work_orders").select("*, sites(name, cleaning_location_id)").in("site_id", siteIds).order("created_at", { ascending: false }).limit(50),
      serviceClient.from("cleaning_logs").select("*, sites(name, cleaning_location_id)").in("site_id", siteIds).order("performed_at", { ascending: false }).limit(20),
      serviceClient.from("alerts").select("*").in("site_id", siteIds).in("status", ["open", "acknowledged"]),
      locationIds.length > 0
        ? serviceClient.from("cleaning_locations").select("id, name, governance_mode, approver_client_id").in("id", locationIds)
        : Promise.resolve({ data: [] }),
      serviceClient.from("client_notice_reads").select("entity_type, entity_id").eq("user_id", profile.id),
    ]);
    inverters = invsRes.data ?? [];
    upcomingVisits = visRes.data ?? [];
    workOrders = woRes.data ?? [];
    cleaningLogs = clnRes.data ?? [];
    alerts = altRes.data ?? [];
    for (const loc of locGovRes.data ?? []) {
      locationGovernanceMap.set(loc.id, {
        id: loc.id,
        name: loc.name,
        governance_mode: loc.governance_mode || "consolidated_owner",
        approver_client_id: loc.approver_client_id || null,
      });
    }
    for (const rr of readsRes.data ?? []) {
      readReceiptKeys.add(`${rr.entity_type}:${rr.entity_id}`);
    }
  }

  const serviceEvents = sanitizeServiceEvents(alerts, workOrders, cleaningLogs, [], upcomingVisits, sites, {
    currentUserId: profile.id,
    readReceiptKeys,
    locationGovernanceMap,
  });

  const inverterIds = inverters.map((i) => i.id);
  let latestTelemetry: any[] = [];
  if (inverterIds.length > 0) {
    const { data: tels } = await serviceClient.rpc("get_latest_telemetry", { inverter_ids: inverterIds });
    latestTelemetry = tels ?? [];
  }

  const latestInvTelemetryMap = new Map<string, any>();
  const latestTelemetryTimestampMap = new Map<string, string>();
  for (const t of latestTelemetry) {
    latestInvTelemetryMap.set(t.inverter_id, t);
    if (t.timestamp) {
      latestTelemetryTimestampMap.set(t.inverter_id, t.timestamp);
    }
  }

  const siteInverters = new Map<string, any[]>();
  for (const inv of inverters) {
    const list = siteInverters.get(inv.site_id) ?? [];
    list.push(inv);
    siteInverters.set(inv.site_id, list);
  }

  return (
    <div className="space-y-6" data-testid="client-sites-page">
      <ClientGlobalPopups events={serviceEvents} />
      <div className="flex flex-wrap items-center justify-between gap-4 border-b pb-4">
        <div>
          <div className="flex items-center gap-2">
            <Link href="/client" className="text-xs text-muted-foreground hover:text-primary transition-colors">
              Portfolio
            </Link>
            <span className="text-xs text-muted-foreground">/</span>
            <span className="text-xs text-primary font-medium">My Sites</span>
          </div>
          <h1 className="text-3xl font-display font-semibold tracking-tight mt-1">
            Your Solar Sites ({sites.length})
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Select an individual solar installation to inspect daily energy production, maintenance care, and detailed history.
          </p>
        </div>

        <Link href="/client/reports">
          <Button variant="outline" size="sm" className="gap-2 text-xs">
            <BarChart3 className="h-4 w-4" /> Portfolio Reports
          </Button>
        </Link>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {sites.map((s) => {
          const siteInvs = siteInverters.get(s.id) ?? [];
          const isCleaningOnly = s.service_tier === "cleaning_only";
          const siteStatus = getSiteStatus(siteInvs, latestInvTelemetryMap, undefined, s.service_tier);

          let currentPower = 0;
          let todayGeneration = 0;
          let lifetimeGeneration = 0;

          if (!isCleaningOnly) {
            for (const inv of siteInvs) {
              const tel = latestInvTelemetryMap.get(inv.id);
              if (tel) {
                currentPower += Number(tel.ac_power_kw || 0);
                todayGeneration += Number(tel.daily_generation_kwh || 0);
                lifetimeGeneration += Number(tel.total_generation_kwh || 0);
              }
            }
          }

          const capacity = Number(s.capacity_kwp || 0);
          const todaySpecificYield = capacity > 0 ? (todayGeneration / capacity) : 0;
          const savingsResult = calculateFinancialSavings(todayGeneration, s.grid_tariff_inr_per_kwh);
          const isSiteNormal = isCleaningOnly || siteStatus === "ONLINE";
          const cleanRes = resolveSiteCleaning(s, { visits: upcomingVisits, workOrders, todayStr });

          return (
            <Card key={s.id} className="overflow-hidden hover:shadow-md transition-shadow flex flex-col justify-between">
              <div>
                <CardHeader className="pb-3 border-b space-y-2 bg-muted/15">
                  <div className="flex items-start justify-between gap-2.5">
                    <Link href={`/client/sites/${s.id}`} className="hover:underline flex-1 min-w-0">
                      <CardTitle className="font-semibold text-lg hover:text-primary transition-colors leading-snug break-words">
                        {s.name}
                      </CardTitle>
                    </Link>
                    <div className="shrink-0 flex items-center gap-1.5">
                      {isCleaningOnly && (
                        <Badge variant="outline" className="bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/20 text-[10px]">
                          Cleaning Only
                        </Badge>
                      )}
                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap border ${
                          isSiteNormal
                            ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25"
                            : "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/25"
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                            isSiteNormal ? "bg-emerald-500 animate-pulse" : "bg-amber-500"
                          }`}
                        />
                        <span>{isSiteNormal ? (isCleaningOnly ? "Cleaning Active" : "Operating Normally") : "Attention Needed"}</span>
                      </span>
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground flex items-start gap-1 leading-normal break-words">
                    <MapPin className="h-3.5 w-3.5 shrink-0 text-muted-foreground/80 mt-0.5" />
                    <span className="break-words">{s.location}</span>
                  </p>
                </CardHeader>
                <CardContent className="pt-4 space-y-4 text-xs">
                  {isCleaningOnly ? (
                    <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                      <div>
                        <div className="text-muted-foreground text-xs">Installation Capacity</div>
                        <div className="font-semibold font-mono">{capacity.toLocaleString()} kWp</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground text-xs">Contract Plan</div>
                        <div className="font-semibold text-amber-600 dark:text-amber-400">Cleaning Only O&amp;M</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground text-xs">Cleaning Frequency</div>
                        <div className="font-semibold font-mono">Every {s.cleaning_cycle_days || 30} Days</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground text-xs">Last Washed</div>
                        <div className="font-semibold font-mono">{s.last_cleaned_on ? formatDate(s.last_cleaned_on) : "Pending Cycle"}</div>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                      <div>
                        <div className="text-muted-foreground text-xs">System Size</div>
                        <div className="font-semibold font-mono">{capacity.toLocaleString()} kWp</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground text-xs">Current Power Output</div>
                        <div className="font-semibold font-mono">{currentPower.toFixed(2)} kW</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground text-xs">Energy Produced Today</div>
                        <div className="font-semibold font-mono text-emerald-600 dark:text-emerald-400">{todayGeneration.toFixed(1)} kWh</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground text-xs">Today's Specific Yield</div>
                        <div className="font-semibold font-mono">{todaySpecificYield.toFixed(2)} kWh/kWp</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground text-xs">Lifetime Output</div>
                        <div className="font-semibold font-mono">{(lifetimeGeneration / 1000).toFixed(1)} MWh</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground text-xs">Estimated Savings Today</div>
                        <div className="font-semibold font-mono">
                          {savingsResult ? savingsResult.formatted : "Not configured"}
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="pt-2 border-t flex items-center justify-between text-[11px] text-muted-foreground">
                    <div>
                      Last Cleaned: <span className="font-medium text-foreground">{s.last_cleaned_on ? formatDate(s.last_cleaned_on) : "Never recorded"}</span>
                    </div>
                    <div>
                      Next Cleaning: <span className="font-medium text-emerald-600 dark:text-emerald-400">{cleanRes.formattedDate}</span>
                    </div>
                  </div>
                </CardContent>
              </div>

              <CardContent className="pt-0">
                <div className="pt-3 border-t flex items-center justify-between gap-2">
                  <Link href={`/client/reports?site_id=${s.id}`}>
                    <Button variant="ghost" size="sm" className="text-xs gap-1 h-7 text-muted-foreground hover:text-foreground">
                      <BarChart3 className="h-3 w-3" /> Report
                    </Button>
                  </Link>

                  <Link href={`/client/sites/${s.id}`}>
                    <Button variant="default" size="sm" className="text-xs gap-1.5 h-8">
                      View Details & History <ArrowUpRight className="h-3.5 w-3.5" />
                    </Button>
                  </Link>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
