import { calculateClientHealthScore } from "@/lib/client-health-score";
import { resolveSiteCleaning } from "@/lib/cleaning-schedule-sync";
import { sanitizeServiceEvents } from "@/lib/client-sanitizer";
import type {
  AvailableMonthOption,
  ComparisonSeriesItem,
  ReportCleaningLog,
  ReportGenerationDay,
  ReportIncident,
  ReportInverterSiteGroup,
  ReportMonthlySummary,
  ReportSiteData,
  ReportTechnicalVisit,
} from "@/components/client-report-view";

export function getMonthBounds(monthParam?: string) {
  const now = new Date();
  let year = now.getFullYear();
  let monthNum = now.getMonth() + 1; // 1-12

  if (monthParam) {
    const trimmed = decodeURIComponent(monthParam).trim();
    const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})$/);
    if (isoMatch) {
      year = parseInt(isoMatch[1], 10);
      monthNum = parseInt(isoMatch[2], 10);
    } else {
      const parsedDate = new Date(`${trimmed} 01`);
      if (!isNaN(parsedDate.getTime())) {
        year = parsedDate.getFullYear();
        monthNum = parsedDate.getMonth() + 1;
      }
    }
  }

  if (monthNum < 1) monthNum = 1;
  if (monthNum > 12) monthNum = 12;

  const monthIndex = monthNum - 1;
  const daysInMonth = new Date(year, monthNum, 0).getDate();
  const yearMonth = `${year}-${String(monthNum).padStart(2, "0")}`;
  const monthLabel = new Date(year, monthIndex, 1).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
  });

  const startIst = `${year}-${String(monthNum).padStart(2, "0")}-01T00:00:00+05:30`;
  const endIst = `${year}-${String(monthNum).padStart(2, "0")}-${String(daysInMonth).padStart(2, "0")}T23:59:59+05:30`;

  return {
    year,
    monthNum,
    monthIndex,
    daysInMonth,
    yearMonth,
    monthLabel,
    startIst,
    endIst,
  };
}

export function buildAvailableMonths(): AvailableMonthOption[] {
  const availableMonths: AvailableMonthOption[] = [];
  const curDate = new Date();
  for (let i = 0; i < 24; i++) {
    const d = new Date(curDate.getFullYear(), curDate.getMonth() - i, 1);
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    const ym = `${y}-${String(m).padStart(2, "0")}`;
    const label = d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
    availableMonths.push({
      value: ym,
      label,
      isLatestThree: i < 3,
    });
  }
  return availableMonths;
}

async function fetchInverterTelemetryBatched(
  serviceClient: any,
  inverterIds: string[],
  startIst: string,
  endIst: string
): Promise<Map<string, any[]>> {
  const result = new Map<string, any[]>();
  const batchSize = 20;
  for (let i = 0; i < inverterIds.length; i += batchSize) {
    const batch = inverterIds.slice(i, i + batchSize);
    const responses = await Promise.all(
      batch.map(async (invId) => {
        const res = await serviceClient.rpc("get_monthly_telemetry", {
          p_inverter_ids: [invId],
          p_start_date: startIst,
          p_end_date: endIst,
        });
        return { invId, rows: res.data ?? [] };
      })
    );
    for (const { invId, rows } of responses) {
      result.set(invId, rows);
    }
  }
  return result;
}

