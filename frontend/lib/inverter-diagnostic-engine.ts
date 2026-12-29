import { Inverter } from "./types";
import { getInverterStatus, parseUtcDate } from "./status-utils";

export interface InverterStringDetail {
  string_id: string;
  string_index: number;
  current_a: number;
  voltage_v: number;
  power_kw: number;
  status: "ok" | "underperforming" | "disconnected" | "voltage_droop";
}

export interface InverterComparisonResult {
  inverter_id: string;
  oem_device_id: string;
  serial_number: string;
  oem: string;
  model: string;
  capacity_kw: number;
  ac_power_kw: number;
  dc_power_kw: number;
  today_generation_kwh: number;
  specific_yield_kwh_kwp: number;
  site_median_yield: number;
  yield_deviation_pct: number;
  efficiency_pct: number;
  temperature_c: number;
  thermal_status: "normal" | "warning" | "thermal_derating";
  clipping_status: "none" | "active_clipping";
  alarm_state: string;
  communication_state: "fresh" | "delayed" | "offline";
  anomaly_count: number;
  performance_rank: number;
  health_score: number; // 0 - 100
  primary_issue_description: string;
  recommended_action: string;
  string_breakdown: InverterStringDetail[];
  last_telemetry_time: string | null;
}

/**
 * Multi-Inverter Diagnostic Comparison Engine:
 * Evaluates inverter conversion efficiency, thermal clipping, specific yield, and relative performance ranking across a site.
 */
export const compareMultiInverters = compareInvertersDiagnostic;
export const analyzeInverterDiagnostics = compareInvertersDiagnostic;

