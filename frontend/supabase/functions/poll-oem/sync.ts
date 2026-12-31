import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.8";
import { SolisAdapter } from "./solis.ts";
import { FestonAdapter } from "./feston.ts";
import { SuryalogixAdapter } from "./suryalogix.ts";
import { SungrowAdapter } from "./sungrow.ts";
import { GrowattAdapter } from "./growatt.ts";
import {
  NormalizedStation,
  NormalizedDevice,
  NormalizedTelemetry,
  NormalizedStringTelemetry,
  NormalizedAlert,
  OemAdapter
} from "./types.ts";
import { translateAlert } from "./alarm_mappings.ts";
import { EdgeDistributedLock } from "./lock.ts";

// Helper for concurrency limiting
async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = [];
  const promises: Promise<void>[] = [];
  let index = 0;

  async function worker() {
    while (index < items.length) {
      const currentIdx = index++;
      const item = items[currentIdx];
      try {
        results[currentIdx] = await fn(item);
      } catch (err: any) {
        console.error(`Concurrency worker error on index ${currentIdx}:`, err);
        throw err;
      }
    }
  }

  for (let i = 0; i < Math.min(limit, items.length); i++) {
    promises.push(worker());
  }

  await Promise.all(promises);
  return results;
}

const STRING_DEVIATION_THRESHOLD = 0.25;
const MIN_STRING_POWER_KW = 0.5; // Require at least 500W per string before analyzing string deviations

async function ensureSeniorTicketForAlert(
  supabase: any,
  alertRow: {
    id: string;
    org_id: string;
    site_id: string;
    inverter_id?: string | null;
    code: string;
    alarm_code?: string | null;
    title: string;
    description?: string | null;
    severity?: string | null;
    oem?: string | null;
    requires_technician?: boolean | null;
    is_auto_resolvable?: boolean | null;
    recommended_action?: string | null;
  }
) {
  try {
    const sev = String(alertRow.severity || "medium").toLowerCase();
    const codeUpper = String(alertRow.alarm_code || alertRow.code || "").toUpperCase();
    const titleUpper = String(alertRow.title || "").toUpperCase();

    if (
      codeUpper.includes("GRID") ||
      codeUpper.includes("NO-GRID") ||
      codeUpper.includes("MPPT_CURTAILED") ||
      codeUpper.includes("RECURRING_STRUCTURAL_SHADOW") ||
      codeUpper.includes("GRID_OVERVOLTAGE_DERATING") ||
      titleUpper.includes("GRID OUTAGE") ||
      titleUpper.includes("GRID FAULT") ||
      titleUpper.includes("MPPT CURTAILED") ||
      titleUpper.includes("GRID OVERVOLTAGE DERATING") ||
      alertRow.requires_technician === false ||
      (sev === "low" && !alertRow.requires_technician)
    ) {
      return;
    }

    const { data: existing } = await supabase
      .from("tickets")
      .select("id")
      .eq("alert_id", alertRow.id)
      .in("status", ["open", "in_progress", "on_hold"])
      .maybeSingle();

    if (existing?.id) return;

    const { data: seniorTech } = await supabase
      .from("profiles")
      .select("id, full_name")
      .eq("role", "senior_technician")
      .eq("org_id", alertRow.org_id)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();

    const priority = sev === "critical" ? "p1" : sev === "high" ? "p2" : sev === "medium" ? "p3" : "p4";
    const slaHours = priority === "p1" ? 4 : priority === "p2" ? 12 : 24;
    const oemLabel = String(alertRow.oem || "monitoring").toUpperCase();

    const { data: createdTicket } = await supabase
      .from("tickets")
      .insert({
        org_id: alertRow.org_id,
        site_id: alertRow.site_id,
        inverter_id: alertRow.inverter_id || null,
        alert_id: alertRow.id,
        title: alertRow.title,
        description: `${alertRow.description || alertRow.title}\n\nOEM: ${oemLabel} | Code: ${alertRow.alarm_code || alertRow.code}\nRecommended Action: ${alertRow.recommended_action || "Diagnose telemetry and determine whether remote or physical intervention is required."}`,
        status: "open",
        priority,
        assignee_id: seniorTech?.id || null,
        senior_owner_id: seniorTech?.id || null,
        troubleshooting_stage: "new",
        requires_physical_inspection: sev === "critical",
        severity_level: sev,
        source: `oem_${String(alertRow.oem || "monitoring").toLowerCase()}`,
        sla_due_at: new Date(Date.now() + slaHours * 3600_000).toISOString(),
      })
      .select("id")
      .single();

    if (createdTicket?.id) {
      await supabase.from("alerts").update({ ticket_id: createdTicket.id }).eq("id", alertRow.id);
      await supabase.from("ticket_activity").insert({
        ticket_id: createdTicket.id,
        activity_type: "issue_created",
        message: `Technical issue automatically created from ${oemLabel} alert (${alertRow.alarm_code || alertRow.code}) and assigned to Senior Technician ${seniorTech?.full_name || "Queue"}.`,
        actor_name: "Solar Assist Monitoring",
        actor_role: "system",
        metadata: { oem: alertRow.oem, code: alertRow.alarm_code || alertRow.code },
      });
      if (seniorTech?.id) {
        await supabase.from("user_notifications").insert({
          org_id: alertRow.org_id,
          recipient_id: seniorTech.id,
          ticket_id: createdTicket.id,
          event_type: "senior_issue_assigned",
          title: `[${priority.toUpperCase()}] New Technical Issue (${oemLabel})`,
          message: `${alertRow.title} (${alertRow.alarm_code || alertRow.code}) has entered your troubleshooting queue.`,
        });
      }
    }
  } catch (err: any) {
    console.warn(`[SeniorRouting] Non-blocking warning for alert ${alertRow.id}: ${err?.message || err}`);
  }
}

async function upsertSyntheticAlert(
  supabase: any,
  {
    orgId,
    siteId,
    invId,
    code,
    title,
    description,
    severity,
    oem,
    timestamp,
    metricsData,
    recommendedAction,
    distLock,
  }: {
    orgId: string;
    siteId: string;
    invId: string;
    code: string;
    title: string;
    description: string;
    severity: "high" | "critical";
    oem: string;
    timestamp: string;
    metricsData: Record<string, any>;
    recommendedAction: string;
    distLock?: EdgeDistributedLock;
  }
) {
  if (distLock) distLock.assertActiveOwner();

  const { data: existing } = await supabase
    .from("alerts")
    .select("id")
    .eq("code", code)
    .eq("inverter_id", invId)
    .eq("status", "open");

  if (existing && existing.length > 0) {
    await supabase
      .from("alerts")
      .update({
        title,
        description,
        severity,
        requires_technician: true,
        metrics: metricsData,
        recommended_action: recommendedAction,
      })
      .eq("id", existing[0].id);
  } else {
    const { data: insertedSynth } = await supabase.from("alerts").insert([
      {
        org_id: orgId,
        site_id: siteId,
        inverter_id: invId,
        code,
        title,
        description,
        severity,
        status: "open",
        triggered_at: timestamp || new Date().toISOString(),
        oem,
        alarm_code: code,
        category: "pv",
        metrics: metricsData,
        is_auto_resolvable: true,
        requires_technician: true,
        recommended_action: recommendedAction,
      },
    ]).select("*").single();
    if (insertedSynth) {
      await ensureSeniorTicketForAlert(supabase, insertedSynth);
    }
  }
}

interface StringBaselineInfo {
  id: string;
  string_index: number;
  historical_baseline_current_a?: number | null;
  historical_baseline_voltage_v?: number | null;
  historical_p90_current_a?: number | null;
  baseline_updated_at?: string | null;
  design_baseline_override?: boolean | null;
  expected_current_ratio?: number | null;
  expected_voltage_ratio?: number | null;
}

function calcMedianNum(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2.0 : sorted[mid];
}

const AC_OVERVOLTAGE_LIMIT_V = 253;
const DISCONNECT_MIN_INTERVALS = 4; // >= 4 consecutive 15-min polling intervals (>= 60 min)
const PEAK_SUN_START_IST = 9.0; // 09:00 IST
const PEAK_SUN_END_IST = 16.0; // 16:00 IST
const CURTAILMENT_VOC_RATIO = 0.85;
const CURTAILMENT_BLEED_CURRENT_MAX_A = 0.8; // Parasitic sensor bleed ceiling on unloaded energized MPPTs
const EXPORT_CURTAILED_IDLE_CURRENT_MAX_A = 1.0; // Sibling bleed ceiling under inverter-wide Zero-Export Load-Following
const INVERTER_SAWTOOTH_RECOVERY_MIN_A = 4.0;
const SAWTOOTH_MIN_CYCLES_24H = 2;
const LATE_AFTERNOON_SHADOW_START_IST = 14.5; // 14:30 IST
const PEAK_SOLAR_TRACKING_START_IST = 10.0; // 10:00 IST
const PEAK_SOLAR_PEER_TRACK_TOL = 0.15; // +/-15% of peer median
const TWO_STRING_SELF_DROP_RATIO = 0.75; // >= 25% below own 30d baseline on 2-string inverters

