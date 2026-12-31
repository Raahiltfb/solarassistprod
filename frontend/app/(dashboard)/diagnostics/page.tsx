import { createClient, createServiceClient } from "@/lib/supabase/server";
import { DiagnosticsClientWrapper } from "@/components/diagnostics-client-wrapper";
import { DEMO_ORG_ID, ensureFreshDemoTelemetry } from "@/lib/demo-seed";

export const revalidate = 0;

export default async function TechnicalIntelligencePage({
  searchParams
}: {
  searchParams: Promise<{ site_id?: string; tab?: string }>
}) {
  const { site_id, tab } = await searchParams;
  const sb = await createClient();

  const {
    data: { user },
  } = await sb.auth.getUser();

  // 1. Fetch authoritative user profile first, then load strictly tenant-scoped sites via fast service client
  const profileRes = user
    ? await sb.from("profiles").select("org_id, role").eq("id", user.id).maybeSingle()
    : { data: null };

  const profile = profileRes.data;
  const isDemoUser = profile?.org_id === DEMO_ORG_ID;
  const isSuperAdmin = profile?.role === "super_admin";
  const svc = createServiceClient();

  if (isDemoUser) {
    await ensureFreshDemoTelemetry(svc).catch(() => {});
  }

  let sitesQ = svc.from("sites").select("*").order("name");
  if (isDemoUser) {
    sitesQ = sitesQ.eq("org_id", DEMO_ORG_ID);
  } else if (isSuperAdmin) {
    sitesQ = sitesQ.neq("org_id", DEMO_ORG_ID);
  } else if (profile?.org_id) {
    sitesQ = sitesQ.eq("org_id", profile.org_id);
  } else {
    sitesQ = sitesQ.eq("org_id", "00000000-0000-0000-0000-000000000000");
  }
  const sitesRes = await sitesQ;
  let siteList = (sitesRes.data ?? []).filter((s) => s.service_tier !== "cleaning_only");

  const selectedSite = siteList.find((s) => s.id === site_id) || siteList[0] || null;

  if (!selectedSite) {
    return (
      <div className="p-8 text-center space-y-4">
        <h2 className="text-xl font-bold">No Sites Configured</h2>
        <p className="text-muted-foreground text-xs">Please add a site before viewing Technical Intelligence diagnostics.</p>
      </div>
    );
  }

  const siteIds = siteList.map((s) => s.id);
  const CHUNK_SIZE = 50;

  // Safe chunked query helper for large site lists (strictly scoped to authorized IDs)
  async function fetchChunkedIn<T>(table: string, column: string, ids: string[], select = "*", applyFilter?: (q: any) => any): Promise<T[]> {
    if (ids.length === 0) return [];
    if (ids.length <= CHUNK_SIZE) {
      let q = svc.from(table).select(select).in(column, ids);
      if (applyFilter) q = applyFilter(q);
      const { data } = await q;
      return (data ?? []) as T[];
    }
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      chunks.push(ids.slice(i, i + CHUNK_SIZE));
    }
    const chunkResults = await Promise.all(
      chunks.map(async (c) => {
        let q = svc.from(table).select(select).in(column, c);
        if (applyFilter) q = applyFilter(q);
        const { data } = await q;
        return (data ?? []) as T[];
      })
    );
    return chunkResults.flat();
  }

  // 2. Fetch inverters, tickets, and active alerts in parallel (NEVER run unindexed full-table telemetry scans!)
  const stringTelemetrySinceIso = new Date(Date.now() - 36 * 3600_000).toISOString();
  const [allInverters, allResolvedTickets, activeAlerts] = await Promise.all([
    fetchChunkedIn<any>("inverters", "site_id", siteIds),
    fetchChunkedIn<any>("tickets", "site_id", siteIds, "*", (q) => q.eq("status", "resolved").order("created_at", { ascending: false }).limit(100)),
    fetchChunkedIn<any>("alerts", "site_id", siteIds, "*, inverters(serial_number)", (q) => q.in("status", ["open", "acknowledged"]).order("triggered_at", { ascending: false })),
  ]);

  const allInverterIds = allInverters.map((i) => i.id);
  const [allStrings, latestTelemetryRes] = await Promise.all([
    fetchChunkedIn<any>(
      "strings", 
      "inverter_id", 
      allInverterIds, 
      "*"
    ),
    allInverterIds.length > 0
      ? svc.rpc("get_latest_telemetry", { inverter_ids: allInverterIds })
      : Promise.resolve({ data: [] }),
  ]);
  const allTelemetry = latestTelemetryRes.data ?? [];

  // Helper: fetch bounded per-string telemetry via indexed LATERAL RPC in safe chunks (<1000 rows/chunk)
  // so PostgREST's 1,000-row cap NEVER truncates fleet-wide string fault detection.
  async function fetchRecentStringTelemetryBatched(
    targetStringIds: string[],
    perString: number,
    sinceIso: string
  ): Promise<any[]> {
    if (targetStringIds.length === 0) return [];
    const cacheScope = isDemoUser ? "demo" : isSuperAdmin ? "super" : (profile?.org_id || "none");
    const cacheKey = `${cacheScope}:${perString}:${targetStringIds.length}:${targetStringIds[0]}:${targetStringIds[targetStringIds.length - 1]}`;
    const gDiag = globalThis as unknown as {
      __diagStringTelCache?: Map<string, { ts: number; rows: any[] }>;
    };
    if (!gDiag.__diagStringTelCache) gDiag.__diagStringTelCache = new Map();
    const cached = gDiag.__diagStringTelCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 60_000) {
      return cached.rows;
    }

    const maxStringsPerChunk = Math.max(10, Math.floor(900 / Math.max(1, perString)));
    const chunks: string[][] = [];
    for (let i = 0; i < targetStringIds.length; i += maxStringsPerChunk) {
      chunks.push(targetStringIds.slice(i, i + maxStringsPerChunk));
    }
    const out: any[] = [];
    // Run in gentle waves of 2 to avoid saturating Postgres connections during 4:00-4:30 PM IST syncs
    for (let i = 0; i < chunks.length; i += 2) {
      const wave = chunks.slice(i, i + 2);
      const waveResults = await Promise.all(
        wave.map(async (ids) => {
          const { data } = await svc.rpc("get_recent_string_telemetry", {
            p_string_ids: ids,
            p_per_string: perString,
            p_since: sinceIso,
          });
          return (data ?? []) as any[];
        })
      );
      for (const rows of waveResults) out.push(...rows);
    }
    gDiag.__diagStringTelCache.set(cacheKey, { ts: Date.now(), rows: out });
    return out;
  }

  // Recurring structural shadow detection runs in-memory on fetched telemetry + cached strings metadata
  const shadowDipHistory: any[] = [];

  // 3. Fetch guaranteed multi-interval telemetry for EVERY string in the fleet (16 pts/string = ~4h)
  //    PLUS higher-resolution 72h telemetry (48 pts/string) for the currently selected site.
  const activeSiteInverterIds = allInverters
    .filter((i) => i.site_id === selectedSite.id)
    .map((i) => i.id);

  const activeSiteStringIds = allStrings
    .filter((s) => activeSiteInverterIds.includes(s.inverter_id))
    .map((s) => s.id);
  const activeSiteStringSet = new Set(activeSiteStringIds);
  const otherFleetStringIds = allStrings
    .filter((s) => !activeSiteStringSet.has(s.id))
    .map((s) => s.id);

  const activeSinceIso = new Date(Date.now() - 3 * 86400_000).toISOString();
  const [fleetStringTelemetry, activeSiteStringTelemetry] = await Promise.all([
    fetchRecentStringTelemetryBatched(otherFleetStringIds, 16, stringTelemetrySinceIso),
    fetchRecentStringTelemetryBatched(activeSiteStringIds, 48, activeSinceIso),
  ]);

  // Merge fleet string telemetry and active site string telemetry (dedup by string_id + timestamp)
  const telMap = new Map<string, any>();
  for (const st of fleetStringTelemetry) {
    telMap.set(`${st.string_id}_${st.timestamp}`, st);
  }
  for (const st of activeSiteStringTelemetry) {
    telMap.set(`${st.string_id}_${st.timestamp}`, st);
  }
  const allStringTelemetry = Array.from(telMap.values());

  return (
    <DiagnosticsClientWrapper
      sites={siteList}
      initialSiteId={site_id || siteList[0]?.id}
      initialPrimaryTab={tab === "site" || (Boolean(site_id) && tab !== "fleet") ? "site" : "fleet"}
      allInverters={allInverters}
      allStrings={allStrings}
      allTelemetry={allTelemetry}
      allStringTelemetry={allStringTelemetry}
      allResolvedTickets={allResolvedTickets}
      activeAlerts={activeAlerts ?? []}
      latestTelemetryRecords={latestTelemetryRes.data ?? []}
      shadowDipHistory={shadowDipHistory}
    />
  );
}