export async function buildMonthlyReportData({
  serviceClient,
  sites,
  siteIdParam,
  monthParam,
  clientName,
  organizationName,
  persistMetadata = true,
}: {
  serviceClient: any;
  sites: any[];
  siteIdParam?: string;
  monthParam?: string;
  clientName: string;
  organizationName: string;
  persistMetadata?: boolean;
}) {
  const siteIds = sites.map((s) => s.id);
  const wantsCompareSites = siteIdParam === "compare";
  const wantsCompareInverters = siteIdParam === "compare_inverters";

  const targetSiteId = wantsCompareSites
    ? "compare"
    : wantsCompareInverters
    ? "compare_inverters"
    : siteIdParam && siteIdParam !== "all" && siteIds.includes(siteIdParam)
    ? siteIdParam
    : "all";

  const effectiveSiteIds =
    targetSiteId === "all" || targetSiteId === "compare" || targetSiteId === "compare_inverters"
      ? siteIds
      : [targetSiteId];

  const isAllMonths = monthParam === "all";
  const now = new Date();
  const todayIsoDate = now.toISOString().slice(0, 10);

  const monthBounds = getMonthBounds(isAllMonths ? undefined : monthParam);
  const { year, monthNum, daysInMonth } = monthBounds;

  let yearMonth = isAllMonths ? "all" : monthBounds.yearMonth;
  let monthLabel = monthBounds.monthLabel;
  let startIst = monthBounds.startIst;
  let endIst = monthBounds.endIst;

  if (isAllMonths) {
    const commissionedDates = sites
      .map((s) => (s.commissioned_on ? String(s.commissioned_on).slice(0, 10) : null))
      .filter((d): d is string => Boolean(d))
      .sort();
    const fallbackStart = new Date(now.getFullYear(), now.getMonth() - 35, 1).toISOString().slice(0, 10);
    const earliestDate = commissionedDates[0] && commissionedDates[0] < fallbackStart
      ? commissionedDates[0]
      : fallbackStart;
    startIst = `${earliestDate}T00:00:00+05:30`;
    endIst = `${todayIsoDate}T23:59:59+05:30`;
  }

  const availableMonths = buildAvailableMonths();
  const todayStr = new Date().toISOString().slice(0, 10);

  let upcomingVisits: any[] = [];
  let workOrders: any[] = [];
  let allAlerts: any[] = [];
  let allCleaningLogs: any[] = [];

  if (siteIds.length > 0) {
    const [visRes, woRes, altRes, clnAllRes] = await Promise.all([
      serviceClient
        .from("cleaning_visits")
        .select("*, sites(name)")
        .in("site_id", siteIds)
        .gte("scheduled_date", todayStr)
        .in("status", ["published", "planned", "approved"])
        .order("scheduled_date", { ascending: true }),
      serviceClient
        .from("work_orders")
        .select("*")
        .in("site_id", siteIds)
        .order("created_at", { ascending: false })
        .limit(30),
      serviceClient.from("alerts").select("*").in("site_id", siteIds),
      serviceClient
        .from("cleaning_logs")
        .select("*")
        .in("site_id", siteIds)
        .order("performed_at", { ascending: false })
        .limit(20),
    ]);

    upcomingVisits = visRes.data ?? [];
    workOrders = woRes.data ?? [];
    allAlerts = altRes.data ?? [];
    allCleaningLogs = clnAllRes.data ?? [];
  }

  const serviceEvents = sanitizeServiceEvents(
    allAlerts,
    workOrders,
    allCleaningLogs,
    [],
    upcomingVisits,
    sites
  );

  const reportSites: ReportSiteData[] = sites.map((s) => {
    const cleanRes = resolveSiteCleaning(s, {
      visits: upcomingVisits,
      workOrders,
      todayStr,
    });
    return {
      id: s.id,
      name: s.name,
      capacity_kwp: Number(s.capacity_kwp || 0),
      location: s.location,
      grid_tariff_inr_per_kwh: s.grid_tariff_inr_per_kwh,
      last_cleaned_on: s.last_cleaned_on,
      cleaning_cycle_days: s.cleaning_cycle_days || 30,
      service_tier: s.service_tier || null,
      next_scheduled_cleaning: cleanRes.isScheduled
        ? cleanRes.scheduledDate
        : cleanRes.displayDate || null,
    };
  });

  let inverters: any[] = [];
  let cleaningLogs: any[] = [];
  let tickets: any[] = [];
  let alerts: any[] = [];
  let technicalWorkOrders: any[] = [];

  if (effectiveSiteIds.length > 0) {
    const [invRes, clnRes, tktRes, altRes, techWoRes] = await Promise.all([
      serviceClient
        .from("inverters")
        .select("*")
        .in("site_id", effectiveSiteIds)
        .order("oem_device_id"),
      serviceClient
        .from("cleaning_logs")
        .select("*, sites(name)")
        .in("site_id", effectiveSiteIds)
        .gte("performed_at", startIst)
        .lte("performed_at", endIst)
        .order("performed_at", { ascending: false }),
      serviceClient
        .from("tickets")
        .select("*, sites(name)")
        .in("site_id", effectiveSiteIds)
        .gte("created_at", startIst)
        .lte("created_at", endIst)
        .order("created_at", { ascending: false }),
      serviceClient
        .from("alerts")
        .select("*")
        .in("site_id", effectiveSiteIds)
        .gte("triggered_at", startIst)
        .lte("triggered_at", endIst),
      serviceClient
        .from("work_orders")
        .select("*, sites(name), profiles:technician_id(full_name)")
        .in("site_id", effectiveSiteIds)
        .neq("type", "cleaning")
        .eq("status", "completed")
        .gte("completed_at", startIst)
        .lte("completed_at", endIst)
        .order("completed_at", { ascending: false }),
    ]);

    inverters = invRes.data ?? [];
    cleaningLogs = clnRes.data ?? [];
    tickets = tktRes.data ?? [];
    alerts = altRes.data ?? [];
    technicalWorkOrders = techWoRes.data ?? [];
  }

  const inverterIds = inverters.map((i) => i.id);

  // Fetch per-inverter telemetry so we have accurate inverter-level, site-level, and portfolio-level numbers
  const perInverterRowsMap =
    inverterIds.length > 0
      ? await fetchInverterTelemetryBatched(serviceClient, inverterIds, startIst, endIst)
      : new Map<string, any[]>();

  // Aggregate daily telemetry across all effective inverters
  const dailyTelemetryMap = new Map<
    string,
    { generationKwh: number; peakPowerKw: number; avgPowerKw: number; sampleCount: number }
  >();

  for (const rows of perInverterRowsMap.values()) {
    for (const row of rows) {
      const dayStr = String(row.day);
      const existing = dailyTelemetryMap.get(dayStr) || {
        generationKwh: 0,
        peakPowerKw: 0,
        avgPowerKw: 0,
        sampleCount: 0,
      };

      existing.generationKwh += Number(row.daily_generation_kwh || 0);
      existing.peakPowerKw = Math.max(existing.peakPowerKw, Number(row.peak_ac_power_kw || 0));
      existing.avgPowerKw = Math.max(existing.avgPowerKw, Number(row.avg_ac_power_kw || 0));
      existing.sampleCount += Number(row.sample_count || 0);

      dailyTelemetryMap.set(dayStr, existing);
    }
  }

  const isWholeScope =
    targetSiteId === "all" || targetSiteId === "compare" || targetSiteId === "compare_inverters";

  const scopedSites = sites.filter((s) => isWholeScope || s.id === targetSiteId);
  const totalCapacity = scopedSites.reduce((sum, s) => sum + Number(s.capacity_kwp || 0), 0);

  const baseYieldPerKwp = 4.3;

  let totalGenerationKwh = 0;
  let elapsedDaysCount = 0;
  let reportingDaysCount = 0;
  const generationDays: ReportGenerationDay[] = [];

  if (isAllMonths) {
    // Determine earliest day with actual telemetry, cleaning log, or ticket; fall back to current month start
    const candidateDates = [
      ...Array.from(dailyTelemetryMap.keys()),
      ...cleaningLogs.map((c) => String(c.performed_at).slice(0, 10)),
      ...tickets.map((t) => String(t.created_at).slice(0, 10)),
    ]
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort();

    const firstActiveMonthStart = candidateDates[0]
      ? `${candidateDates[0].slice(0, 7)}-01`
      : `${todayIsoDate.slice(0, 7)}-01`;

    const cursor = new Date(`${firstActiveMonthStart}T12:00:00+05:30`);
    const endCursor = new Date(`${todayIsoDate}T12:00:00+05:30`);

    while (cursor <= endCursor) {
      const y = cursor.getFullYear();
      const m = String(cursor.getMonth() + 1).padStart(2, "0");
      const d = String(cursor.getDate()).padStart(2, "0");
      const dateStr = `${y}-${m}-${d}`;

      elapsedDaysCount++;
      const expectedKwh = Number((totalCapacity * baseYieldPerKwp).toFixed(1));
      const telemetry = dailyTelemetryMap.get(dateStr);
      const actualKwh = telemetry ? Number(telemetry.generationKwh.toFixed(1)) : 0;
      const dayYield = totalCapacity > 0 ? Number((actualKwh / totalCapacity).toFixed(2)) : 0;

      if (telemetry && actualKwh > 0) {
        reportingDaysCount++;
      }
      totalGenerationKwh += actualKwh;

      let status: "normal" | "low_generation" | "offline" = "normal";
      if (!telemetry || telemetry.sampleCount === 0) {
        status = "offline";
      } else if (actualKwh < expectedKwh * 0.6) {
        status = "low_generation";
      }

      generationDays.push({
        date: dateStr,
        generation_kwh: actualKwh,
        specific_yield: dayYield,
        expected_kwh: expectedKwh,
        status,
        sample_count: telemetry?.sampleCount || 0,
        peak_power_kw: telemetry ? Number(telemetry.peakPowerKw.toFixed(2)) : undefined,
      });

      cursor.setDate(cursor.getDate() + 1);
    }

    if (generationDays.length > 0) {
      const firstYm = generationDays[0].date.slice(0, 7);
      const lastYm = generationDays[generationDays.length - 1].date.slice(0, 7);
      const fmtShort = (ym: string) => {
        const [yy, mm] = ym.split("-").map(Number);
        return new Date(yy, mm - 1, 1).toLocaleDateString("en-US", { month: "short", year: "numeric" });
      };
      monthLabel = firstYm === lastYm ? fmtShort(firstYm) : `${fmtShort(firstYm)} – ${fmtShort(lastYm)}`;
    } else {
      monthLabel = "All Available Months";
    }
  } else {
    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${year}-${String(monthNum).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const dayDate = new Date(`${dateStr}T12:00:00+05:30`);
      const isFuture = dayDate > new Date();

      const expectedKwh = Number((totalCapacity * baseYieldPerKwp).toFixed(1));
      const telemetry = dailyTelemetryMap.get(dateStr);

      if (isFuture) {
        generationDays.push({
          date: dateStr,
          generation_kwh: 0,
          specific_yield: 0,
          expected_kwh: expectedKwh,
          status: "upcoming",
          sample_count: 0,
        });
      } else {
        elapsedDaysCount++;
        const actualKwh = telemetry ? Number(telemetry.generationKwh.toFixed(1)) : 0;
        const dayYield = totalCapacity > 0 ? Number((actualKwh / totalCapacity).toFixed(2)) : 0;

        if (telemetry && actualKwh > 0) {
          reportingDaysCount++;
        }

        totalGenerationKwh += actualKwh;

        let status: "normal" | "low_generation" | "offline" = "normal";
        if (!telemetry || telemetry.sampleCount === 0) {
          status = "offline";
        } else if (actualKwh < expectedKwh * 0.6) {
          status = "low_generation";
        }

        generationDays.push({
          date: dateStr,
          generation_kwh: actualKwh,
          specific_yield: dayYield,
          expected_kwh: expectedKwh,
          status,
          sample_count: telemetry?.sampleCount || 0,
          peak_power_kw: telemetry ? Number(telemetry.peakPowerKw.toFixed(2)) : undefined,
        });
      }
    }
  }

  const activeElapsedDays = elapsedDaysCount || daysInMonth;
  const expectedGenerationKwh = totalCapacity * baseYieldPerKwp * activeElapsedDays;
  const specificYield =
    totalCapacity > 0 ? Number((totalGenerationKwh / totalCapacity).toFixed(2)) : 0;
  const performanceRatio =
    expectedGenerationKwh > 0
      ? Number(((totalGenerationKwh / expectedGenerationKwh) * 100).toFixed(1))
      : null;
  const inverterAvailability =
    elapsedDaysCount > 0 ? Number(((reportingDaysCount / elapsedDaysCount) * 100).toFixed(1)) : 100;

  const latestTelemetryTimestampMap = new Map<string, string>();
  if (inverterIds.length > 0) {
    const latestTelsRes = await serviceClient.rpc("get_latest_telemetry", {
      inverter_ids: inverterIds,
    });
    const latestTelemetry = latestTelsRes.data ?? [];
    for (const t of latestTelemetry) {
      if (t.timestamp) {
        latestTelemetryTimestampMap.set(t.inverter_id, t.timestamp);
      }
    }
  }

  const healthResult = calculateClientHealthScore({
    inverters,
    alerts,
    sites: scopedSites,
    tickets,
    latestTelemetryTimestampMap,
  });

  const configuredTariffs = scopedSites
    .map((s) => s.grid_tariff_inr_per_kwh)
    .filter((t) => t !== null && t !== undefined);

  const avgTariff =
    configuredTariffs.length > 0
      ? configuredTariffs.reduce((a, b) => Number(a) + Number(b), 0) / configuredTariffs.length
      : null;

  // Build Inverter-Level Breakdown grouped by Site (always available for comprehensive reporting)
  const inverterGroups: ReportInverterSiteGroup[] = scopedSites
    .map((site) => {
      const siteInvs = inverters.filter((inv) => inv.site_id === site.id);
      const siteCap = Number(site.capacity_kwp || 0);

      const invItems = siteInvs.map((inv, idx) => {
        const rows = perInverterRowsMap.get(inv.id) ?? [];
        const dailyMap = new Map<string, number>();
        for (const r of rows) {
          const dStr = String(r.day);
          dailyMap.set(dStr, (dailyMap.get(dStr) ?? 0) + Number(r.daily_generation_kwh || 0));
        }

        const daily_generation: Record<string, number> = {};
        let invTotalKwh = 0;
        let invReportingDays = 0;

        for (const gd of generationDays) {
          if (gd.status === "upcoming") continue;
          const val = Number((dailyMap.get(gd.date) ?? 0).toFixed(1));
          daily_generation[gd.date] = val;
          invTotalKwh += val;
          if (val > 0) invReportingDays++;
        }

        const rawCap = Number(inv.capacity_kw || inv.capacity_kwp || 0);
        const invCap =
          rawCap > 0
            ? rawCap
            : siteInvs.length > 0
            ? Number((siteCap / siteInvs.length).toFixed(2))
            : 0;

        const invYield = invCap > 0 ? Number((invTotalKwh / invCap).toFixed(2)) : 0;
        const invAvail =
          elapsedDaysCount > 0
            ? Number(((invReportingDays / elapsedDaysCount) * 100).toFixed(1))
            : 100;

        return {
          id: inv.id,
          site_id: site.id,
          site_name: site.name,
          name: inv.name || inv.oem_device_id || `Inverter ${idx + 1}`,
          oem: inv.oem || null,
          model: inv.model || null,
          capacity_kw: Number(invCap.toFixed(2)),
          total_generation_kwh: Number(invTotalKwh.toFixed(1)),
          specific_yield: invYield,
          availability_pct: invAvail,
          share_of_site_pct: 0,
          daily_generation,
        };
      });

      const siteTotalKwh = Number(
        invItems.reduce((sum, item) => sum + item.total_generation_kwh, 0).toFixed(1)
      );

      for (const item of invItems) {
        item.share_of_site_pct =
          siteTotalKwh > 0
            ? Number(((item.total_generation_kwh / siteTotalKwh) * 100).toFixed(1))
            : 0;
      }

      const siteSpecificYield =
        siteCap > 0 ? Number((siteTotalKwh / siteCap).toFixed(2)) : 0;

      return {
        site_id: site.id,
        site_name: site.name,
        site_capacity_kwp: siteCap,
        cumulative_generation_kwh: siteTotalKwh,
        cumulative_specific_yield: siteSpecificYield,
        inverters: invItems,
      };
    })
    .filter((g) => g.inverters.length > 0);

  // Build Comparison Series for "compare" (by Site) or "compare_inverters" (by Inverter)
  const canCompareSites = sites.length > 1;
  const canCompareInverters = inverters.length > 1;
  const canCompare = canCompareSites || canCompareInverters;
  const isCompareMode =
    (targetSiteId === "compare" && canCompareSites) ||
    (targetSiteId === "compare_inverters" && canCompareInverters) ||
    (targetSiteId === "compare" && !canCompareSites && canCompareInverters);

  let comparisonSeries: ComparisonSeriesItem[] = [];

  if (isCompareMode) {
    if (targetSiteId === "compare_inverters" || (!canCompareSites && canCompareInverters)) {
      // Compare every inverter individually
      const tariffBySite = new Map(
        sites.map((s) => [
          s.id,
          s.grid_tariff_inr_per_kwh != null ? Number(s.grid_tariff_inr_per_kwh) : avgTariff,
        ])
      );
      for (const group of inverterGroups) {
        const tariff = tariffBySite.get(group.site_id) ?? avgTariff;
        for (const inv of group.inverters) {
          const unitExpectedKwh = inv.capacity_kw * baseYieldPerKwp * activeElapsedDays;
          const unitPr =
            unitExpectedKwh > 0
              ? Number(((inv.total_generation_kwh / unitExpectedKwh) * 100).toFixed(1))
              : null;
          comparisonSeries.push({
            id: inv.id,
            name: canCompareSites ? `${group.site_name} • ${inv.name}` : inv.name,
            capacity_kwp: inv.capacity_kw,
            location: group.site_name,
            total_generation_kwh: inv.total_generation_kwh,
            expected_generation_kwh: Number(unitExpectedKwh.toFixed(1)),
            specific_yield: inv.specific_yield,
            performance_ratio: unitPr,
            availability_pct: inv.availability_pct,
            estimated_value_inr:
              tariff != null ? Math.round(inv.total_generation_kwh * tariff) : null,
            daily_generation: inv.daily_generation,
          });
        }
      }
    } else {
      // Compare every site individually (Wing A, Wing B, ..., Wing N)
      for (const site of scopedSites) {
        const group = inverterGroups.find((g) => g.site_id === site.id);
        const siteCap = Number(site.capacity_kwp || 0);
        const tariff =
          site.grid_tariff_inr_per_kwh != null ? Number(site.grid_tariff_inr_per_kwh) : avgTariff;

        const daily_generation: Record<string, number> = {};
        let siteTotalKwh = 0;
        let siteReportingDays = 0;

        for (const gd of generationDays) {
          if (gd.status === "upcoming") continue;
          const daySum = (group?.inverters ?? []).reduce(
            (sum, inv) => sum + (inv.daily_generation[gd.date] ?? 0),
            0
          );
          const rounded = Number(daySum.toFixed(1));
          daily_generation[gd.date] = rounded;
          siteTotalKwh += rounded;
          if (rounded > 0) siteReportingDays++;
        }

        const unitExpectedKwh = siteCap * baseYieldPerKwp * activeElapsedDays;
        const unitYield = siteCap > 0 ? Number((siteTotalKwh / siteCap).toFixed(2)) : 0;
        const unitPr =
          unitExpectedKwh > 0 ? Number(((siteTotalKwh / unitExpectedKwh) * 100).toFixed(1)) : null;
        const unitAvail =
          elapsedDaysCount > 0
            ? Number(((siteReportingDays / elapsedDaysCount) * 100).toFixed(1))
            : 100;

        comparisonSeries.push({
          id: site.id,
          name: site.name,
          capacity_kwp: siteCap,
          location: site.location,
          total_generation_kwh: Number(siteTotalKwh.toFixed(1)),
          expected_generation_kwh: Number(unitExpectedKwh.toFixed(1)),
          specific_yield: unitYield,
          performance_ratio: unitPr,
          availability_pct: unitAvail,
          estimated_value_inr: tariff != null ? Math.round(siteTotalKwh * tariff) : null,
          daily_generation,
        });
      }
    }
  }

  const reportCleanings: ReportCleaningLog[] = cleaningLogs.map((c) => ({
    id: c.id,
    site_id: c.site_id,
    site_name: c.sites?.name || "Solar Site",
    performed_at: c.performed_at,
    safety_photo_url: c.safety_photo_url,
    before_photo_url: c.before_photo_url,
    after_photo_url: c.after_photo_url,
    damage_photo_url: c.damage_photo_url,
    damage_observed: c.damage_observed,
    damage_type: c.damage_type,
    attempt_status: c.attempt_status,
    not_done_reason: c.not_done_reason,
    remarks: c.remarks,
  }));

  const reportIncidents: ReportIncident[] = tickets.map((t) => {
    const linkedWo = workOrders.find((wo: any) => wo.ticket_id === t.id);
    const hasCompletedWo = linkedWo && (linkedWo.status === "completed" || linkedWo.completed_at);
    const hasPhotos = Boolean(
      t.before_photo_url ||
        t.after_photo_url ||
        linkedWo?.before_photo_url ||
        linkedWo?.after_photo_url
    );

    const isClosed = t.status === "closed" || t.status === "resolved";
    let resolutionMode: ReportIncident["resolution_mode"] = "open";
    let resolutionSummary = "Monitored under 24/7 telemetry supervision.";

    if (isClosed) {
      if (hasCompletedWo || hasPhotos) {
        resolutionMode = "technician";
        resolutionSummary = "Field technician completed physical work and verified site status.";
      } else {
        resolutionMode = "automated";
        resolutionSummary =
          "Subsequent inverter telemetry returned to normal baseline. No physical intervention recorded.";
      }
    } else if (t.status === "acknowledged") {
      resolutionMode = "acknowledged";
      resolutionSummary = "Operator acknowledged; active telemetry supervision.";
    }

    return {
      id: t.id,
      site_name: t.sites?.name || "Solar Site",
      title: t.title,
      status: t.status,
      verification_status: t.verification_status || "verified_recovered",
      created_at: t.created_at,
      resolved_at: t.resolved_at,
      post_repair_metric: t.post_repair_metric,
      resolution_mode: resolutionMode,
      resolution_summary: resolutionSummary,
    };
  });

  // Build month-by-month consolidated breakdown when All Months is selected
  const monthlyBreakdown: ReportMonthlySummary[] = [];
  if (isAllMonths) {
    const monthBuckets = new Map<
      string,
      { gen: number; exp: number; days: number; reportingDays: number }
    >();
    for (const gd of generationDays) {
      const ym = gd.date.slice(0, 7);
      const b = monthBuckets.get(ym) || { gen: 0, exp: 0, days: 0, reportingDays: 0 };
      b.gen += gd.generation_kwh;
      b.exp += gd.expected_kwh;
      b.days += 1;
      if (gd.generation_kwh > 0) b.reportingDays += 1;
      monthBuckets.set(ym, b);
    }

    for (const [ym, b] of Array.from(monthBuckets.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
      const [yy, mm] = ym.split("-").map(Number);
      const label = new Date(yy, mm - 1, 1).toLocaleDateString("en-US", {
        month: "short",
        year: "numeric",
      });
      const gen = Number(b.gen.toFixed(1));
      const exp = Number(b.exp.toFixed(1));
      const sy = totalCapacity > 0 ? Number((gen / totalCapacity).toFixed(2)) : 0;
      const pr = exp > 0 ? Number(((gen / exp) * 100).toFixed(1)) : null;
      const avail = b.days > 0 ? Number(((b.reportingDays / b.days) * 100).toFixed(1)) : 100;
      const val = avgTariff !== null ? Math.round(gen * avgTariff) : null;

      let per_series_kwh: Record<string, number> | undefined;
      if (isCompareMode && comparisonSeries.length > 0) {
        per_series_kwh = {};
        for (const s of comparisonSeries) {
          let sSum = 0;
          for (const [dStr, dVal] of Object.entries(s.daily_generation)) {
            if (dStr.startsWith(ym)) sSum += dVal;
          }
          per_series_kwh[s.id] = Number(sSum.toFixed(1));
        }
      }

      monthlyBreakdown.push({
        yearMonth: ym,
        label,
        generation_kwh: gen,
        expected_kwh: exp,
        specific_yield: sy,
        performance_ratio: pr,
        availability_pct: avail,
        estimated_value_inr: val,
        per_series_kwh,
      });
    }
  }

  if (persistMetadata && !isCompareMode && !isAllMonths) {
    try {
      await serviceClient.from("monthly_report_records").upsert(
        {
          site_id: targetSiteId === "all" ? null : targetSiteId,
          year_month: yearMonth,
          month_label: monthLabel,
          period_start: startIst,
          period_end: endIst,
          total_generation_kwh: totalGenerationKwh,
          specific_yield: specificYield,
          performance_ratio: performanceRatio,
          template_version: "v2",
          generation_status: "ready",
          metadata: {
            daysInMonth,
            elapsedDaysCount,
            reportingDaysCount,
            inverterAvailability,
            cleaningsCount: reportCleanings.length,
            incidentsCount: reportIncidents.length,
          },
          updated_at: new Date().toISOString(),
        },
        { onConflict: "site_id,year_month" }
      );
    } catch (e) {
      // Non-blocking metadata caching
    }
  }

  const reportTechnicalVisits: ReportTechnicalVisit[] = technicalWorkOrders
    .filter((wo: any) => (wo.measurements_json || {}).visible_to_client !== false)
    .map((wo: any) => {
      const m = wo.measurements_json || {};
      const beforePhotos: string[] = Array.isArray(m.before_photos) ? m.before_photos : [];
      const afterPhotos: string[] = Array.isArray(m.after_photos) ? m.after_photos : [];
      const fallbackEvidence: string[] = Array.isArray(wo.evidence_photos) ? wo.evidence_photos : [];
      const resolvedBefore =
        beforePhotos.length > 0
          ? beforePhotos
          : afterPhotos.length === 0
          ? fallbackEvidence
          : [];
      return {
        id: wo.id,
        site_id: wo.site_id,
        site_name: wo.sites?.name || "Solar Site",
        performed_at: wo.completed_at || wo.scheduled_date || wo.created_at,
        title: wo.title || "Technical Site Visit",
        visit_category: m.visit_category || (wo.type ? wo.type.replace(/_/g, " ") : "Technical Maintenance"),
        work_done: wo.execution_findings || wo.description || "",
        parts_replaced: m.parts_replaced || null,
        inverter_label: m.inverter_label || null,
        engineer_name: m.logged_by_name || wo.profiles?.full_name || "Technical Engineer",
        follow_up: wo.follow_up_recommendation || null,
        before_photos: resolvedBefore,
        after_photos: afterPhotos,
        dc_voltage: m.dc_voltage || null,
        ac_voltage: m.ac_voltage || null,
        string_current: m.string_current || null,
      };
    });

  return {
    serviceEvents,
    reportProps: {
      clientName,
      organizationName,
      sites: reportSites,
      selectedSiteId: targetSiteId,
      selectedMonth: yearMonth,
      monthLabel,
      availableMonths,
      generationDays,
      totalGenerationKwh,
      expectedGenerationKwh,
      specificYield,
      performanceRatio,
      inverterAvailability,
      cleanings: reportCleanings,
      technicalVisits: reportTechnicalVisits,
      incidents: reportIncidents,
      healthScore: healthResult.score,
      avgTariff,
      canCompare,
      canCompareInverters,
      isCompareMode,
      comparisonSeries,
      inverterGroups,
      isAllMonths,
      monthlyBreakdown,
    },
  };
}