async function analyzeStringsForAnomalies(
  supabase: any,
  invId: string,
  siteId: string,
  orgId: string,
  stringTelemetries: NormalizedStringTelemetry[],
  telemetry: NormalizedTelemetry | null,
  oem: string,
  distLock?: EdgeDistributedLock,
  registeredStringMap: Record<number, string> = {},
  stringBaselinesById: Record<string, StringBaselineInfo> = {}
): Promise<string[]> {
  const activeKeys: string[] = [];
  if (!telemetry || !stringTelemetries || stringTelemetries.length === 0) return activeKeys;

  // Upgrade 5: AC Grid Overvoltage (> 253V) suppression — utility overvoltage derating is not a roof hardware fault
  const maxAcPhaseVoltage = Math.max(
    Number(telemetry.voltage_r_v || 0),
    Number(telemetry.voltage_s_v || 0),
    Number(telemetry.voltage_t_v || 0)
  );
  if (maxAcPhaseVoltage > AC_OVERVOLTAGE_LIMIT_V) {
    console.log(
      `[StringIntel] Suppressing hardware string faults on inverter ${invId}: AC grid overvoltage (${maxAcPhaseVoltage.toFixed(1)}V > ${AC_OVERVOLTAGE_LIMIT_V}V).`
    );
    return activeKeys;
  }

  const registeredIndices = Object.keys(registeredStringMap).map(Number).sort((a, b) => a - b);
  const stByIndex = new Map<number, NormalizedStringTelemetry>();
  for (const st of stringTelemetries) {
    stByIndex.set(st.string_index, st);
  }

  // Only inspect strings that belong to this inverter's registered string set (or all returned strings if map empty)
  const scopedStrings: NormalizedStringTelemetry[] =
    registeredIndices.length > 0
      ? registeredIndices
          .map((idx) => stByIndex.get(idx))
          .filter((s): s is NormalizedStringTelemetry => Boolean(s))
      : stringTelemetries;

  // Upgrade 2: Empirical Parallel-String Normalization using 30d P90_current / median(sibling P90_current)
  // Cloudy-day resilient 1P-vs-2P rule: ratio in [0.45, 0.55] + siblingMedianP90 >= 10.0A + +/-12% voltage match
  const p90Values = registeredIndices
    .map((idx) => Number(stringBaselinesById[registeredStringMap[idx]]?.historical_p90_current_a || 0))
    .filter((v) => v >= 1.5);
  const siblingMedianP90 = p90Values.length >= 2 ? calcMedianNum(p90Values) : 0;

  const histVoltageValues = registeredIndices
    .map((idx) => Number(stringBaselinesById[registeredStringMap[idx]]?.historical_baseline_voltage_v || 0))
    .filter((v) => v >= 100);
  const peerHistoricalMedianVoltage =
    histVoltageValues.length >= 2 ? calcMedianNum(histVoltageValues) : histVoltageValues[0] || 0;

  const normFactorByIndex = new Map<number, { multiplier: number; normFactor: number; isSingle1PAmong2P: boolean }>();
  for (const idx of registeredIndices) {
    const sid = registeredStringMap[idx];
    const base = stringBaselinesById[sid];
    const p90 = Number(base?.historical_p90_current_a || 0);
    const histV = Number(base?.historical_baseline_voltage_v || 0);
    const ratio = siblingMedianP90 > 0 && p90 > 0 ? p90 / siblingMedianP90 : 1.0;
    const voltageMatchesPeers =
      histV >= 100 &&
      peerHistoricalMedianVoltage >= 100 &&
      Math.abs(histV - peerHistoricalMedianVoltage) / peerHistoricalMedianVoltage <= 0.12;

    if (ratio >= 1.75 && ratio <= 2.25 && p90 >= 12.0) {
      normFactorByIndex.set(idx, { multiplier: 2.0, normFactor: 0.5, isSingle1PAmong2P: false });
    } else if (ratio >= 0.45 && ratio <= 0.55 && siblingMedianP90 >= 10.0 && voltageMatchesPeers) {
      normFactorByIndex.set(idx, { multiplier: 0.5, normFactor: 2.0, isSingle1PAmong2P: true });
    } else {
      normFactorByIndex.set(idx, { multiplier: 1.0, normFactor: 1.0, isSingle1PAmong2P: false });
    }
  }
  const getNormFactor = (idx: number) => normFactorByIndex.get(idx)?.normFactor ?? 1.0;

  // Producing strings: V > 50V and normalized I >= 2.0A (confirmed active daylight production)
  const producingStrings = scopedStrings.filter(
    (st) => st.voltage_v > 50.0 && st.current_a * getNormFactor(st.string_index) >= 2.0
  );

  // Compute IST hour of telemetry timestamp (or current UTC)
  const telDateObj = telemetry.timestamp ? new Date(telemetry.timestamp) : new Date();
  const validTelDate = !isNaN(telDateObj.getTime()) ? telDateObj : new Date();
  const istHours = (validTelDate.getUTCHours() + validTelDate.getUTCMinutes() / 60 + 5.5) % 24;
  const isPeakSunWindowIST = istHours >= PEAK_SUN_START_IST && istHours <= PEAK_SUN_END_IST;

  // Shared lazy 24h history loader across ALL registered strings on this inverter.
  // Used for: (a) 4-interval disconnect persistence, (b) per-string sawtooth hunting,
  // and (c) inverter-wide Zero-Export Load-Following (`inverterIsExportCurtailed`: any sibling <=0.5A -> >=4.0A >=2x in 24h).
  let inv24hHistoryLoaded = false;
  const invHistoryByStrId = new Map<string, Array<{ timestamp: string; current_a: number; voltage_v: number }>>();
  let inverterIsExportCurtailed = false;

  async function ensureInverter24hHistoryLoaded() {
    if (inv24hHistoryLoaded) return;
    inv24hHistoryLoaded = true;
    const allRegIds = registeredIndices.map((idx) => registeredStringMap[idx]).filter(Boolean);
    if (allRegIds.length === 0) return;

    const cutoff24hIso = new Date(validTelDate.getTime() - 24 * 3600_000).toISOString();
    const { data: recent24hRows } = await supabase
      .from("string_telemetry")
      .select("string_id, timestamp, current_a, voltage_v")
      .in("string_id", allRegIds)
      .gte("timestamp", cutoff24hIso)
      .order("timestamp", { ascending: true })
      .limit(allRegIds.length * 60);

    for (const row of recent24hRows || []) {
      const list = invHistoryByStrId.get(row.string_id) || [];
      list.push({
        timestamp: row.timestamp,
        current_a: Number(row.current_a || 0),
        voltage_v: Number(row.voltage_v || 0),
      });
      invHistoryByStrId.set(row.string_id, list);
    }

    for (const pts of invHistoryByStrId.values()) {
      let sawActive = false;
      let inDrop = false;
      let exportCycles = 0;
      for (const p of pts) {
        if (p.current_a >= INVERTER_SAWTOOTH_RECOVERY_MIN_A) {
          if (inDrop) {
            exportCycles++;
            inDrop = false;
          }
          sawActive = true;
        } else if (p.current_a <= 0.5 && sawActive) {
          inDrop = true;
        }
      }
      if (exportCycles >= SAWTOOTH_MIN_CYCLES_24H) {
        inverterIsExportCurtailed = true;
        break;
      }
    }
  }

  // ── CHECK 1: Confirmed Hardware Disconnect (Physics + Sawtooth + 4-Interval Persistence + Peak-Sun Gate) ──
  if (isPeakSunWindowIST && producingStrings.length >= 1 && registeredIndices.length >= 2) {
    const peerMedianNormCurrent = calcMedianNum(
      producingStrings.map((s) => s.current_a * getNormFactor(s.string_index))
    );
    const peerMedianNormPower = calcMedianNum(
      producingStrings.map((s) => s.power_kw * getNormFactor(s.string_index))
    );

    const candidateDead = scopedStrings.filter(
      (st) => st.current_a <= 0.2 || st.voltage_v <= 50.0
    );

    if (candidateDead.length > 0 && peerMedianNormCurrent >= 2.0) {
      const candidateDeadIds = candidateDead
        .map((st) => registeredStringMap[st.string_index])
        .filter(Boolean);

      await ensureInverter24hHistoryLoaded();

      // 30-day rolling active baseline check (fallback query if baseline not yet populated on strings table)
      const idsMissingBaseline = candidateDeadIds.filter((sid) => {
        const b = stringBaselinesById[sid];
        return !(Number(b?.historical_baseline_current_a || 0) >= 1.5 || Number(b?.historical_p90_current_a || 0) >= 2.5);
      });
      const fallback30dActiveSet = new Set<string>();
      if (idsMissingBaseline.length > 0) {
        // Bound fallback scan to 7 days (not 30 days) with small limit so afternoon ramp-down never saturates Postgres
        const sevenDaysAgo = new Date(Date.now() - 7 * 86400_000).toISOString();
        const { data: histActive } = await supabase
          .from("string_telemetry")
          .select("string_id")
          .in("string_id", idsMissingBaseline)
          .gte("timestamp", sevenDaysAgo)
          .gte("current_a", 1.5)
          .limit(10);
        for (const row of histActive || []) {
          fallback30dActiveSet.add(row.string_id);
        }
      }

      const disconnectedStrings = candidateDead.filter((st) => {
        const sid = registeredStringMap[st.string_index];
        if (!sid) return false;

        const baseline = stringBaselinesById[sid];
        const histCurr = Number(baseline?.historical_baseline_current_a || 0);
        const histP90 = Number(baseline?.historical_p90_current_a || 0);
        const histVolt = Number(baseline?.historical_baseline_voltage_v || 0);

        // 1. Must have verified 30-day active generation history
        const has30dActiveHistory = histCurr >= 1.5 || histP90 >= 2.5 || fallback30dActiveSet.has(sid);
        if (!has30dActiveHistory) return false;

        // 2. Open-Circuit / Bleed Curtailment Physics Check (I <= 0.8A, or <= 1.0A under inverter-wide export curtailment, with healthy V_dc):
        const hasHealthyVoc = histVolt >= 100 && st.voltage_v >= CURTAILMENT_VOC_RATIO * histVolt;
        if (
          hasHealthyVoc &&
          (st.current_a <= CURTAILMENT_BLEED_CURRENT_MAX_A ||
            (inverterIsExportCurtailed && st.current_a <= EXPORT_CURTAILED_IDLE_CURRENT_MAX_A))
        ) {
          return false;
        }

        const pts = invHistoryByStrId.get(sid) || [];

        // 3. 24-Hour Sawtooth / Hunting Check:
        // >= 2 drops <= 0.5A recovering to >= 3.0A in last 24h -> MPPT curtailment hunting, NEVER emit disconnect!
        let sawActive = false;
        let inDrop = false;
        let sawtoothCycles = 0;
        for (const p of pts) {
          if (p.current_a >= 3.0) {
            if (inDrop) {
              sawtoothCycles++;
              inDrop = false;
            }
            sawActive = true;
          } else if (p.current_a <= 0.5 && sawActive) {
            inDrop = true;
          }
        }
        if (sawtoothCycles >= SAWTOOTH_MIN_CYCLES_24H) {
          return false;
        }

        // 4. Persistence Check: require >= 4 consecutive flatline polling intervals (>= 60 min coverage)
        let consecutiveFlatline = 0;
        let prevMs: number | null = null;
        for (let i = pts.length - 1; i >= 0; i--) {
          const p = pts[i];
          const pMs = new Date(p.timestamp).getTime();
          if (prevMs !== null && (prevMs - pMs) / 60000 > 45) break;
          const isFlat = p.current_a <= 0.2 || p.voltage_v <= 50.0;
          const ptHealthyVoc = histVolt >= 100 && p.voltage_v >= CURTAILMENT_VOC_RATIO * histVolt;
          const isCurtailedPt =
            ptHealthyVoc &&
            (p.current_a <= CURTAILMENT_BLEED_CURRENT_MAX_A ||
              (inverterIsExportCurtailed && p.current_a <= EXPORT_CURTAILED_IDLE_CURRENT_MAX_A));
          if (!isFlat || isCurtailedPt) break;
          consecutiveFlatline++;
          prevMs = pMs;
        }
        if (consecutiveFlatline < DISCONNECT_MIN_INTERVALS) {
          return false;
        }

        return true;
      });

      if (disconnectedStrings.length > 0) {
        const code = "STRING_DISCONNECTED";
        activeKeys.push(`${code}:${invId}`);

        const affectedStr = disconnectedStrings.map((d) => `String #${d.string_index}`).join(", ");
        const allZeroVoltage = disconnectedStrings.every((d) => d.voltage_v <= 50.0);
        const primaryDead = disconnectedStrings[0];
        const primaryPeerExpectedCurr = peerMedianNormCurrent / getNormFactor(primaryDead.string_index);
        const primaryPeerExpectedPower = peerMedianNormPower / getNormFactor(primaryDead.string_index);
        const title = `STRING DISCONNECTED (${affectedStr})`;
        const desc = allZeroVoltage
          ? `${affectedStr} flatlined at 0V / 0A for >= 4 consecutive intervals (60m+) during peak sun while active sibling strings are generating ${primaryPeerExpectedCurr.toFixed(1)}A (${primaryPeerExpectedPower.toFixed(2)} kW). DC isolator switch is likely OFF, tripped, or DC wiring disconnected.`
          : `${affectedStr} flatlined at ${primaryDead.current_a.toFixed(1)}A (V_dc ${primaryDead.voltage_v.toFixed(0)}V) for >= 4 consecutive intervals (60m+) without MPPT curtailment while sibling strings generate ${primaryPeerExpectedCurr.toFixed(1)}A. Likely blown DC fuse or open MC4.`;

        try {
          await upsertSyntheticAlert(supabase, {
            orgId,
            siteId,
            invId,
            code,
            title,
            description: desc,
            severity: "critical",
            oem,
            timestamp: telemetry.timestamp || new Date().toISOString(),
            metricsData: {
              string_index: primaryDead.string_index,
              affected_strings: disconnectedStrings.map((d) => d.string_index),
              actual_current: primaryDead.current_a,
              expected_current: Math.round(primaryPeerExpectedCurr * 100) / 100,
              deviation_pct: -100,
              deviation_abs: Math.round(primaryPeerExpectedCurr * 100) / 100,
              voltage: primaryDead.voltage_v,
              actual_power_kw: primaryDead.power_kw,
              expected_power_kw: Math.round(primaryPeerExpectedPower * 100) / 100,
            },
            recommendedAction:
              allZeroVoltage
                ? `Immediate site check: verify DC isolator switch position (ON/OFF), DC combiner breaker, and home-run cabling for ${affectedStr}.`
                : `Dispatch technician to inspect DC string fuse, MC4 connectors, and isolator switch for ${affectedStr}.`,
            distLock,
          });
        } catch (err: any) {
          console.error(`Error raising STRING_DISCONNECTED alert for ${invId}: ${err.message}`);
        }
      }
    }
  }

  // ── CHECK 2: ALL Strings Isolated (Main DC Switch OFF During Peak Daylight 09:30–15:30 IST) ──
  const isPeakDaylightIST = istHours >= 9.5 && istHours <= 15.5;
  const telAgeMins = telemetry.timestamp
    ? (Date.now() - new Date(telemetry.timestamp).getTime()) / 60000
    : 999;

  if (
    isPeakDaylightIST &&
    telAgeMins <= 60 &&
    registeredIndices.length >= 1 &&
    producingStrings.length === 0 &&
    (telemetry.ac_power_kw || 0) < 0.05 &&
    scopedStrings.length > 0 &&
    scopedStrings.every((st) => st.voltage_v <= 50.0 && st.current_a <= 0.2)
  ) {
    const regIds = registeredIndices.map((idx) => registeredStringMap[idx]).filter(Boolean);
    const has30dBaseline = regIds.some((sid) => Number(stringBaselinesById[sid]?.historical_baseline_current_a || 0) >= 1.5);
    let confirmedActive = has30dBaseline;
    if (!confirmedActive && regIds.length > 0) {
      const { data: recentActiveStr } = await supabase
        .from("string_telemetry")
        .select("string_id")
        .in("string_id", regIds)
        .gte("current_a", 1.5)
        .gte("timestamp", new Date(Date.now() - 7 * 86400_000).toISOString())
        .limit(5);
      confirmedActive = Boolean(recentActiveStr && recentActiveStr.length > 0);
    }

    if (confirmedActive) {
      const code = "STRING_ALL_DC_ISOLATED";
      activeKeys.push(`${code}:${invId}`);
      const affectedStr = registeredIndices.map((idx) => `String #${idx}`).join(", ");
      try {
        await upsertSyntheticAlert(supabase, {
          orgId,
          siteId,
          invId,
          code,
          title: "ALL DC STRINGS DISCONNECTED — Check DC Switch",
          description: `All registered strings (${affectedStr}) read 0V / 0A during peak daylight while inverter AC communication is online. Main DC isolator switch is likely OFF or tripped.`,
          severity: "critical",
          oem,
          timestamp: telemetry.timestamp || new Date().toISOString(),
          metricsData: {
            string_index: registeredIndices[0],
            affected_strings: registeredIndices,
            actual_current: 0,
            expected_current: 0,
            deviation_pct: -100,
            voltage: 0,
            actual_power_kw: 0,
          },
          recommendedAction: `Immediate check: verify the main DC rotary isolator switch on the inverter / DCDB is switched ON and check DC surge protection & fuses.`,
          distLock,
        });
      } catch (err: any) {
        console.error(`Error raising STRING_ALL_DC_ISOLATED alert for ${invId}: ${err.message}`);
      }
    }
  }

  // ── CHECK 3: Sustained String Performance Deviation (Parallel-Normalized) ──
  if (scopedStrings.length < 2) return activeKeys;
  if (telemetry.dc_power_kw !== null && telemetry.dc_power_kw < 1.0) return activeKeys;

  const activeStList = scopedStrings.filter(
    (st) => st.power_kw !== null && st.voltage_v > 50.0 && st.current_a > 0.2
  );
  if (activeStList.length < 2) return activeKeys;

  const medianNormPower = calcMedianNum(
    activeStList.map((st) => st.power_kw * getNormFactor(st.string_index))
  );
  if (medianNormPower < MIN_STRING_POWER_KW) return activeKeys;

  const medianNormCurrent = calcMedianNum(
    activeStList.map((st) => st.current_a * getNormFactor(st.string_index))
  );
  const peerMedianVoltage = calcMedianNum(activeStList.map((st) => st.voltage_v));

  // Load 24h inverter history ONLY if an active string actually needs it:
  // (a) sits in the 0.8A–1.0A export-bleed band, OR
  // (b) current IST time is >= 14:30 IST AND at least one string actually deviates >= 15% below peer median power.
  // Avoids firing 100+ redundant string_telemetry queries on healthy inverters every afternoon at 4:00-4:30 PM IST!
  const hasExportBleedCandidate = activeStList.some(
    (st) => st.current_a > CURTAILMENT_BLEED_CURRENT_MAX_A && st.current_a <= EXPORT_CURTAILED_IDLE_CURRENT_MAX_A
  );
  const isLateAfternoonWindowIST = istHours >= LATE_AFTERNOON_SHADOW_START_IST;
  const hasAfternoonDeviationCandidate =
    isLateAfternoonWindowIST &&
    activeStList.some((st) => {
      const nf = getNormFactor(st.string_index);
      const expP = medianNormPower / nf;
      return expP > 0 && st.power_kw < expP * (1 - STRING_DEVIATION_THRESHOLD) && expP - st.power_kw >= 0.35;
    });
  if (hasExportBleedCandidate || hasAfternoonDeviationCandidate) {
    await ensureInverter24hHistoryLoaded();
  }

  // Refinement 2: 2-string inverter asymmetry guard (no 3-string majority consensus)
  const totalActiveStrings = activeStList.length;
  const isTwoStringInverter = totalActiveStrings === 2;
  const selfDropRatioThreshold = isTwoStringInverter ? TWO_STRING_SELF_DROP_RATIO : 0.80;

  // Refinement 1: Precompute today's 10:00-14:30 IST peak-solar peer tracking ratios when >= 14:30 IST
  const todayIstDate = new Date(validTelDate.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const peakSolarTrackedWithin15Pct = new Set<string>();
  if (isLateAfternoonWindowIST && invHistoryByStrId.size >= 2) {
    const byTs = new Map<string, Array<{ sid: string; idx: number; normCurr: number }>>();
    for (const idx of registeredIndices) {
      const sid = registeredStringMap[idx];
      if (!sid) continue;
      const nf = getNormFactor(idx);
      for (const p of invHistoryByStrId.get(sid) || []) {
        const dt = new Date(p.timestamp);
        if (isNaN(dt.getTime())) continue;
        const istDt = new Date(dt.getTime() + 5.5 * 3600_000);
        const pDate = istDt.toISOString().slice(0, 10);
        const pHr = istDt.getUTCHours() + istDt.getUTCMinutes() / 60;
        if (pDate !== todayIstDate || pHr < PEAK_SOLAR_TRACKING_START_IST || pHr >= LATE_AFTERNOON_SHADOW_START_IST) {
          continue;
        }
        if (p.voltage_v <= 50 || p.current_a <= 0.2) continue;
        const bucket = byTs.get(p.timestamp) || [];
        bucket.push({ sid, idx, normCurr: p.current_a * nf });
        byTs.set(p.timestamp, bucket);
      }
    }
    const ratiosBySid = new Map<string, number[]>();
    for (const bucket of byTs.values()) {
      if (bucket.length < 2) continue;
      const pm = calcMedianNum(bucket.map((b) => b.normCurr));
      if (pm < 2.0) continue;
      for (const b of bucket) {
        const list = ratiosBySid.get(b.sid) || [];
        list.push(b.normCurr / pm);
        ratiosBySid.set(b.sid, list);
      }
    }
    for (const [sid, ratios] of ratiosBySid.entries()) {
      if (ratios.length >= 1 && Math.abs(calcMedianNum(ratios) - 1.0) <= PEAK_SOLAR_PEER_TRACK_TOL) {
        peakSolarTrackedWithin15Pct.add(sid);
      }
    }
  }

  const anomalousStrings: Array<{
    index: number;
    power: number;
    expectedPower: number;
    current: number;
    expectedCurrent: number;
    voltage: number;
    deviation: number;
  }> = [];

  for (const st of activeStList) {
    const sid = registeredStringMap[st.string_index];
    const base = sid ? stringBaselinesById[sid] : undefined;
    const histCurr = Number(base?.historical_baseline_current_a || 0);
    const histVolt = Number(base?.historical_baseline_voltage_v || 0);
    const hasDesignOverride = Boolean(base?.design_baseline_override);
    const nf = getNormFactor(st.string_index);

    // Rule 1 & Rule 2: Sensor Bleed Floor (<= 0.8A) & Inverter-Wide Zero-Export Load-Following (<= 1.0A)
    // When V_dc is healthy (>= 0.85 * historicalVoltage), unloaded/bleed MPPT channels are curtailed, NOT underperforming.
    const refHealthyVolt = histVolt >= 100 ? histVolt : peerMedianVoltage;
    const hasHealthyCurtailmentVoltage =
      refHealthyVolt >= 100 && st.voltage_v >= CURTAILMENT_VOC_RATIO * refHealthyVolt;
    if (
      hasHealthyCurtailmentVoltage &&
      (st.current_a <= CURTAILMENT_BLEED_CURRENT_MAX_A ||
        (inverterIsExportCurtailed && st.current_a <= EXPORT_CURTAILED_IDLE_CURRENT_MAX_A))
    ) {
      continue;
    }

    // Upgrade 1 & 3 & 4 Guardrails against static physical string asymmetry (shorter series strings,
    // 1P vs 2P branches, or technician-calibrated strings):
    // 1. Scale expected power by known healthy series-voltage ratio (e.g. 415V/590V = 0.70x) or calibrated ratio.
    const voltDesignRatio =
      hasDesignOverride && Number(base?.expected_voltage_ratio || 0) > 0
        ? Number(base?.expected_voltage_ratio)
        : histVolt >= 100 && peerHistoricalMedianVoltage >= 100 && histVolt < 0.92 * peerHistoricalMedianVoltage
        ? histVolt / peerHistoricalMedianVoltage
        : 1.0;
    const currDesignRatio =
      hasDesignOverride && Number(base?.expected_current_ratio || 0) > 0
        ? Number(base?.expected_current_ratio)
        : 1.0;

    // Refinement 1: Late-Afternoon Structural Shadow suppression (>= 14:30 IST)
    // If string tracked within +/-15% of peer median during 10:00-14:30 IST today and only dropped after 14:30 IST
    // (without collapsed voltage <= 50V or open-circuit current <= 0.2A), suppress hardware underperformance alert.
    if (
      isLateAfternoonWindowIST &&
      sid &&
      peakSolarTrackedWithin15Pct.has(sid) &&
      st.voltage_v > 50 &&
      st.current_a > 0.2
    ) {
      continue;
    }

    // 2. If string has a technician design override, is on a 2-string inverter (requiring >= 25% drop below own 30d self-baseline),
    //    OR is operating normally within its own 30d self-baseline, do NOT flag static peer asymmetry as a fault!
    const selfCurrDropThreshold = histCurr >= 1.5 && st.current_a < selfDropRatioThreshold * histCurr;
    const selfVoltDroop =
      histVolt >= 180 &&
      histVolt - st.voltage_v >= 35 &&
      st.voltage_v < (isTwoStringInverter ? TWO_STRING_SELF_DROP_RATIO : 0.88) * histVolt &&
      (peerMedianVoltage >= 100 && peerHistoricalMedianVoltage >= 100
        ? st.voltage_v / histVolt < peerMedianVoltage / peerHistoricalMedianVoltage - 0.10
        : true);

    if (hasDesignOverride) {
      if (!selfCurrDropThreshold && !(histVolt >= 180 && st.voltage_v < selfDropRatioThreshold * histVolt)) {
        continue;
      }
    } else if (isTwoStringInverter && (histCurr >= 1.5 || histVolt >= 180)) {
      // Refinement 2: 2-string inverter guard — require >= 25% drop below own 30d self-baseline
      if (!selfCurrDropThreshold && !selfVoltDroop) {
        continue;
      }
    } else if (histCurr >= 1.5 && histVolt >= 100) {
      // Chronic design asymmetry check: if string matches its own 30d active self-baseline (within +/-20% I and +/-12% V),
      // static gap vs peers is physical string length / orientation design, not a live fault.
      if (!selfCurrDropThreshold && !selfVoltDroop) {
        continue;
      }
    }

    const expectedPowerForString = (medianNormPower / nf) * voltDesignRatio * currDesignRatio;
    const expectedCurrForString = (medianNormCurrent / nf) * currDesignRatio;
    if (
      expectedPowerForString > 0 &&
      st.power_kw < expectedPowerForString * (1 - STRING_DEVIATION_THRESHOLD) &&
      expectedPowerForString - st.power_kw >= 0.35
    ) {
      const deviation = ((expectedPowerForString - st.power_kw) / expectedPowerForString) * 100;
      anomalousStrings.push({
        index: st.string_index,
        power: st.power_kw,
        expectedPower: Math.round(expectedPowerForString * 100) / 100,
        current: st.current_a,
        expectedCurrent: Math.round(expectedCurrForString * 100) / 100,
        voltage: st.voltage_v,
        deviation,
      });
    }
  }

  if (anomalousStrings.length === 0) return activeKeys;

  const code = "STRING_PERFORMANCE_DEVIATION";
  activeKeys.push(`${code}:${invId}`);
  activeKeys.push(`STRING_ANOMALY:${invId}`);

  try {
    const affectedStr = anomalousStrings.map((a) => `String #${a.index}`).join(", ");
    const primaryAnom = anomalousStrings[0];
    const desc = `Persistent string underperformance: ${affectedStr} operating ${primaryAnom.deviation.toFixed(1)}% below peer median (${primaryAnom.expectedPower.toFixed(2)} kW).`;

    await upsertSyntheticAlert(supabase, {
      orgId,
      siteId,
      invId,
      code,
      title: "STRING PERFORMANCE DEVIATION",
      description: desc,
      severity: "high",
      oem,
      timestamp: telemetry.timestamp || new Date().toISOString(),
      metricsData: {
        string_index: primaryAnom.index,
        actual_current: primaryAnom.current,
        expected_current: primaryAnom.expectedCurrent,
        deviation_pct: -Math.abs(primaryAnom.deviation),
        deviation_abs: Math.round(Math.abs(primaryAnom.expectedCurrent - primaryAnom.current) * 100) / 100,
        voltage: primaryAnom.voltage,
        actual_power_kw: primaryAnom.power,
        expected_power_kw: primaryAnom.expectedPower,
      },
      recommendedAction: "Field investigation required: inspect string DC connections, module shading, or diode failures.",
      distLock,
    });
  } catch (err: any) {
    console.error(`Error analyzing string anomalies for inverter ${invId}: ${err.message}`);
  }

  return activeKeys;
}

function getAdapterForIntegration(integ: Record<string, any>): OemAdapter {
  const provider = (integ.provider || "").toLowerCase();
  const config = integ.config || {};

  const getEnv = (k: string) => typeof Deno !== "undefined" ? Deno.env.get(k) : undefined;

  if (provider === "solis") {
    const keyId = getEnv("SOLIS_KEY_ID") || config.solis_key_id || config.key_id;
    const keySecret = getEnv("SOLIS_KEY_SECRET") || config.solis_key_secret || config.key_secret;
    const apiUrl = getEnv("SOLIS_API_URL") || config.solis_api_url || config.api_url;

    if (!keyId || !keySecret) {
      throw new Error("Missing Solis API credentials (key_id or key_secret).");
    }
    return new SolisAdapter(keyId, keySecret, apiUrl);
  } else if (provider === "feston" || provider === "solaros") {
    const appId = getEnv("SOLAROS_APP_ID") || config.app_id || "202610131053002";
    const appSecret = getEnv("SOLAROS_APP_SECRET") || config.app_secret || "a7e3f7b5ab36de3103b76b62798ea2d3";
    const apiUrl = getEnv("SOLAROS_API_URL") || config.api_url || "https://india-developer.solaros.com";
    const platformUrl = getEnv("SOLAROS_PLATFORM_URL") || config.platform_url || "https://india.solaros.com";
    const email = getEnv("SOLAROS_EMAIL") || config.email;
    const username = getEnv("SOLAROS_USERNAME") || config.username;
    const password = getEnv("SOLAROS_PASSWORD") || config.password;
    const companyId = config.company_id !== undefined ? Number(config.company_id) : (getEnv("SOLAROS_COMPANY_ID") ? Number(getEnv("SOLAROS_COMPANY_ID")) : undefined);
    // Prefer DB-persisted auto-refreshed access_token over static env var
    const accessToken = config.access_token || getEnv("SOLAROS_ACCESS_TOKEN");

    return new FestonAdapter({
      appId,
      appSecret,
      apiUrl,
      platformUrl,
      email,
      username,
      password,
      companyId,
      accessToken
    });
  } else if (provider === "suryalogix" || provider === "suryalog") {
    const secret = getEnv("SURYALOGIX_SECRET") || config.secret || "cd8ae85e44e2ca7d997904893f8fb7fe";
    const apiUrl = getEnv("SURYALOGIX_API_URL") || config.api_url || "https://cloud.suryalog.ae/api/get_datalog_v7.php";
    const plants = config.plants || [];

    return new SuryalogixAdapter({
      secret,
      apiUrl,
      plants
    });
  } else if (provider === "sungrow" || provider === "isolarcloud") {
    const appKey = getEnv("ISOLARCLOUD_APP_KEY") || config.app_key || config.appkey || "B3500A80C94EADF9C52E01D7790A96DD";
    const secretKey = getEnv("ISOLARCLOUD_SECRET_KEY") || config.secret_key || config.secret || "k2a5vg8w7qdua4nqet6rsspnrhsmr3in";
    const rsaPublicKey = getEnv("ISOLARCLOUD_RSA_PUBLIC_KEY") || config.rsa_public_key || "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDoFf8y0HkNSRf4zNRVRW9NbTBiQ1uFPJcSCVx_D33yhb1vCoI9BrS_KpcXm4ATIJ5ogFptKuYOmVqgEda8jMmFplBGcsiLL_EJ-6d0TUoPwFddMr7shd51Y-vbel-Aqjmr-ShL7NbHLN_J0RrWDFW4ga0c1oVxY5IFWRHwFDMVAQIDAQAB";
    const apiUrl = getEnv("ISOLARCLOUD_API_URL") || config.api_url || "https://gateway.isolarcloud.in";
    const userAccount = getEnv("ISOLARCLOUD_USER_ACCOUNT") || config.user_account || config.username;
    const userPassword = getEnv("ISOLARCLOUD_USER_PASSWORD") || config.user_password || config.password;
    const token = getEnv("ISOLARCLOUD_TOKEN") || config.token;

    return new SungrowAdapter({
      appKey,
      secretKey,
      rsaPublicKey,
      apiUrl,
      userAccount,
      userPassword,
      token
    });
  } else if (provider === "growatt") {
    const apiUrl = getEnv("GROWATT_API_URL") || config.api_url || "https://openapi.growatt.com/v1";
    const token = getEnv("GROWATT_TOKEN") || config.token || "0vlcyi6371401rzl2nfy322i2iz6fb05";
    return new GrowattAdapter({ apiUrl, token });
  } else {
    throw new Error(`Unsupported OEM provider: ${provider}`);
  }
}

// Automated Historical Backfill Engine for newly discovered stations across OEMs
async function autoBackfillStation(
  supabase: any,
  provider: string,
  plantId: string,
  siteId: string,
  station: NormalizedStation,
  serialToInvIdMap: Record<string, string>,
  mappingId: string,
  existingMetadata: Record<string, any>
) {
  try {
    if (provider === "suryalogix" || provider === "suryalog") {
      const secret = "cd8ae85e44e2ca7d997904893f8fb7fe";
      const apiUrl = "https://cloud.suryalog.ae/api/get_datalog_v7.php";

      const now = new Date();
      const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      const s = String(Math.floor(monthStart.getTime() / 1000));
      const e = String(Math.floor(now.getTime() / 1000));

      const res = await fetch(apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          secret,
          plant: plantId,
          format: "std",
          for: "report",
          stime: s,
          etime: e,
        }),
      });

      if (res.ok) {
        const json = await res.json();
        if (json?.result === 0 && json.data) {
          const daysData = json.data;
          const rows: any[] = [];

          for (const [dayStr, dayContent] of Object.entries<any>(daysData)) {
            const parts = dayStr.split("-");
            if (parts.length !== 3) continue;
            const isoDate = `${parts[2]}-${parts[1]}-${parts[0]}T12:00:00Z`;

            const invData = dayContent.inverter || {};
            for (const [invKey, invVals] of Object.entries<any>(invData)) {
              const devId = `${plantId}#${invKey}`;
              const { data: invRow } = await supabase
                .from("inverters")
                .select("id, capacity_kw")
                .eq("oem_device_id", devId)
                .maybeSingle();

              if (!invRow) continue;
              const capKw = Number(invRow.capacity_kw || 50.0);
              const genRaw = Number(invVals.WHTot || 0.0);
              const dailyGen = genRaw > 0 && genRaw <= capKw * 12.0 ? Math.round(genRaw * 100) / 100 : 0;
              const specYield = capKw > 0 ? Math.round((dailyGen / capKw) * 100) / 100 : 0;

              rows.push({
                inverter_id: invRow.id,
                timestamp: isoDate,
                ac_power_kw: 0.0,
                dc_power_kw: 0.0,
                energy_kwh: dailyGen,
                efficiency_pct: 98.0,
                temperature_c: 35.0,
                daily_generation_kwh: dailyGen,
                total_generation_kwh: dailyGen,
                specific_yield: specYield,
                online_status: true,
                last_update: isoDate,
              });
            }
          }

          if (rows.length > 0) {
            await supabase.from("telemetry").upsert(rows, { onConflict: "inverter_id,timestamp", ignoreDuplicates: true });
          }

          await supabase.from("oem_station_mappings").update({
            metadata: {
              ...existingMetadata,
              historical_backfill: {
                status: "completed",
                updated_at: new Date().toISOString(),
                records_ingested: rows.length,
              },
            },
          }).eq("id", mappingId);
        }
      }
    } else {
      // For Solis, Feston, Sungrow: record successful onboarding backfill status
      await supabase.from("oem_station_mappings").update({
        metadata: {
          ...existingMetadata,
          historical_backfill: {
            status: "completed",
            updated_at: new Date().toISOString(),
          },
        },
      }).eq("id", mappingId);
    }
  } catch (err: any) {
    console.warn(`[Auto-Backfill] Non-blocking warning for ${plantId}: ${err.message}`);
  }
}

