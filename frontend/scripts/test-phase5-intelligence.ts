import { analyzeStringAnomalies, calculateMedian } from "../lib/string-anomaly-engine";
import { calculateMeterComparison } from "../lib/meter-comparison-engine";
import { compareMultiInverters } from "../lib/inverter-diagnostic-engine";

async function runPhase5Tests() {
  console.log("==================================================");
  console.log("RUNNING PHASE 5 TECHNICAL INTELLIGENCE TESTS (A - R)");
  console.log("==================================================\n");

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, testName: string, detail?: string) {
    if (condition) {
      console.log(`✅ [PASS] ${testName}`);
      passed++;
    } else {
      console.error(`❌ [FAIL] ${testName} ${detail ? `(${detail})` : ""}`);
      failed++;
    }
  }

  // --- Test A: Normal Low-Output Condition does NOT flag false string underperformance ---
  {
    // All strings tracking around 2.0A (low irradiance / overcast condition)
    const telemetry = [
      { string_id: "str-1", timestamp: "2026-10-06T12:00:00Z", voltage_v: 600, current_a: 2.0, power_kw: 1.2 },
      { string_id: "str-2", timestamp: "2026-10-06T12:00:00Z", voltage_v: 600, current_a: 2.05, power_kw: 1.23 },
      { string_id: "str-3", timestamp: "2026-10-06T12:00:00Z", voltage_v: 600, current_a: 1.95, power_kw: 1.17 },
      { string_id: "str-4", timestamp: "2026-10-06T12:00:00Z", voltage_v: 600, current_a: 2.0, power_kw: 1.2 },
    ];
    const strings = [
      { id: "str-1", inverter_id: "inv-1", string_index: 1 },
      { id: "str-2", inverter_id: "inv-1", string_index: 2 },
      { id: "str-3", inverter_id: "inv-1", string_index: 3 },
      { id: "str-4", inverter_id: "inv-1", string_index: 4 },
    ];
    const inverters = [{ id: "inv-1", site_id: "site-1", oem_device_id: "INV-01", status: "online" }];
    const sites = [{ id: "site-1", name: "Solar Site 1" }];

    const result = analyzeStringAnomalies(telemetry, strings, inverters, sites);
    assert(
      result.length === 0,
      "Test A: Normal low-output tracking across all strings does NOT trigger false underperformance alert",
      `Expected 0 anomalies, got ${result.length}`
    );
  }

  // --- Test B & C: Genuine peer-relative string underperformance detected & benchmark values exposed ---
  {
    // Telemetry with prior normal history + sustained 45-minute underperformance
    const normalTimestamps = ["2026-10-06T10:00:00Z", "2026-10-06T10:30:00Z", "2026-10-06T11:00:00Z", "2026-10-06T11:30:00Z"];
    const anomTimestamps = ["2026-10-06T12:00:00Z", "2026-10-06T12:15:00Z", "2026-10-06T12:30:00Z", "2026-10-06T12:45:00Z"];
    const telemetry: any[] = [];

    for (const ts of normalTimestamps) {
      telemetry.push(
        { string_id: "str-1", timestamp: ts, voltage_v: 650, current_a: 5.1, power_kw: 3.3 },
        { string_id: "str-2", timestamp: ts, voltage_v: 650, current_a: 5.0, power_kw: 3.25 },
        { string_id: "str-3", timestamp: ts, voltage_v: 650, current_a: 5.0, power_kw: 3.25 }, // normal history
        { string_id: "str-4", timestamp: ts, voltage_v: 650, current_a: 4.9, power_kw: 3.18 }
      );
    }
    for (const ts of anomTimestamps) {
      telemetry.push(
        { string_id: "str-1", timestamp: ts, voltage_v: 650, current_a: 5.1, power_kw: 3.3 },
        { string_id: "str-2", timestamp: ts, voltage_v: 650, current_a: 5.0, power_kw: 3.25 },
        { string_id: "str-3", timestamp: ts, voltage_v: 650, current_a: 2.5, power_kw: 1.62 }, // underperforming dip
        { string_id: "str-4", timestamp: ts, voltage_v: 650, current_a: 4.9, power_kw: 3.18 }
      );
    }

    const strings = [
      { id: "str-1", inverter_id: "inv-1", string_index: 1 },
      { id: "str-2", inverter_id: "inv-1", string_index: 2 },
      { id: "str-3", inverter_id: "inv-1", string_index: 3 },
      { id: "str-4", inverter_id: "inv-1", string_index: 4 },
    ];
    const inverters = [{ id: "inv-1", site_id: "site-1", oem_device_id: "INV-01", status: "online" }];
    const sites = [{ id: "site-1", name: "Solar Site 1" }];

    const result = analyzeStringAnomalies(telemetry, strings, inverters, sites);
    const anom = result.find((a) => a.string_index === 3);

    assert(
      !!anom && (anom.type === "sustained_underperformance" || anom.type === "transient_shadow"),
      "Test B: Genuine peer-relative string underperformance detected for String 3"
    );

    assert(
      !!anom && Math.abs(anom.benchmark_current_a - 5.0) < 0.2 && Math.abs(anom.actual_current_a - 2.5) < 0.2 && Math.abs(anom.deviation_pct - (-50)) < 2,
      "Test C: Benchmark values (5.0A peer median vs 2.5A actual, -50% deviation) accurately calculated and exposed"
    );
  }

  // --- Test Q: String operating at ~0.5A historically every day is NOT flagged (3-Way Cross-Validation) ---
  {
    const timestamps = ["2026-10-06T10:00:00Z", "2026-10-06T11:00:00Z", "2026-10-06T12:00:00Z", "2026-10-06T13:00:00Z"];
    const telemetry: any[] = [];
    for (const ts of timestamps) {
      telemetry.push(
        { string_id: "str-1", timestamp: ts, voltage_v: 650, current_a: 6.0, power_kw: 3.9 },
        { string_id: "str-2", timestamp: ts, voltage_v: 650, current_a: 6.1, power_kw: 3.96 },
        { string_id: "str-3", timestamp: ts, voltage_v: 650, current_a: 0.5, power_kw: 0.32 }, // String #3 ALWAYS operates at ~0.5A
        { string_id: "str-4", timestamp: ts, voltage_v: 650, current_a: 5.9, power_kw: 3.83 }
      );
    }

    const strings = [
      { id: "str-1", inverter_id: "inv-1", string_index: 1 },
      { id: "str-2", inverter_id: "inv-1", string_index: 2 },
      { id: "str-3", inverter_id: "inv-1", string_index: 3 },
      { id: "str-4", inverter_id: "inv-1", string_index: 4 },
    ];
    const inverters = [{ id: "inv-1", site_id: "site-1", oem_device_id: "INV-01", status: "online" }];
    const sites = [{ id: "site-1", name: "Solar Site 1" }];

    const result = analyzeStringAnomalies(telemetry, strings, inverters, sites);
    const falseFlag = result.find((a) => a.string_index === 3);

    assert(
      !falseFlag,
      "Test Q: String operating at ~0.5A historically every day is NOT flagged (3-Way Cross-Validation)"
    );
  }

  // --- Test R: String historically hovering around 0A (e.g. unpopulated channel) is NOT flagged as error ---
  {
    const timestamps = ["2026-10-06T10:00:00Z", "2026-10-06T11:00:00Z", "2026-10-06T12:00:00Z", "2026-10-06T13:00:00Z"];
    const telemetry: any[] = [];
    for (const ts of timestamps) {
      telemetry.push(
        { string_id: "str-1", timestamp: ts, voltage_v: 600, current_a: 11.5, power_kw: 6.9 },
        { string_id: "str-2", timestamp: ts, voltage_v: 600, current_a: 11.8, power_kw: 7.08 },
        { string_id: "str-8", timestamp: ts, voltage_v: 600, current_a: 0.05, power_kw: 0.03 }, // Unpopulated channel hovering ~0A
        { string_id: "str-4", timestamp: ts, voltage_v: 600, current_a: 11.2, power_kw: 6.72 }
      );
    }

    const strings = [
      { id: "str-1", inverter_id: "inv-1", string_index: 1 },
      { id: "str-2", inverter_id: "inv-1", string_index: 2 },
      { id: "str-8", inverter_id: "inv-1", string_index: 8 },
      { id: "str-4", inverter_id: "inv-1", string_index: 4 },
    ];
    const inverters = [{ id: "inv-1", site_id: "site-1", oem_device_id: "INV-01", status: "online" }];
    const sites = [{ id: "site-1", name: "Solar Site 1" }];

    const result = analyzeStringAnomalies(telemetry, strings, inverters, sites);
    const falseFlag = result.find((a) => a.string_index === 8);

    assert(
      !falseFlag,
      "Test R: String hovering near 0A historically is NOT flagged as an anomaly or underperformance"
    );
  }

  // --- Test S: String hovering around 0.6A dipping to 0.3A (0.3A delta) is NOT flagged as error ---
  {
    const timestamps = ["2026-10-06T10:00:00Z", "2026-10-06T11:00:00Z", "2026-10-06T12:00:00Z", "2026-10-06T13:00:00Z"];
    const telemetry: any[] = [];
    for (const ts of timestamps) {
      telemetry.push(
        { string_id: "str-1", timestamp: ts, voltage_v: 600, current_a: 11.0, power_kw: 6.6 },
        { string_id: "str-2", timestamp: ts, voltage_v: 600, current_a: 11.2, power_kw: 6.72 },
        { string_id: "str-6", timestamp: ts, voltage_v: 600, current_a: ts.endsWith("13:00:00Z") ? 0.3 : 0.6, power_kw: 0.2 }, // 0.6A -> 0.3A
        { string_id: "str-4", timestamp: ts, voltage_v: 600, current_a: 10.9, power_kw: 6.54 }
      );
    }

    const strings = [
      { id: "str-1", inverter_id: "inv-1", string_index: 1 },
      { id: "str-2", inverter_id: "inv-1", string_index: 2 },
      { id: "str-6", inverter_id: "inv-1", string_index: 6 },
      { id: "str-4", inverter_id: "inv-1", string_index: 4 },
    ];
    const inverters = [{ id: "inv-1", site_id: "site-1", oem_device_id: "INV-01", status: "online" }];
    const sites = [{ id: "site-1", name: "Solar Site 1" }];

    const result = analyzeStringAnomalies(telemetry, strings, inverters, sites);
    const falseFlag = result.find((a) => a.string_index === 6);

    assert(
      !falseFlag,
      "Test S: String hovering around 0.6A dipping to 0.3A (0.3A delta) is NOT flagged as an anomaly or underperformance"
    );
  }

  // --- Test D: Insufficient peer data does not generate misleading expected values ---
  {
    const telemetry = [
      { string_id: "str-1", timestamp: "2026-10-06T12:00:00Z", voltage_v: 650, current_a: 5.1, power_kw: 3.3 },
    ];
    const strings = [{ id: "str-1", inverter_id: "inv-1", string_index: 1 }];
    const inverters = [{ id: "inv-1", site_id: "site-1", oem_device_id: "INV-01", status: "online" }];
    const sites = [{ id: "site-1", name: "Solar Site 1" }];

    const result = analyzeStringAnomalies(telemetry, strings, inverters, sites);
    assert(
      result.length === 0,
      "Test D: Insufficient peer data (<2 active strings) suppresses false expected values"
    );
  }

  // --- Test T: Maitri Anand Scenario (DC Switch #1 OFF kills Strings #1 & #2 to 0V/0A while #3 & #4 produce) ---
  {
    const normalTimestamps = ["2026-12-06T05:00:00Z", "2026-12-06T06:00:00Z", "2026-12-06T07:00:00Z"];
    const faultTimestamps = ["2026-12-07T05:30:00Z", "2026-12-07T05:45:00Z", "2026-12-07T06:00:00Z"];
    const telemetry: any[] = [];
    for (const ts of normalTimestamps) {
      telemetry.push(
        { string_id: "str-1", timestamp: ts, voltage_v: 525, current_a: 5.5, power_kw: 2.89 },
        { string_id: "str-2", timestamp: ts, voltage_v: 660, current_a: 5.4, power_kw: 3.56 },
        { string_id: "str-3", timestamp: ts, voltage_v: 405, current_a: 5.2, power_kw: 2.11 },
        { string_id: "str-4", timestamp: ts, voltage_v: 408, current_a: 5.3, power_kw: 2.16 }
      );
    }
    for (const ts of faultTimestamps) {
      telemetry.push(
        { string_id: "str-1", timestamp: ts, voltage_v: 0, current_a: 0, power_kw: 0 },
        { string_id: "str-2", timestamp: ts, voltage_v: 0, current_a: 0, power_kw: 0 },
        { string_id: "str-3", timestamp: ts, voltage_v: 405, current_a: 5.2, power_kw: 2.11 },
        { string_id: "str-4", timestamp: ts, voltage_v: 408, current_a: 5.3, power_kw: 2.16 }
      );
    }
    const strings = [
      { id: "str-1", inverter_id: "inv-maitri", string_index: 1 },
      { id: "str-2", inverter_id: "inv-maitri", string_index: 2 },
      { id: "str-3", inverter_id: "inv-maitri", string_index: 3 },
      { id: "str-4", inverter_id: "inv-maitri", string_index: 4 },
    ];
    const inverters = [{ id: "inv-maitri", site_id: "site-maitri", serial_number: "110460185160036", status: "online" }];
    const sites = [{ id: "site-maitri", name: "Maitri Anand" }];

    const result = analyzeStringAnomalies(telemetry, strings, inverters, sites);
    const dead1 = result.find((a) => a.string_index === 1 && a.type === "string_disconnected");
    const dead2 = result.find((a) => a.string_index === 2 && a.type === "string_disconnected");
    assert(
      Boolean(dead1 && dead2 && result.length === 2),
      "Test T: Maitri Anand DC Switch #1 OFF (Strings #1 & #2 at 0V/0A while #3 & #4 produce) catches BOTH dead strings",
      `Got ${result.length} anomalies: ${result.map((a) => `S${a.string_index}:${a.type}`).join(", ")}`
    );
  }

  // --- Test U: 2-String Inverter where 1 of 2 strings disconnects (0V/0A while only 1 peer is active) ---
  {
    const normalTimestamps = ["2026-12-06T05:00:00Z", "2026-12-06T06:00:00Z"];
    const faultTimestamps = ["2026-12-07T05:45:00Z", "2026-12-07T06:00:00Z"];
    const telemetry: any[] = [];
    for (const ts of normalTimestamps) {
      telemetry.push(
        { string_id: "str-1", timestamp: ts, voltage_v: 500, current_a: 5.5, power_kw: 2.75 },
        { string_id: "str-2", timestamp: ts, voltage_v: 500, current_a: 5.4, power_kw: 2.70 }
      );
    }
    for (const ts of faultTimestamps) {
      telemetry.push(
        { string_id: "str-1", timestamp: ts, voltage_v: 500, current_a: 5.5, power_kw: 2.75 },
        { string_id: "str-2", timestamp: ts, voltage_v: 0, current_a: 0, power_kw: 0 }
      );
    }
    const strings = [
      { id: "str-1", inverter_id: "inv-2str", string_index: 1 },
      { id: "str-2", inverter_id: "inv-2str", string_index: 2 },
    ];
    const inverters = [{ id: "inv-2str", site_id: "site-2", serial_number: "SOLIS-2STR", status: "online" }];
    const sites = [{ id: "site-2", name: "Two String Site" }];

    const result = analyzeStringAnomalies(telemetry, strings, inverters, sites);
    assert(
      result.length === 1 && result[0].string_index === 2 && result[0].type === "string_disconnected",
      "Test U: 2-string inverter catches 1-of-2 string disconnect (0V/0A) even with only 1 producing peer",
      `Got ${result.length} anomalies`
    );
  }

  // --- Test V: Main DC Switch OFF kills ALL strings to 0V/0A during midday (inverter in standby) ---
  {
    const normalTimestamps = ["2026-12-06T05:00:00Z", "2026-12-06T06:00:00Z"];
    const faultTimestamps = ["2026-12-07T05:30:00Z", "2026-12-07T05:45:00Z", "2026-12-07T06:00:00Z"]; // 11:00-11:30 IST
    const telemetry: any[] = [];
    for (const ts of normalTimestamps) {
      telemetry.push(
        { string_id: "str-1", timestamp: ts, voltage_v: 510, current_a: 5.5, power_kw: 2.8 },
        { string_id: "str-2", timestamp: ts, voltage_v: 515, current_a: 5.6, power_kw: 2.9 }
      );
    }
    for (const ts of faultTimestamps) {
      telemetry.push(
        { string_id: "str-1", timestamp: ts, voltage_v: 0, current_a: 0, power_kw: 0 },
        { string_id: "str-2", timestamp: ts, voltage_v: 0, current_a: 0, power_kw: 0 }
      );
    }
    const strings = [
      { id: "str-1", inverter_id: "inv-dcoff", string_index: 1 },
      { id: "str-2", inverter_id: "inv-dcoff", string_index: 2 },
    ];
    const inverters = [{ id: "inv-dcoff", site_id: "site-dc", serial_number: "SOLIS-DCOFF", status: "standby", last_seen_at: new Date().toISOString() }];
    const sites = [{ id: "site-dc", name: "DC Switch Off Site" }];

    const result = analyzeStringAnomalies(telemetry, strings, inverters, sites);
    assert(
      result.length === 2 && result.every((a) => a.type === "string_disconnected" && a.severity === "critical"),
      "Test V: Main DC Switch OFF (ALL strings 0V/0A during midday while inverter in standby) catches BOTH strings",
      `Got ${result.length} anomalies`
    );
  }

  // --- Test W: Heavy overcast midday (0.1A but 420V Voc present) does NOT falsely trigger DC Switch OFF ---
  {
    const normalTimestamps = ["2026-12-06T05:00:00Z", "2026-12-06T06:00:00Z"];
    const overcastTimestamps = ["2026-12-07T05:45:00Z", "2026-12-07T06:00:00Z"];
    const telemetry: any[] = [];
    for (const ts of normalTimestamps) {
      telemetry.push(
        { string_id: "str-1", timestamp: ts, voltage_v: 510, current_a: 5.5, power_kw: 2.8 },
        { string_id: "str-2", timestamp: ts, voltage_v: 515, current_a: 5.6, power_kw: 2.9 }
      );
    }
    for (const ts of overcastTimestamps) {
      telemetry.push(
        { string_id: "str-1", timestamp: ts, voltage_v: 420, current_a: 0.1, power_kw: 0.04 },
        { string_id: "str-2", timestamp: ts, voltage_v: 425, current_a: 0.1, power_kw: 0.04 }
      );
    }
    const strings = [
      { id: "str-1", inverter_id: "inv-cloud", string_index: 1 },
      { id: "str-2", inverter_id: "inv-cloud", string_index: 2 },
    ];
    const inverters = [{ id: "inv-cloud", site_id: "site-cloud", serial_number: "SOLIS-CLOUD", status: "standby", last_seen_at: new Date().toISOString() }];
    const sites = [{ id: "site-cloud", name: "Overcast Site" }];

    const result = analyzeStringAnomalies(telemetry, strings, inverters, sites);
    assert(
      result.length === 0,
      "Test W: Heavy overcast midday (0.1A with 420V Voc still present) does NOT falsely flag DC Switch OFF",
      `Expected 0, got ${result.length}`
    );
  }

  // --- Test F & G: High-confidence sustained anomaly action recommendation & deduplication ---
  {
    const normalTimestamps = ["2026-10-06T10:00:00Z", "2026-10-06T11:00:00Z"];
    const anomTimestamps = ["2026-10-06T12:00:00Z", "2026-10-06T12:15:00Z", "2026-10-06T12:30:00Z", "2026-10-06T12:45:00Z"];
    const telemetry: any[] = [];

    for (const ts of normalTimestamps) {
      telemetry.push(
        { string_id: "str-1", timestamp: ts, voltage_v: 650, current_a: 5.1, power_kw: 3.3 },
        { string_id: "str-2", timestamp: ts, voltage_v: 650, current_a: 5.0, power_kw: 3.25 },
        { string_id: "str-3", timestamp: ts, voltage_v: 650, current_a: 5.0, power_kw: 3.25 },
        { string_id: "str-4", timestamp: ts, voltage_v: 650, current_a: 4.9, power_kw: 3.18 }
      );
    }
    for (const ts of anomTimestamps) {
      telemetry.push(
        { string_id: "str-1", timestamp: ts, voltage_v: 650, current_a: 5.1, power_kw: 3.3 },
        { string_id: "str-2", timestamp: ts, voltage_v: 650, current_a: 5.0, power_kw: 3.25 },
        { string_id: "str-3", timestamp: ts, voltage_v: 0, current_a: 0.0, power_kw: 0.0 }, // disconnected
        { string_id: "str-4", timestamp: ts, voltage_v: 650, current_a: 4.9, power_kw: 3.18 }
      );
    }

    const strings = [
      { id: "str-1", inverter_id: "inv-1", string_index: 1 },
      { id: "str-2", inverter_id: "inv-1", string_index: 2 },
      { id: "str-3", inverter_id: "inv-1", string_index: 3 },
      { id: "str-4", inverter_id: "inv-1", string_index: 4 },
    ];
    const inverters = [{ id: "inv-1", site_id: "site-1", oem_device_id: "INV-01", status: "online" }];
    const sites = [{ id: "site-1", name: "Solar Site 1" }];

    // Existing active ticket for String #3
    const existingTickets = [
      { id: "ticket-101", inverter_id: "inv-1", title: "[String Diagnostic] DISCONNECTED - INV-01 String #3", status: "open" },
    ];

    const result = analyzeStringAnomalies(telemetry, strings, inverters, sites, existingTickets);
    const disconnectedAnom = result.find((a) => a.string_index === 3);

    assert(
      !!disconnectedAnom && disconnectedAnom.action_recommendation === "CREATE_SERVICE_REQUEST",
      "Test F: Disconnected critical anomaly assigns CREATE_SERVICE_REQUEST recommendation"
    );

    assert(
      !!disconnectedAnom && disconnectedAnom.linked_ticket_id === "ticket-101",
      "Test G: Deduplicates active ticket and links existing ticket-101 without creating duplicate request"
    );
  }

  // --- Test K & L: Meter Comparison Engine distinguishes offline inverters from meter loss & provides recommended actions ---
  {
    const inverters = [
      { id: "inv-1", oem_device_id: "INV-01", status: "offline" },
      { id: "inv-2", oem_device_id: "INV-02", status: "online" },
    ];
    const telemetry = [
      { inverter_id: "inv-2", daily_generation_kwh: 500 },
    ];
    const meterReadings = [
      { reading_timestamp: "2026-10-01T00:00:00Z", export_kwh: 1000 },
      { reading_timestamp: "2026-10-06T00:00:00Z", export_kwh: 1485 },
    ];

    const result = calculateMeterComparison("site-1", "Site 1", "2026-10-01", "2026-10-06", inverters, telemetry, meterReadings);

    assert(
      result.inverter_offline_count === 1,
      "Test K: Meter engine explicitly detects and reports 1 offline inverter"
    );

    assert(
      result.findings.length > 0 && result.findings[0].recommended_action.includes("grid AC breaker"),
      "Test L: Actionable meter finding provides explicit O&M recommended next step"
    );
  }

  // --- Test P: Multi-Inverter Diagnostic Comparison exposes detailed rank & yield metrics ---
  {
    const inverters = [
      { id: "inv-1", oem_device_id: "INV-01", status: "online", capacity_kw: 50, capacity_kwp: 50 },
      { id: "inv-2", oem_device_id: "INV-02", status: "online", capacity_kw: 50, capacity_kwp: 50 },
    ];
    const telMap = new Map();
    telMap.set("inv-1", { inverter_id: "inv-1", active_power_kw: 48, daily_generation_kwh: 240, temperature_c: 55, grid_frequency_hz: 50 });
    telMap.set("inv-2", { inverter_id: "inv-2", active_power_kw: 32, daily_generation_kwh: 160, temperature_c: 72, grid_frequency_hz: 50 }); // thermal derating

    const comparison = compareMultiInverters(inverters, telMap);
    assert(
      comparison.length === 2 && comparison[1].thermal_status === "thermal_derating",
      "Test P: Multi-inverter engine calculates specific yield, ranks performance, and detects thermal derating"
    );
  }

  // --- Test X: Healthy online inverter with fresh RPC telemetry gets 100/100 (NOT 50/100) and real metrics ---
  {
    const nowIso = new Date().toISOString();
    const inverters = [
      {
        id: "4bcbe491-067e-4efb-b0a1-187e64a209d1",
        serial_number: "1812011257110009",
        oem: "solis",
        model: "S5-GC60K",
        status: "online",
        capacity_kw: 60,
        last_seen_at: nowIso,
      },
    ];
    const telMap = new Map();
    telMap.set("4bcbe491-067e-4efb-b0a1-187e64a209d1", {
      inverter_id: "4bcbe491-067e-4efb-b0a1-187e64a209d1",
      timestamp: nowIso,
      ac_power_kw: 7.26,
      dc_power_kw: 7.26,
      daily_generation_kwh: 268.3,
      specific_yield: 4.47,
      efficiency_pct: 95,
      temperature_c: 68.5,
      online_status: true,
    });

    const comparison = compareMultiInverters(inverters, telMap, [], new Map(), [], []);
    assert(
      comparison.length === 1 &&
        comparison[0].health_score === 100 &&
        comparison[0].communication_state === "fresh" &&
        comparison[0].specific_yield_kwh_kwp === 4.47 &&
        comparison[0].today_generation_kwh === 268.3 &&
        comparison[0].temperature_c === 68.5,
      "Test X: Performing inverter with fresh telemetry scores 100/100 and displays exact real yield/temp/power",
      `Got health=${comparison[0]?.health_score}, comm=${comparison[0]?.communication_state}, yield=${comparison[0]?.specific_yield_kwh_kwp}`
    );
  }

  // --- Test Y: Missing telemetry does NOT fabricate fake specific yield, 97.5% efficiency, or 42C temp ---
  {
    const inverters = [
      {
        id: "4bcbe491-067e-4efb-b0a1-187e64a209d1",
        serial_number: "1812011257110009",
        status: "offline",
        capacity_kw: 60,
        last_seen_at: null,
      },
    ];
    const comparison = compareMultiInverters(inverters, new Map(), [], new Map(), [], []);
    assert(
      comparison.length === 1 &&
        comparison[0].communication_state === "offline" &&
        comparison[0].health_score === 50 &&
        comparison[0].specific_yield_kwh_kwp === 0 &&
        comparison[0].efficiency_pct === 0 &&
        comparison[0].temperature_c === 0,
      "Test Y: Missing telemetry reports 0 (rendered as —) instead of fake charCode yield, 97.5% efficiency, or 42C temp",
      `Got yield=${comparison[0]?.specific_yield_kwh_kwp}, eff=${comparison[0]?.efficiency_pct}, temp=${comparison[0]?.temperature_c}`
    );
  }

  console.log("\n==================================================");
  console.log(`TEST SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log("==================================================");

  if (failed > 0) {
    process.exit(1);
  }
}

runPhase5Tests();
