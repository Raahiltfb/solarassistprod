import Link from "next/link";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { DEMO_ORG_ID, ensureFreshDemoTelemetry } from "@/lib/demo-seed";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { MapPin, Zap, AlertTriangle } from "lucide-react";
import { getSiteStatus } from "@/lib/status-utils";
import { formatDateTime } from "@/lib/utils";
import { SitesConfigurationTable } from "@/components/sites/sites-configuration-table";
import { FleetTelemetryCards } from "@/components/sites/fleet-telemetry-cards";
import { SubNav } from "@/components/sub-nav";

export const dynamic = "force-dynamic";

export default async function SitesPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; tab?: string }>;
}) {
  const { status, tab } = await searchParams;
  const normalizedStatus = (status || "").toLowerCase();
  const initialTableFilter: "all" | "online" | "offline" | "errors" | "cleaning_only" =
    normalizedStatus === "offline" ||
    normalizedStatus === "online" ||
    normalizedStatus === "errors" ||
    normalizedStatus === "cleaning_only"
      ? normalizedStatus
      : "all";
  const initialCardFilter: "all" | "online" | "offline" | "errors" =
    normalizedStatus === "offline" ||
    normalizedStatus === "online" ||
    normalizedStatus === "errors"
      ? normalizedStatus
      : "all";
  const defaultTab = tab === "table" ? "table" : tab === "grid" || normalizedStatus === "offline" ? "grid" : "table";

  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();

  const profileRes = user
    ? await sb.from("profiles").select("role, org_id").eq("id", user.id).maybeSingle()
    : { data: null };

  const profile = profileRes.data;
  const isDemoOrg = profile?.org_id === DEMO_ORG_ID;
  const isSuperAdmin = profile?.role === "super_admin";
  const svc = createServiceClient();

  if (isDemoOrg) {
    await ensureFreshDemoTelemetry(svc).catch(() => {});
  }

  const scopeOrg = <T,>(q: T, col = "org_id"): T => {
    const qb = q as any;
    if (isDemoOrg) return qb.eq(col, DEMO_ORG_ID) as T;
    if (isSuperAdmin) return qb.neq(col, DEMO_ORG_ID) as T;
    if (profile?.org_id) return qb.eq(col, profile.org_id) as T;
    return qb.eq(col, "00000000-0000-0000-0000-000000000000") as T;
  };

  const [sitesRes, alertsRes, locsRes] = await Promise.all([
    scopeOrg(svc.from("sites").select("*").order("name")),
    scopeOrg(svc.from("alerts").select("id, site_id").eq("status", "open")),
    scopeOrg(svc.from("cleaning_locations").select("id, name")),
  ]);

  const isSeniorTech = profile?.role === "senior_technician";
  const resolvedDefaultTab =
    tab === "table"
      ? "table"
      : tab === "grid" || normalizedStatus === "offline" || isSeniorTech
      ? "grid"
      : "table";

  const sites = sitesRes.data ?? [];
  const siteIds = sites.map((s) => s.id);
  const [invertersRes, rulesRes] = siteIds.length > 0
    ? await Promise.all([
        svc.from("inverters").select("id, status, site_id, capacity_kw, last_seen_at").in("site_id", siteIds),
        svc.from("site_cleaning_rules").select("*").in("site_id", siteIds),
      ])
    : [{ data: [] }, { data: [] }];

  const inverters = invertersRes.data ?? [];
  const alerts = alertsRes.data ?? [];
  const rules = rulesRes.data ?? [];
  const locations = locsRes.data ?? [];

  const inverterIds = inverters.map((inv) => inv.id);

  // Group latest telemetry by inverter_id
  const latestTelemetryMap = new Map<string, any>();
  if (inverterIds.length > 0) {
    const { data: latestTels } = await svc.rpc("get_latest_telemetry", { inverter_ids: inverterIds });
    for (const t of latestTels ?? []) {
      latestTelemetryMap.set(t.inverter_id, t);
    }
  }

  // Group inverters by site
  const siteInverters = new Map<string, any[]>();
  for (const inv of inverters) {
    const list = siteInverters.get(inv.site_id) ?? [];
    list.push(inv);
    siteInverters.set(inv.site_id, list);
  }

  // Group alerts by site
  const siteAlerts = new Map<string, any[]>();
  for (const alert of alerts) {
    const list = siteAlerts.get(alert.site_id) ?? [];
    list.push(alert);
    siteAlerts.set(alert.site_id, list);
  }

  // Prepare enriched site card data for both tabs
  const siteStatusMap: Record<string, "ONLINE" | "PARTIALLY ONLINE" | "OFFLINE"> = {};
  const siteAlertsMap: Record<string, number> = {};
  const siteCardDataList = sites.map((s) => {
    const siteInvs = siteInverters.get(s.id) ?? [];
    const siteAlts = siteAlerts.get(s.id) ?? [];
    const invertersCount = siteInvs.length;
    const alertsCount = siteAlts.length;

    let currentPower = 0;
    let todayGeneration = 0;
    let totalGeneration = 0;
    let lastUpdated: Date | null = null;

    const latestTelemetryTimestampMap = new Map<string, string>();
    for (const inv of siteInvs) {
      const tel = latestTelemetryMap.get(inv.id);
      if (tel) {
        currentPower += Number(tel.ac_power_kw || 0);
        todayGeneration += Number(tel.daily_generation_kwh || 0);
        totalGeneration += Number(tel.total_generation_kwh || 0);

        if (tel.timestamp) {
          latestTelemetryTimestampMap.set(inv.id, tel.timestamp);
        }

        const updateTime = tel.last_update || tel.timestamp;
        if (updateTime) {
          const dt = new Date(updateTime);
          if (!lastUpdated || dt > lastUpdated) {
            lastUpdated = dt;
          }
        }
      }
    }

    const siteStatus = getSiteStatus(siteInvs, latestTelemetryMap, undefined, s.service_tier);
    siteStatusMap[s.id] = siteStatus;
    siteAlertsMap[s.id] = alertsCount;

    return {
      id: s.id,
      name: s.name,
      location: s.location,
      capacity_kwp: Number(s.capacity_kwp || 0),
      siteStatus,
      alertsCount,
      invertersCount,
      currentPower,
      todayGeneration,
      totalGeneration,
      lastUpdated: lastUpdated ? lastUpdated.toISOString() : null,
    };
  });

  return (
    <div className="space-y-6" data-testid="sites-page">
      <SubNav hub="assets" />
      <div>
        <h1 className="text-3xl font-display font-semibold">Fleet Assets & Solar Sites</h1>
        <p className="text-sm text-muted-foreground mt-1">Solar installations, capacity specs, and technical asset configurations.</p>
      </div>

      <Tabs defaultValue={resolvedDefaultTab} className="space-y-6">
        <TabsList className="bg-muted p-1">
          <TabsTrigger value="table" className="text-xs font-semibold px-4">
            {isSeniorTech ? `Site Directory & Policies (${sites.length})` : `Operational Cleaning Configuration (${sites.length})`}
          </TabsTrigger>
          <TabsTrigger value="grid" className="text-xs font-semibold px-4">
            Fleet Telemetry Cards ({sites.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="table">
          <SitesConfigurationTable
            sites={sites}
            rules={rules}
            locations={locations}
            siteStatusMap={siteStatusMap}
            siteAlertsMap={siteAlertsMap}
            initialStatusFilter={initialTableFilter}
            readOnly={isSeniorTech}
          />
        </TabsContent>

        <TabsContent value="grid">
          <FleetTelemetryCards
            sites={siteCardDataList}
            initialStatusFilter={initialCardFilter}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
