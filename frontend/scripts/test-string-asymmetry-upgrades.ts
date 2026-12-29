/**
 * Verification Suite: Technical Intelligence Asymmetry & Physics Upgrades (1–4)
 *
 * Run with: npx tsx scripts/test-string-asymmetry-upgrades.ts
 */

import assert from "node:assert/strict";
import {
  analyzeStringAnomalies,
  type StringMeta,
  type StringTelemetryPoint,
} from "../lib/string-anomaly-engine";

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  PASS  ${name}`);
    passed++;
  } catch (err: any) {
    console.error(`  FAIL  ${name}\n        ${err?.message || err}`);
    failed++;
  }
}

const SITE = { id: "site-maxima", name: "Maxima CHS", grid_tariff_inr_per_kwh: 8.5 };
const INV = {
  id: "inv-1",
  site_id: SITE.id,
  serial_number: "MAXIMA-INV-1",
  capacity_kw: 50,
  status: "online",
  last_seen_at: new Date().toISOString(),
};

function makeSeries(
  rows: Array<{ string_id: string; current_a: number; voltage_v: number }>,
  intervals = 6,
  baseIso = "2026-12-28T06:00:00.000Z" // 11:30 IST (peak sun)
): StringTelemetryPoint[] {
  const pts: StringTelemetryPoint[] = [];
  const startMs = new Date(baseIso).getTime();
  for (let i = 0; i < intervals; i++) {
    const ts = new Date(startMs + i * 15 * 60_000).toISOString();
    for (const r of rows) {
      pts.push({
        string_id: r.string_id,
        timestamp: ts,
        current_a: r.current_a,
        voltage_v: r.voltage_v,
        power_kw: Math.round(((r.current_a * r.voltage_v) / 1000) * 1000) / 1000,
      });
    }
  }
  return pts;
}

console.log("\n=== Upgrade 1: Decoupled voltage_droop ===");

test("Shorter series string (Maxima #4 at 415V vs 590V peers, matching 30d 418V baseline) emits ZERO voltage_droop", () => {
  const strings: StringMeta[] = [
    { id: "s1", inverter_id: INV.id, string_index: 1, historical_baseline_current_a: 8.5, historical_baseline_voltage_v: 590, historical_p90_current_a: 9.2 },
    { id: "s2", inverter_id: INV.id, string_index: 2, historical_baseline_current_a: 8.6, historical_baseline_voltage_v: 592, historical_p90_current_a: 9.3 },
    { id: "s3", inverter_id: INV.id, string_index: 3, historical_baseline_current_a: 8.4, historical_baseline_voltage_v: 588, historical_p90_current_a: 9.1 },
    { id: "s4", inverter_id: INV.id, string_index: 4, historical_baseline_current_a: 8.5, historical_baseline_voltage_v: 418, historical_p90_current_a: 9.2 },
  ];
  const tel = makeSeries([
    { string_id: "s1", current_a: 8.5, voltage_v: 590 },
    { string_id: "s2", current_a: 8.6, voltage_v: 592 },
    { string_id: "s3", current_a: 8.4, voltage_v: 588 },
    { string_id: "s4", current_a: 8.5, voltage_v: 415 },
  ]);
  const res = analyzeStringAnomalies(tel, strings, [INV], [SITE]);
  assert.equal(res.filter((a) => a.type === "voltage_droop").length, 0);
});

test("True self-baseline voltage droop on String #4 (418V -> 325V while peers stay 588V) DOES emit voltage_droop", () => {
  const strings: StringMeta[] = [
    { id: "s1", inverter_id: INV.id, string_index: 1, historical_baseline_current_a: 8.5, historical_baseline_voltage_v: 590, historical_p90_current_a: 9.2 },
    { id: "s2", inverter_id: INV.id, string_index: 2, historical_baseline_current_a: 8.6, historical_baseline_voltage_v: 592, historical_p90_current_a: 9.3 },
    { id: "s3", inverter_id: INV.id, string_index: 3, historical_baseline_current_a: 8.4, historical_baseline_voltage_v: 588, historical_p90_current_a: 9.1 },
    { id: "s4", inverter_id: INV.id, string_index: 4, historical_baseline_current_a: 8.5, historical_baseline_voltage_v: 418, historical_p90_current_a: 9.2 },
  ];
  const tel = makeSeries([
    { string_id: "s1", current_a: 8.5, voltage_v: 588 },
    { string_id: "s2", current_a: 8.6, voltage_v: 590 },
    { string_id: "s3", current_a: 8.4, voltage_v: 586 },
    { string_id: "s4", current_a: 8.5, voltage_v: 325 },
  ]);
  const res = analyzeStringAnomalies(tel, strings, [INV], [SITE]);
  const droop = res.find((a) => a.string_id === "s4" && a.type === "voltage_droop");
  assert.ok(droop, "Expected voltage_droop for genuine self-baseline drop");
});

test("Uniform high-temperature voltage dip across ALL strings (-13% everywhere) is suppressed by peer temperature sanity check", () => {
  const strings: StringMeta[] = [
    { id: "s1", inverter_id: INV.id, string_index: 1, historical_baseline_current_a: 8.5, historical_baseline_voltage_v: 590, historical_p90_current_a: 9.2 },
    { id: "s2", inverter_id: INV.id, string_index: 2, historical_baseline_current_a: 8.6, historical_baseline_voltage_v: 590, historical_p90_current_a: 9.3 },
    { id: "s3", inverter_id: INV.id, string_index: 3, historical_baseline_current_a: 8.4, historical_baseline_voltage_v: 590, historical_p90_current_a: 9.1 },
    { id: "s4", inverter_id: INV.id, string_index: 4, historical_baseline_current_a: 8.5, historical_baseline_voltage_v: 418, historical_p90_current_a: 9.2 },
  ];
  const tel = makeSeries([
    { string_id: "s1", current_a: 8.5, voltage_v: 513 },
    { string_id: "s2", current_a: 8.6, voltage_v: 513 },
    { string_id: "s3", current_a: 8.4, voltage_v: 513 },
    { string_id: "s4", current_a: 8.5, voltage_v: 363 },
  ]);
  const res = analyzeStringAnomalies(tel, strings, [INV], [SITE]);
  assert.equal(res.filter((a) => a.type === "voltage_droop").length, 0);
});

test("Severe voltage collapse (<150V and <0.40 * histVoltage) still triggers critical voltage_droop immediately", () => {
  const strings: StringMeta[] = [
    { id: "s1", inverter_id: INV.id, string_index: 1, historical_baseline_current_a: 8.5, historical_baseline_voltage_v: 590, historical_p90_current_a: 9.2 },
    { id: "s2", inverter_id: INV.id, string_index: 2, historical_baseline_current_a: 8.6, historical_baseline_voltage_v: 590, historical_p90_current_a: 9.3 },
    { id: "s3", inverter_id: INV.id, string_index: 3, historical_baseline_current_a: 8.5, historical_baseline_voltage_v: 418, historical_p90_current_a: 9.2 },
  ];
  const tel = makeSeries([
    { string_id: "s1", current_a: 8.5, voltage_v: 590 },
    { string_id: "s2", current_a: 8.6, voltage_v: 590 },
    { string_id: "s3", current_a: 8.2, voltage_v: 95 },
  ]);
  const res = analyzeStringAnomalies(tel, strings, [INV], [SITE]);
  const collapse = res.find((a) => a.string_id === "s3" && a.type === "voltage_droop");
  assert.ok(collapse && collapse.severity === "critical");
});

console.log("\n=== Upgrade 2: Cloudy-Day 1P-vs-2P Normalization ===");

test("Cloudy day 1P string (P90 5.4A < 6.5A, 575V) among 2P siblings (P90 11.0A, 580V) is normalized x2.0 -> ZERO false faults", () => {
  const strings: StringMeta[] = [
    { id: "p1", inverter_id: INV.id, string_index: 1, historical_baseline_current_a: 10.2, historical_baseline_voltage_v: 580, historical_p90_current_a: 11.0 },
    { id: "p2", inverter_id: INV.id, string_index: 2, historical_baseline_current_a: 10.4, historical_baseline_voltage_v: 582, historical_p90_current_a: 11.2 },
    { id: "p3", inverter_id: INV.id, string_index: 3, historical_baseline_current_a: 10.1, historical_baseline_voltage_v: 579, historical_p90_current_a: 10.9 },
    { id: "s1p", inverter_id: INV.id, string_index: 4, historical_baseline_current_a: 5.1, historical_baseline_voltage_v: 576, historical_p90_current_a: 5.4 },
  ];
  const tel = makeSeries([
    { string_id: "p1", current_a: 10.2, voltage_v: 580 },
    { string_id: "p2", current_a: 10.4, voltage_v: 582 },
    { string_id: "p3", current_a: 10.1, voltage_v: 579 },
    { string_id: "s1p", current_a: 5.1, voltage_v: 576 },
  ]);
  const res = analyzeStringAnomalies(tel, strings, [INV], [SITE]);
  assert.equal(res.length, 0);
});

test("Real fault on cloudy-day 1P string (drops to 2.8A vs 5.1A baseline) flags sustained_underperformance with 1P label", () => {
  const strings: StringMeta[] = [
    { id: "p1", inverter_id: INV.id, string_index: 1, historical_baseline_current_a: 10.2, historical_baseline_voltage_v: 580, historical_p90_current_a: 11.0 },
    { id: "p2", inverter_id: INV.id, string_index: 2, historical_baseline_current_a: 10.4, historical_baseline_voltage_v: 582, historical_p90_current_a: 11.2 },
    { id: "p3", inverter_id: INV.id, string_index: 3, historical_baseline_current_a: 10.1, historical_baseline_voltage_v: 579, historical_p90_current_a: 10.9 },
    { id: "s1p", inverter_id: INV.id, string_index: 4, historical_baseline_current_a: 5.1, historical_baseline_voltage_v: 576, historical_p90_current_a: 5.4 },
  ];
  const tel = makeSeries([
    { string_id: "p1", current_a: 10.2, voltage_v: 580 },
    { string_id: "p2", current_a: 10.4, voltage_v: 582 },
    { string_id: "p3", current_a: 10.1, voltage_v: 579 },
    { string_id: "s1p", current_a: 2.8, voltage_v: 574 },
  ]);
  const res = analyzeStringAnomalies(tel, strings, [INV], [SITE]);
  const anom = res.find((a) => a.string_id === "s1p" && a.type === "sustained_underperformance");
  assert.ok(anom, "Expected sustained_underperformance on degraded 1P string");
  assert.equal(anom?.is_single_1p_among_2p, true);
  assert.equal(anom?.topology_label, "1P Single String (vs 2P Peers)");
});

console.log("\n=== Upgrade 3: Chronic Design Asymmetry Guardrail ===");

test("Chronically asymmetric 0.70x string (stable within +/-10% matching 30d baseline) emits ZERO anomalies", () => {
  const strings: StringMeta[] = [
    { id: "a1", inverter_id: INV.id, string_index: 1, historical_baseline_current_a: 10.0, historical_baseline_voltage_v: 580, historical_p90_current_a: 10.5 },
    { id: "a2", inverter_id: INV.id, string_index: 2, historical_baseline_current_a: 10.1, historical_baseline_voltage_v: 582, historical_p90_current_a: 10.6 },
    { id: "a3", inverter_id: INV.id, string_index: 3, historical_baseline_current_a: 9.9, historical_baseline_voltage_v: 578, historical_p90_current_a: 10.4 },
    { id: "asym", inverter_id: INV.id, string_index: 4, historical_baseline_current_a: 7.0, historical_baseline_voltage_v: 575, historical_p90_current_a: 7.3 },
  ];
  const tel = makeSeries([
    { string_id: "a1", current_a: 10.0, voltage_v: 580 },
    { string_id: "a2", current_a: 10.1, voltage_v: 582 },
    { string_id: "a3", current_a: 9.9, voltage_v: 578 },
    { string_id: "asym", current_a: 7.0, voltage_v: 575 },
  ], 8);
  const res = analyzeStringAnomalies(tel, strings, [INV], [SITE]);
  assert.equal(res.length, 0);
});

test("Asymmetric 0.70x string that degrades >= 20% below its OWN 30d self-baseline (7.0A -> 4.8A) DOES trigger", () => {
  const strings: StringMeta[] = [
    { id: "a1", inverter_id: INV.id, string_index: 1, historical_baseline_current_a: 10.0, historical_baseline_voltage_v: 580, historical_p90_current_a: 10.5 },
    { id: "a2", inverter_id: INV.id, string_index: 2, historical_baseline_current_a: 10.1, historical_baseline_voltage_v: 582, historical_p90_current_a: 10.6 },
    { id: "a3", inverter_id: INV.id, string_index: 3, historical_baseline_current_a: 9.9, historical_baseline_voltage_v: 578, historical_p90_current_a: 10.4 },
    { id: "asym", inverter_id: INV.id, string_index: 4, historical_baseline_current_a: 7.0, historical_baseline_voltage_v: 575, historical_p90_current_a: 7.3 },
  ];
  const tel = makeSeries([
    { string_id: "a1", current_a: 10.0, voltage_v: 580 },
    { string_id: "a2", current_a: 10.1, voltage_v: 582 },
    { string_id: "a3", current_a: 9.9, voltage_v: 578 },
    { string_id: "asym", current_a: 4.8, voltage_v: 575 },
  ], 6);
  const res = analyzeStringAnomalies(tel, strings, [INV], [SITE]);
  assert.ok(res.some((a) => a.string_id === "asym" && a.type === "sustained_underperformance"));
});

console.log("\n=== Upgrade 4: Technician Normal Design Override ===");

test("Calibrated string (design_baseline_override=true) operating at 0.50x current & 0.70x voltage emits ZERO anomalies", () => {
  const strings: StringMeta[] = [
    { id: "c1", inverter_id: INV.id, string_index: 1, historical_baseline_current_a: 10.0, historical_baseline_voltage_v: 590, historical_p90_current_a: 10.5 },
    { id: "c2", inverter_id: INV.id, string_index: 2, historical_baseline_current_a: 10.0, historical_baseline_voltage_v: 590, historical_p90_current_a: 10.5 },
    {
      id: "cal",
      inverter_id: INV.id,
      string_index: 3,
      historical_baseline_current_a: 5.0,
      historical_baseline_voltage_v: 415,
      historical_p90_current_a: 5.3,
      design_baseline_override: true,
      expected_current_ratio: 0.5,
      expected_voltage_ratio: 0.7,
    },
  ];
  const tel = makeSeries([
    { string_id: "c1", current_a: 10.0, voltage_v: 590 },
    { string_id: "c2", current_a: 10.0, voltage_v: 590 },
    { string_id: "cal", current_a: 5.0, voltage_v: 415 },
  ]);
  const res = analyzeStringAnomalies(tel, strings, [INV], [SITE]);
  assert.equal(res.length, 0);
});

test("Calibrated string still flags when it degrades >= 20% below its own 30d baseline (5.0A -> 3.2A)", () => {
  const strings: StringMeta[] = [
    { id: "c1", inverter_id: INV.id, string_index: 1, historical_baseline_current_a: 10.0, historical_baseline_voltage_v: 590, historical_p90_current_a: 10.5 },
    { id: "c2", inverter_id: INV.id, string_index: 2, historical_baseline_current_a: 10.0, historical_baseline_voltage_v: 590, historical_p90_current_a: 10.5 },
    {
      id: "cal",
      inverter_id: INV.id,
      string_index: 3,
      historical_baseline_current_a: 5.0,
      historical_baseline_voltage_v: 415,
      historical_p90_current_a: 5.3,
      design_baseline_override: true,
      expected_current_ratio: 0.5,
      expected_voltage_ratio: 0.7,
    },
  ];
  const tel = makeSeries([
    { string_id: "c1", current_a: 10.0, voltage_v: 590 },
    { string_id: "c2", current_a: 10.0, voltage_v: 590 },
    { string_id: "cal", current_a: 3.2, voltage_v: 415 },
  ]);
  const res = analyzeStringAnomalies(tel, strings, [INV], [SITE]);
  assert.ok(res.some((a) => a.string_id === "cal" && a.type === "sustained_underperformance"));
});

console.log("\n=== Refinement 1 & 2: Sensor Bleed (0.8A) & Inverter-Wide Zero-Export Load-Following ===");

test("Rule 1: Curtailed MPPT reading 0.6A sensor bleed with healthy V_dc (580V vs 590V baseline) classifies as mppt_curtailed (NOT sustained_underperformance)", () => {
  const strings: StringMeta[] = [
    { id: "b1", inverter_id: INV.id, string_index: 1, historical_baseline_current_a: 9.0, historical_baseline_voltage_v: 590, historical_p90_current_a: 10.0 },
    { id: "b2", inverter_id: INV.id, string_index: 2, historical_baseline_current_a: 9.1, historical_baseline_voltage_v: 592, historical_p90_current_a: 10.1 },
    { id: "b3", inverter_id: INV.id, string_index: 3, historical_baseline_current_a: 8.9, historical_baseline_voltage_v: 590, historical_p90_current_a: 9.9 },
  ];
  const tel = makeSeries([
    { string_id: "b1", current_a: 9.0, voltage_v: 590 },
    { string_id: "b2", current_a: 9.1, voltage_v: 592 },
    { string_id: "b3", current_a: 0.6, voltage_v: 580 }, // 0.6A parasitic bleed, healthy V_dc (>= 0.85 * 590 = 501.5V)
  ], 6);
  const res = analyzeStringAnomalies(tel, strings, [INV], [SITE]);
  const anom = res.find((a) => a.string_id === "b3");
  assert.ok(anom, "Expected mppt_curtailed anomaly for curtailed bleed channel");
  assert.equal(anom?.type, "mppt_curtailed");
  assert.equal(anom?.severity, "low");
  assert.equal(anom?.requires_technician, false);
});

test("Rule 1 negative: Blown fuse / open circuit (I=0.1A, collapsed V=40V) still triggers critical string_disconnected", () => {
  const strings: StringMeta[] = [
    { id: "d1", inverter_id: INV.id, string_index: 1, historical_baseline_current_a: 9.0, historical_baseline_voltage_v: 590, historical_p90_current_a: 10.0 },
    { id: "d2", inverter_id: INV.id, string_index: 2, historical_baseline_current_a: 9.1, historical_baseline_voltage_v: 592, historical_p90_current_a: 10.1 },
    { id: "d3", inverter_id: INV.id, string_index: 3, historical_baseline_current_a: 8.9, historical_baseline_voltage_v: 590, historical_p90_current_a: 9.9 },
  ];
  const tel = makeSeries([
    { string_id: "d1", current_a: 9.0, voltage_v: 590 },
    { string_id: "d2", current_a: 9.1, voltage_v: 592 },
    { string_id: "d3", current_a: 0.1, voltage_v: 40 },
  ], 5);
  const res = analyzeStringAnomalies(tel, strings, [INV], [SITE]);
  const anom = res.find((a) => a.string_id === "d3");
  assert.ok(anom, "Expected string_disconnected for 0.1A / 40V collapsed string");
  assert.equal(anom?.type, "string_disconnected");
  assert.equal(anom?.severity, "critical");
  assert.equal(anom?.requires_technician, true);
});

test("Rule 2: Inverter-wide Zero-Export Load-Following classifies sibling sitting at 0.95A (healthy V_dc) as mppt_curtailed when another sibling sawtoothed <=0.5A -> >=4.0A twice in 24h", () => {
  const strings: StringMeta[] = [
    { id: "z1", inverter_id: INV.id, string_index: 1, historical_baseline_current_a: 9.5, historical_baseline_voltage_v: 590, historical_p90_current_a: 10.5 },
    { id: "z2", inverter_id: INV.id, string_index: 2, historical_baseline_current_a: 9.4, historical_baseline_voltage_v: 590, historical_p90_current_a: 10.4 },
    { id: "z3", inverter_id: INV.id, string_index: 3, historical_baseline_current_a: 9.2, historical_baseline_voltage_v: 590, historical_p90_current_a: 10.2 },
  ];
  // Build 10 15-min intervals (10:00 -> 12:15 IST):
  // z1 cycles 8.5 -> 0.3 -> 8.8 -> 0.2 -> 9.0 (2 export sawtooth cycles >= 4.0A!)
  // z2 stays active at ~9.0A
  // z3 sits idle at 0.95A bleed with healthy 585V throughout
  const z1Pattern = [8.5, 0.3, 8.8, 0.2, 9.0, 9.1, 9.2, 9.0, 8.9, 9.1];
  const startMs = new Date("2026-12-28T04:30:00.000Z").getTime(); // 10:00 IST
  const tel: StringTelemetryPoint[] = [];
  for (let i = 0; i < z1Pattern.length; i++) {
    const ts = new Date(startMs + i * 15 * 60_000).toISOString();
    tel.push(
      { string_id: "z1", timestamp: ts, current_a: z1Pattern[i], voltage_v: 590, power_kw: (z1Pattern[i] * 590) / 1000 },
      { string_id: "z2", timestamp: ts, current_a: 9.2, voltage_v: 590, power_kw: (9.2 * 590) / 1000 },
      { string_id: "z3", timestamp: ts, current_a: 0.95, voltage_v: 585, power_kw: (0.95 * 585) / 1000 }
    );
  }
  const res = analyzeStringAnomalies(tel, strings, [INV], [SITE]);
  const anom = res.find((a) => a.string_id === "z3");
  assert.ok(anom, "Expected mppt_curtailed on sibling z3 during Zero-Export Load-Following");
  assert.equal(anom?.type, "mppt_curtailed");
  assert.equal(anom?.severity, "low");
  assert.equal(anom?.requires_technician, false);
});

test("Rule 2 negative: Without inverter-wide sawtooth hunting, a string stuck at 0.95A still flags sustained_underperformance", () => {
  const strings: StringMeta[] = [
    { id: "n1", inverter_id: INV.id, string_index: 1, historical_baseline_current_a: 9.5, historical_baseline_voltage_v: 590, historical_p90_current_a: 10.5 },
    { id: "n2", inverter_id: INV.id, string_index: 2, historical_baseline_current_a: 9.4, historical_baseline_voltage_v: 590, historical_p90_current_a: 10.4 },
    { id: "n3", inverter_id: INV.id, string_index: 3, historical_baseline_current_a: 9.2, historical_baseline_voltage_v: 590, historical_p90_current_a: 10.2 },
  ];
  const tel = makeSeries([
    { string_id: "n1", current_a: 9.5, voltage_v: 590 },
    { string_id: "n2", current_a: 9.4, voltage_v: 590 },
    { string_id: "n3", current_a: 0.95, voltage_v: 585 },
  ], 6);
  const res = analyzeStringAnomalies(tel, strings, [INV], [SITE]);
  const anom = res.find((a) => a.string_id === "n3");
  assert.ok(anom, "Expected sustained_underperformance when no sibling sawtooth exists");
  assert.equal(anom?.type, "sustained_underperformance");
});

test("Refinement 1: Late-afternoon drop (>= 14:30 IST) after tracking within ±15% during 10:00–14:30 IST classifies as late_afternoon_shadow (info, MONITOR)", () => {
  const strings: StringMeta[] = [
    { id: "la1", inverter_id: INV.id, string_index: 1, historical_baseline_current_a: 9.0, historical_baseline_voltage_v: 590, historical_p90_current_a: 10.0 },
    { id: "la2", inverter_id: INV.id, string_index: 2, historical_baseline_current_a: 9.1, historical_baseline_voltage_v: 592, historical_p90_current_a: 10.1 },
    { id: "la3", inverter_id: INV.id, string_index: 3, historical_baseline_current_a: 8.9, historical_baseline_voltage_v: 590, historical_p90_current_a: 9.9 },
  ];
  const tel: StringTelemetryPoint[] = [];
  // Peak solar 11:00–13:00 IST (05:30–07:30 UTC): all 3 strings track ~9.0A (within ±15%)
  const peakStart = new Date("2026-12-28T05:30:00.000Z").getTime();
  for (let i = 0; i < 6; i++) {
    const ts = new Date(peakStart + i * 15 * 60_000).toISOString();
    tel.push(
      { string_id: "la1", timestamp: ts, current_a: 9.0, voltage_v: 590, power_kw: 5.31 },
      { string_id: "la2", timestamp: ts, current_a: 9.1, voltage_v: 592, power_kw: 5.39 },
      { string_id: "la3", timestamp: ts, current_a: 8.8, voltage_v: 590, power_kw: 5.19 }
    );
  }
  // Late afternoon 14:45–16:00 IST (09:15–10:30 UTC): la3 drops to 3.0A due to parapet shadow without recovering
  const pmStart = new Date("2026-12-28T09:15:00.000Z").getTime();
  for (let i = 0; i < 6; i++) {
    const ts = new Date(pmStart + i * 15 * 60_000).toISOString();
    tel.push(
      { string_id: "la1", timestamp: ts, current_a: 7.2, voltage_v: 585, power_kw: 4.21 },
      { string_id: "la2", timestamp: ts, current_a: 7.1, voltage_v: 585, power_kw: 4.15 },
      { string_id: "la3", timestamp: ts, current_a: 2.8, voltage_v: 560, power_kw: 1.57 }
    );
  }
  const res = analyzeStringAnomalies(tel, strings, [INV], [SITE]);
  const anom = res.find((a) => a.string_id === "la3");
  assert.ok(anom, "Expected late_afternoon_shadow on la3");
  assert.equal(anom?.type, "late_afternoon_shadow");
  assert.equal(anom?.severity, "info");
  assert.equal(anom?.action_recommendation, "MONITOR");
  assert.equal(anom?.requires_technician, false);
});

test("Refinement 1 negative: Collapsed voltage (<= 50V / 0.1A) after 14:30 IST still flags string_disconnected (critical)", () => {
  const strings: StringMeta[] = [
    { id: "lc1", inverter_id: INV.id, string_index: 1, historical_baseline_current_a: 9.0, historical_baseline_voltage_v: 590, historical_p90_current_a: 10.0 },
    { id: "lc2", inverter_id: INV.id, string_index: 2, historical_baseline_current_a: 9.1, historical_baseline_voltage_v: 592, historical_p90_current_a: 10.1 },
    { id: "lc3", inverter_id: INV.id, string_index: 3, historical_baseline_current_a: 8.9, historical_baseline_voltage_v: 590, historical_p90_current_a: 9.9 },
  ];
  const tel: StringTelemetryPoint[] = [];
  const peakStart = new Date("2026-12-28T05:30:00.000Z").getTime();
  for (let i = 0; i < 4; i++) {
    const ts = new Date(peakStart + i * 15 * 60_000).toISOString();
    tel.push(
      { string_id: "lc1", timestamp: ts, current_a: 9.0, voltage_v: 590, power_kw: 5.31 },
      { string_id: "lc2", timestamp: ts, current_a: 9.1, voltage_v: 592, power_kw: 5.39 },
      { string_id: "lc3", timestamp: ts, current_a: 8.9, voltage_v: 590, power_kw: 5.25 }
    );
  }
  const pmStart = new Date("2026-12-28T09:15:00.000Z").getTime(); // 14:45 IST
  for (let i = 0; i < 5; i++) {
    const ts = new Date(pmStart + i * 15 * 60_000).toISOString();
    tel.push(
      { string_id: "lc1", timestamp: ts, current_a: 7.2, voltage_v: 585, power_kw: 4.21 },
      { string_id: "lc2", timestamp: ts, current_a: 7.1, voltage_v: 585, power_kw: 4.15 },
      { string_id: "lc3", timestamp: ts, current_a: 0.1, voltage_v: 35, power_kw: 0.003 }
    );
  }
  const res = analyzeStringAnomalies(tel, strings, [INV], [SITE]);
  const anom = res.find((a) => a.string_id === "lc3");
  assert.ok(anom, "Expected string_disconnected for 35V collapsed string after 14:30 IST");
  assert.equal(anom?.type, "string_disconnected");
  assert.equal(anom?.severity, "critical");
  assert.equal(anom?.requires_technician, true);
});

test("Refinement 2: 2-string inverter with 15 panels (MPPT 1) vs 10 panels (MPPT 2) produces ZERO false alerts when within 25% of own 30d baseline", () => {
  const strings: StringMeta[] = [
    { id: "two1", inverter_id: INV.id, string_index: 1, historical_baseline_current_a: 10.0, historical_baseline_voltage_v: 600, historical_p90_current_a: 11.0 },
    { id: "two2", inverter_id: INV.id, string_index: 2, historical_baseline_current_a: 6.5, historical_baseline_voltage_v: 400, historical_p90_current_a: 7.2 },
  ];
  const tel = makeSeries([
    { string_id: "two1", current_a: 10.0, voltage_v: 600 },
    { string_id: "two2", current_a: 5.5, voltage_v: 390 }, // ~15% below own 30d 6.5A baseline (< 25%), ~45% below peer 10A
  ], 8);
  const res = analyzeStringAnomalies(tel, strings, [INV], [SITE]);
  assert.equal(res.filter((a) => a.string_id === "two2").length, 0, "2-string asymmetric inverter must not false-alert when < 25% below own 30d baseline");
});

test("Refinement 2 negative: 2-string inverter DOES flag sustained_underperformance when string drops >= 25% below its own 30d active self-baseline", () => {
  const strings: StringMeta[] = [
    { id: "twoA", inverter_id: INV.id, string_index: 1, historical_baseline_current_a: 10.0, historical_baseline_voltage_v: 600, historical_p90_current_a: 11.0 },
    { id: "twoB", inverter_id: INV.id, string_index: 2, historical_baseline_current_a: 6.5, historical_baseline_voltage_v: 400, historical_p90_current_a: 7.2 },
  ];
  const tel = makeSeries([
    { string_id: "twoA", current_a: 10.0, voltage_v: 600 },
    { string_id: "twoB", current_a: 4.0, voltage_v: 395 }, // 38% below own 30d 6.5A baseline (>= 25%!)
  ], 8);
  const res = analyzeStringAnomalies(tel, strings, [INV], [SITE]);
  const anom = res.find((a) => a.string_id === "twoB");
  assert.ok(anom, "Expected sustained_underperformance when 2-string inverter drops >= 25% below own 30d baseline");
  assert.equal(anom?.type, "sustained_underperformance");
});

console.log(`\n========================================`);
console.log(`STRING ASYMMETRY SUITE: ${passed} passed, ${failed} failed`);
console.log(`========================================\n`);

if (failed > 0) process.exit(1);
