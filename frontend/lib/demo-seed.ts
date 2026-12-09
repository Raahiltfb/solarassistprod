import type { SupabaseClient } from "@supabase/supabase-js";

export const DEMO_ORG_ID = "d0000000-0000-4000-a000-000000000001";
export const DEMO_PASSWORD = process.env.DEMO_ACCOUNT_PASSWORD || "SolarAssist@1234";

export const DEMO_USERS = {
  epc_admin: {
    email: "demo.admin@solarassist.co.in",
    username: "demo",
    full_name: "Demo Admin",
    role: "epc_admin" as const,
  },
  senior_technician: {
    email: "demo.seniortech@solarassist.co.in",
    username: "demo_seniortech",
    full_name: "Demo Senior Tech",
    role: "senior_technician" as const,
  },
  technician: {
    email: "demo.tech@solarassist.co.in",
    username: "demo_tech",
    full_name: "Demo Field Tech",
    role: "technician" as const,
  },
  technician_2: {
    email: "demo.tech2@solarassist.co.in",
    username: "demo_tech2",
    full_name: "Demo Field Tech 2",
    role: "technician" as const,
  },
  client: {
    email: "demo.client@solarassist.co.in",
    username: "demo_client",
    full_name: "Horizon Towers Client",
    role: "client" as const,
  },
};

const DEMO_SITES = [
  {
    id: "d1000000-0000-4000-a000-000000000001",
    name: "Horizon Towers — Wing A",
    location: "Thane West, Maharashtra",
    latitude: 19.2183,
    longitude: 72.9781,
    capacity_kwp: 50,
    cleaning_cycle_days: 15,
    service_tier: "full_om",
  },
  {
    id: "d1000000-0000-4000-a000-000000000002",
    name: "Horizon Towers — Wing B",
    location: "Thane West, Maharashtra",
    latitude: 19.2189,
    longitude: 72.9786,
    capacity_kwp: 60,
    cleaning_cycle_days: 15,
    service_tier: "full_om",
  },
  {
    id: "d1000000-0000-4000-a000-000000000003",
    name: "GreenTech Logistics Park",
    location: "Bhiwandi, Maharashtra",
    latitude: 19.2967,
    longitude: 73.0631,
    capacity_kwp: 100,
    cleaning_cycle_days: 15,
    service_tier: "full_om",
  },
];

const DEMO_INVERTERS = [
  {
    id: "d2000000-0000-4000-a000-000000000001",
    site_id: DEMO_SITES[0].id,
    oem: "solis",
    oem_device_id: "DEMO-HORIZON-A1",
    model: "S5-GC25K",
    serial_number: "DEMO-SN-A001",
    capacity_kw: 25,
    string_count: 4,
    status: "online",
  },
  {
    id: "d2000000-0000-4000-a000-000000000002",
    site_id: DEMO_SITES[0].id,
    oem: "solis",
    oem_device_id: "DEMO-HORIZON-A2",
    model: "S5-GC25K",
    serial_number: "DEMO-SN-A002",
    capacity_kw: 25,
    string_count: 4,
    status: "online",
  },
  {
    id: "d2000000-0000-4000-a000-000000000003",
    site_id: DEMO_SITES[1].id,
    oem: "solis",
    oem_device_id: "DEMO-HORIZON-B1",
    model: "S5-GC30K",
    serial_number: "DEMO-SN-B001",
    capacity_kw: 30,
    string_count: 4,
    status: "online",
  },
  {
    id: "d2000000-0000-4000-a000-000000000004",
    site_id: DEMO_SITES[1].id,
    oem: "solis",
    oem_device_id: "DEMO-HORIZON-B2",
    model: "S5-GC30K",
    serial_number: "DEMO-SN-B002",
    capacity_kw: 30,
    string_count: 4,
    status: "fault",
  },
  {
    id: "d2000000-0000-4000-a000-000000000005",
    site_id: DEMO_SITES[2].id,
    oem: "solis",
    oem_device_id: "DEMO-GREENTECH-G1",
    model: "S5-GC50K",
    serial_number: "DEMO-SN-G001",
    capacity_kw: 50,
    string_count: 6,
    status: "online",
  },
  {
    id: "d2000000-0000-4000-a000-000000000006",
    site_id: DEMO_SITES[2].id,
    oem: "solis",
    oem_device_id: "DEMO-GREENTECH-G2",
    model: "S5-GC50K",
    serial_number: "DEMO-SN-G002",
    capacity_kw: 50,
    string_count: 6,
    status: "online",
  },
];

const DEMO_TEAM_ID = "d3000000-0000-4000-a000-000000000001";
const DEMO_TEAM_2_ID = "d3000000-0000-4000-a000-000000000002";
const DEMO_LOCATION_ID = "d4000000-0000-4000-a000-000000000001";

const DEMO_PHOTOS = {
  safety: "/demo/safety-ppe.jpg",
  before: "/demo/before-soiled.jpg",
  after: "/demo/after-clean.jpg",
  damage: "/demo/damage-evidence.jpg",
};

