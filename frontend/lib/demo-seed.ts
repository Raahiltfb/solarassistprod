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

  // 2. Ensure all 4 Demo Auth Users & Profiles exist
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
  const lastCleanedStr = new Date(today.getTime() - 10 * 86400_000).toISOString().slice(0, 10);
  const nextCleanStr = new Date(today.getTime() + 5 * 86400_000).toISOString().slice(0, 10);

  // 3. Upsert Demo Sites
  for (const s of DEMO_SITES) {
    await serviceClient.from("sites").upsert(
      {
        ...s,
        org_id: DEMO_ORG_ID,
        client_id: userIds.client,
        client_org_id: DEMO_ORG_ID,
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

  // 5b. Upsert Site Cleaning Rules for all 3 Demo Sites
  for (let i = 0; i < DEMO_SITES.length; i++) {
    await serviceClient.from("site_cleaning_rules").upsert(
      {
        site_id: DEMO_SITES[i].id,
        normal_interval_days: 15,
        monsoon_interval_days: 30,
        allowed_weekdays: [1, 2, 3, 4, 5],
        estimated_cleaning_mins: 90,
        preferred_team_id: i < 2 ? DEMO_TEAM_ID : DEMO_TEAM_2_ID,
        is_override: false,
      },
      { onConflict: "site_id" }
    );
  }

  // 6. Clean up previous operational demo rows so Reset Demo restores a pristine state
  const demoSiteIds = DEMO_SITES.map((s) => s.id);
  const demoInvIds = DEMO_INVERTERS.map((i) => i.id);

  await Promise.all([
    serviceClient.from("cleaning_logs").delete().in("site_id", demoSiteIds),
    serviceClient.from("cleaning_visits").delete().in("site_id", demoSiteIds),
    serviceClient.from("cleaning_plans").delete().eq("org_id", DEMO_ORG_ID),
    serviceClient.from("work_orders").delete().in("site_id", demoSiteIds),
    serviceClient.from("tickets").delete().in("site_id", demoSiteIds),
    serviceClient.from("alerts").delete().in("site_id", demoSiteIds),
  ]);

  // 7. Seed Telemetry if missing for the last 45 days (so charts & reports look rich immediately)
  const { count: existingTelCount } = await serviceClient
    .from("telemetry")
    .select("*", { count: "exact", head: true })
    .in("inverter_id", demoInvIds);

  if (!existingTelCount || existingTelCount < 50) {
    await serviceClient.from("telemetry").delete().in("inverter_id", demoInvIds);
    const telRows: any[] = [];
    for (let dayOffset = 45; dayOffset >= 0; dayOffset--) {
      const d = new Date(today.getTime() - dayOffset * 86400_000);
      const ymd = d.toISOString().slice(0, 10);
      for (const inv of DEMO_INVERTERS) {
        const cap = inv.capacity_kw;
        const factor = inv.id === DEMO_INVERTERS[3].id && dayOffset <= 1 ? 0.55 : 0.92 + ((dayOffset % 5) * 0.02);
        const dailyKwh = Number((cap * 4.3 * factor).toFixed(1));
        telRows.push({
          inverter_id: inv.id,
          timestamp: `${ymd}T07:30:00.000Z`,
          ac_power_kw: Number((cap * 0.72 * factor).toFixed(2)),
          dc_power_kw: Number((cap * 0.75 * factor).toFixed(2)),
          daily_energy_kwh: dailyKwh,
          total_energy_kwh: Number((dailyKwh * (46 - dayOffset)).toFixed(1)),
          inverter_temp_c: 41.5,
          efficiency_pct: 97.6,
        });
      }
    }
    for (let i = 0; i < telRows.length; i += 100) {
      await serviceClient.from("telemetry").insert(telRows.slice(i, i + 100));
    }
  }

  // 8. Seed Sample Alert + Ticket (for Senior Tech & Admin)
  const { data: alertRow } = await serviceClient
    .from("alerts")
    .insert({
      site_id: DEMO_SITES[1].id,
      inverter_id: DEMO_INVERTERS[3].id,
      severity: "high",
      category: "string_fault",
      title: "String Current Imbalance Detected (Wing B • Inv B2)",
      description: "DC string 3 current dropped 38% below sibling strings during peak irradiance.",
      status: "open",
      triggered_at: new Date(today.getTime() - 3 * 3600_000).toISOString(),
    })
    .select("id")
    .single();

  await serviceClient.from("tickets").insert({
    site_id: DEMO_SITES[1].id,
    alert_id: alertRow?.id ?? null,
    title: "Inspect Wing B Inv B2 — String 3 Underperformance",
    description: "Remote diagnostics flagged 38% DC current drop on String 3. Physical inspection & thermal check requested.",
    status: "open",
    priority: "p2",
    troubleshooting_stage: "physical_inspection_required",
    assigned_to: userIds.senior_technician,
  });

  // 9. Populate Monthly Cleaning Scheduler (Plan, Assignments, Visits, Work Orders & Completed Logs)
  const currentPeriod = todayStr.slice(0, 7);
  const yearNum = today.getFullYear();
  const monthNum = today.getMonth() + 1;
  const daysInCurrMonth = new Date(yearNum, monthNum, 0).getDate();
  const dateInMonth = (day: number) => {
    const clamped = Math.max(1, Math.min(daysInCurrMonth, day));
    return `${currentPeriod}-${String(clamped).padStart(2, "0")}`;
  };

  // Seed completed cleaning logs from earlier in the month
  const completedLogDate1 = dateInMonth(Math.max(1, today.getDate() - 6));
  const completedLogDate2 = dateInMonth(Math.max(1, today.getDate() - 4));

  const { data: insertedLogs } = await serviceClient
    .from("cleaning_logs")
    .insert([
      {
        site_id: DEMO_SITES[1].id,
        performed_by: userIds.technician,
        performed_at: `${completedLogDate1}T10:15:00+05:30`,
        next_due_on: dateInMonth(Math.min(daysInCurrMonth, today.getDate() + 9)),
        remarks: "Completed full array wash on Wing B; checked MC4 connectors.",
        latitude: 19.21892,
        longitude: 72.97864,
        gps_accuracy: 6.2,
        geo_tagged_at: `${completedLogDate1}T10:15:00+05:30`,
        damage_observed: false,
      },
      {
        site_id: DEMO_SITES[2].id,
        performed_by: userIds.technician_2,
        performed_at: `${completedLogDate2}T11:30:00+05:30`,
        next_due_on: dateInMonth(Math.min(daysInCurrMonth, today.getDate() + 11)),
        remarks: "Completed full array wash at GreenTech Logistics Park and checked junction box seals.",
        latitude: 19.29672,
        longitude: 73.06314,
        gps_accuracy: 8.5,
        geo_tagged_at: `${completedLogDate2}T11:30:00+05:30`,
        damage_observed: false,
      },
    ])
    .select("id, site_id");

  const logBySite = new Map((insertedLogs ?? []).map((l: any) => [l.site_id, l.id]));

  // Create published Monthly Cleaning Plan for the current month
  const { data: planRow } = await serviceClient
    .from("cleaning_plans")
    .insert({
      org_id: DEMO_ORG_ID,
      year: yearNum,
      month: monthNum,
      status: "published",
      planning_capacity_mins: 480,
      scheduling_tolerance_days: 2,
      notes: "Auto-generated Demo Monthly Cleaning Plan across Alpha & Beta Crews.",
      created_by: userIds.epc_admin,
      approved_by: userIds.epc_admin,
      approved_at: new Date().toISOString(),
      published_at: new Date().toISOString(),
    })
    .select("id")
    .single();

  const cycle2DayA = dateInMonth(Math.min(daysInCurrMonth, today.getDate() + 14));
  const cycle2DayB = dateInMonth(Math.min(daysInCurrMonth, today.getDate() + 9));
  const cycle2DayG = dateInMonth(Math.min(daysInCurrMonth, today.getDate() + 11));
  const upcomingDayB = dateInMonth(Math.min(daysInCurrMonth, today.getDate() + 2));

  if (planRow?.id) {
    await serviceClient.from("cleaning_plan_assignments").insert([
      {
        plan_id: planRow.id,
        site_id: DEMO_SITES[0].id,
        team_id: DEMO_TEAM_ID,
        target_date: todayStr,
        scheduled_date: todayStr,
        sequence_order: 1,
        estimated_cleaning_mins: 90,
        constraint_state: "valid",
        scheduler_rationale: "Due today on 15-day preventive cycle (Demo Alpha Crew).",
      },
      {
        plan_id: planRow.id,
        site_id: DEMO_SITES[1].id,
        team_id: DEMO_TEAM_ID,
        target_date: upcomingDayB,
        scheduled_date: upcomingDayB,
        sequence_order: 2,
        estimated_cleaning_mins: 90,
        constraint_state: "valid",
        scheduler_rationale: "Scheduled follow-up cleaning for Wing B.",
      },
      {
        plan_id: planRow.id,
        site_id: DEMO_SITES[2].id,
        team_id: DEMO_TEAM_2_ID,
        target_date: todayStr,
        scheduled_date: todayStr,
        sequence_order: 1,
        estimated_cleaning_mins: 120,
        constraint_state: "valid",
        scheduler_rationale: "Assigned to Demo Beta Crew (Bhiwandi cluster).",
      },
    ]);
  }

  await serviceClient.from("cleaning_visits").insert([
    {
      org_id: DEMO_ORG_ID,
      site_id: DEMO_SITES[0].id,
      cycle_period: currentPeriod,
      visit_sequence_in_month: 1,
      target_due_date: todayStr,
      scheduled_date: todayStr,
      status: "published",
      assigned_team_id: DEMO_TEAM_ID,
      assigned_technician_id: userIds.technician,
      planner_rationale: "Scheduled 15-day preventive cleaning cycle (Demo Alpha Crew).",
    },
    {
      org_id: DEMO_ORG_ID,
      site_id: DEMO_SITES[0].id,
      cycle_period: currentPeriod,
      visit_sequence_in_month: 2,
      target_due_date: cycle2DayA,
      scheduled_date: cycle2DayA,
      status: "published",
      assigned_team_id: DEMO_TEAM_ID,
      assigned_technician_id: userIds.technician,
      planner_rationale: "Second cycle in month (15-day rule).",
    },
    {
      org_id: DEMO_ORG_ID,
      site_id: DEMO_SITES[1].id,
      cycle_period: currentPeriod,
      visit_sequence_in_month: 1,
      target_due_date: completedLogDate1,
      scheduled_date: completedLogDate1,
      status: "completed",
      assigned_team_id: DEMO_TEAM_ID,
      assigned_technician_id: userIds.technician,
      execution_log_id: logBySite.get(DEMO_SITES[1].id) ?? null,
      completed_at: `${completedLogDate1}T10:15:00+05:30`,
      planner_rationale: "Cycle 1 completed by Demo Alpha Crew.",
    },
    {
      org_id: DEMO_ORG_ID,
      site_id: DEMO_SITES[1].id,
      cycle_period: currentPeriod,
      visit_sequence_in_month: 2,
      target_due_date: cycle2DayB,
      scheduled_date: cycle2DayB,
      status: "published",
      assigned_team_id: DEMO_TEAM_ID,
      assigned_technician_id: userIds.technician,
      planner_rationale: "Cycle 2 upcoming (15-day interval).",
    },
    {
      org_id: DEMO_ORG_ID,
      site_id: DEMO_SITES[2].id,
      cycle_period: currentPeriod,
      visit_sequence_in_month: 1,
      target_due_date: completedLogDate2,
      scheduled_date: completedLogDate2,
      status: "completed",
      assigned_team_id: DEMO_TEAM_2_ID,
      assigned_technician_id: userIds.technician_2,
      execution_log_id: logBySite.get(DEMO_SITES[2].id) ?? null,
      completed_at: `${completedLogDate2}T11:30:00+05:30`,
      planner_rationale: "Cycle 1 completed by Demo Beta Crew.",
    },
    {
      org_id: DEMO_ORG_ID,
      site_id: DEMO_SITES[2].id,
      cycle_period: currentPeriod,
      visit_sequence_in_month: 2,
      target_due_date: cycle2DayG,
      scheduled_date: cycle2DayG,
      status: "published",
      assigned_team_id: DEMO_TEAM_2_ID,
      assigned_technician_id: userIds.technician_2,
      planner_rationale: "Cycle 2 upcoming (Demo Beta Crew).",
    },
  ]);

  await serviceClient.from("work_orders").insert([
    {
      org_id: DEMO_ORG_ID,
      site_id: DEMO_SITES[0].id,
      type: "cleaning",
      status: "scheduled",
      scheduled_date: todayStr,
      assigned_to: userIds.technician,
      assigned_team_id: DEMO_TEAM_ID,
      notes: "Demo preventive panel cleaning for Horizon Towers — Wing A.",
    },
    {
      org_id: DEMO_ORG_ID,
      site_id: DEMO_SITES[2].id,
      type: "cleaning",
      status: "scheduled",
      scheduled_date: upcomingDayB,
      assigned_to: userIds.technician_2,
      assigned_team_id: DEMO_TEAM_2_ID,
      notes: "Demo preventive panel cleaning for GreenTech Logistics Park.",
    },
  ]);

  return { userIds };
}
