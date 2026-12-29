import { getInverterStatus, parseUtcDate } from "./status-utils";

export type AnomalyType =
  | "string_disconnected"
  | "sustained_underperformance"
  | "transient_shadow"
  | "recurring_structural_shadow"
  | "late_afternoon_shadow"
  | "mppt_curtailed"
  | "grid_overvoltage_derating"
  | "voltage_droop"
  | "global_low_production"
  | "inverter_offline";

export type AnomalySeverity = "info" | "low" | "medium" | "high" | "critical";

export type DiagnosticAction = "MONITOR" | "NOTIFY" | "CREATE_SERVICE_REQUEST" | "ESCALATE";

export function isNonDispatchAnomaly(type: AnomalyType): boolean {
  return (
    type === "mppt_curtailed" ||
    type === "recurring_structural_shadow" ||
    type === "late_afternoon_shadow" ||
    type === "transient_shadow" ||
    type === "grid_overvoltage_derating" ||
    type === "global_low_production"
  );
}

export interface StringAnomaly {
  id: string;
  string_id: string;
  string_index: number;
  inverter_id: string;
  inverter_name: string;
  site_id: string;
  site_name: string;
  type: AnomalyType;
  severity: AnomalySeverity;
  action_recommendation: DiagnosticAction;
  requires_technician?: boolean;

  // Parallel-string & physical design normalization metadata
  is_parallel_2p?: boolean;
  is_single_1p_among_2p?: boolean;
  topology_label?: string | null;
  asymmetric_string_design?: boolean;
  design_baseline_override?: boolean;
  string_multiplier?: number;
  ac_overvoltage_v?: number | null;

  // Measured vs 3-Way Benchmarks (Peer, Historical, Expected) — displayed in raw Amps / Volts
  actual_current_a: number;
  benchmark_current_a: number; // Metric 1: Peer median (scaled to this string's wiring topology)
  historical_current_a: number; // Metric 2: 30-day rolling active self median
  expected_current_a: number; // Metric 3: Design/rated target

  actual_voltage_v: number;
  benchmark_voltage_v: number;
  historical_voltage_v: number;
  expected_voltage_v: number;

  // Deviations
  deviation_abs_a: number;
  deviation_pct: number; // Peer deviation %
  historical_deviation_pct: number; // Historical deviation %
  voltage_deviation_pct: number;

  // Persistence & Window
  duration_mins: number;
  first_detected_at: string;
  last_detected_at: string;

  // Benchmark Population & Explainability Details
  benchmark_methodology: string;
  peer_strings_included: number[];
  peer_strings_excluded: number[];
  exclusion_reason?: string;

  // Financial & Energy Impact
  estimated_loss_kwh: number;
  estimated_loss_inr: number;

  // Lifecycle & Linked Action Status
  status: "active" | "under_verification" | "resolved";
  linked_service_request_id?: string | null;
  linked_ticket_id?: string | null;
  ticket_status?: string | null;
  service_request_status?: string | null;
  recovered_at?: string | null;

  explanation_notes: string;
  recommended_action: string;
}

export interface StringTelemetryPoint {
  id?: string;
  string_id: string;
  timestamp: string;
  voltage_v: number | null;
  current_a: number | null;
  power_kw: number | null;
  status?: string | null;
}

export interface StringMeta {
  id: string;
  inverter_id: string;
  string_index: number;
  capacity_kw?: number;
  modules_count?: number;
  status?: string;
  // 30-day rolling active baselines (persisted on public.strings or returned by get_string_30d_baselines RPC)
  historical_baseline_current_a?: number | null;
  historical_baseline_voltage_v?: number | null;
  historical_p90_current_a?: number | null;
  // Technician-calibrated normal asymmetric string design override (Migration 0037)
  design_baseline_override?: boolean | null;
  expected_current_ratio?: number | null;
  expected_voltage_ratio?: number | null;
}

export interface InverterTelemetryContext {
  inverter_id?: string;
  timestamp?: string | null;
  ac_power_kw?: number | null;
  dc_power_kw?: number | null;
  voltage_r_v?: number | null;
  voltage_s_v?: number | null;
  voltage_t_v?: number | null;
}

export interface ShadowDipHistoryEntry {
  string_id: string;
  ist_date: string;
  mid_ist_minute: number;
  duration_mins: number;
}

export interface StringAnalysisOptions {
  inverterTelemetryMap?: Map<string, InverterTelemetryContext> | Record<string, InverterTelemetryContext>;
  inverterTelemetrySeries?: InverterTelemetryContext[];
  shadowDipHistory?: ShadowDipHistoryEntry[];
}

export const AC_OVERVOLTAGE_THRESHOLD_V = 253;
export const DISCONNECT_MIN_CONSECUTIVE_INTERVALS = 4; // >= 4 consecutive 15-min intervals (~60 mins)
export const DISCONNECT_MIN_DURATION_MINS = 60;
export const PEAK_SUN_START_IST = 9.0; // 09:00 IST
export const PEAK_SUN_END_IST = 16.0; // 16:00 IST
export const CURTAILMENT_VOC_RATIO = 0.85; // V_dc >= 0.85 * V_mpp while I <= 0.8A -> unloaded MPPT curtailment
export const CURTAILMENT_BLEED_CURRENT_MAX_A = 0.8; // Parasitic DC sensor bleed ceiling (0.3-0.8A) on unloaded MPPTs
export const EXPORT_CURTAILED_IDLE_CURRENT_MAX_A = 1.0; // Idle sibling bleed ceiling during inverter-wide Zero-Export Load-Following
export const INVERTER_SAWTOOTH_RECOVERY_MIN_A = 4.0; // Sibling sawtooth recovery threshold for inverter-wide export curtailment
export const SAWTOOTH_MIN_CYCLES_24H = 2; // >= 2 drops <= 0.5A recovering to >= 3.0A (or >= 4.0A inverter-wide) in last 24h
export const RECURRING_SHADOW_MIN_DAYS_7D = 3; // >= 3 of last 7 days within +/-30 min IST window
export const RECURRING_SHADOW_WINDOW_MINS = 30;
// Upgrade 1–3 physics & design-asymmetry thresholds
export const VOLTAGE_DROOP_MIN_HIST_V = 180;
export const VOLTAGE_DROOP_MIN_DROP_V = 35;
export const VOLTAGE_DROOP_SELF_RATIO = 0.88;
export const VOLTAGE_DROOP_SAFE_BAND_PCT = 0.08;
export const VOLTAGE_DROOP_PEER_TEMP_MARGIN = 0.10;
export const SINGLE_1P_MIN_SIBLING_P90_A = 10.0;
export const SINGLE_1P_VOLTAGE_MATCH_TOL = 0.12;
export const CHRONIC_ASYMMETRY_BAND_TOL = 0.10;
export const CHRONIC_ASYMMETRY_MIN_STABILITY = 0.80;
export const CHRONIC_ASYMMETRY_SELF_DROP_RATIO = 0.80; // >= 20% below own 30d baseline
// Refinement 1 & 2: Late-afternoon structural shadow & 2-string inverter asymmetry guard
export const LATE_AFTERNOON_SHADOW_START_IST = 14.5; // 14:30 IST
export const PEAK_SOLAR_TRACKING_START_IST = 10.0; // 10:00 IST
export const PEAK_SOLAR_TRACKING_END_IST = 14.5; // 14:30 IST
export const PEAK_SOLAR_PEER_TRACK_TOL = 0.15; // +/-15% of peer median
export const TWO_STRING_ASYMMETRY_BAND_TOL = 0.18; // widened +/-18% band on 2-string inverters
export const TWO_STRING_SELF_DROP_RATIO = 0.75; // >= 25% below own 30d baseline on 2-string inverters

export function calculateMedian(numbers: number[]): number {
  if (numbers.length === 0) return 0;
  const sorted = [...numbers].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[middle - 1] + sorted[middle]) / 2;
  }
  return sorted[middle];
}