export function compareInvertersDiagnostic(
  inverters: any[],
  latestTelemetryMap: Map<string, any>,
  strings: any[] = [],
  stringTelemetryMap: Map<string, any> = new Map(),
  activeAlerts: any[] = [],
  siteStringAnomalies?: Array<{
    inverter_id?: string;
    string_id?: string;
    string_index?: number;
    type?: string;
  }>
): InverterComparisonResult[] {
  if (!inverters || inverters.length === 0) return [];

  // Group strings by inverter_id
  const invStringsMap = new Map<string, any[]>();
  for (const s of strings) {
    const list = invStringsMap.get(s.inverter_id) || [];
    list.push(s);
    invStringsMap.set(s.inverter_id, list);
  }

  // Group active alerts by inverter_id
  const invAlertsMap = new Map<string, any[]>();
  for (const a of activeAlerts) {
    if (a.inverter_id && (a.status === "open" || a.status === "acknowledged")) {
      const list = invAlertsMap.get(a.inverter_id) || [];
      list.push(a);
      invAlertsMap.set(a.inverter_id, list);
    }
  }

  // Group verified actionable string anomalies by inverter_id when provided (exclude non-dispatch curtailment/shadows)
  const NON_DISPATCH_TYPES = new Set([
    "inverter_offline",
    "mppt_curtailed",
    "recurring_structural_shadow",
    "late_afternoon_shadow",
    "transient_shadow",
    "grid_overvoltage_derating",
    "global_low_production",
  ]);
  const invStringAnomMap = new Map<string, Array<{ inverter_id?: string; string_id?: string; string_index?: number; type?: string }>>();
  if (siteStringAnomalies) {
    for (const a of siteStringAnomalies) {
      if (a.type && NON_DISPATCH_TYPES.has(a.type)) continue;
      if (a.inverter_id) {
        const list = invStringAnomMap.get(a.inverter_id) || [];
        list.push(a);
        invStringAnomMap.set(a.inverter_id, list);
      }
    }
  }

  const rawResults: Array<{
    inv: any;
    telemetry: any;
    specYield: number;
    efficiency: number;
    acPower: number;
    dcPower: number;
    todayGen: number;
    temp: number;
    stringBreakdown: InverterStringDetail[];
    anomalyCount: number;
    commState: "fresh" | "delayed" | "offline";
    canonicalStatus: ReturnType<typeof getInverterStatus>;
  }> = [];

  for (const inv of inverters) {
    const tel = latestTelemetryMap.get(inv.id) || {};
    const hasTelObj = Object.keys(tel).length > 0;
    const capKw = Number(inv.capacity_kw || inv.capacity_kwp || 50);

    // 1. Resolve real daily generation (todayGen) without fabricating values
    const todayGen = Number(
      tel.daily_generation_kwh ??
      tel.today_generation_kwh ??
      tel.energy_kwh ??
      tel.generation_kwh ??
      0
    );

    const acPower = Number(tel.ac_power_kw ?? tel.active_power_kw ?? 0);
    const rawDcPower = tel.dc_power_kw !== undefined && tel.dc_power_kw !== null ? Number(tel.dc_power_kw) : null;
    const dcPower =
      rawDcPower !== null
        ? rawDcPower
        : acPower > 0
        ? Math.round(acPower * 1.02 * 100) / 100
        : 0;

    // 2. Resolve real specific yield (kWh/kWp) from telemetry or todayGen/capacity
    let specYield = Number(tel.specific_yield ?? tel.spec_yield ?? 0);
    if (specYield <= 0 && capKw > 0 && todayGen > 0) {
      specYield = Math.round((todayGen / capKw) * 100) / 100;
    }

    // 3. Resolve real conversion efficiency (0 when idle / unavailable — rendered as "—" in UI)
    let efficiency = Number(tel.efficiency_pct ?? 0);
    if ((efficiency <= 0 || efficiency > 100) && dcPower > 0 && acPower > 0) {
      efficiency = Math.min(99.5, Math.round((acPower / dcPower) * 1000) / 10);
    } else if (efficiency < 0 || efficiency > 100) {
      efficiency = 0;
    }

    // 4. Resolve real temperature (0 when unavailable — rendered as "—" in UI)
    const temp =
      tel.temperature_c !== undefined && tel.temperature_c !== null && !Number.isNaN(Number(tel.temperature_c))
        ? Number(tel.temperature_c)
        : 0;

    // 5. Canonical diurnal-aware communication state check
    const hasActiveGenerationToday = todayGen > 0.1 || acPower > 0.05;
    const canonicalStatus = getInverterStatus(inv, hasTelObj ? tel : undefined, hasActiveGenerationToday);

    let commState: "fresh" | "delayed" | "offline" = "fresh";
    if (canonicalStatus === "OFFLINE") {
      commState = "offline";
    } else if (canonicalStatus === "ONLINE") {
      const ts = parseUtcDate(tel.timestamp || tel.last_update || inv.last_seen_at);
      if (ts) {
        const diffMins = (Date.now() - ts.getTime()) / 60000;
        if (diffMins > 20) commState = "delayed";
      }
    }

    // 6. Process string breakdown
    const invStrList = invStringsMap.get(inv.id) || [];
    const invVerifiedAnoms = invStringAnomMap.get(inv.id) || [];
    let anomalyCount = 0;
    const stringBreakdown: InverterStringDetail[] = [];

    // Pre-compute peer median current among active strings (used only when verified anomalies aren't supplied)
    const activeCurrents = invStrList
      .map((s) => Number(stringTelemetryMap.get(s.id)?.current_a ?? 0))
      .filter((c) => c >= 0.5)
      .sort((a, b) => a - b);
    const peerMedianCurr =
      activeCurrents.length > 0 ? activeCurrents[Math.floor(activeCurrents.length / 2)] : 0;

    invStrList.sort((a, b) => Number(a.string_index) - Number(b.string_index)).forEach((str) => {
      const st = stringTelemetryMap.get(str.id);
      const hasStrTel = Boolean(st && (st.timestamp || st.current_a !== undefined || st.voltage_v !== undefined));
      const curr = Number(st?.current_a || 0);
      const volt = Number(st?.voltage_v || 0);
      const pow = Number(st?.power_kw || (curr * volt) / 1000.0);

      let strStatus: "ok" | "underperforming" | "disconnected" | "voltage_droop" = "ok";
      if (siteStringAnomalies !== undefined) {
        const matched = invVerifiedAnoms.find(
          (a) => a.string_id === str.id || Number(a.string_index) === Number(str.string_index)
        );
        if (matched) {
          if (matched.type === "string_disconnected") strStatus = "disconnected";
          else if (matched.type === "voltage_droop") strStatus = "voltage_droop";
          else strStatus = "underperforming";
          anomalyCount++;
        }
      } else if (hasStrTel) {
        if (curr === 0 && acPower > 1.0 && peerMedianCurr >= 1.5) {
          strStatus = "disconnected";
          anomalyCount++;
        } else if (peerMedianCurr >= 2.0 && curr > 0 && curr < peerMedianCurr * 0.5) {
          strStatus = "underperforming";
          anomalyCount++;
        } else if (volt > 0 && volt < 150) {
          strStatus = "voltage_droop";
          anomalyCount++;
        }
      }

      stringBreakdown.push({
        string_id: str.id,
        string_index: str.string_index,
        current_a: curr,
        voltage_v: volt,
        power_kw: Math.round(pow * 100) / 100,
        status: strStatus,
      });
    });

    rawResults.push({
      inv,
      telemetry: tel,
      specYield,
      efficiency,
      acPower,
      dcPower,
      todayGen,
      temp,
      stringBreakdown,
      anomalyCount,
      commState,
      canonicalStatus,
    });
  }

  // Calculate site median specific yield
  const validYields = rawResults.map((r) => r.specYield).filter((y) => y > 0);
  const sortedYields = [...validYields].sort((a, b) => a - b);
  const siteMedianYield = sortedYields.length > 0
    ? sortedYields[Math.floor(sortedYields.length / 2)]
    : 0;

  // Calculate ranking by specific yield descending
  const sortedByYield = [...rawResults].sort((a, b) => b.specYield - a.specYield);
  const rankMap = new Map<string, number>();
  sortedByYield.forEach((r, idx) => rankMap.set(r.inv.id, idx + 1));

  return rawResults.map((r) => {
    const inv = r.inv;
    const capKw = Number(inv.capacity_kw || 0);
    const devPct = siteMedianYield > 0
      ? Math.round(((r.specYield - siteMedianYield) / siteMedianYield) * 1000) / 10
      : 0;

    // Thermal Derating: Internal heatsink temp > 70C
    let thermalStatus: "normal" | "warning" | "thermal_derating" = "normal";
    if (r.temp > 70) thermalStatus = "thermal_derating";
    else if (r.temp > 60) thermalStatus = "warning";

    // Power Clipping: AC Power >= 0.98 * Capacity KW
    const isClipping = r.acPower >= 0.98 * capKw && capKw > 0;
    const clippingStatus: "none" | "active_clipping" = isClipping ? "active_clipping" : "none";

    // Active Alarms Text
    const invAlerts = invAlertsMap.get(inv.id) || [];
    const alarmState = invAlerts.length > 0
      ? invAlerts.map((a) => a.title).join(", ")
      : r.commState === "offline"
      ? "Inverter Offline (Grid Loss or Trip)"
      : r.canonicalStatus === "NO GRID"
      ? "No AC Grid Detected"
      : r.canonicalStatus === "FAULT"
      ? "Inverter Fault Active"
      : "None";

    // Calculate Inverter Health Score (0 - 100)
    let healthScore = 100;
    if (r.commState === "offline") healthScore -= 50;
    if (r.canonicalStatus === "NO GRID") healthScore -= 40;
    if (r.canonicalStatus === "FAULT" || inv.status === "fault") healthScore -= 75;
    if (thermalStatus === "thermal_derating") healthScore -= 20;
    if (r.anomalyCount > 0) healthScore -= Math.min(45, r.anomalyCount * 15);
    if (devPct < -15 && siteMedianYield > 0.5) healthScore -= 20;
    healthScore = Math.max(0, Math.min(100, healthScore));

    // Primary issue diagnosis & recommendation
    let primaryIssue = "Optimal inverter operation";
    let recommendedAction = "No field intervention required. Inverter operating within normal parameters.";

    if (r.canonicalStatus === "FAULT" || inv.status === "fault") {
      primaryIssue = "Inverter protection / hardware fault active";
      recommendedAction = "Inspect inverter fault code on LCD/OEM portal, AC/DC isolators, and ground insulation.";
    } else if (r.canonicalStatus === "NO GRID") {
      primaryIssue = "AC Grid Loss (No Grid detected)";
      recommendedAction = "Verify AC mains supply, grid voltage across phases, and main AC isolator breaker.";
    } else if (r.commState === "offline") {
      primaryIssue = "Inverter offline / Communication loss";
      recommendedAction = "Inspect AC grid supply breaker and datalogger stick connectivity.";
    } else if (thermalStatus === "thermal_derating") {
      primaryIssue = `Thermal derating detected (${r.temp}°C internal temp)`;
      recommendedAction = "Clean heatsink cooling fins and verify inverter enclosure ventilation fan operation.";
    } else if (r.anomalyCount > 0) {
      primaryIssue = `${r.anomalyCount} string anomaly channel(s) detected`;
      recommendedAction = "Inspect string fuses and MC4 connectors for underperforming channels.";
    } else if (devPct < -15 && siteMedianYield > 0.5) {
      primaryIssue = `Specific yield is ${Math.abs(devPct)}% below site median`;
      recommendedAction = "Check array soiling, shading from rooftop structures, or blown string fuses.";
    } else if (r.canonicalStatus === "STANDBY") {
      primaryIssue = "Inverter in healthy standby / sleep mode";
      recommendedAction = "No field intervention required. Inverter will resume generation at sunrise.";
    }

    return {
      inverter_id: inv.id,
      oem_device_id: inv.oem_device_id || inv.serial_number || "Inverter",
      serial_number: inv.serial_number || "—",
      oem: inv.oem || "Solis",
      model: inv.model || "Standard",
      capacity_kw: capKw,
      ac_power_kw: r.acPower,
      dc_power_kw: r.dcPower,
      today_generation_kwh: r.todayGen,
      specific_yield_kwh_kwp: Math.round(r.specYield * 100) / 100,
      site_median_yield: Math.round(siteMedianYield * 100) / 100,
      yield_deviation_pct: devPct,
      efficiency_pct: r.efficiency,
      temperature_c: r.temp,
      thermal_status: thermalStatus,
      clipping_status: clippingStatus,
      alarm_state: alarmState,
      communication_state: r.commState,
      anomaly_count: r.anomalyCount,
      performance_rank: rankMap.get(inv.id) || 1,
      health_score: healthScore,
      primary_issue_description: primaryIssue,
      recommended_action: recommendedAction,
      string_breakdown: r.stringBreakdown,
      last_telemetry_time: r.telemetry?.timestamp || r.telemetry?.last_update || inv.last_seen_at || null,
    };
  });
}