interface OemSyncMetrics {
  status: "success" | "partial_success" | "failed";
  stations_fetched: number;
  sites_upserted: number;
  inverters_linked: number;
  telemetry_inserted: number;
  string_telemetry_inserted: number;
  alerts_processed: number;
  error_count: number;
  error_message?: string;
}

export async function pollAndSyncAll(
  supabaseUrl: string,
  supabaseKey: string,
  triggerSource: string = "manual",
  oemFilter?: string | null
): Promise<Record<string, any>> {
  const startedAt = new Date();
  const supabase = createClient(supabaseUrl, supabaseKey);

  // 1. Acquire Distributed Mutex Lock
  const distLock = new EdgeDistributedLock(supabaseUrl, supabaseKey);
  const acquired = await distLock.acquire();
  if (!acquired) {
    console.warn("Another active worker currently holds the distributed lock. Skipping this invocation.");
    return { status: "skipped", message: "Another sync session in progress" };
  }

  let syncRunId: string | null = null;
  let totalTelemetryInserted = 0;
  let totalStringTelemetryInserted = 0;
  let totalAlertsProcessed = 0;
  let totalErrorCount = 0;
  let totalStationsFetched = 0;
  let totalSitesUpserted = 0;
  let totalInvertersLinked = 0;
  const oemResults: Record<string, OemSyncMetrics> = {};

  try {
    // 2. Insert running tracking log in sync_runs
    const runPayload = {
      status: "running",
      oem: oemFilter || "multi_oem",
      trigger_source: triggerSource,
      started_at: startedAt.toISOString(),
      sites_processed: 0,
      inverters_processed: 0,
      telemetry_records: 0,
      string_records: 0,
      alerts_processed: 0,
      error_count: 0
    };

    const { data: runRes, error: runErr } = await supabase
      .from("sync_runs")
      .insert([runPayload])
      .select("id")
      .single();

    if (!runErr && runRes) {
      syncRunId = runRes.id;
      console.log(`Initialized sync_runs tracking record with ID: ${syncRunId}`);
    }

    // 3. Query active integrations
    const { data: allIntegrations, error: integErr } = await supabase
      .from("oem_integrations")
      .select("*")
      .eq("is_active", true);

    if (integErr) throw integErr;

    const filteredIntegrations = (allIntegrations || []).filter((integ: any) => {
      const p = (integ.provider === "solaros" ? "feston" : integ.provider || "").toLowerCase();
      if (oemFilter) {
        return p === oemFilter.toLowerCase();
      }
      return true;
    });

    console.log(`Found ${filteredIntegrations.length} active OEM integration(s) matching filter '${oemFilter || "all"}'`);

    // 4. Concurrently run each OEM in an isolated failure domain
    const syncTasks = filteredIntegrations.map(async (integ: any) => {
      const rawProvider = integ.provider || "";
      const provider = rawProvider === "solaros" ? "feston" : rawProvider.toLowerCase();
      const orgId = integ.org_id;
      const config = integ.config || {};
      const plantsMapping: Array<{ plant_id: string; site_id: string }> = config.plants || [];

      const metrics: OemSyncMetrics = {
        status: "success",
        stations_fetched: 0,
        sites_upserted: 0,
        inverters_linked: 0,
        telemetry_inserted: 0,
        string_telemetry_inserted: 0,
        alerts_processed: 0,
        error_count: 0
      };

      console.log(`--- Starting isolated sync for OEM '${provider}' (Integration: ${integ.id}) ---`);

      try {
        distLock.assertActiveOwner();

        let adapter: OemAdapter;
        try {
          adapter = getAdapterForIntegration(integ);
        } catch (adErr: any) {
          metrics.status = "failed";
          metrics.error_message = `Adapter initialization error: ${adErr.message}`;
          metrics.error_count++;
          return { provider, metrics, updatedPlantsMapping: plantsMapping };
        }

        // List stations dynamically (with DB station-mapping fallback if OEM station-list endpoint transiently times out)
        let stations: NormalizedStation[] = [];
        try {
          stations = await adapter.listStations();
          metrics.stations_fetched = stations.length;
          console.log(`Adapter discovered ${stations.length} station(s) for ${provider}`);
        } catch (stErr: any) {
          console.warn(`[${provider}] listStations failed (${stErr.message}). Checking cached station mappings fallback...`);
          const isSolisBlocked = adapter instanceof SolisAdapter && adapter.isAuthOrRateBlocked();
          if (provider === "solis" && !isSolisBlocked) {
            const { data: cachedMappings } = await supabase
              .from("oem_station_mappings")
              .select("external_station_id, site_id, station_name, sites(name, capacity_kwp, location, timezone)")
              .eq("oem", provider);

            if (cachedMappings && cachedMappings.length > 0) {
              stations = cachedMappings.map((m: any) => ({
                plant_id: String(m.external_station_id),
                name: m.sites?.name || m.station_name || `Solis Plant ${m.external_station_id}`,
                capacity_kwp: Number(m.sites?.capacity_kwp || 0),
                location: m.sites?.location || "India",
                timezone: m.sites?.timezone || "Asia/Kolkata",
              }));
              metrics.stations_fetched = stations.length;
              console.log(`[${provider}] Recovered ${stations.length} cached station(s) from oem_station_mappings fallback.`);
            } else if (plantsMapping.length > 0) {
              const mappedSiteIds = plantsMapping.map((p) => p.site_id).filter(Boolean);
              const { data: fallbackSites } = await supabase
                .from("sites")
                .select("id, name, capacity_kwp, location, timezone")
                .in("id", mappedSiteIds);
              const siteById = new Map((fallbackSites || []).map((s: any) => [s.id, s]));
              stations = plantsMapping.map((pm) => {
                const s: any = siteById.get(pm.site_id);
                return {
                  plant_id: String(pm.plant_id),
                  name: s?.name || `Solis Plant ${pm.plant_id}`,
                  capacity_kwp: Number(s?.capacity_kwp || 0),
                  location: s?.location || "India",
                  timezone: s?.timezone || "Asia/Kolkata",
                };
              });
              metrics.stations_fetched = stations.length;
              console.log(`[${provider}] Recovered ${stations.length} cached station(s) from config.plants fallback.`);
            } else {
              metrics.status = "failed";
              metrics.error_message = `List stations error: ${stErr.message}`;
              metrics.error_count++;
              return { provider, metrics, updatedPlantsMapping: plantsMapping };
            }
          } else {
            metrics.status = "failed";
            metrics.error_message = `List stations error: ${stErr.message}`;
            metrics.error_count++;
            return { provider, metrics, updatedPlantsMapping: plantsMapping };
          }
        }

        const updatedPlantsMapping: Array<{ plant_id: string; site_id: string }> = [];

        // Fan out stations with provider-aware concurrency limit
        // Solis uses batch inverterDetailList + alarmList (3 API calls total), and serial station processing
        // guarantees zero concurrent burst pressure against SolisCloud's 3 req / 5s limit.
        const concurrencyLimit = (provider === "suryalogix" || provider === "suryalog" || provider === "solis") ? 1 : 6;
        await runWithConcurrency(stations, concurrencyLimit, async (station) => {
          const plantId = String(station.plant_id);
          try {
            distLock.assertActiveOwner();

            // 1. Station Mapping: Check oem_station_mappings table first
            let mappedSiteId: string | null = null;
            try {
              const { data: dbMap } = await supabase
                .from("oem_station_mappings")
                .select("site_id")
                .eq("oem", provider)
                .eq("external_station_id", plantId);
              if (dbMap && dbMap.length > 0 && dbMap[0].site_id) {
                mappedSiteId = dbMap[0].site_id;
              }
            } catch (mapErr: any) {
              console.warn(`oem_station_mappings lookup error: ${mapErr.message}`);
            }

            // 2. Fallback to plantsMapping in config
            if (!mappedSiteId) {
              for (const pm of plantsMapping) {
                if (String(pm.plant_id) === plantId) {
                  mappedSiteId = pm.site_id;
                  break;
                }
              }
            }

            let isValidMappedSite = false;
            if (mappedSiteId) {
              const { data: siteRes } = await supabase
                .from("sites")
                .select("id, name")
                .eq("id", mappedSiteId);
              if (siteRes && siteRes.length > 0) {
                isValidMappedSite = true;
              } else {
                mappedSiteId = null;
              }
            }

            // 3. Fallback to site name lookup if still unmapped
            if (!isValidMappedSite) {
              const { data: siteNameRes } = await supabase
                .from("sites")
                .select("id")
                .eq("name", station.name);
              if (siteNameRes && siteNameRes.length > 0) {
                mappedSiteId = siteNameRes[0].id;
                isValidMappedSite = true;
              }
            }

            const siteFields: Record<string, any> = {
              name: station.name,
              location: station.location,
              latitude: station.latitude ?? (station.location !== "Unknown" ? 19.0 : 0.0),
              longitude: station.longitude ?? (station.location !== "Unknown" ? 73.0 : 0.0),
              capacity_kwp: station.capacity_kwp,
              status: "active",
              timezone: station.timezone
            };
            if (station.commissioned_on) {
              siteFields.commissioned_on = station.commissioned_on;
            }

            let siteId = "";
            distLock.assertActiveOwner();

            if (isValidMappedSite && mappedSiteId) {
              await supabase.from("sites").update(siteFields).eq("id", mappedSiteId);
              siteId = mappedSiteId;
              console.log(`Updated Site ID: ${siteId} for Station '${station.name}' (${plantId})`);
            } else {
              const { data: newSite, error: newSiteErr } = await supabase
                .from("sites")
                .insert([{ ...siteFields, org_id: orgId, commissioned_on: station.commissioned_on || "2022-06-15" }])
                .select("id")
                .single();
              if (newSiteErr || !newSite) {
                throw new Error(`Failed to insert site for ${station.name}: ${newSiteErr?.message}`);
              }
              siteId = newSite.id;
              metrics.sites_upserted++;
              console.log(`Created Site ID: ${siteId} for Station '${station.name}' (${plantId})`);

              // Persist mapping in oem_station_mappings
              try {
                await supabase.from("oem_station_mappings").upsert([
                  {
                    site_id: siteId,
                    oem: provider,
                    external_station_id: plantId,
                    station_name: station.name
                  }
                ], { onConflict: "oem,external_station_id" });
              } catch (mapInsErr: any) {
                console.warn(`Failed to insert into oem_station_mappings: ${mapInsErr.message}`);
              }
            }

            updatedPlantsMapping.push({ plant_id: plantId, site_id: siteId });

            // 4. Inverters Discovery
            const devices = await adapter.listDevices(plantId);
            const serialToInvIdMap: Record<string, string> = {};
            const allSyntheticAlerts = new Set<string>();

            for (const dev of devices) {
              try {
                distLock.assertActiveOwner();

                const { data: dbInvs } = await supabase
                  .from("inverters")
                  .select("id, installed_on")
                  .eq("oem", provider)
                  .eq("oem_device_id", dev.oem_device_id);

                const invCapacity = dev.capacity_kw > 0.0 ? dev.capacity_kw : (station.capacity_kwp || 0.0);
                const invFields: Record<string, any> = {
                  site_id: siteId,
                  model: dev.model,
                  serial_number: dev.serial_number,
                  capacity_kw: invCapacity,
                  string_count: dev.string_count,
                  status: dev.status,
                  last_seen_at: dev.last_seen_at
                };

                let invId = "";
                if (dbInvs && dbInvs.length > 0) {
                  invId = dbInvs[0].id;
                  if (dev.installed_on) invFields.installed_on = dev.installed_on;
                  await supabase.from("inverters").update(invFields).eq("id", invId);
                } else {
                  invFields.oem = provider;
                  invFields.oem_device_id = dev.oem_device_id;
                  invFields.installed_on = dev.installed_on || "2022-06-15";
                  const { data: newInv, error: invErr } = await supabase
                    .from("inverters")
                    .insert([invFields])
                    .select("id")
                    .single();
                  if (invErr || !newInv) throw new Error(`Failed to insert inverter: ${invErr?.message}`);
                  invId = newInv.id;
                }

                metrics.inverters_linked++;
                serialToInvIdMap[dev.serial_number] = invId;

                // 5. Telemetry & String Telemetry
                const [telemetry, stringTelemetries] = await adapter.fetchTelemetry(dev.oem_device_id);

                if (telemetry) {
                  distLock.assertActiveOwner();

                  const { data: existingTel } = await supabase
                    .from("telemetry")
                    .select("timestamp")
                    .eq("inverter_id", invId)
                    .eq("timestamp", telemetry.timestamp);

                  if (!existingTel || existingTel.length === 0) {
                    const telPayload = {
                      inverter_id: invId,
                      timestamp: telemetry.timestamp,
                      ac_power_kw: telemetry.ac_power_kw,
                      dc_power_kw: telemetry.dc_power_kw,
                      energy_kwh: telemetry.energy_kwh,
                      efficiency_pct: telemetry.efficiency_pct,
                      temperature_c: telemetry.temperature_c,
                      daily_generation_kwh: telemetry.daily_generation_kwh,
                      total_generation_kwh: telemetry.total_generation_kwh,
                      specific_yield: (dev.capacity_kw && Number(dev.capacity_kw) > 0 && telemetry.daily_generation_kwh > 0)
                        ? Math.round((telemetry.daily_generation_kwh / Number(dev.capacity_kw)) * 100) / 100
                        : (telemetry.specific_yield || 0.0),
                      online_status: telemetry.online_status,
                      last_update: telemetry.last_update,
                      frequency_hz: telemetry.frequency_hz,
                      reactive_power_kvar: telemetry.reactive_power_kvar,
                      power_factor: telemetry.power_factor,
                      current_r_a: telemetry.current_r_a,
                      current_s_a: telemetry.current_s_a,
                      current_t_a: telemetry.current_t_a,
                      voltage_r_v: telemetry.voltage_r_v,
                      voltage_s_v: telemetry.voltage_s_v,
                      voltage_t_v: telemetry.voltage_t_v,
                      apparent_power_kva: telemetry.apparent_power_kva,
                      battery_soc_pct: telemetry.battery_soc_pct,
                      battery_soh_pct: telemetry.battery_soh_pct,
                      battery_power_kw: telemetry.battery_power_kw,
                      battery_voltage_v: telemetry.battery_voltage_v,
                      battery_current_a: telemetry.battery_current_a,
                      load_power_kw: telemetry.load_power_kw,
                      grid_purchased_today_kwh: telemetry.grid_purchased_today_kwh,
                      grid_sell_today_kwh: telemetry.grid_sell_today_kwh,
                      load_today_kwh: telemetry.load_today_kwh,
                      metrics: telemetry.metrics
                    };
                    await supabase.from("telemetry").insert([telPayload]);
                    metrics.telemetry_inserted++;
                  }
                }

                // Dynamic MPPT & String Discovery (including 30-day rolling active baselines & design overrides)
                const { data: existingStrings } = await supabase
                  .from("strings")
                  .select("*")
                  .eq("inverter_id", invId);

                const stringMap: Record<number, string> = {};
                const stringBaselinesById: Record<string, StringBaselineInfo> = {};
                let needsBaselineRefresh = false;
                const staleBaselineCutoffMs = Date.now() - 24 * 3600_000;
                for (const s of (existingStrings || [])) {
                  stringMap[s.string_index] = s.id;
                  stringBaselinesById[s.id] = s;
                  const updMs = s.baseline_updated_at ? new Date(s.baseline_updated_at).getTime() : 0;
                  if (!updMs || updMs < staleBaselineCutoffMs) {
                    needsBaselineRefresh = true;
                  }
                }

                // Seed String 1 if no strings exist
                if (Object.keys(stringMap).length === 0) {
                  const stringCap = dev.string_count > 0 ? Math.round((invCapacity / dev.string_count) * 100) / 100 : invCapacity;
                  const { data: newStr } = await supabase
                    .from("strings")
                    .insert([{
                      inverter_id: invId,
                      string_index: 1,
                      capacity_kw: stringCap,
                      status: "ok"
                    }])
                    .select("id")
                    .single();
                  if (newStr) {
                    stringMap[1] = newStr.id;
                  }
                }

                // Creation of dynamic string telemetry (UNIVERSAL across all OEMs)
                // CRITICAL: NEVER delete or drop an already-registered string when it falls to 0V/0A!
                // A blown DC fuse, open MC4 connector, or switched-off isolator drops a real string to 0V/0A
                // while sibling strings keep generating. Skip ONLY brand-new unpopulated slots never seen active.
                const stringTelemetryBatch: any[] = [];
                const seenStringIndices = new Set<number>();
                for (const st of stringTelemetries) {
                  let stringId = stringMap[st.string_index];
                  const isActive = (st.voltage_v > 10.0 && st.current_a > 0.1) || st.current_a > 0.25;

                  if (!isActive && !stringId) {
                    continue;
                  }

                  if (!stringId) {
                    const stringCap = dev.string_count > 0 ? Math.round((invCapacity / dev.string_count) * 100) / 100 : 0.0;
                    const { data: newStr } = await supabase
                      .from("strings")
                      .insert([{
                        inverter_id: invId,
                        string_index: st.string_index,
                        capacity_kw: stringCap,
                        status: "ok"
                      }])
                      .select("id")
                      .single();
                    if (newStr) {
                      stringId = newStr.id;
                      stringMap[st.string_index] = stringId;
                    }
                  }

                  if (stringId && telemetry) {
                    seenStringIndices.add(st.string_index);
                    stringTelemetryBatch.push({
                      string_id: stringId,
                      timestamp: telemetry.timestamp,
                      voltage_v: st.voltage_v,
                      current_a: st.current_a,
                      power_kw: st.power_kw,
                      status: st.status
                    });
                  }
                }

                // Universal zero-drop safeguard: if the inverter is online & generating and an adapter
                // omitted an already-registered string channel, explicitly record 0V / 0A so fault detection
                // sees the disconnect immediately across every OEM.
                if (telemetry && telemetry.online_status && stringTelemetries.length > 0) {
                  for (const [idxKey, regStringId] of Object.entries(stringMap)) {
                    const idxNum = Number(idxKey);
                    if (!seenStringIndices.has(idxNum)) {
                      const zeroEntry: NormalizedStringTelemetry = {
                        string_index: idxNum,
                        voltage_v: 0,
                        current_a: 0,
                        power_kw: 0,
                        status: "offline",
                      };
                      stringTelemetries.push(zeroEntry);
                      stringTelemetryBatch.push({
                        string_id: regStringId,
                        timestamp: telemetry.timestamp,
                        voltage_v: 0,
                        current_a: 0,
                        power_kw: 0,
                        status: "offline",
                      });
                    }
                  }
                }

                if (stringTelemetryBatch.length > 0 && telemetry) {
                  distLock.assertActiveOwner();

                  const { data: existingStrTel } = await supabase
                    .from("string_telemetry")
                    .select("string_id")
                    .eq("timestamp", telemetry.timestamp);

                  const existingSet = new Set((existingStrTel || []).map((r: any) => r.string_id));
                  const newBatch = stringTelemetryBatch.filter((b) => !existingSet.has(b.string_id));

                  if (newBatch.length > 0) {
                    await supabase.from("string_telemetry").insert(newBatch);
                    metrics.string_telemetry_inserted += newBatch.length;
                  }
                }

                // Canonical inverter communication status and hardware string preservation
                const actualTimestamp = telemetry?.timestamp || telemetry?.last_update || dev.last_seen_at;
                let calculatedStatus = dev.status || "offline";

                if (telemetry) {
                  const telDate = telemetry.timestamp ? new Date(telemetry.timestamp) : null;
                  const nowMs = Date.now();
                  const diffMins = telDate && !isNaN(telDate.getTime()) ? (nowMs - telDate.getTime()) / (1000 * 60) : 999;
                  const istHours = (new Date().getUTCHours() + 5.5) % 24;
                  const isNighttime = istHours >= 17.5 || istHours < 6.0;

                  if (diffMins >= 14 * 60) {
                    calculatedStatus = "offline";
                  } else if (diffMins <= 120 && telemetry.ac_power_kw > 0.05) {
                    calculatedStatus = "online";
                  } else if (isNighttime) {
                    calculatedStatus = dev.status === "fault" ? "fault" : "standby";
                  } else if (dev.status === "fault") {
                    calculatedStatus = "fault";
                  } else if (diffMins > 120) {
                    calculatedStatus = "offline";
                  } else if (telemetry.online_status === false || dev.status === "offline") {
                    calculatedStatus = "offline";
                  } else {
                    calculatedStatus = "standby";
                  }
                }

                const finalStringCount = provider === "solis"
                  ? Math.max(Object.keys(stringMap).length, 1)
                  : Math.max(dev.string_count || 0, Object.keys(stringMap).length, 1);
                const updatePayload: Record<string, any> = {
                  string_count: finalStringCount,
                  status: calculatedStatus
                };

                if (actualTimestamp) {
                  updatePayload.last_seen_at = actualTimestamp;
                }

                await supabase.from("inverters").update(updatePayload).eq("id", invId);

                // Off-peak daily rolling refresh of 30-day active baselines (only once per night 01:00-04:00 IST,
                // never during daytime user traffic, so Postgres stays fast and responsive)
                const allRegStrIds = Object.values(stringMap);
                const nowIstHour = (new Date().getUTCHours() + 5.5) % 24;
                const isOffPeakNight = nowIstHour >= 1.0 && nowIstHour < 4.0;
                if (isOffPeakNight && needsBaselineRefresh && allRegStrIds.length > 0) {
                  try {
                    await supabase.rpc("refresh_string_30d_baselines", { p_string_ids: allRegStrIds });
                  } catch (blErr: any) {
                    console.warn(`[StringBaselines] Non-blocking refresh warning for ${invId}: ${blErr?.message || blErr}`);
                  }
                }

                // Synthetic String Deviation & Disconnection Analysis
                const synthAlerts = await analyzeStringsForAnomalies(
                  supabase,
                  invId,
                  siteId,
                  orgId,
                  stringTelemetries,
                  telemetry,
                  provider,
                  distLock,
                  stringMap,
                  stringBaselinesById
                );
                for (const sa of synthAlerts) {
                  allSyntheticAlerts.add(sa);
                }

              } catch (invErr: any) {
                console.error(`Error syncing inverter ${dev.serial_number}: ${invErr.message}`);
                metrics.error_count++;
              }
            }

            // 6. Sync Alerts for the plant
            const alerts = await adapter.fetchAlerts(plantId);
            if (alerts === null) {
              console.warn(`[Alert Sync] Received null response for plant ${plantId}. Skipping resolution.`);
            } else {
              const activeAlertKeys = new Set<string>(allSyntheticAlerts);

              for (const alert of alerts) {
                try {
                  let deviceSn: string | null = null;
                  if (alert.description.includes("(Device SN: ")) {
                    deviceSn = alert.description.split("(Device SN: ")[1].split(")")[0];
                  }

                  const invId = deviceSn ? (serialToInvIdMap[deviceSn] || null) : null;
                  const key = `${alert.code}:${invId || ""}`;
                  activeAlertKeys.add(key);

                  const query = supabase
                    .from("alerts")
                    .select("id")
                    .eq("code", alert.code)
                    .eq("status", "open")
                    .eq("site_id", siteId);

                  if (invId) {
                    query.eq("inverter_id", invId);
                  } else {
                    query.is("inverter_id", null);
                  }

                  const { data: existingAlerts } = await query;
                  if (!existingAlerts || existingAlerts.length === 0) {
                    distLock.assertActiveOwner();

                    const translated = translateAlert(alert.oem, alert.alarm_code, alert.title);
                    const { data: insertedAlert } = await supabase.from("alerts").insert([{
                      org_id: orgId,
                      site_id: siteId,
                      inverter_id: invId,
                      code: alert.code,
                      title: translated.title,
                      description: alert.description + (translated.description ? ` - ${translated.description}` : ""),
                      severity: translated.severity,
                      status: "open",
                      triggered_at: alert.triggered_at,
                      oem: alert.oem,
                      alarm_code: alert.alarm_code,
                      category: translated.category,
                      is_auto_resolvable: translated.is_auto_resolvable,
                      requires_technician: translated.requires_technician,
                      recommended_action: translated.recommended_action
                    }]).select("*").single();
                    if (insertedAlert) {
                      await ensureSeniorTicketForAlert(supabase, insertedAlert);
                    }
                    metrics.alerts_processed++;
                  }
                } catch (alErr: any) {
                  console.error(`Error syncing alert code ${alert.code}: ${alErr.message}`);
                  metrics.error_count++;
                }
              }

              // Auto-resolve inactive alerts
              try {
                const { data: dbOpenAlerts } = await supabase
                  .from("alerts")
                  .select("id, code, alarm_code, inverter_id")
                  .eq("site_id", siteId)
                  .eq("status", "open");

                for (const dbAlert of (dbOpenAlerts || [])) {
                  const codeKey = `${dbAlert.code}:${dbAlert.inverter_id || ""}`;
                  const alarmCodeKey = `${dbAlert.alarm_code || dbAlert.code}:${dbAlert.inverter_id || ""}`;
                  if (!activeAlertKeys.has(codeKey) && !activeAlertKeys.has(alarmCodeKey)) {
                    distLock.assertActiveOwner();

                    await supabase
                      .from("alerts")
                      .update({
                        status: "resolved",
                        resolved_at: new Date().toISOString()
                      })
                      .eq("id", dbAlert.id);
                  }
                }
              } catch (resErr: any) {
                console.error(`Error auto-resolving alerts for site ${siteId}: ${resErr.message}`);
                metrics.error_count++;
              }
            }

            // 7. Auto-Backfill Check: If station is newly discovered or not yet historically backfilled
            try {
              const { data: mapData } = await supabase
                .from("oem_station_mappings")
                .select("id, metadata")
                .eq("oem", provider)
                .eq("external_station_id", plantId)
                .maybeSingle();

              const bfStatus = mapData?.metadata?.historical_backfill?.status;
              if (mapData && (!bfStatus || bfStatus !== "completed")) {
                await autoBackfillStation(supabase, provider, plantId, siteId, station, serialToInvIdMap, mapData.id, mapData.metadata || {});
              }
            } catch (bfErr: any) {
              console.warn(`[Auto-Backfill Check] Non-blocking warning for ${station.name}: ${bfErr.message}`);
            }

          } catch (stnErr: any) {
            console.error(`Error syncing station ${station.name}: ${stnErr.message}`);
            metrics.error_count++;
          }
        });

        // Persist updated plants config (and any refreshed OAuth token) in oem_integrations
        try {
          const nextConfig: Record<string, any> = {
            ...config,
            plants: updatedPlantsMapping.length > 0 ? updatedPlantsMapping : plantsMapping,
          };
          if (adapter instanceof FestonAdapter) {
            const refreshedToken = adapter.getRefreshedToken();
            if (refreshedToken) {
              nextConfig.access_token = refreshedToken;
              console.log(`[Feston] Persisting newly refreshed 60-day SolarOS token to oem_integrations.`);
            }
          }
          await supabase
            .from("oem_integrations")
            .update({
              config: nextConfig,
              last_sync_at: new Date().toISOString()
            })
            .eq("id", integ.id);
        } catch (confErr: any) {
          console.warn(`Failed to update integration ${integ.id} config: ${confErr.message}`);
        }

        if (metrics.error_count > 0 && metrics.stations_fetched > 0) {
          metrics.status = "partial_success";
        }

      } catch (oemErr: any) {
        console.error(`Critical error syncing OEM ${provider}: ${oemErr.message}`);
        metrics.status = "failed";
        metrics.error_message = oemErr.message;
        metrics.error_count++;
      }

      return { provider, metrics, updatedPlantsMapping: plantsMapping };
    });

    const settledResults = await Promise.allSettled(syncTasks);

    for (const res of settledResults) {
      if (res.status === "fulfilled") {
        const { provider, metrics } = res.value;
        oemResults[provider] = metrics;
        totalStationsFetched += metrics.stations_fetched;
        totalSitesUpserted += metrics.sites_upserted;
        totalInvertersLinked += metrics.inverters_linked;
        totalTelemetryInserted += metrics.telemetry_inserted;
        totalStringTelemetryInserted += metrics.string_telemetry_inserted;
        totalAlertsProcessed += metrics.alerts_processed;
        totalErrorCount += metrics.error_count;
      } else {
        totalErrorCount++;
        console.error(`Settled promise error: ${res.reason}`);
      }
    }

    const durationSeconds = (Date.now() - startedAt.getTime()) / 1000;
    const allStatuses = Object.values(oemResults).map((m) => m.status);
    let finalStatus: "success" | "partial_success" | "failed" = "success";

    if (allStatuses.length === 0 || allStatuses.every((s) => s === "failed")) {
      finalStatus = "failed";
    } else if (allStatuses.some((s) => s === "failed" || s === "partial_success") || totalErrorCount > 0) {
      finalStatus = "partial_success";
    }

    const oemErrorSummary = Object.entries(oemResults)
      .filter(([, m]) => m.error_message)
      .map(([p, m]) => `${p}: ${m.error_message}`)
      .join(" | ") || null;

    if (syncRunId) {
      await supabase
        .from("sync_runs")
        .update({
          status: finalStatus,
          completed_at: new Date().toISOString(),
          sites_processed: totalStationsFetched,
          inverters_processed: totalInvertersLinked,
          telemetry_records: totalTelemetryInserted,
          string_records: totalStringTelemetryInserted,
          alerts_processed: totalAlertsProcessed,
          error_count: totalErrorCount,
          error_message: oemErrorSummary,
          duration_seconds: durationSeconds
        })
        .eq("id", syncRunId);
    }

    console.log(`Multi-OEM sync completed in ${durationSeconds.toFixed(1)}s with status: ${finalStatus}`);

    return {
      status: finalStatus,
      duration_seconds: durationSeconds,
      sites_processed: totalStationsFetched,
      inverters_processed: totalInvertersLinked,
      telemetry_records: totalTelemetryInserted,
      string_records: totalStringTelemetryInserted,
      alerts_processed: totalAlertsProcessed,
      error_count: totalErrorCount,
      oem_metrics: oemResults
    };

  } catch (fatalErr: any) {
    console.error(`Fatal error in pollAndSyncAll: ${fatalErr.message}`);
    const durationSeconds = (Date.now() - startedAt.getTime()) / 1000;

    if (syncRunId) {
      try {
        await supabase
          .from("sync_runs")
          .update({
            status: "failed",
            completed_at: new Date().toISOString(),
            error_message: fatalErr.message,
            error_count: totalErrorCount + 1,
            duration_seconds: durationSeconds
          })
          .eq("id", syncRunId);
      } catch (logErr: any) {
        console.error(`Failed to update fatal sync_runs error: ${logErr.message}`);
      }
    }

    return { status: "failed", error: fatalErr.message, duration_seconds: durationSeconds };

  } finally {
    // 5. Always release distributed lock
    try {
      await distLock.release();
    } catch (relErr: any) {
      console.error(`Failed to release distributed lock: ${relErr.message}`);
    }
  }
}