export function calculatePercentile(numbers: number[], p: number): number {
  if (numbers.length === 0) return 0;
  const sorted = [...numbers].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

function getIstParts(ts: string): { istDate: string; istHour: number; istMinuteOfDay: number } | null {
  const dt = parseUtcDate(ts);
  if (!dt) return null;
  const istMs = dt.getTime() + 5.5 * 3600_000;
  const istDateObj = new Date(istMs);
  const hours = istDateObj.getUTCHours();
  const mins = istDateObj.getUTCMinutes();
  return {
    istDate: istDateObj.toISOString().slice(0, 10),
    istHour: hours + mins / 60,
    istMinuteOfDay: hours * 60 + mins,
  };
}

function formatIstMinutes(totalMins: number): string {
  const clamped = ((Math.round(totalMins) % 1440) + 1440) % 1440;
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")} IST`;
}

function getMaxAcPhaseVoltage(tel?: InverterTelemetryContext | null): number {
  if (!tel) return 0;
  return Math.max(
    Number(tel.voltage_r_v || 0),
    Number(tel.voltage_s_v || 0),
    Number(tel.voltage_t_v || 0)
  );
}

/**
 * Canonical String Anomaly Detection & Diagnostic Engine (v2 Physics-Aware):
 *
 * 1. Electrical Physics & Curtailment (`mppt_curtailed`):
 *    - Evaluates V_dc alongside I_dc: I <= 0.2A with V >= 0.85 * V_mpp is open-circuit MPPT/export unloading, NOT a hardware disconnect.
 *    - 24-hour sawtooth hunting detection (>= 2 drops <= 0.5A recovering to >= 3.0A) classifies 0A drops as `mppt_curtailed`.
 *    - True `string_disconnected` requires >= 4 consecutive polling intervals (>= 60 min) AND peak-sun window (09:00–16:00 IST).
 * 2. Empirical Parallel-String Normalization:
 *    - Computes per-string P90 peak current vs sibling median P90; ratios in [1.75, 2.25] are normalized by /2.0 (2P Parallel Input),
 *      and [0.45, 0.55] by *2.0 when 2P is the majority on the inverter.
 * 3. 30-Day Rolling Active Baselines:
 *    - Uses 30-day rolling active baselines (excluding I <= 0.2A) from `StringMeta` so multi-day dead strings never lose `hasActiveHistory`.
 * 4. Auto-Learned Recurring Structural Shadows (`recurring_structural_shadow`):
 *    - Suppresses <45m dips recurring within +/-30 min IST on >= 3 of last 7 days as `info` (`requires_technician: false`).
 * 5. Inverter AC Grid Voltage Context (`grid_overvoltage_derating`):
 *    - Checks AC phase voltages (R/S/T > 253V) to classify overvoltage-induced MPPT throttling as Grid Overvoltage Derating.
 */
export function analyzeStringAnomalies(
  telemetry: StringTelemetryPoint[],
  strings: StringMeta[],
  inverters: any[],
  sites: any[],
  existingTickets: any[] = [],
  existingServiceRequests: any[] = [],
  options: StringAnalysisOptions = {}
): StringAnomaly[] {
  const anomalies: StringAnomaly[] = [];
  if (!telemetry || telemetry.length === 0 || !strings || strings.length === 0) {
    return anomalies;
  }

  // Lookup maps
  const stringMap = new Map<string, StringMeta>();
  strings.forEach((s) => stringMap.set(s.id, s));

  const inverterMap = new Map<string, any>();
  inverters.forEach((i) => inverterMap.set(i.id, i));

  const siteMap = new Map<string, any>();
  sites.forEach((s) => siteMap.set(s.id, s));

  // Normalize inverter telemetry lookup
  const invLatestTelMap = new Map<string, InverterTelemetryContext>();
  if (options.inverterTelemetryMap) {
    if (options.inverterTelemetryMap instanceof Map) {
      options.inverterTelemetryMap.forEach((v, k) => invLatestTelMap.set(k, v));
    } else {
      Object.entries(options.inverterTelemetryMap).forEach(([k, v]) => invLatestTelMap.set(k, v));
    }
  }
  const invTelSeriesByInv = new Map<string, InverterTelemetryContext[]>();
  for (const t of options.inverterTelemetrySeries || []) {
    if (!t.inverter_id) continue;
    const list = invTelSeriesByInv.get(t.inverter_id) || [];
    list.push(t);
    invTelSeriesByInv.set(t.inverter_id, list);
    if (!invLatestTelMap.has(t.inverter_id)) {
      invLatestTelMap.set(t.inverter_id, t);
    }
  }

  function getPeakAcVoltageForInverterWindow(invId: string, startMs: number, endMs: number): number {
    let maxV = getMaxAcPhaseVoltage(invLatestTelMap.get(invId));
    const series = invTelSeriesByInv.get(invId) || [];
    for (const row of series) {
      if (!row.timestamp) continue;
      const ms = new Date(row.timestamp).getTime();
      if (ms >= startMs - 30 * 60_000 && ms <= endMs + 30 * 60_000) {
        const v = getMaxAcPhaseVoltage(row);
        if (v > maxV) maxV = v;
      }
    }
    return maxV;
  }

  // Existing tickets map by inverter + string_index for deduping / linkage
  const activeTicketMap = new Map<string, any>();
  for (const t of existingTickets) {
    if (t.inverter_id && ["open", "in_progress", "on_hold"].includes(t.status)) {
      const match = t.title?.match(/String #(\d+)/i);
      if (match) {
        const strIdx = Number(match[1]);
        activeTicketMap.set(`${t.inverter_id}:${strIdx}`, t);
      }
    }
  }

  const activeSrMap = new Map<string, any>();
  for (const sr of existingServiceRequests) {
    if (sr.inverter_id && ["planned", "in_progress", "en_route"].includes(sr.status)) {
      const match = sr.title?.match(/String #(\d+)/i);
      if (match) {
        const strIdx = Number(match[1]);
        activeSrMap.set(`${sr.inverter_id}:${strIdx}`, sr);
      }
    }
  }

  // Index 7-day shadow dip history (from get_string_7d_shadow_dips RPC)
  const shadowHistoryByString = new Map<string, ShadowDipHistoryEntry[]>();
  for (const entry of options.shadowDipHistory || []) {
    const list = shadowHistoryByString.get(entry.string_id) || [];
    list.push(entry);
    shadowHistoryByString.set(entry.string_id, list);
  }

  // 1. Group telemetry points by string_id
  const stringTelemetryPointsMap = new Map<string, StringTelemetryPoint[]>();
  for (const pt of telemetry) {
    let list = stringTelemetryPointsMap.get(pt.string_id);
    if (!list) {
      list = [];
      stringTelemetryPointsMap.set(pt.string_id, list);
    }
    list.push(pt);
  }

  // 2. Calculate 30-day rolling active baselines + P90 peak current + 24h sawtooth hunting count per string
  const stringHistoricalMap = new Map<
    string,
    {
      historicalCurrent: number;
      historicalMaxCurrent: number;
      historicalVoltage: number;
      p90Current: number;
      hasActiveHistory: boolean;
      sawtoothCycles24h: number;
      exportSawtoothCycles24h: number;
      isSawtoothHunting: boolean;
    }
  >();

  // Evaluate for ALL strings in stringMap (including strings with 0 active readings in the 3-day slice that have 30d DB baselines!)
  strings.forEach((strMeta) => {
    const strId = strMeta.id;
    const pts = (stringTelemetryPointsMap.get(strId) || []).slice().sort(
      (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
    );

    const activeCurrents = pts.map((p) => Number(p.current_a || 0)).filter((c) => c >= 1.5);
    const nonZeroCurrents = pts.map((p) => Number(p.current_a || 0)).filter((c) => c > 0.2);
    const allCurrents = pts.map((p) => Number(p.current_a || 0));

    const activeGenVoltages = pts
      .filter((p) => Number(p.current_a || 0) >= 1.5 && Number(p.voltage_v || 0) > 50)
      .map((p) => Number(p.voltage_v || 0));
    const allVoltages = pts.map((p) => Number(p.voltage_v || 0)).filter((v) => v > 50);

    const localMaxCurrent = allCurrents.length > 0 ? Math.max(...allCurrents) : 0;
    const localHistCurrent =
      activeCurrents.length > 0
        ? calculateMedian(activeCurrents)
        : nonZeroCurrents.length > 0
        ? calculateMedian(nonZeroCurrents)
        : 0;
    const localHistVoltage =
      activeGenVoltages.length > 0
        ? calculateMedian(activeGenVoltages)
        : allVoltages.length > 0
        ? calculateMedian(allVoltages)
        : 0;
    const localP90Current =
      nonZeroCurrents.length > 0 ? calculatePercentile(nonZeroCurrents, 0.9) : localMaxCurrent;

    // Upgrade 3: Prefer 30-day rolling active baseline when present (prevents multi-day fault blindness!)
    const dbHistCurrent = Number(strMeta.historical_baseline_current_a || 0);
    const dbHistVoltage = Number(strMeta.historical_baseline_voltage_v || 0);
    const dbP90Current = Number(strMeta.historical_p90_current_a || 0);

    const histCurrent = dbHistCurrent >= 1.5 ? dbHistCurrent : Math.max(localHistCurrent, dbHistCurrent);
    const histVoltage = dbHistVoltage >= 50 ? dbHistVoltage : localHistVoltage;
    const p90Current = dbP90Current > 0 ? dbP90Current : localP90Current;
    const maxCurrent = Math.max(localMaxCurrent, dbP90Current, dbHistCurrent);

    const hasActiveHistory = histCurrent >= 1.5 || maxCurrent >= 2.5;

    // Upgrade 1B + Rule 2: 24-hour Sawtooth / Hunting Detection
    // - Per-string hunting: >= 2 drops <= 0.5A recovering to >= 3.0A in last 24h
    // - Inverter-wide Zero-Export Load-Following: >= 2 drops <= 0.5A recovering to >= 4.0A in last 24h
    let sawtoothCycles24h = 0;
    let exportSawtoothCycles24h = 0;
    if (pts.length >= 3) {
      const latestPtMs = new Date(pts[pts.length - 1].timestamp).getTime();
      const cutoff24hMs = latestPtMs - 24 * 3600_000;
      let sawActiveBeforeDrop = false;
      let inLowDrop = false;
      let sawExportActiveBeforeDrop = false;
      let inExportLowDrop = false;

      for (const p of pts) {
        const ms = new Date(p.timestamp).getTime();
        if (ms < cutoff24hMs) continue;
        const c = Number(p.current_a || 0);
        if (c >= 3.0) {
          if (inLowDrop) {
            sawtoothCycles24h++;
            inLowDrop = false;
          }
          sawActiveBeforeDrop = true;
        } else if (c <= 0.5 && sawActiveBeforeDrop) {
          inLowDrop = true;
        }

        if (c >= INVERTER_SAWTOOTH_RECOVERY_MIN_A) {
          if (inExportLowDrop) {
            exportSawtoothCycles24h++;
            inExportLowDrop = false;
          }
          sawExportActiveBeforeDrop = true;
        } else if (c <= 0.5 && sawExportActiveBeforeDrop) {
          inExportLowDrop = true;
        }
      }
    }

    stringHistoricalMap.set(strId, {
      historicalCurrent: histCurrent,
      historicalMaxCurrent: maxCurrent,
      historicalVoltage: histVoltage,
      p90Current,
      hasActiveHistory,
      sawtoothCycles24h,
      exportSawtoothCycles24h,
      isSawtoothHunting: sawtoothCycles24h >= SAWTOOTH_MIN_CYCLES_24H,
    });
  });

  // 3. Upgrade 2: Empirical Parallel-String Normalization per Inverter
  //    - 2P Parallel Input: ratio in [1.75, 2.25] & P90 >= 12A -> normFactor = 0.5
  //    - 1P Single String (vs 2P Peers): ratio in [0.45, 0.55] & siblingMedianP90 >= 10.0A
  //      & 30d historicalVoltage within +/-12% of peerHistoricalMedianVoltage -> normFactor = 2.0 (works on cloudy days!)
  const stringMultiplierMap = new Map<
    string,
    {
      multiplier: number;
      normFactor: number;
      isParallel2P: boolean;
      isSingle1PAmong2P: boolean;
      topologyLabel: string | null;
      p90: number;
      siblingMedianP90: number;
    }
  >();
  const inverterPeerHistVoltageMap = new Map<string, number>();
  const inverterPeerHistNormCurrentMap = new Map<string, number>();
  const stringsByInverter = new Map<string, StringMeta[]>();
  for (const s of strings) {
    const arr = stringsByInverter.get(s.inverter_id) || [];
    arr.push(s);
    stringsByInverter.set(s.inverter_id, arr);
  }

  stringsByInverter.forEach((invStrings, invId) => {
    const activeP90s = invStrings
      .map((s) => stringHistoricalMap.get(s.id)?.p90Current || 0)
      .filter((p) => p >= 1.5);
    const siblingMedianP90 = activeP90s.length >= 2 ? calculateMedian(activeP90s) : 0;

    const activeHistVoltages = invStrings
      .map((s) => stringHistoricalMap.get(s.id)?.historicalVoltage || 0)
      .filter((v) => v >= 100);
    const peerHistoricalMedianVoltage =
      activeHistVoltages.length >= 2
        ? calculateMedian(activeHistVoltages)
        : activeHistVoltages[0] || 0;
    inverterPeerHistVoltageMap.set(invId, peerHistoricalMedianVoltage);

    for (const s of invStrings) {
      const histObj = stringHistoricalMap.get(s.id);
      const p90 = histObj?.p90Current || 0;
      const histV = histObj?.historicalVoltage || 0;
      const ratio = siblingMedianP90 > 0 && p90 > 0 ? p90 / siblingMedianP90 : 1.0;

      // Voltage correlation check: proves same series panel count per branch (1P vs 2P), not a degraded/shorted string
      const voltageMatchesPeers =
        histV >= 100 &&
        peerHistoricalMedianVoltage >= 100 &&
        Math.abs(histV - peerHistoricalMedianVoltage) / peerHistoricalMedianVoltage <=
          SINGLE_1P_VOLTAGE_MATCH_TOL;

      if (ratio >= 1.75 && ratio <= 2.25 && p90 >= 12.0) {
        // 2x parallel-combined MPPT input among 1P siblings -> divide by 2.0 to normalize
        stringMultiplierMap.set(s.id, {
          multiplier: 2.0,
          normFactor: 0.5,
          isParallel2P: true,
          isSingle1PAmong2P: false,
          topologyLabel: "2P Parallel Input",
          p90,
          siblingMedianP90,
        });
      } else if (
        ratio >= 0.45 &&
        ratio <= 0.55 &&
        siblingMedianP90 >= SINGLE_1P_MIN_SIBLING_P90_A &&
        voltageMatchesPeers
      ) {
        // Cloudy-day resilient 1P single string among majority 2P parallel inputs:
        // Verified via relative ratio [0.45, 0.55], sibling P90 >= 10A, and +/-12% voltage match
        stringMultiplierMap.set(s.id, {
          multiplier: 0.5,
          normFactor: 2.0,
          isParallel2P: false,
          isSingle1PAmong2P: true,
          topologyLabel: "1P Single String (vs 2P Peers)",
          p90,
          siblingMedianP90,
        });
      } else {
        stringMultiplierMap.set(s.id, {
          multiplier: 1.0,
          normFactor: 1.0,
          isParallel2P: false,
          isSingle1PAmong2P: false,
          topologyLabel: null,
          p90,
          siblingMedianP90,
        });
      }
    }

    // Compute normalized historical peer median current per inverter (used by Chronic Design Asymmetry guardrail)
    const activeHistNormCurrents = invStrings
      .map((s) => {
        const hc = stringHistoricalMap.get(s.id)?.historicalCurrent || 0;
        const nf = stringMultiplierMap.get(s.id)?.normFactor ?? 1.0;
        return hc >= 1.5 ? hc * nf : 0;
      })
      .filter((c) => c >= 1.5);
    inverterPeerHistNormCurrentMap.set(
      invId,
      activeHistNormCurrents.length >= 2
        ? calculateMedian(activeHistNormCurrents)
        : activeHistNormCurrents[0] || 0
    );
  });

  // 4. Group telemetry by inverter_id -> timestamp -> readings
  const invTimeMap = new Map<string, Map<string, Array<{ string_id: string; point: StringTelemetryPoint }>>>();
  for (const pt of telemetry) {
    const strObj = stringMap.get(pt.string_id);
    if (!strObj) continue;

    let timeMap = invTimeMap.get(strObj.inverter_id);
    if (!timeMap) {
      timeMap = new Map();
      invTimeMap.set(strObj.inverter_id, timeMap);
    }

    let list = timeMap.get(pt.timestamp);
    if (!list) {
      list = [];
      timeMap.set(pt.timestamp, list);
    }
    list.push({ string_id: pt.string_id, point: pt });
  }

  // 5. Evaluate offline inverters using canonical diurnal status-utils
  for (const inv of inverters) {
    let latestTs: string | undefined = inv.last_seen_at || undefined;
    let invHasActiveGeneration = false;

    for (const [strId, pts] of stringTelemetryPointsMap.entries()) {
      const s = stringMap.get(strId);
      if (s && s.inverter_id === inv.id && pts.length > 0) {
        const ptTs = pts[pts.length - 1]?.timestamp || pts[0]?.timestamp;
        if (ptTs && (!latestTs || new Date(ptTs).getTime() > new Date(latestTs).getTime())) {
          latestTs = ptTs;
        }
        if (
          pts.some((p) => {
            const dt = parseUtcDate(p.timestamp);
            if (!dt) return false;
            const hoursAgo = (Date.now() - dt.getTime()) / (1000 * 3600);
            return (hoursAgo < 16 || !inv.last_seen_at) && (Number(p.current_a || 0) > 0.05 || Number(p.power_kw || 0) > 0.05);
          })
        ) {
          invHasActiveGeneration = true;
        }
      }
    }

    const invTelCtx = invLatestTelMap.get(inv.id);
    const invStatus = getInverterStatus(inv, invTelCtx ? (invTelCtx as any) : latestTs, invHasActiveGeneration);
    if (invStatus === "OFFLINE") {
      const siteObj = siteMap.get(inv.site_id);
      const invName = inv.serial_number ? `SN: ${inv.serial_number}` : inv.oem_device_id || "Inverter";
      const capKw = Number(inv.capacity_kw || 50);
      const estKwh = Math.round(capKw * 0.7 * 2 * 100) / 100;
      const firstTs = inv.last_seen_at || new Date().toISOString();

      const existingTicket = activeTicketMap.get(`${inv.id}:0`);
      const existingSr = activeSrMap.get(`${inv.id}:0`);
      const rawDuration = inv.last_seen_at
        ? Math.max(30, Math.round((Date.now() - new Date(inv.last_seen_at).getTime()) / 60000))
        : 60;
      const durMins = Math.min(rawDuration, 43200);

      anomalies.push({
        id: `anom-offline-${inv.id}`,
        string_id: `str-offline-${inv.id}`,
        string_index: 0,
        inverter_id: inv.id,
        inverter_name: invName,
        site_id: inv.site_id,
        site_name: siteObj?.name || "Site",
        type: "inverter_offline",
        severity: "critical",
        action_recommendation: existingSr ? "MONITOR" : existingTicket ? "NOTIFY" : "CREATE_SERVICE_REQUEST",
        requires_technician: true,
        actual_current_a: 0,
        benchmark_current_a: 0,
        historical_current_a: 0,
        expected_current_a: 0,
        actual_voltage_v: 0,
        benchmark_voltage_v: 0,
        historical_voltage_v: 0,
        expected_voltage_v: 0,
        deviation_abs_a: 0,
        deviation_pct: -100,
        historical_deviation_pct: -100,
        voltage_deviation_pct: -100,
        duration_mins: durMins,
        first_detected_at: firstTs,
        last_detected_at: new Date().toISOString(),
        benchmark_methodology: "Communication Loss / Heartbeat Timeout (>45m daytime stale telemetry)",
        peer_strings_included: [],
        peer_strings_excluded: [],
        exclusion_reason: "Inverter is offline or unreachable",
        estimated_loss_kwh: estKwh,
        estimated_loss_inr: Math.round(estKwh * 7.5),
        status: existingSr?.status === "completed" ? "resolved" : existingTicket ? "under_verification" : "active",
        linked_service_request_id: existingSr?.id || null,
        linked_ticket_id: existingTicket?.id || null,
        ticket_status: existingTicket?.status || null,
        service_request_status: existingSr?.status || null,
        explanation_notes: `Inverter ${invName} is currently offline or unreachable. No active telemetry recorded.`,
        recommended_action: `Dispatch technician to inspect AC grid breaker, DC isolator switch, and datalogger connectivity stick for ${invName}.`,
      });
    }
  }

  // 6. Process per-inverter string telemetry chronologically
  invTimeMap.forEach((timeMap, invId) => {
    const invObj = inverterMap.get(invId);
    const siteObj = invObj ? siteMap.get(invObj.site_id) : null;

    if (invObj && invObj.status === "offline") {
      return;
    }

    const timestamps = Array.from(timeMap.keys()).sort();
    if (timestamps.length === 0) return;

    const peerHistoricalMedianVoltage = inverterPeerHistVoltageMap.get(invId) || 0;
    const peerHistoricalMedianNormCurrent = inverterPeerHistNormCurrentMap.get(invId) || 0;
    // Rule 2: Inverter-wide Zero-Export / Load-Following detection
    // True if ANY sibling string on this inverter dropped <= 0.5A and recovered >= 4.0A at least 2x in last 24h
    const inverterIsExportCurtailed = (stringsByInverter.get(invId) || []).some(
      (s) => (stringHistoricalMap.get(s.id)?.exportSawtoothCycles24h || 0) >= SAWTOOTH_MIN_CYCLES_24H
    );

    // ── Upgrade 3 & Refinement 2: Chronic Design Asymmetry Pre-Pass + Peak-Solar Peer Tracking (Refinement 1) ──
    const invAllStrings = stringsByInverter.get(invId) || [];
    const totalActiveStrings = invAllStrings.filter((s) => stringHistoricalMap.get(s.id)?.hasActiveHistory).length;
    const isTwoStringInverter = totalActiveStrings === 2;
    const asymBandTol = isTwoStringInverter ? TWO_STRING_ASYMMETRY_BAND_TOL : CHRONIC_ASYMMETRY_BAND_TOL;
    const selfDropRatioThreshold = isTwoStringInverter ? TWO_STRING_SELF_DROP_RATIO : CHRONIC_ASYMMETRY_SELF_DROP_RATIO;

    const currRatioSamplesByStr = new Map<string, Array<{ ratio: number; istDate: string }>>();
    const voltRatioSamplesByStr = new Map<string, Array<{ ratio: number; istDate: string }>>();
    // Refinement 1: Track per-string, per-IST-day peak solar (10:00-14:30 IST) current ratios vs peer median
    const peakSolarRatiosByStrDay = new Map<string, number[]>();

    for (const ts of timestamps) {
      const readings = timeMap.get(ts)!;
      if (readings.length < 2) continue;
      const istInfo = getIstParts(ts);
      const istDate = istInfo?.istDate || ts.slice(0, 10);
      const istHr = istInfo?.istHour ?? -1;
      const isPeakSolarTracking = istHr >= PEAK_SOLAR_TRACKING_START_IST && istHr < PEAK_SOLAR_TRACKING_END_IST;
      const activeR = readings.filter((r) => (r.point.voltage_v || 0) > 50);
      const normCurrs = activeR
        .map((r) => {
          const rawC = Number(r.point.current_a || 0);
          const nf = stringMultiplierMap.get(r.string_id)?.normFactor ?? 1.0;
          return rawC > 0.2 ? rawC * nf : 0;
        })
        .filter((c) => c > 0.2);
      const activeVolts = activeR
        .map((r) => Number(r.point.voltage_v || 0))
        .filter((v) => v > 50);
      const pmCurr = normCurrs.length >= 2 ? calculateMedian(normCurrs) : 0;
      const pmVolt = activeVolts.length >= 2 ? calculateMedian(activeVolts) : 0;

      for (const r of readings) {
        const rawC = Number(r.point.current_a || 0);
        const v = Number(r.point.voltage_v || 0);
        const nf = stringMultiplierMap.get(r.string_id)?.normFactor ?? 1.0;
        if (pmCurr >= 2.0 && rawC > 0.2 && v > 50) {
          const ratio = (rawC * nf) / pmCurr;
          const list = currRatioSamplesByStr.get(r.string_id) || [];
          list.push({ ratio, istDate });
          currRatioSamplesByStr.set(r.string_id, list);

          if (isPeakSolarTracking) {
            const pkKey = `${r.string_id}:${istDate}`;
            const pkList = peakSolarRatiosByStrDay.get(pkKey) || [];
            pkList.push(ratio);
            peakSolarRatiosByStrDay.set(pkKey, pkList);
          }
        }
        if (pmVolt >= 180 && v > 50) {
          const list = voltRatioSamplesByStr.get(r.string_id) || [];
          list.push({ ratio: v / pmVolt, istDate });
          voltRatioSamplesByStr.set(r.string_id, list);
        }
      }
    }

    const chronicAsymmetryMap = new Map<
      string,
      {
        isChronicCurrentAsymmetry: boolean;
        isChronicVoltageAsymmetry: boolean;
        isAsymmetricDesign: boolean;
        medianCurrentRatio: number;
        medianVoltageRatio: number;
      }
    >();

    for (const s of stringsByInverter.get(invId) || []) {
      const histObj = stringHistoricalMap.get(s.id);
      const multInfo = stringMultiplierMap.get(s.id);
      const nf = multInfo?.normFactor ?? 1.0;
      const hasManualOverride = Boolean(s.design_baseline_override);

      const cSamples = currRatioSamplesByStr.get(s.id) || [];
      let isChronicCurrentAsymmetry = hasManualOverride;
      let medianCurrentRatio = Number(s.expected_current_ratio || 1.0);

      if (!isChronicCurrentAsymmetry && cSamples.length >= 6) {
        const medR = calculateMedian(cSamples.map((x) => x.ratio));
        medianCurrentRatio = medR;
        if (medR >= 0.15 && medR <= 0.90) {
          const inBandCount = cSamples.filter(
            (x) => Math.abs(x.ratio - medR) <= asymBandTol * medR
          ).length;
          const stability = inBandCount / cSamples.length;
          const distinctDays = new Set(cSamples.map((x) => x.istDate)).size;
          const histCurrNorm = (histObj?.historicalCurrent || 0) * nf;
          const histRatio =
            peerHistoricalMedianNormCurrent > 0 && histCurrNorm > 0
              ? histCurrNorm / peerHistoricalMedianNormCurrent
              : 0;
          const matches30dBaseline =
            histRatio > 0 &&
            Math.abs(histRatio - medR) <= asymBandTol * Math.max(medR, histRatio);

          if (stability >= CHRONIC_ASYMMETRY_MIN_STABILITY && (distinctDays >= 7 || matches30dBaseline)) {
            isChronicCurrentAsymmetry = true;
          }
        }
      }

      const vSamples = voltRatioSamplesByStr.get(s.id) || [];
      let isChronicVoltageAsymmetry = hasManualOverride;
      let medianVoltageRatio = Number(s.expected_voltage_ratio || 1.0);

      if (!isChronicVoltageAsymmetry && vSamples.length >= 6) {
        const medV = calculateMedian(vSamples.map((x) => x.ratio));
        medianVoltageRatio = medV;
        if (medV >= 0.25 && medV <= 0.92) {
          const inBandCount = vSamples.filter(
            (x) => Math.abs(x.ratio - medV) <= asymBandTol * medV
          ).length;
          const stability = inBandCount / vSamples.length;
          const distinctDays = new Set(vSamples.map((x) => x.istDate)).size;
          const histVolt = histObj?.historicalVoltage || 0;
          const histVRatio =
            peerHistoricalMedianVoltage > 0 && histVolt > 0
              ? histVolt / peerHistoricalMedianVoltage
              : 0;
          const matches30dVBaseline =
            histVRatio > 0 &&
            Math.abs(histVRatio - medV) <= asymBandTol * Math.max(medV, histVRatio);

          if (stability >= CHRONIC_ASYMMETRY_MIN_STABILITY && (distinctDays >= 7 || matches30dVBaseline)) {
            isChronicVoltageAsymmetry = true;
          }
        }
      }

      chronicAsymmetryMap.set(s.id, {
        isChronicCurrentAsymmetry,
        isChronicVoltageAsymmetry,
        isAsymmetricDesign: isChronicCurrentAsymmetry || isChronicVoltageAsymmetry,
        medianCurrentRatio,
        medianVoltageRatio,
      });
    }

    type StreakState = {
      firstTs: string;
      lastTs: string;
      count: number;
      type: AnomalyType;
      sumCurrentRaw: number;
      sumPeerCurrentForString: number;
      sumHistCurrentRaw: number;
      sumExpCurrentRaw: number;
      sumVoltage: number;
      sumPeerMedianVoltage: number;
      sumHistVoltage: number;
      sumExpVoltage: number;
      includedPeers: number[];
      excludedPeers: number[];
      exclusionReason?: string;
    };

    const stringStreakMap = new Map<string, StreakState>();
    const recoveredTransientMap = new Map<string, { streak: StreakState; recoveredAt: string }>();
    // Also record in-window recovered dips per string/date to augment 7-day shadow history
    const localRecoveredDips = new Map<string, ShadowDipHistoryEntry[]>();

    function recordRecoveredTransient(strId: string, streak: StreakState, recoveredAt: string) {
      recoveredTransientMap.set(strId, { streak: { ...streak }, recoveredAt });
      const firstIst = getIstParts(streak.firstTs);
      const lastIst = getIstParts(streak.lastTs);
      if (firstIst && lastIst) {
        const midMin = Math.round((firstIst.istMinuteOfDay + lastIst.istMinuteOfDay) / 2);
        const durMins = Math.max(15, Math.round((new Date(streak.lastTs).getTime() - new Date(streak.firstTs).getTime()) / 60000));
        const list = localRecoveredDips.get(strId) || [];
        if (!list.some((d) => d.ist_date === firstIst.istDate && Math.abs(d.mid_ist_minute - midMin) <= 30)) {
          list.push({ string_id: strId, ist_date: firstIst.istDate, mid_ist_minute: midMin, duration_mins: durMins });
          localRecoveredDips.set(strId, list);
        }
      }
    }

    for (const ts of timestamps) {
      const readings = timeMap.get(ts)!;
      if (readings.length === 0) continue;

      const istInfo = getIstParts(ts);
      const istHour = istInfo ? istInfo.istHour : -1;

      // Filter active non-zero voltage readings to compute normalized peer median benchmark
      const activeReadings = readings.filter((r) => (r.point.voltage_v || 0) > 50);

      const validNormalizedCurrents = activeReadings
        .map((r) => {
          const rawC = Number(r.point.current_a || 0);
          const normFactor = stringMultiplierMap.get(r.string_id)?.normFactor ?? 1.0;
          return rawC > 0.2 ? rawC * normFactor : 0;
        })
        .filter((c) => c > 0.2);

      const validVoltages = activeReadings
        .map((r) => Number(r.point.voltage_v || 0))
        .filter((v) => v > 50);

      // ── ALL-STRINGS DC ISOLATION CHECK (Main DC Switch OFF during peak daylight 09:30–15:30 IST) ──
      if (validNormalizedCurrents.length === 0) {
        const isPeakDaylightIST = istHour >= 9.5 && istHour <= 15.5;
        if (isPeakDaylightIST) {
          const histActiveReadings = readings.filter((r) => stringHistoricalMap.get(r.string_id)?.hasActiveHistory);
          const allDcIsolated =
            histActiveReadings.length > 0 &&
            histActiveReadings.every(
              (r) => Number(r.point.voltage_v || 0) <= 50 && Number(r.point.current_a || 0) <= 0.2
            );

          if (allDcIsolated) {
            for (const r of histActiveReadings) {
              const strObj = stringMap.get(r.string_id);
              const histObj = stringHistoricalMap.get(r.string_id);
              if (!strObj || !histObj) continue;

              const histCurr = histObj.historicalCurrent;
              const histVolt = histObj.historicalVoltage || 500;
              const existingStreak = stringStreakMap.get(r.string_id);

              if (existingStreak && existingStreak.type === "string_disconnected") {
                const gapMins = (new Date(ts).getTime() - new Date(existingStreak.lastTs).getTime()) / 60000;
                if (gapMins <= 45) {
                  existingStreak.lastTs = ts;
                  existingStreak.count += 1;
                  existingStreak.sumPeerCurrentForString += histCurr;
                  existingStreak.sumHistCurrentRaw += histCurr;
                  existingStreak.sumExpCurrentRaw += histCurr;
                  existingStreak.sumPeerMedianVoltage += histVolt;
                  existingStreak.sumHistVoltage += histVolt;
                  existingStreak.sumExpVoltage += histVolt;
                  continue;
                }
              }

              stringStreakMap.set(r.string_id, {
                firstTs: ts,
                lastTs: ts,
                count: 1,
                type: "string_disconnected",
                sumCurrentRaw: 0,
                sumPeerCurrentForString: histCurr,
                sumHistCurrentRaw: histCurr,
                sumExpCurrentRaw: histCurr,
                sumVoltage: Number(r.point.voltage_v || 0),
                sumPeerMedianVoltage: histVolt,
                sumHistVoltage: histVolt,
                sumExpVoltage: histVolt,
                includedPeers: [],
                excludedPeers: histActiveReadings
                  .map((hr) => stringMap.get(hr.string_id)?.string_index)
                  .filter((idx): idx is number => idx !== undefined && idx !== strObj.string_index),
                exclusionReason: "All DC strings at 0V / 0A during peak daylight (Main DC isolator switch likely OFF).",
              });
            }
          }
        }
        continue;
      }

      if (readings.length < 2) continue;

      const hasFullPeerGroup = validNormalizedCurrents.length >= 2;
      const peerMedianNormCurrent = calculateMedian(validNormalizedCurrents);
      const peerMedianVoltage = validVoltages.length > 0 ? calculateMedian(validVoltages) : 0;

      if (peerMedianNormCurrent < 2.0) continue;

      // Global Low Production check (normalized currents all within +/-12%; voltage checked against self-baseline, not peer asymmetry)
      const hasIndividualAnomaly = readings.some((r) => {
        const rawC = Number(r.point.current_a || 0);
        const normC = rawC * (stringMultiplierMap.get(r.string_id)?.normFactor ?? 1.0);
        const v = Number(r.point.voltage_v || 0);
        const histV = stringHistoricalMap.get(r.string_id)?.historicalVoltage || 0;
        const asym = chronicAsymmetryMap.get(r.string_id);
        return (
          (rawC <= 0.2 && peerMedianNormCurrent >= 1.0) ||
          (v < 50 && peerMedianNormCurrent >= 1.0) ||
          (!asym?.isChronicCurrentAsymmetry && normC < 0.8 * peerMedianNormCurrent) ||
          (histV >= VOLTAGE_DROOP_MIN_HIST_V && v > 0 && v < VOLTAGE_DROOP_SELF_RATIO * histV)
        );
      });

      const currentDeviations = validNormalizedCurrents.map(
        (c) => Math.abs(c - peerMedianNormCurrent) / peerMedianNormCurrent
      );
      const maxDeviation = Math.max(...currentDeviations);
      const isGlobalLowProduction = !hasIndividualAnomaly && maxDeviation <= 0.12;

      if (isGlobalLowProduction) {
        stringStreakMap.forEach((streak, strId) => {
          const firstMs = new Date(streak.firstTs).getTime();
          const lastMs = new Date(streak.lastTs).getTime();
          const diffMins = Math.max(15, Math.round((lastMs - firstMs) / 60000));
          if (streak.type === "sustained_underperformance" && streak.count >= 2 && diffMins < 45) {
            recordRecoveredTransient(strId, streak, ts);
          }
          stringStreakMap.delete(strId);
        });
        continue;
      }

      // Identify included vs excluded peers (using normalized current)
      const includedPeers: number[] = [];
      const excludedPeers: number[] = [];
      let exclusionReason = "";

      readings.forEach((r) => {
        const strMeta = stringMap.get(r.string_id);
        if (!strMeta) return;
        const rawC = Number(r.point.current_a || 0);
        const normC = rawC * (stringMultiplierMap.get(r.string_id)?.normFactor ?? 1.0);
        if (rawC > 0.2 && normC >= 0.75 * peerMedianNormCurrent) {
          includedPeers.push(strMeta.string_index);
        } else {
          excludedPeers.push(strMeta.string_index);
          if (rawC <= 0.2) {
            exclusionReason = `String #${strMeta.string_index} excluded from benchmark median (0A / unloaded).`;
          }
        }
      });

      // Evaluate each string at timestamp ts
      for (const r of readings) {
        const strObj = stringMap.get(r.string_id);
        if (!strObj) continue;

        const currRaw = Number(r.point.current_a) || 0;
        const volt = Number(r.point.voltage_v) || 0;

        const histObj = stringHistoricalMap.get(r.string_id);
        const histCurrentRaw = histObj ? histObj.historicalCurrent : 0;
        const histMaxCurrentRaw = histObj ? histObj.historicalMaxCurrent : 0;
        const histVoltage = histObj ? histObj.historicalVoltage : 0;
        const hasActiveHistory = histObj ? histObj.hasActiveHistory : false;
        const isSawtoothHunting = histObj ? histObj.isSawtoothHunting : false;

        if (!hasActiveHistory || (histCurrentRaw < 1.5 && histMaxCurrentRaw < 2.5)) {
          continue;
        }

        const multInfo = stringMultiplierMap.get(r.string_id) || {
          multiplier: 1.0,
          normFactor: 1.0,
          isParallel2P: false,
          isSingle1PAmong2P: false,
          topologyLabel: null,
          p90: 0,
          siblingMedianP90: 0,
        };
        const asymInfo = chronicAsymmetryMap.get(r.string_id) || {
          isChronicCurrentAsymmetry: Boolean(strObj.design_baseline_override),
          isChronicVoltageAsymmetry: Boolean(strObj.design_baseline_override),
          isAsymmetricDesign: Boolean(strObj.design_baseline_override),
          medianCurrentRatio: Number(strObj.expected_current_ratio || 1.0),
          medianVoltageRatio: Number(strObj.expected_voltage_ratio || 1.0),
        };
        const hasDesignOverride = Boolean(strObj.design_baseline_override);
        const overrideCurrRatio =
          hasDesignOverride && Number(strObj.expected_current_ratio || 0) > 0
            ? Number(strObj.expected_current_ratio)
            : null;
        const overrideVoltRatio =
          hasDesignOverride && Number(strObj.expected_voltage_ratio || 0) > 0
            ? Number(strObj.expected_voltage_ratio)
            : null;

        const currNorm = currRaw * multInfo.normFactor;
        const histCurrNorm = histCurrentRaw * multInfo.normFactor;
        // Raw-scale peer expectation for this string's topology (accounting for 2P/1P or calibrated design ratio)
        const basePeerCurrentRaw = peerMedianNormCurrent / multInfo.normFactor;
        const peerCurrentForStringRaw =
          overrideCurrRatio !== null
            ? peerMedianNormCurrent * overrideCurrRatio
            : basePeerCurrentRaw;

        const siblingStrings = stringsByInverter.get(strObj.inverter_id) || [];
        const siblingCapacities = siblingStrings.map((s) => Number(s.capacity_kw || 0)).filter((c) => c > 0);
        const avgSiblingCap = siblingCapacities.length > 0 ? calculateMedian(siblingCapacities) : 0;
        const capRatio =
          avgSiblingCap > 0 && Number(strObj.capacity_kw || 0) > 0
            ? Number(strObj.capacity_kw) / avgSiblingCap
            : 1.0;
        // Combine explicit calibrated ratio or capacity ratio with empirical parallel multiplier
        const effectiveExpectedNorm =
          overrideCurrRatio !== null
            ? peerMedianNormCurrent * overrideCurrRatio * multInfo.normFactor
            : capRatio !== 1.0
            ? capRatio * peerMedianNormCurrent
            : peerMedianNormCurrent;
        const expectedCurrentRaw = Math.round((effectiveExpectedNorm / multInfo.normFactor) * 100) / 100;
        const expectedVoltage =
          overrideVoltRatio !== null && peerMedianVoltage > 0
            ? Math.round(peerMedianVoltage * overrideVoltRatio * 10) / 10
            : histVoltage >= 100
            ? histVoltage
            : peerMedianVoltage;

        const peerDropAbsNorm = peerMedianNormCurrent - currNorm;
        const histDropAbsNorm = histCurrNorm - currNorm;
        const expDropAbsNorm = effectiveExpectedNorm - currNorm;

        // Metric 1: Peer Current Variance (on normalized scale)
        const isPeerCurrDev =
          peerMedianNormCurrent >= 2.0 &&
          peerDropAbsNorm >= 1.0 &&
          currNorm < 0.75 * peerMedianNormCurrent;

        // Severe Peer Current Deficit Override (suppressed for chronic asymmetric designs, calibrated strings,
        // and 2-string inverters unless they drop >= 20% [or >= 25% on 2-string inverters] below their own 30d self-baseline!)
        const isSelfCurrDropThreshold =
          histCurrentRaw >= 1.5 && currRaw < selfDropRatioThreshold * histCurrentRaw;
        const isSeverePeerCurrDeficit =
          !isTwoStringInverter &&
          !asymInfo.isChronicCurrentAsymmetry &&
          !hasDesignOverride &&
          peerMedianNormCurrent >= 2.0 &&
          peerDropAbsNorm >= 1.0 &&
          currNorm < 0.55 * peerMedianNormCurrent;

        // Metric 2: Historical Self Variance (normalized)
        const isHistCurrDev =
          histCurrNorm >= 1.5 &&
          histDropAbsNorm >= 1.0 &&
          currNorm < 0.8 * histCurrNorm;

        // Upgrade 1: Decoupled Voltage Droop — Primary trigger MUST be self-deviation below 30d historicalVoltage.
        // Never trigger if within +/-8% of historicalVoltage; use peer voltage ONLY as a temperature/weather sanity check!
        const isWithinHistVoltSafeBand =
          histVoltage >= VOLTAGE_DROOP_MIN_HIST_V &&
          Math.abs(volt - histVoltage) / histVoltage <= VOLTAGE_DROOP_SAFE_BAND_PCT;
        const isHistVoltDev =
          !isWithinHistVoltSafeBand &&
          histVoltage >= VOLTAGE_DROOP_MIN_HIST_V &&
          histVoltage - volt >= VOLTAGE_DROOP_MIN_DROP_V &&
          volt < VOLTAGE_DROOP_SELF_RATIO * histVoltage;
        const hasPeerTempReference =
          peerMedianVoltage >= 100 && peerHistoricalMedianVoltage >= 100 && histVoltage >= 100;
        const passesPeerTempSanityCheck = hasPeerTempReference
          ? volt / histVoltage < peerMedianVoltage / peerHistoricalMedianVoltage - VOLTAGE_DROOP_PEER_TEMP_MARGIN
          : true;
        const isSelfVoltDropThreshold =
          histVoltage >= VOLTAGE_DROOP_MIN_HIST_V &&
          volt < selfDropRatioThreshold * histVoltage;

        // Metric 3: Expected Target Variance (normalized)
        const isExpCurrDev =
          effectiveExpectedNorm >= 1.8 &&
          expDropAbsNorm >= 1.5 &&
          currNorm < 0.75 * effectiveExpectedNorm;

        let detectedType: AnomalyType | null = null;

        // Severe Voltage Collapse / Shorted MPPT (checked first — preserved immediately even for asymmetric strings!)
        const isSevereVoltageCollapse =
          currRaw >= 0.5 &&
          volt > 0 &&
          volt < 150 &&
          histVoltage >= VOLTAGE_DROOP_MIN_HIST_V &&
          volt < 0.4 * histVoltage &&
          peerMedianNormCurrent >= 2.0;

        // Upgrade 1A + 1B + Bleed Current Floor (0.8A) + Inverter-Wide Zero-Export Load-Following (1.0A):
        // 1) Open-circuit / parasitic sensor bleed (I <= 0.8A while V_dc >= 0.85 * V_mpp) -> mppt_curtailed
        // 2) Inverter-wide Zero-Export Load-Following (any sibling sawtoothed <=0.5A -> >=4.0A >=2x in 24h)
        //    and this channel sits at I <= 1.0A with healthy V_dc >= 0.85 * V_mpp -> mppt_curtailed
        // 3) Per-string 24-hour sawtooth hunting (I <= 0.2A with >= 2 drop/recovery cycles in last 24h) -> mppt_curtailed
        const hasHealthyCurtailmentVoltage =
          histVoltage >= 100 && volt >= CURTAILMENT_VOC_RATIO * histVoltage;
        const isNearZeroCurrent = currRaw <= 0.2 && peerMedianNormCurrent >= 2.0 && histCurrentRaw >= 1.5;
        const isOpenCircuitEnergized =
          currRaw <= CURTAILMENT_BLEED_CURRENT_MAX_A &&
          peerMedianNormCurrent >= 2.0 &&
          histCurrentRaw >= 1.5 &&
          hasHealthyCurtailmentVoltage;
        const isExportLoadFollowingCurtailed =
          inverterIsExportCurtailed &&
          currRaw <= EXPORT_CURTAILED_IDLE_CURRENT_MAX_A &&
          peerMedianNormCurrent >= 2.0 &&
          histCurrentRaw >= 1.5 &&
          hasHealthyCurtailmentVoltage;
        const isSawtoothCurtailed = isNearZeroCurrent && isSawtoothHunting;
        const isMpptCurtailed =
          !isSevereVoltageCollapse &&
          (isOpenCircuitEnergized || isExportLoadFollowingCurtailed || isSawtoothCurtailed);

        // True hardware disconnect candidate (V collapsed <= 50V, OR I <= 0.2A without V_oc energization or sawtooth hunting)
        const isDisconnected =
          !isSevereVoltageCollapse &&
          !isMpptCurtailed &&
          (currRaw <= 0.2 || volt <= 50) &&
          peerMedianNormCurrent >= 2.0 &&
          histCurrentRaw >= 1.5;

        // Upgrade 3 & 4 + Refinement 2 Guardrail:
        // - Asymmetric / calibrated strings require >= 20% drop below own 30d self-baseline.
        // - 2-string inverters (no 3-string majority consensus) ALWAYS require >= 25% drop below own 30d self-baseline.
        const allowUnderperfForDesign =
          !(isTwoStringInverter || asymInfo.isChronicCurrentAsymmetry || hasDesignOverride) ||
          isSelfCurrDropThreshold;
        const allowVoltDroopForDesign =
          !(isTwoStringInverter || asymInfo.isChronicVoltageAsymmetry || hasDesignOverride) ||
          isSelfVoltDropThreshold;

        if (isSevereVoltageCollapse) {
          detectedType = "voltage_droop";
        } else if (isMpptCurtailed) {
          detectedType = "mppt_curtailed";
        } else if (isDisconnected) {
          detectedType = "string_disconnected";
        } else if (
          hasFullPeerGroup &&
          allowUnderperfForDesign &&
          ((isPeerCurrDev && isHistCurrDev && isExpCurrDev) ||
            isSeverePeerCurrDeficit ||
            ((isTwoStringInverter || asymInfo.isChronicCurrentAsymmetry || hasDesignOverride) &&
              isSelfCurrDropThreshold &&
              histDropAbsNorm >= 1.0))
        ) {
          detectedType = "sustained_underperformance";
        } else if (
          currRaw >= 1.5 &&
          volt >= 150 &&
          isHistVoltDev &&
          passesPeerTempSanityCheck &&
          allowVoltDroopForDesign
        ) {
          detectedType = "voltage_droop";
        }

        const existingStreak = stringStreakMap.get(r.string_id);

        if (detectedType) {
          if (existingStreak && existingStreak.type === detectedType) {
            const gapMins = (new Date(ts).getTime() - new Date(existingStreak.lastTs).getTime()) / 60000;
            if (gapMins <= 45) {
              existingStreak.lastTs = ts;
              existingStreak.count += 1;
              existingStreak.sumCurrentRaw += currRaw;
              existingStreak.sumPeerCurrentForString += peerCurrentForStringRaw;
              existingStreak.sumHistCurrentRaw += histCurrentRaw;
              existingStreak.sumExpCurrentRaw += expectedCurrentRaw;
              existingStreak.sumVoltage += volt;
              existingStreak.sumPeerMedianVoltage += peerMedianVoltage;
              existingStreak.sumHistVoltage += histVoltage;
              existingStreak.sumExpVoltage += expectedVoltage;
            } else {
              stringStreakMap.set(r.string_id, {
                firstTs: ts,
                lastTs: ts,
                count: 1,
                type: detectedType,
                sumCurrentRaw: currRaw,
                sumPeerCurrentForString: peerCurrentForStringRaw,
                sumHistCurrentRaw: histCurrentRaw,
                sumExpCurrentRaw: expectedCurrentRaw,
                sumVoltage: volt,
                sumPeerMedianVoltage: peerMedianVoltage,
                sumHistVoltage: histVoltage,
                sumExpVoltage: expectedVoltage,
                includedPeers: includedPeers.filter((idx) => idx !== strObj.string_index),
                excludedPeers: excludedPeers.filter((idx) => idx !== strObj.string_index),
                exclusionReason,
              });
            }
          } else {
            stringStreakMap.set(r.string_id, {
              firstTs: ts,
              lastTs: ts,
              count: 1,
              type: detectedType,
              sumCurrentRaw: currRaw,
              sumPeerCurrentForString: peerCurrentForStringRaw,
              sumHistCurrentRaw: histCurrentRaw,
              sumExpCurrentRaw: expectedCurrentRaw,
              sumVoltage: volt,
              sumPeerMedianVoltage: peerMedianVoltage,
              sumHistVoltage: histVoltage,
              sumExpVoltage: expectedVoltage,
              includedPeers: includedPeers.filter((idx) => idx !== strObj.string_index),
              excludedPeers: excludedPeers.filter((idx) => idx !== strObj.string_index),
              exclusionReason,
            });
          }
        } else {
          if (existingStreak) {
            const firstMs = new Date(existingStreak.firstTs).getTime();
            const lastMs = new Date(existingStreak.lastTs).getTime();
            const diffMins = Math.max(15, Math.round((lastMs - firstMs) / 60000));
            if (
              existingStreak.type === "sustained_underperformance" &&
              existingStreak.count >= 2 &&
              diffMins < 45
            ) {
              recordRecoveredTransient(r.string_id, existingStreak, ts);
            }
            stringStreakMap.delete(r.string_id);
          }
        }
      }
    }

    // Helper: check if a transient dip at [firstTs, lastTs] matches >= 3 distinct days in the last 7 days within +/-30m IST
    function getRecurringShadowDays(strId: string, firstTs: string, lastTs: string): {
      isRecurring: boolean;
      matchedDays: number;
      midIstMin: number;
    } {
      const fIst = getIstParts(firstTs);
      const lIst = getIstParts(lastTs);
      if (!fIst || !lIst) return { isRecurring: false, matchedDays: 0, midIstMin: 0 };
      const midMin = Math.round((fIst.istMinuteOfDay + lIst.istMinuteOfDay) / 2);

      const combined = [
        ...(shadowHistoryByString.get(strId) || []),
        ...(localRecoveredDips.get(strId) || []),
      ];
      const matchedDates = new Set<string>([fIst.istDate]);
      for (const entry of combined) {
        if (Math.abs(entry.mid_ist_minute - midMin) <= RECURRING_SHADOW_WINDOW_MINS) {
          matchedDates.add(entry.ist_date);
        }
      }
      return {
        isRecurring: matchedDates.size >= RECURRING_SHADOW_MIN_DAYS_7D,
        matchedDays: matchedDates.size,
        midIstMin: midMin,
      };
    }

    // 7. Process active streaks into explainable StringAnomaly objects
    const latestTs = timestamps[timestamps.length - 1];
    const latestTsMs = new Date(latestTs).getTime();

    stringStreakMap.forEach((streak, strId) => {
      const gapToLatestMins = (latestTsMs - new Date(streak.lastTs).getTime()) / 60000;
      if (gapToLatestMins > 60) {
        return;
      }

      const firstMs = new Date(streak.firstTs).getTime();
      const lastMs = new Date(streak.lastTs).getTime();
      const spanMins = Math.round((lastMs - firstMs) / 60000);
      // 4 consecutive 15-min samples span 45 min between first and last timestamps = 60 min of flatline coverage
      const effectiveDurationMins = Math.max(streak.count * 15, spanMins);
      const diffMins = Math.max(15, spanMins);

      const strObj = stringMap.get(strId)!;
      const histObj = stringHistoricalMap.get(strId);
      const multInfo = stringMultiplierMap.get(strId) || {
        multiplier: 1.0,
        normFactor: 1.0,
        isParallel2P: false,
        isSingle1PAmong2P: false,
        topologyLabel: null,
        p90: 0,
        siblingMedianP90: 0,
      };
      const asymInfo = chronicAsymmetryMap.get(strId);

      // Upgrade 1C: True Hardware Disconnect Persistence & Peak-Sun Window Gates
      if (streak.type === "string_disconnected") {
        // Require >= 4 consecutive polling intervals (>= 60 min continuous flatline)
        if (streak.count < DISCONNECT_MIN_CONSECUTIVE_INTERVALS && effectiveDurationMins < DISCONNECT_MIN_DURATION_MINS) {
          return;
        }
        // Only trigger new string_disconnected dispatches within Peak-Sun Window (09:00–16:00 IST)
        const lastIst = getIstParts(streak.lastTs);
        const firstIst = getIstParts(streak.firstTs);
        const inPeakSun =
          (lastIst && lastIst.istHour >= PEAK_SUN_START_IST && lastIst.istHour <= PEAK_SUN_END_IST) ||
          (firstIst && firstIst.istHour >= PEAK_SUN_START_IST && firstIst.istHour <= PEAK_SUN_END_IST);
        if (!inPeakSun) {
          return;
        }
      } else if (streak.type !== "mppt_curtailed") {
        // Underperformance / voltage droop require >= 2 consecutive cycles
        if (streak.count < 2 && diffMins < 20) {
          return;
        }
      }

      let finalType: AnomalyType = streak.type;
      let severity: AnomalySeverity = "medium";
      let action: DiagnosticAction = "NOTIFY";
      let requiresTechnician = true;

      const meanCurr = streak.sumCurrentRaw / streak.count;
      const meanPeerCurr = streak.sumPeerCurrentForString / streak.count;
      const meanHistCurr = streak.sumHistCurrentRaw / streak.count;
      const meanExpCurr = streak.sumExpCurrentRaw / streak.count;

      const meanVolt = streak.sumVoltage / streak.count;
      const meanPeerVolt = streak.sumPeerMedianVoltage / streak.count;
      const meanHistVolt = streak.sumHistVoltage / streak.count;
      const meanExpVolt = streak.sumExpVoltage / streak.count;

      // Upgrade 5: Check AC Grid Overvoltage (> 253V) during this incident window
      const peakAcV = getPeakAcVoltageForInverterWindow(invId, firstMs, lastMs);
      const isGridOvervoltage = peakAcV > AC_OVERVOLTAGE_THRESHOLD_V;

      // Distinguish Transient vs Recurring Structural Shadow vs Sustained
      let recurringInfo = { isRecurring: false, matchedDays: 0, midIstMin: 0 };
      if (finalType === "sustained_underperformance" && diffMins < 45) {
        recurringInfo = getRecurringShadowDays(strId, streak.firstTs, streak.lastTs);
        if (recurringInfo.isRecurring) {
          finalType = "recurring_structural_shadow";
          severity = "info";
          action = "MONITOR";
          requiresTechnician = false;
        } else {
          finalType = "transient_shadow";
          severity = "low";
          action = "MONITOR";
          requiresTechnician = false;
        }
      } else if (finalType === "sustained_underperformance") {
        severity = diffMins >= 180 ? "critical" : "high";
        action = "CREATE_SERVICE_REQUEST";
        requiresTechnician = true;
      } else if (finalType === "mppt_curtailed") {
        severity = "low";
        action = "MONITOR";
        requiresTechnician = false;
      } else if (finalType === "string_disconnected") {
        severity = "critical";
        action = "CREATE_SERVICE_REQUEST";
        requiresTechnician = true;
      }

      // Check post-hoc voltage clamping (shorted MPPT reading <50V zeroed by OEM)
      const strPts = stringTelemetryPointsMap.get(strId) || [];
      const clampCutoffMs = latestTsMs - 8 * 3600_000;
      const recentVoltageClampPt = strPts.find((p) => {
        const pMs = new Date(p.timestamp).getTime();
        const pv = Number(p.voltage_v || 0);
        const pi = Number(p.current_a || 0);
        return pMs >= clampCutoffMs && pv > 0 && pv < 150 && pi >= 1.5 && meanHistVolt >= 180;
      });
      const isVoltageCollapseFault =
        (finalType === "voltage_droop" && meanVolt < 150 && meanHistVolt >= 180) ||
        (finalType === "string_disconnected" && meanVolt <= 50 && Boolean(recentVoltageClampPt));

      if (isVoltageCollapseFault) {
        finalType = "voltage_droop";
        severity = "critical";
        action = "CREATE_SERVICE_REQUEST";
        requiresTechnician = true;
      } else if (finalType === "voltage_droop") {
        severity = "high";
        action = "CREATE_SERVICE_REQUEST";
        requiresTechnician = true;
      }

      // Refinement 1: Late-Afternoon Structural Shadow Window (>= 14:30 IST)
      // If string tracked within +/-15% of peer median during peak solar hours (10:00-14:30 IST)
      // and only dropped after 14:30 IST without severe voltage collapse or dead open-circuit, classify as late_afternoon_shadow.
      const streakFirstIst = getIstParts(streak.firstTs);
      const isCollapsedOrDead =
        isVoltageCollapseFault ||
        meanVolt <= 50 ||
        (meanCurr <= 0.2 && meanHistVolt >= 100 && meanVolt < CURTAILMENT_VOC_RATIO * meanHistVolt);
      if (
        !isCollapsedOrDead &&
        streakFirstIst &&
        streakFirstIst.istHour >= LATE_AFTERNOON_SHADOW_START_IST &&
        (finalType === "sustained_underperformance" || finalType === "voltage_droop")
      ) {
        const peakRatios = peakSolarRatiosByStrDay.get(`${strId}:${streakFirstIst.istDate}`) || [];
        if (peakRatios.length >= 1) {
          const medPeakRatio = calculateMedian(peakRatios);
          if (Math.abs(medPeakRatio - 1.0) <= PEAK_SOLAR_PEER_TRACK_TOL) {
            finalType = "late_afternoon_shadow";
            severity = "info";
            action = "MONITOR";
            requiresTechnician = false;
          }
        }
      }

      // Upgrade 5: Reclassify dip / curtailment / energized disconnect as Grid Overvoltage Derating if AC > 253V
      if (
        isGridOvervoltage &&
        !isVoltageCollapseFault &&
        (finalType === "mppt_curtailed" ||
          finalType === "sustained_underperformance" ||
          finalType === "transient_shadow" ||
          (finalType === "string_disconnected" && meanVolt > 50))
      ) {
        finalType = "grid_overvoltage_derating";
        severity = "low";
        action = "NOTIFY";
        requiresTechnician = false;
      }

      const devAbsA = Math.round((meanCurr - meanPeerCurr) * 100) / 100;
      const devPct =
        meanPeerCurr > 0 ? Math.round(((meanCurr - meanPeerCurr) / meanPeerCurr) * 1000) / 10 : -100;
      const histDevPct =
        meanHistCurr > 0 ? Math.round(((meanCurr - meanHistCurr) / meanHistCurr) * 1000) / 10 : 0;
      const voltDevPct =
        finalType === "voltage_droop" && meanHistVolt > 0
          ? Math.round(((meanVolt - meanHistVolt) / meanHistVolt) * 1000) / 10
          : meanPeerVolt > 0
          ? Math.round(((meanVolt - meanPeerVolt) / meanPeerVolt) * 1000) / 10
          : 0;

      const reportedDurationMins =
        finalType === "string_disconnected" ? effectiveDurationMins : diffMins;
      const durationHours = reportedDurationMins / 60.0;
      const baselineCurrent = Math.min(meanPeerCurr, meanHistCurr > 0 ? meanHistCurr : meanPeerCurr);
      const baselineVolt = meanHistVolt > 0 ? meanHistVolt : meanPeerVolt;
      const expectedPowerKw = (baselineCurrent * baselineVolt) / 1000.0;
      const actualPowerKw = (meanCurr * meanVolt) / 1000.0;
      const deltaPowerKw = Math.max(0, expectedPowerKw - actualPowerKw);
      const estLossKwh =
        finalType === "mppt_curtailed" ||
        finalType === "recurring_structural_shadow" ||
        finalType === "late_afternoon_shadow"
          ? 0
          : Math.round(deltaPowerKw * durationHours * 100) / 100;
      const estLossInr = Math.round(estLossKwh * 7.5);

      const parallelNote = multInfo.isParallel2P
        ? ` [2P Parallel Input normalized ÷2.0 from P90 ${multInfo.p90.toFixed(1)}A]`
        : multInfo.isSingle1PAmong2P
        ? ` [1P Single String (vs 2P Peers) normalized ×2.0 from P90 ${multInfo.p90.toFixed(1)}A]`
        : "";
      const benchmarkMethodology = `3-Way Cross-Validated${parallelNote}: Peer Median (${meanPeerCurr.toFixed(1)}A / ${meanPeerVolt.toFixed(0)}V), 30d Historical Self Baseline (${meanHistCurr.toFixed(1)}A / ${meanHistVolt.toFixed(0)}V), and Design Target (${meanExpCurr.toFixed(1)}A)`;

      let explanationNotes = "";
      let recommendedAction = "";

      if (finalType === "grid_overvoltage_derating") {
        explanationNotes = `Grid Overvoltage Derating — AC grid phase voltage reached ${peakAcV.toFixed(1)}V (> ${AC_OVERVOLTAGE_THRESHOLD_V}V statutory threshold) while String #${strObj.string_index} throttled to ${meanCurr.toFixed(1)}A (V_dc ${meanVolt.toFixed(0)}V). Inverter is protecting against high utility voltage, not a roof DC fault.`;
        recommendedAction = `No roof hardware dispatch required. Monitor utility AC voltage stability; if persistent, coordinate grid transformer tap / overvoltage limit review with client.`;
      } else if (finalType === "mppt_curtailed") {
        const loadFollowDetail =
          inverterIsExportCurtailed && !histObj?.isSawtoothHunting
            ? " Zero-Export Load-Following active on sibling MPPT channels."
            : "";
        const sawtoothDetail = histObj?.isSawtoothHunting
          ? ` Sawtooth hunting detected (${histObj.sawtoothCycles24h} drop/recovery cycles in last 24h).`
          : "";
        explanationNotes = `MPPT Curtailed / Zero-Export Shedding — Inverter intentionally unloaded String #${strObj.string_index} (I = ${meanCurr.toFixed(1)}A bleed/idle current while V_dc remained energized at ${meanVolt.toFixed(0)}V vs ${meanHistVolt.toFixed(0)}V V_mpp).${sawtoothDetail}${loadFollowDetail} No field dispatch required.`;
        recommendedAction = `No field dispatch required. Verify zero-export / EPM curtailment setpoint only if curtailment is unexpected.`;
      } else if (finalType === "late_afternoon_shadow") {
        explanationNotes = `Late-Afternoon Structural Shadow — String #${strObj.string_index} tracked within ±15% of sibling peers during peak solar hours (10:00–14:30 IST) and only dropped after 14:30 IST (avg ${meanCurr.toFixed(1)}A / ${meanVolt.toFixed(0)}V). Typical late-afternoon parapet, wall, or neighboring building shadow — not a hardware fault.`;
        recommendedAction = `Auto-suppressed late-afternoon structural shadow — no technician dispatch required.`;
      } else if (finalType === "recurring_structural_shadow") {
        const windowLabel = formatIstMinutes(recurringInfo.midIstMin);
        explanationNotes = `Recurring Structural Shadow — String #${strObj.string_index} dipped ${Math.abs(devPct)}% (${reportedDurationMins} mins) around ${windowLabel}, matching a recurring shadow pattern on ${recurringInfo.matchedDays} of the last 7 days (parapet/tank/building shadow).`;
        recommendedAction = `Auto-suppressed structural shadow — no technician dispatch required.`;
      } else if (isVoltageCollapseFault) {
        const clampV = recentVoltageClampPt ? Number(recentVoltageClampPt.voltage_v || 0) : meanVolt;
        const clampI = recentVoltageClampPt ? Number(recentVoltageClampPt.current_a || 0) : meanCurr;
        explanationNotes = `Critical MPPT / String Voltage Collapse: String #${strObj.string_index} DC voltage crashed from ${meanHistVolt.toFixed(0)}V baseline (peer ${meanPeerVolt.toFixed(0)}V) down to ${clampV.toFixed(1)}V while drawing ${clampI.toFixed(1)}A near short-circuit current (power dropped >90%). Note: Current (A) alone may still appear normal in OEM apps on a clamped/shorted MPPT — verify Voltage (V) and Power (kW).`;
        recommendedAction = `Urgent hardware inspection: check MPPT channel, DC boost stage, string insulation/ground fault, and DCDB surge/fuse path for String #${strObj.string_index} at ${invObj?.serial_number ? `SN: ${invObj.serial_number}` : invObj?.oem_device_id || "Inverter"}.`;
      } else if (finalType === "string_disconnected") {
        const isZeroVoltage = meanVolt <= 50;
        const isAllIsolated = streak.includedPeers.length === 0 && isZeroVoltage;
        explanationNotes = isAllIsolated
          ? `Confirmed Hardware Disconnect (${streak.count} consecutive intervals / ${reportedDurationMins}m during peak sun): All DC strings isolated (0V / 0A) on String #${strObj.string_index} vs 30d baseline ${meanHistCurr.toFixed(1)}A / ${meanHistVolt.toFixed(0)}V. Main DC isolator switch is likely OFF or tripped.`
          : isZeroVoltage
          ? `Confirmed Hardware Disconnect (${streak.count} consecutive intervals / ${reportedDurationMins}m): String #${strObj.string_index} flatlined at ${meanVolt.toFixed(0)}V / ${meanCurr.toFixed(1)}A while peers averaged ${meanPeerCurr.toFixed(1)}A (30d baseline ${meanHistCurr.toFixed(1)}A). DC isolator switch OFF or open DC home-run.`
          : `Confirmed Hardware Disconnect (${streak.count} consecutive intervals / ${reportedDurationMins}m): String #${strObj.string_index} dropped to ${meanCurr.toFixed(1)}A (V_dc ${meanVolt.toFixed(0)}V < 85% V_mpp) without curtailment hunting while peers averaged ${meanPeerCurr.toFixed(1)}A. Likely blown DC fuse or open MC4.`;
        recommendedAction = isZeroVoltage
          ? `Immediate site check: verify DC isolator switch position (ON/OFF), DCDB breaker, and DC connectors for String #${strObj.string_index} at ${invObj?.serial_number ? `SN: ${invObj.serial_number}` : invObj?.oem_device_id || "Inverter"}.`
          : `Dispatch technician to inspect DC fuse, isolator switch, and MC4 connectors on String #${strObj.string_index} at ${invObj?.serial_number ? `SN: ${invObj.serial_number}` : invObj?.oem_device_id || "Inverter"}.`;
      } else if (finalType === "sustained_underperformance") {
        explanationNotes = `3-Way Validated: String #${strObj.string_index} current (${meanCurr.toFixed(1)}A) is ${Math.abs(devPct)}% below peer median (${meanPeerCurr.toFixed(1)}A), ${Math.abs(histDevPct)}% below its 30d historical baseline (${meanHistCurr.toFixed(1)}A), and below design target (${meanExpCurr.toFixed(1)}A) for ${reportedDurationMins} mins.`;
        recommendedAction = `Inspect String #${strObj.string_index} modules for localized soiling, module glass crack, or faulty bypass diode.`;
      } else if (finalType === "transient_shadow") {
        explanationNotes = `Transient ${Math.abs(devPct)}% current dip on String #${strObj.string_index} (${reportedDurationMins} mins). Self-correcting passing cloud or temporary shadow.`;
        recommendedAction = `Monitor telemetry for auto-recovery. No immediate field dispatch required.`;
      } else {
        explanationNotes = `Self-Baseline Voltage Droop: String #${strObj.string_index} voltage dropped to ${meanVolt.toFixed(1)}V (${Math.abs(voltDevPct)}% below its own 30d active baseline of ${meanHistVolt.toFixed(1)}V; sibling peer median ${meanPeerVolt.toFixed(1)}V did not drop comparably).`;
        recommendedAction = `Inspect String #${strObj.string_index} wiring for bypassed solar modules, burnt bypass diode, or PID degradation.`;
      }

      const existingTicket = activeTicketMap.get(`${invId}:${strObj.string_index}`);
      const existingSr = activeSrMap.get(`${invId}:${strObj.string_index}`);

      anomalies.push({
        id: `anom-${strId}-${firstMs}`,
        string_id: strId,
        string_index: strObj.string_index,
        inverter_id: invId,
        inverter_name: invObj?.serial_number ? `SN: ${invObj.serial_number}` : invObj?.oem_device_id || "Inverter",
        site_id: invObj?.site_id || "",
        site_name: siteObj?.name || "Site",
        type: finalType,
        severity,
        action_recommendation: action,
        requires_technician: requiresTechnician,
        is_parallel_2p: multInfo.isParallel2P,
        is_single_1p_among_2p: multInfo.isSingle1PAmong2P,
        topology_label: multInfo.topologyLabel,
        asymmetric_string_design: Boolean(asymInfo?.isAsymmetricDesign),
        design_baseline_override: Boolean(strObj.design_baseline_override),
        string_multiplier: multInfo.multiplier,
        ac_overvoltage_v: isGridOvervoltage ? Math.round(peakAcV * 10) / 10 : null,
        actual_current_a: Math.round(meanCurr * 100) / 100,
        benchmark_current_a: Math.round(meanPeerCurr * 100) / 100,
        historical_current_a: Math.round(meanHistCurr * 100) / 100,
        expected_current_a: Math.round(meanExpCurr * 100) / 100,
        actual_voltage_v: Math.round(meanVolt * 10) / 10,
        benchmark_voltage_v: Math.round(meanPeerVolt * 10) / 10,
        historical_voltage_v: Math.round(meanHistVolt * 10) / 10,
        expected_voltage_v: Math.round(meanExpVolt * 10) / 10,
        deviation_abs_a: devAbsA,
        deviation_pct: devPct,
        historical_deviation_pct: histDevPct,
        voltage_deviation_pct: voltDevPct,
        duration_mins: reportedDurationMins,
        first_detected_at: streak.firstTs,
        last_detected_at: streak.lastTs,
        benchmark_methodology: benchmarkMethodology,
        peer_strings_included: streak.includedPeers,
        peer_strings_excluded: streak.excludedPeers,
        exclusion_reason: streak.exclusionReason,
        estimated_loss_kwh: estLossKwh,
        estimated_loss_inr: estLossInr,
        status: existingSr?.status === "completed" && !existingTicket ? "under_verification" : "active",
        linked_ticket_id: existingTicket?.id || null,
        linked_service_request_id: existingSr?.id || null,
        ticket_status: existingTicket?.status || null,
        service_request_status: existingSr?.status || null,
        explanation_notes: explanationNotes,
        recommended_action: recommendedAction,
      });
    });

    // 8. Surface same-day auto-recovered transient shadows (and upgrade to recurring_structural_shadow if >= 3 of last 7 days!)
    recoveredTransientMap.forEach(({ streak, recoveredAt }, strId) => {
      if (stringStreakMap.has(strId)) return;
      const recMs = new Date(recoveredAt).getTime();
      const hoursSinceRec = (latestTsMs - recMs) / 3600000;
      if (hoursSinceRec > 12) return;

      const strObj = stringMap.get(strId);
      if (!strObj) return;
      const multInfo = stringMultiplierMap.get(strId) || {
        multiplier: 1.0,
        normFactor: 1.0,
        isParallel2P: false,
        isSingle1PAmong2P: false,
        topologyLabel: null,
      };

      const firstMs = new Date(streak.firstTs).getTime();
      const lastMs = new Date(streak.lastTs).getTime();
      const diffMins = Math.max(15, Math.round((lastMs - firstMs) / 60000));

      const recurringInfo = getRecurringShadowDays(strId, streak.firstTs, streak.lastTs);
      const isRecurring = recurringInfo.isRecurring;

      const meanCurr = streak.sumCurrentRaw / streak.count;
      const meanPeerCurr = streak.sumPeerCurrentForString / streak.count;
      const meanHistCurr = streak.sumHistCurrentRaw / streak.count;
      const meanExpCurr = streak.sumExpCurrentRaw / streak.count;

      const meanVolt = streak.sumVoltage / streak.count;
      const meanPeerVolt = streak.sumPeerMedianVoltage / streak.count;
      const meanHistVolt = streak.sumHistVoltage / streak.count;
      const meanExpVolt = streak.sumExpVoltage / streak.count;

      const devAbsA = Math.round((meanCurr - meanPeerCurr) * 100) / 100;
      const devPct = meanPeerCurr > 0 ? Math.round(((meanCurr - meanPeerCurr) / meanPeerCurr) * 100) : 0;
      const histDevPct = meanHistCurr > 0 ? Math.round(((meanCurr - meanHistCurr) / meanHistCurr) * 100) : 0;
      const voltDevPct = meanPeerVolt > 0 ? Math.round(((meanVolt - meanPeerVolt) / meanPeerVolt) * 100) : 0;

      const powerDeficitKw = Math.max(0, (meanPeerCurr - meanCurr) * (meanPeerVolt / 1000));
      const estLossKwh = isRecurring ? 0 : Math.round(powerDeficitKw * (diffMins / 60) * 100) / 100;
      const tariff = Number(siteObj?.grid_tariff_inr_per_kwh || 8.5);
      const estLossInr = Math.round(estLossKwh * tariff);

      anomalies.push({
        id: `anom-${isRecurring ? "recshadow" : "transient"}-${strId}-${firstMs}`,
        string_id: strId,
        string_index: strObj.string_index,
        inverter_id: invId,
        inverter_name: invObj?.serial_number ? `SN: ${invObj.serial_number}` : invObj?.oem_device_id || "Inverter",
        site_id: invObj?.site_id || "",
        site_name: siteObj?.name || "Site",
        type: isRecurring ? "recurring_structural_shadow" : "transient_shadow",
        severity: isRecurring ? "info" : "low",
        action_recommendation: "MONITOR",
        requires_technician: false,
        is_parallel_2p: multInfo.isParallel2P,
        is_single_1p_among_2p: multInfo.isSingle1PAmong2P,
        topology_label: multInfo.topologyLabel,
        string_multiplier: multInfo.multiplier,
        actual_current_a: Math.round(meanCurr * 100) / 100,
        benchmark_current_a: Math.round(meanPeerCurr * 100) / 100,
        historical_current_a: Math.round(meanHistCurr * 100) / 100,
        expected_current_a: Math.round(meanExpCurr * 100) / 100,
        actual_voltage_v: Math.round(meanVolt * 10) / 10,
        benchmark_voltage_v: Math.round(meanPeerVolt * 10) / 10,
        historical_voltage_v: Math.round(meanHistVolt * 10) / 10,
        expected_voltage_v: Math.round(meanExpVolt * 10) / 10,
        deviation_abs_a: devAbsA,
        deviation_pct: devPct,
        historical_deviation_pct: histDevPct,
        voltage_deviation_pct: voltDevPct,
        duration_mins: diffMins,
        first_detected_at: streak.firstTs,
        last_detected_at: streak.lastTs,
        recovered_at: recoveredAt,
        benchmark_methodology: `Peer Median of ${streak.includedPeers.length} active sibling string(s)${multInfo.topologyLabel ? ` [${multInfo.topologyLabel}]` : ""}`,
        peer_strings_included: streak.includedPeers,
        peer_strings_excluded: streak.excludedPeers,
        exclusion_reason: streak.exclusionReason,
        estimated_loss_kwh: estLossKwh,
        estimated_loss_inr: estLossInr,
        status: "resolved",
        linked_ticket_id: null,
        linked_service_request_id: null,
        ticket_status: null,
        service_request_status: null,
        explanation_notes: isRecurring
          ? `Recurring Structural Shadow — String #${strObj.string_index} dipped ${Math.abs(devPct)}% (${diffMins} mins) around ${formatIstMinutes(recurringInfo.midIstMin)} and auto-recovered (observed on ${recurringInfo.matchedDays} of the last 7 days).`
          : `Transient ${Math.abs(devPct)}% current dip on String #${strObj.string_index} (${diffMins} mins) — auto-recovered when shadow cleared. Self-correcting passing cloud or temporary shadow.`,
        recommended_action: isRecurring
          ? `Auto-suppressed recurring parapet/tank shadow — no field dispatch required.`
          : `Auto-recovered — no field dispatch required. Filtered by Technical Intelligence to prevent false alarms.`,
      });
    });
  });

  // Sort anomalies by severity rank then estimated loss descending
  const severityRank: Record<AnomalySeverity, number> = {
    critical: 5,
    high: 4,
    medium: 3,
    low: 2,
    info: 1,
  };

  anomalies.sort((a, b) => {
    if (severityRank[b.severity] !== severityRank[a.severity]) {
      return severityRank[b.severity] - severityRank[a.severity];
    }
    return b.estimated_loss_kwh - a.estimated_loss_kwh;
  });

  return anomalies;
}