export async function ensureAndResetDemoData(serviceClient: SupabaseClient<any, "public", any>) {
  // 1. Upsert Demo Organization
  await serviceClient.from("organizations").upsert(
    {
      id: DEMO_ORG_ID,
      name: "Solar Assist Demo Portfolio",
      slug: "solar-assist-demo",
    },
    { onConflict: "id" }
  );

  // 2. Ensure all Demo Auth Users & Profiles exist
  const { data: existingUsersData } = await serviceClient.auth.admin.listUsers({ perPage: 1000 });
  const existingUsers = existingUsersData?.users ?? [];
  const userIds: Record<string, string> = {};

  for (const [roleKey, cfg] of Object.entries(DEMO_USERS)) {
    let authUser = existingUsers.find((u) => u.email?.toLowerCase() === cfg.email.toLowerCase());
    if (!authUser) {
      const { data: created, error } = await serviceClient.auth.admin.createUser({
        email: cfg.email,
        password: DEMO_PASSWORD,
        email_confirm: true,
        user_metadata: { full_name: cfg.full_name, role: cfg.role, is_demo: true },
      });
      if (error || !created.user) {
        throw new Error(`Failed to create demo user ${cfg.email}: ${error?.message}`);
      }
      authUser = created.user;
    } else {
      await serviceClient.auth.admin.updateUserById(authUser.id, {
        password: DEMO_PASSWORD,
        email_confirm: true,
        user_metadata: { full_name: cfg.full_name, role: cfg.role, is_demo: true },
      });
    }

    userIds[roleKey] = authUser.id;

    await serviceClient.from("profiles").upsert(
      {
        id: authUser.id,
        org_id: DEMO_ORG_ID,
        username: cfg.username,
        email: cfg.email,
        full_name: cfg.full_name,
        role: cfg.role,
        base_latitude: 19.2183,
        base_longitude: 72.9781,
        base_address: "Thane West Hub (Demo)",
      },
      { onConflict: "id" }
    );
  }

  const today = new Date();
  const todayStr = today.toISOString().slice(0, 10);
  const sixMonthsAgo = new Date(today.getFullYear(), today.getMonth() - 5, 1).toISOString().slice(0, 10);
  const lastCleanedStr = new Date(today.getTime() - 4 * 86400_000).toISOString().slice(0, 10);
  const nextCleanStr = new Date(today.getTime() + 5 * 86400_000).toISOString().slice(0, 10);

  // 2b. Upsert Demo Cleaning Location (Site Group for Horizon Towers Wing A & B)
  await serviceClient.from("cleaning_locations").upsert(
    {
      id: DEMO_LOCATION_ID,
      org_id: DEMO_ORG_ID,
      name: "Horizon Towers Society",
      address: "Thane West, Maharashtra",
      latitude: 19.2186,
      longitude: 72.9784,
      required_technicians: 2,
      estimated_duration_days: 1,
      cleaning_cycle_days: 15,
      allowed_weekdays: [1, 2, 3, 4, 5],
      preferred_time_window: "08:00 AM – 11:30 AM",
      water_source_notes: "Terrace overhead tank valve near Wing A lift lobby",
      equipment_requirements: "30m hose pipe, soft nylon brushes, full safety harness",
      notes: "Collect rooftop key from main security gate before ascent.",
    },
    { onConflict: "id" }
  );

  // 3. Upsert Demo Sites
  for (let i = 0; i < DEMO_SITES.length; i++) {
    const s = DEMO_SITES[i];
    await serviceClient.from("sites").upsert(
      {
        ...s,
        org_id: DEMO_ORG_ID,
        client_id: userIds.client,
        client_org_id: DEMO_ORG_ID,
        cleaning_location_id: i < 2 ? DEMO_LOCATION_ID : null,
        commissioned_on: sixMonthsAgo,
        last_cleaned_on: lastCleanedStr,
        next_cleaning_date: nextCleanStr,
        cleaning_schedule_type: "approved",
        grid_tariff_inr_per_kwh: 8.5,
        status: "active",
        timezone: "Asia/Kolkata",
      },
      { onConflict: "id" }
    );
  }

  // 4. Upsert Demo Inverters
  for (const inv of DEMO_INVERTERS) {
    await serviceClient.from("inverters").upsert(
      {
        ...inv,
        installed_on: sixMonthsAgo,
        last_seen_at: new Date().toISOString(),
      },
      { onConflict: "id" }
    );
  }

  // 5. Upsert Demo Teams & Members (2 Crews, 2 Demo Technicians)
  await serviceClient.from("technician_teams").upsert(
    [
      {
        id: DEMO_TEAM_ID,
        org_id: DEMO_ORG_ID,
        name: "Demo Alpha Crew",
        base_latitude: 19.2183,
        base_longitude: 72.9781,
        base_address: "Thane West Hub",
        color_code: "#10b981",
        is_active: true,
      },
      {
        id: DEMO_TEAM_2_ID,
        org_id: DEMO_ORG_ID,
        name: "Demo Beta Crew",
        base_latitude: 19.2967,
        base_longitude: 73.0631,
        base_address: "Bhiwandi Hub",
        color_code: "#3b82f6",
        is_active: true,
      },
    ],
    { onConflict: "id" }
  );

  await serviceClient.from("technician_team_members").delete().in("team_id", [DEMO_TEAM_ID, DEMO_TEAM_2_ID]);
  await serviceClient.from("technician_team_members").insert([
    { team_id: DEMO_TEAM_ID, technician_id: userIds.technician },
    { team_id: DEMO_TEAM_2_ID, technician_id: userIds.technician_2 },
  ]);

  // 5b. Upsert Site Cleaning Rules for all 3 Demo Sites (marked fully configured!)
  for (let i = 0; i < DEMO_SITES.length; i++) {
    const { error: ruleErr } = await serviceClient.from("site_cleaning_rules").upsert(
      {
        site_id: DEMO_SITES[i].id,
        normal_interval_days: 15,
        monsoon_interval_days: 30,
        monsoon_start_md: "06-01",
        monsoon_end_md: "09-30",
        allowed_weekdays: [1, 2, 3, 4, 5],
        estimated_cleaning_mins: i === 2 ? 120 : 90,
        required_teams: 1,
        is_configured: true,
        is_override: false,
      },
      { onConflict: "site_id" }
    );
    if (ruleErr) throw new Error(`Demo site_cleaning_rules upsert failed: ${ruleErr.message}`);
  }

  // 6. Clean up previous operational demo rows so Reset Demo restores a pristine state
  const demoSiteIds = DEMO_SITES.map((s) => s.id);
  const demoInvIds = DEMO_INVERTERS.map((i) => i.id);

  const { data: existingStrings } = await serviceClient
    .from("strings")
    .select("id")
    .in("inverter_id", demoInvIds);
  const existingStringIds = (existingStrings ?? []).map((s: any) => s.id);

  if (existingStringIds.length > 0) {
    await serviceClient.from("string_telemetry").delete().in("string_id", existingStringIds);
  }

  await Promise.all([
    serviceClient.from("strings").delete().in("inverter_id", demoInvIds),
    serviceClient.from("telemetry").delete().in("inverter_id", demoInvIds),
    serviceClient.from("cleaning_logs").delete().in("site_id", demoSiteIds),
    serviceClient.from("cleaning_visits").delete().in("site_id", demoSiteIds),
    serviceClient.from("cleaning_plans").delete().eq("org_id", DEMO_ORG_ID),
    serviceClient.from("work_orders").delete().in("site_id", demoSiteIds),
    serviceClient.from("tickets").delete().in("site_id", demoSiteIds),
    serviceClient.from("alerts").delete().in("site_id", demoSiteIds),
    serviceClient.from("contracts").delete().in("site_id", demoSiteIds),
  ]);

  // 7. Seed 60 Days of Realistic Site/Inverter Telemetry + Intraday Points for Today
  const telRows: any[] = [];
  const cumulativeByInv = new Map<string, number>();

  for (let dayOffset = 60; dayOffset >= 0; dayOffset--) {
    const d = new Date(today.getTime() - dayOffset * 86400_000);
    const ymd = d.toISOString().slice(0, 10);

    for (const inv of DEMO_INVERTERS) {
      const cap = inv.capacity_kw;
      // Introduce realistic dip on Wing B Inv B2 over last 3 days (string fault)
      const isFaultInv = inv.id === DEMO_INVERTERS[3].id && dayOffset <= 3;
      const isSoiledInv = inv.id === DEMO_INVERTERS[5].id && dayOffset <= 5;
      const baseFactor = isFaultInv ? 0.58 : isSoiledInv ? 0.84 : 0.94 + ((dayOffset % 5) * 0.015);
      const dailyGen = Number((cap * 4.35 * baseFactor).toFixed(2));
      const prevCum = cumulativeByInv.get(inv.id) || 12000;
      const nextCum = Number((prevCum + dailyGen).toFixed(2));
      cumulativeByInv.set(inv.id, nextCum);

      if (dayOffset === 0) {
        // Seed intraday solar curve for today (08:00 to 15:00 IST -> 02:30 to 09:30 UTC)
        const curve = [
          { utcHour: "02:30:00", powerFrac: 0.24, energyFrac: 0.12, temp: 33.4 },
          { utcHour: "04:00:00", powerFrac: 0.55, energyFrac: 0.34, temp: 38.2 },
          { utcHour: "05:30:00", powerFrac: 0.78, energyFrac: 0.62, temp: 42.8 },
          { utcHour: "07:00:00", powerFrac: 0.84, energyFrac: 0.86, temp: isFaultInv ? 58.4 : 44.1 },
          { utcHour: "08:30:00", powerFrac: 0.68, energyFrac: 1.0, temp: isFaultInv ? 56.9 : 41.6 },
        ];
        for (const pt of curve) {
          const ac = Number((cap * pt.powerFrac * baseFactor).toFixed(3));
          const dc = Number((ac / 0.974).toFixed(3));
          const curDaily = Number((dailyGen * pt.energyFrac).toFixed(2));
          telRows.push({
            inverter_id: inv.id,
            timestamp: `${ymd}T${pt.utcHour}.000Z`,
            ac_power_kw: ac,
            dc_power_kw: dc,
            energy_kwh: curDaily,
            efficiency_pct: isFaultInv ? 93.4 : 97.4,
            temperature_c: pt.temp,
            daily_generation_kwh: curDaily,
            total_generation_kwh: Number((prevCum + curDaily).toFixed(2)),
            specific_yield: Number((curDaily / cap).toFixed(2)),
            online_status: true,
            last_update: `${ymd}T${pt.utcHour}.000Z`,
          });
        }
      } else {
        const ac = Number((cap * 0.74 * baseFactor).toFixed(3));
        const dc = Number((ac / 0.975).toFixed(3));
        telRows.push({
          inverter_id: inv.id,
          timestamp: `${ymd}T07:30:00.000Z`,
          ac_power_kw: ac,
          dc_power_kw: dc,
          energy_kwh: dailyGen,
          efficiency_pct: isFaultInv ? 93.8 : 97.5,
          temperature_c: isFaultInv ? 55.2 : 42.1,
          daily_generation_kwh: dailyGen,
          total_generation_kwh: nextCum,
          specific_yield: Number((dailyGen / cap).toFixed(2)),
          online_status: true,
          last_update: `${ymd}T07:30:00.000Z`,
        });
      }
    }
  }

  for (let i = 0; i < telRows.length; i += 100) {
    const { error: telErr } = await serviceClient.from("telemetry").insert(telRows.slice(i, i + 100));
    if (telErr) throw new Error(`Demo telemetry insert failed: ${telErr.message}`);
  }

  // 7b. Seed Strings & String Telemetry (Powers Technical Intelligence /diagnostics)
  const stringInserts: any[] = [];
  for (const inv of DEMO_INVERTERS) {
    const perStrCap = Number((inv.capacity_kw / inv.string_count).toFixed(2));
    for (let sIdx = 1; sIdx <= inv.string_count; sIdx++) {
      let strStatus: "ok" | "underperforming" | "fault" = "ok";
      if (inv.id === DEMO_INVERTERS[3].id && sIdx === 3) strStatus = "fault";
      if (inv.id === DEMO_INVERTERS[5].id && sIdx === 6) strStatus = "underperforming";
      if (inv.id === DEMO_INVERTERS[1].id && sIdx === 2) strStatus = "underperforming";

      stringInserts.push({
        inverter_id: inv.id,
        string_index: sIdx,
        modules_count: 18,
        capacity_kw: perStrCap,
        status: strStatus,
      });
    }
  }

  const { data: createdStrings, error: strErr } = await serviceClient
    .from("strings")
    .insert(stringInserts)
    .select("id, inverter_id, string_index, capacity_kw, status");
  if (strErr) throw new Error(`Demo strings insert failed: ${strErr.message}`);

  // Intraday solar bell-curve timestamps (all gaps <= 30m so streaks never falsely reset)
  // Includes two 15-min polling intervals at 04:45 & 05:00 UTC (10:15 & 10:30 IST) for a realistic transient shadow dip + recovery
  const intradaySlots = [
    { utc: "02:30:00", frac: 0.30, isShadowWindow: false },
    { utc: "03:00:00", frac: 0.46, isShadowWindow: false },
    { utc: "03:30:00", frac: 0.62, isShadowWindow: false },
    { utc: "04:00:00", frac: 0.76, isShadowWindow: false },
    { utc: "04:30:00", frac: 0.86, isShadowWindow: false },
    { utc: "04:45:00", frac: 0.90, isShadowWindow: true },
    { utc: "05:00:00", frac: 0.93, isShadowWindow: true },
    { utc: "05:30:00", frac: 0.97, isShadowWindow: false },
    { utc: "06:00:00", frac: 1.00, isShadowWindow: false },
    { utc: "06:30:00", frac: 0.98, isShadowWindow: false },
    { utc: "07:00:00", frac: 0.94, isShadowWindow: false },
    { utc: "07:30:00", frac: 0.88, isShadowWindow: false },
    { utc: "08:00:00", frac: 0.78, isShadowWindow: false },
    { utc: "08:30:00", frac: 0.66, isShadowWindow: false },
    { utc: "09:00:00", frac: 0.54, isShadowWindow: false },
  ];

  const strTelRows: any[] = [];
  // Seed 2 days of intraday curves: day 1 ago = healthy historical baseline; day 0 (today) = active anomalies + transient shadow
  for (let dayOffset = 1; dayOffset >= 0; dayOffset--) {
    const d = new Date(today.getTime() - dayOffset * 86400_000);
    const ymd = d.toISOString().slice(0, 10);
    const isToday = dayOffset === 0;

    for (const slot of intradaySlots) {
      const tsIso = `${ymd}T${slot.utc}.000Z`;
      // Don't seed future timestamps for today beyond now + 30m
      if (isToday && new Date(tsIso).getTime() > today.getTime() + 30 * 60_000) {
        continue;
      }

      for (const s of createdStrings ?? []) {
        const isWingBFault = s.inverter_id === DEMO_INVERTERS[3].id && s.string_index === 3;
        const isGreenTechDisconnected = s.inverter_id === DEMO_INVERTERS[5].id && s.string_index === 6;
        const isWingATransientShadow = s.inverter_id === DEMO_INVERTERS[1].id && s.string_index === 2;

        // Small realistic per-string offset so sibling curves are visually distinct
        const jitterA = ((s.string_index % 4) - 1.5) * 0.14;
        const jitterV = ((s.string_index % 3) - 1) * 3;
        const nominalPeakA = 12.2;
        const healthyA = Math.max(0.5, nominalPeakA * slot.frac + jitterA);
        const healthyV = 618 + Math.round(slot.frac * 18) + jitterV;

        let curA = healthyA;
        let curV = healthyV;
        let ptStatus: string = "ok";

        if (isToday) {
          if (isWingBFault) {
            // Severe sustained drop / near-open-circuit fault (-80% current)
            curA = Number((healthyA * 0.18).toFixed(2));
            curV = 576;
            ptStatus = "fault";
          } else if (isGreenTechDisconnected) {
            // Blown DC fuse / disconnected string (0.0A vs ~10A sibling strings)
            curA = 0.0;
            curV = 590;
            ptStatus = "fault";
          } else if (isWingATransientShadow && slot.isShadowWindow) {
            // Brief passing shadow (drops -65% to ~3.8A for 15-30 mins, then recovers cleanly!)
            curA = Number((healthyA * 0.35).toFixed(2));
            curV = healthyV - 10;
            ptStatus = "underperforming";
          }
        }

        const kw = Number(((curV * curA) / 1000).toFixed(3));
        strTelRows.push({
          string_id: s.id,
          timestamp: tsIso,
          voltage_v: Number(curV.toFixed(1)),
          current_a: Number(curA.toFixed(2)),
          power_kw: kw,
          status: ptStatus,
        });
      }
    }
  }

  for (let i = 0; i < strTelRows.length; i += 200) {
    const { error: stErr } = await serviceClient.from("string_telemetry").insert(strTelRows.slice(i, i + 200));
    if (stErr) throw new Error(`Demo string_telemetry insert failed: ${stErr.message}`);
  }

  // 8. Seed Sample Alerts & Issues (for Technical Intelligence, Senior Tech Queue & Admin)
  const { data: insertedAlerts, error: alertErr } = await serviceClient
    .from("alerts")
    .insert([
      {
        org_id: DEMO_ORG_ID,
        site_id: DEMO_SITES[1].id,
        inverter_id: DEMO_INVERTERS[3].id,
        code: "STRING_PERFORMANCE_DEVIATION",
        severity: "critical",
        title: "String #3 Current Drop — Wing B Inv B2 (-81%)",
        description: "DC String #3 current fell to 1.6A vs sibling average 8.8A during peak irradiance. Suspected blown DC fuse or MC4 open circuit.",
        status: "open",
        triggered_at: new Date(today.getTime() - 3 * 3600_000).toISOString(),
      },
      {
        org_id: DEMO_ORG_ID,
        site_id: DEMO_SITES[1].id,
        inverter_id: DEMO_INVERTERS[3].id,
        code: "INVERTER_OVER_TEMP",
        severity: "high",
        title: "Elevated Heatsink Temperature (58.4°C) — Wing B Inv B2",
        description: "Inverter heatsink temperature exceeded 55°C threshold; check intake fan and airflow clearance.",
        status: "acknowledged",
        triggered_at: new Date(today.getTime() - 5 * 3600_000).toISOString(),
      },
      {
        org_id: DEMO_ORG_ID,
        site_id: DEMO_SITES[2].id,
        inverter_id: DEMO_INVERTERS[5].id,
        code: "STRING_ANOMALY",
        severity: "critical",
        title: "String #6 Disconnected (0.0A) — GreenTech Inv G2",
        description: "String #6 current dropped to 0.0A while sibling Strings #1–#5 average 8.8A. Open circuit / blown DC fuse confirmed.",
        status: "open",
        triggered_at: new Date(today.getTime() - 4 * 3600_000).toISOString(),
      },
    ])
    .select("id, code");
  if (alertErr) throw new Error(`Demo alerts insert failed: ${alertErr.message}`);

  const alertByCode = new Map((insertedAlerts ?? []).map((a: any) => [a.code, a.id]));

  const { error: tktErr } = await serviceClient.from("tickets").insert([
    {
      org_id: DEMO_ORG_ID,
      site_id: DEMO_SITES[1].id,
      alert_id: alertByCode.get("STRING_PERFORMANCE_DEVIATION") ?? null,
      title: "Inspect Wing B Inv B2 — String #3 Sustained Current Drop",
      description: "Technical Intelligence flagged 81% current drop on String #3. Check DC fuse, MC4 connectors, and perform IV-curve check.",
      status: "open",
      priority: "p1",
      assignee_id: userIds.senior_technician,
      created_by: userIds.epc_admin,
      troubleshooting_stage: "physical_inspection_required",
      request_source: "internal",
    },
    {
      org_id: DEMO_ORG_ID,
      site_id: DEMO_SITES[2].id,
      alert_id: alertByCode.get("STRING_ANOMALY") ?? null,
      title: "Inspect GreenTech Inv G2 — String #6 Disconnected (0A)",
      description: "Technical Intelligence confirmed 0.0A open circuit on String #6 while sibling strings operate normally.",
      status: "in_progress",
      priority: "p1",
      assignee_id: userIds.senior_technician,
      created_by: userIds.epc_admin,
      troubleshooting_stage: "diagnosing",
      request_source: "internal",
    },
    {
      org_id: DEMO_ORG_ID,
      site_id: DEMO_SITES[0].id,
      alert_id: null,
      title: "Grid Over-Voltage Trip Recovery — Wing A Inv A1",
      description: "Transient grid voltage spike cleared automatically; telemetry verified back to normal baseline.",
      status: "resolved",
      priority: "p3",
      assignee_id: userIds.senior_technician,
      created_by: userIds.epc_admin,
      resolved_at: new Date(today.getTime() - 5 * 86400_000).toISOString(),
      troubleshooting_stage: "resolved",
      request_source: "internal",
    },
    {
      org_id: DEMO_ORG_ID,
      site_id: DEMO_SITES[0].id,
      alert_id: null,
      title: "Physical / Roof Inspection — Horizon Towers — Wing A",
      description: "Society committee noticed birds nesting under the south-east array row and requested a technician visit to inspect wiring and clean beneath panels.",
      status: "open",
      priority: "p2",
      created_by: userIds.client,
      troubleshooting_stage: "new",
      request_source: "client_portal",
      requested_visit_type: "Physical / Roof Inspection",
      requested_preferred_date: new Date(today.getTime() + 2 * 86400_000).toISOString().slice(0, 10),
      requester_phone: "+91 98201 44510",
    },
  ]);
  if (tktErr) throw new Error(`Demo tickets insert failed: ${tktErr.message}`);

  // 8b. Seed Active AMC Contracts with Contracted Cleaning Cycle Quotas (24 cleanings/year)
  const sixMonthsFromNow = new Date(today.getTime() + 180 * 86400_000).toISOString().slice(0, 10);
  const { error: contractErr } = await serviceClient.from("contracts").insert([
    {
      org_id: DEMO_ORG_ID,
      site_id: DEMO_SITES[0].id,
      client_org_id: DEMO_ORG_ID,
      contract_number: "DEMO-AMC-2026-001",
      contract_type: "full_om",
      status: "active",
      start_date: sixMonthsAgo,
      end_date: sixMonthsFromNow,
      billing_frequency: "quarterly",
      contract_value_inr: 120000,
      billing_amount_per_cycle_inr: 30000,
      annual_escalation_pct: 5,
      sla_tier: "standard",
      payment_terms_days: 30,
      contracted_cleanings_count: 24,
      auto_renew: true,
      terms_notes: "Annual Comprehensive O&M Contract — 24 scheduled module washings per cycle.",
    },
    {
      org_id: DEMO_ORG_ID,
      site_id: DEMO_SITES[1].id,
      client_org_id: DEMO_ORG_ID,
      contract_number: "DEMO-AMC-2026-002",
      contract_type: "full_om",
      status: "active",
      start_date: sixMonthsAgo,
      end_date: sixMonthsFromNow,
      billing_frequency: "quarterly",
      contract_value_inr: 115000,
      billing_amount_per_cycle_inr: 28750,
      annual_escalation_pct: 5,
      sla_tier: "standard",
      payment_terms_days: 30,
      contracted_cleanings_count: 24,
      auto_renew: true,
      terms_notes: "Annual Comprehensive O&M Contract — 24 scheduled module washings per cycle.",
    },
    {
      org_id: DEMO_ORG_ID,
      site_id: DEMO_SITES[2].id,
      client_org_id: DEMO_ORG_ID,
      contract_number: "DEMO-AMC-2026-003",
      contract_type: "full_om",
      status: "active",
      start_date: sixMonthsAgo,
      end_date: sixMonthsFromNow,
      billing_frequency: "quarterly",
      contract_value_inr: 210000,
      billing_amount_per_cycle_inr: 52500,
      annual_escalation_pct: 5,
      sla_tier: "premium",
      payment_terms_days: 30,
      contracted_cleanings_count: 24,
      auto_renew: true,
      terms_notes: "Industrial Preventive O&M Contract — 24 scheduled module washings per cycle.",
    },
  ]);
  if (contractErr) throw new Error(`Demo contracts insert failed: ${contractErr.message}`);

  // 9. Populate Full-Month Cleaning Scheduler Across the Entire Month + Sample Evidence Photos
  const currentPeriod = todayStr.slice(0, 7);
  const yearNum = today.getFullYear();
  const monthNum = today.getMonth() + 1;
  const daysInCurrMonth = new Date(yearNum, monthNum, 0).getDate();
  const dateInMonth = (day: number) => {
    const clamped = Math.max(1, Math.min(daysInCurrMonth, day));
    return `${currentPeriod}-${String(clamped).padStart(2, "0")}`;
  };

  // Seed 3 Completed Cleaning Logs with Sample Evidence Photos (Safety, Before, After, Damage)
  const completedDateA = dateInMonth(2);
  const completedDateB = dateInMonth(4);
  const completedDateG = dateInMonth(6);

  const { data: insertedLogs, error: logErr } = await serviceClient
    .from("cleaning_logs")
    .insert([
      {
        site_id: DEMO_SITES[0].id,
        performed_by: userIds.technician,
        performed_at: `${completedDateA}T09:45:00+05:30`,
        next_due_on: dateInMonth(17),
        remarks: "Completed full 50 kWp rooftop wash on Wing A. All glass surfaces spotless and generation recovered.",
        safety_photo_url: DEMO_PHOTOS.safety,
        before_photo_url: DEMO_PHOTOS.before,
        after_photo_url: DEMO_PHOTOS.after,
        latitude: 19.21831,
        longitude: 72.97812,
        gps_accuracy: 5.4,
        geo_tagged_at: `${completedDateA}T09:45:00+05:30`,
        damage_observed: false,
      },
      {
        site_id: DEMO_SITES[1].id,
        performed_by: userIds.technician,
        performed_at: `${completedDateB}T10:20:00+05:30`,
        next_due_on: dateInMonth(19),
        remarks: "Completed array wash on Wing B; flagged minor glass micro-crack & loose MC4 clip near Row 3.",
        safety_photo_url: DEMO_PHOTOS.safety,
        before_photo_url: DEMO_PHOTOS.before,
        after_photo_url: DEMO_PHOTOS.after,
        damage_observed: true,
        damage_type: "Micro-crack / Loose MC4 Clip",
        damage_photo_url: DEMO_PHOTOS.damage,
        latitude: 19.21892,
        longitude: 72.97864,
        gps_accuracy: 6.2,
        geo_tagged_at: `${completedDateB}T10:20:00+05:30`,
      },
      {
        site_id: DEMO_SITES[2].id,
        performed_by: userIds.technician_2,
        performed_at: `${completedDateG}T11:30:00+05:30`,
        next_due_on: dateInMonth(21),
        remarks: "Completed 100 kWp wash at GreenTech Logistics Park; verified water drainage and junction box seals.",
        safety_photo_url: DEMO_PHOTOS.safety,
        before_photo_url: DEMO_PHOTOS.before,
        after_photo_url: DEMO_PHOTOS.after,
        latitude: 19.29672,
        longitude: 73.06314,
        gps_accuracy: 8.5,
        geo_tagged_at: `${completedDateG}T11:30:00+05:30`,
        damage_observed: false,
      },
    ])
    .select("id, site_id");
  if (logErr) throw new Error(`Demo cleaning_logs insert failed: ${logErr.message}`);

  const logBySite = new Map((insertedLogs ?? []).map((l: any) => [l.site_id, l.id]));

  // Create published Monthly Cleaning Plan for the current month
  const { data: planRow, error: planErr } = await serviceClient
    .from("cleaning_plans")
    .insert({
      org_id: DEMO_ORG_ID,
      year: yearNum,
      month: monthNum,
      status: "published",
      planning_capacity_mins: 480,
      scheduling_tolerance_days: 2,
      notes: "Full-month Demo Cleaning Plan across Alpha & Beta Crews (12 scheduled visits).",
      created_by: userIds.epc_admin,
      approved_by: userIds.epc_admin,
      approved_at: new Date().toISOString(),
      published_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (planErr) throw new Error(`Demo cleaning_plans insert failed: ${planErr.message}`);

  // Spread 12 plan assignments across the entire month (Week 1, Week 2, Week 3, Week 4)
  const monthlyAssignments = [
    // Week 1 (Completed)
    { siteIdx: 0, teamId: DEMO_TEAM_ID, day: 2, seq: 1, mins: 90, note: "Cycle 1 — Horizon Wing A (Completed)" },
    { siteIdx: 1, teamId: DEMO_TEAM_ID, day: 4, seq: 1, mins: 90, note: "Cycle 1 — Horizon Wing B (Completed)" },
    { siteIdx: 2, teamId: DEMO_TEAM_2_ID, day: 6, seq: 1, mins: 120, note: "Cycle 1 — GreenTech Park (Completed)" },
    // Week 2 (Active / Today & Upcoming)
    { siteIdx: 0, teamId: DEMO_TEAM_ID, day: today.getDate(), seq: 1, mins: 90, note: "Mid-month wash — Horizon Wing A (Today)" },
    { siteIdx: 2, teamId: DEMO_TEAM_2_ID, day: Math.min(daysInCurrMonth, today.getDate() + 1), seq: 1, mins: 120, note: "Dust spot-clean — GreenTech Park" },
    { siteIdx: 1, teamId: DEMO_TEAM_ID, day: Math.min(daysInCurrMonth, today.getDate() + 3), seq: 1, mins: 90, note: "Post-fault panel inspection & wash — Wing B" },
    // Week 3 (Cycle 2)
    { siteIdx: 0, teamId: DEMO_TEAM_ID, day: 17, seq: 1, mins: 90, note: "Cycle 2 — Horizon Wing A (15-day rule)" },
    { siteIdx: 1, teamId: DEMO_TEAM_ID, day: 19, seq: 1, mins: 90, note: "Cycle 2 — Horizon Wing B (15-day rule)" },
    { siteIdx: 2, teamId: DEMO_TEAM_2_ID, day: 21, seq: 1, mins: 120, note: "Cycle 2 — GreenTech Park (15-day rule)" },
    // Week 4 (End-of-Month Preventive Pass)
    { siteIdx: 0, teamId: DEMO_TEAM_ID, day: 25, seq: 1, mins: 90, note: "End-of-month QA wash — Horizon Wing A" },
    { siteIdx: 1, teamId: DEMO_TEAM_ID, day: 27, seq: 1, mins: 90, note: "End-of-month QA wash — Horizon Wing B" },
    { siteIdx: 2, teamId: DEMO_TEAM_2_ID, day: 29, seq: 1, mins: 120, note: "End-of-month QA wash — GreenTech Park" },
  ];

  if (planRow?.id) {
    const { error: assignErr } = await serviceClient.from("cleaning_plan_assignments").insert(
      monthlyAssignments.map((a) => ({
        plan_id: planRow.id,
        site_id: DEMO_SITES[a.siteIdx].id,
        team_id: a.teamId,
        target_date: dateInMonth(a.day),
        scheduled_date: dateInMonth(a.day),
        sequence_order: a.seq,
        estimated_cleaning_mins: a.mins,
        constraint_state: "valid",
        scheduler_rationale: a.note,
      }))
    );
    if (assignErr) throw new Error(`Demo plan_assignments insert failed: ${assignErr.message}`);
  }

  // Canonical Cleaning Visits (4 per site = 12 visits across the entire month)
  const visitSeqCounter = new Map<number, number>();
  const visitInserts = monthlyAssignments.map((a) => {
    const nextSeq = (visitSeqCounter.get(a.siteIdx) || 0) + 1;
    visitSeqCounter.set(a.siteIdx, nextSeq);
    const schedDate = dateInMonth(a.day);
    const isCompleted = nextSeq === 1;
    const assignedTech = a.teamId === DEMO_TEAM_ID ? userIds.technician : userIds.technician_2;

    return {
      org_id: DEMO_ORG_ID,
      site_id: DEMO_SITES[a.siteIdx].id,
      cycle_period: currentPeriod,
      visit_sequence_in_month: nextSeq,
      target_due_date: schedDate,
      scheduled_date: schedDate,
      status: isCompleted ? "completed" : "published",
      assigned_team_id: a.teamId,
      assigned_technician_id: assignedTech,
      execution_log_id: isCompleted ? (logBySite.get(DEMO_SITES[a.siteIdx].id) ?? null) : null,
      completed_at: isCompleted ? `${schedDate}T10:30:00+05:30` : null,
      planner_rationale: a.note,
    };
  });

  const { error: visErr } = await serviceClient.from("cleaning_visits").insert(visitInserts);
  if (visErr) throw new Error(`Demo cleaning_visits insert failed: ${visErr.message}`);

  // Active Work Orders for Today & Upcoming (for Technician Route & Service Requests)
  const { error: woErr } = await serviceClient.from("work_orders").insert([
    {
      org_id: DEMO_ORG_ID,
      site_id: DEMO_SITES[0].id,
      technician_id: userIds.technician,
      team_id: DEMO_TEAM_ID,
      created_by: userIds.epc_admin,
      title: "Preventive Panel Cleaning — Horizon Towers Wing A",
      description: "Scheduled 15-day preventive panel wash for Horizon Towers — Wing A (50 kWp).",
      type: "cleaning",
      status: "scheduled",
      scheduled_date: todayStr,
      estimated_duration_mins: 90,
    },
    {
      org_id: DEMO_ORG_ID,
      site_id: DEMO_SITES[2].id,
      technician_id: userIds.technician_2,
      team_id: DEMO_TEAM_2_ID,
      created_by: userIds.epc_admin,
      title: "Preventive Panel Cleaning — GreenTech Logistics Park",
      description: "Scheduled preventive panel wash for GreenTech Logistics Park (100 kWp).",
      type: "cleaning",
      status: "scheduled",
      scheduled_date: dateInMonth(Math.min(daysInCurrMonth, today.getDate() + 1)),
      estimated_duration_mins: 120,
    },
  ]);
  if (woErr) throw new Error(`Demo work_orders insert failed: ${woErr.message}`);

  return { userIds };
}
