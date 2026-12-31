import assert from "node:assert/strict";
import {
  computeEffectiveStopMinutes,
  findNextSpilloverBufferDate,
  generateMonthlyCleaningPlan,
  getIsoWeekday,
  getTeamDailyBudgetMins,
} from "../frontend/lib/cleaning-scheduler";
import { calibrateWashDurationEma, rankStandbyCandidates } from "../frontend/lib/cleaning-standby";
import { createPreConfirmToken, verifyPreConfirmToken } from "../frontend/lib/pre-confirm-token";
import type { CleaningLocation, Site, SiteCleaningRule, TechnicianTeam } from "../frontend/lib/types";

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err: any) {
    console.error(`  FAIL  ${name}\n   -> ${err?.message || err}`);
    process.exitCode = 1;
  }
}

function makeSite(overrides: Partial<Site> & { id: string; name: string }): Site {
  return {
    org_id: "org-1",
    location: "Panvel, Navi Mumbai",
    latitude: 18.9894,
    longitude: 73.1175,
    capacity_kwp: 30,
    commissioned_on: "2025-01-01",
    cleaning_cycle_days: 30,
    last_cleaned_on: "2026-12-06",
    next_cleaning_date: null,
    cleaning_schedule_type: "suggested",
    cleaning_schedule_notes: null,
    client_id: null,
    client_org_id: null,
    grid_tariff_inr_per_kwh: null,
    status: "active",
    service_tier: "full_om",
    timezone: "Asia/Kolkata",
    created_at: "2025-01-01T00:00:00Z",
    ...overrides,
  };
}

function makeRule(siteId: string, overrides?: Partial<SiteCleaningRule>): SiteCleaningRule {
  return {
    id: `rule-${siteId}`,
    site_id: siteId,
    is_configured: true,
    is_override: true,
    normal_interval_days: 30,
    monsoon_interval_days: 30,
    monsoon_start_md: "06-01",
    monsoon_end_md: "09-30",
    allowed_weekdays: [1, 2, 3, 4, 5, 6],
    blackout_dates: [],
    estimated_cleaning_mins: 90,
    required_teams: 1,
    created_at: "2025-01-01T00:00:00Z",
    updated_at: "2025-01-01T00:00:00Z",
    ...overrides,
  };
}

function makeTeam(overrides: Partial<TechnicianTeam> & { id: string; name: string }): TechnicianTeam {
  return {
    org_id: "org-1",
    base_latitude: 19.01,
    base_longitude: 73.1,
    base_address: "Panvel",
    color_code: "#3b82f6",
    is_active: true,
    team_pod_type: "core_amc",
    daily_shift_mins: 420,
    buffer_reserve_pct: 0.15,
    created_at: "2025-01-01T00:00:00Z",
    ...overrides,
  };
}

console.log("\n=== Adaptive Cleaning Scheduler & Standby Pivot Verification ===\n");

test("1. Effective stop minutes drops setup overhead to 10m with sprinklers or staged equipment", () => {
  const std = computeEffectiveStopMinutes(makeSite({ id: "s1", name: "Standard 60kW", capacity_kwp: 60 }));
  assert.equal(std.setupOverheadMins, 35);
  assert.equal(std.effectiveWashMins, 90);
  assert.equal(std.totalStopMins, 125);

  const spr = computeEffectiveStopMinutes(
    makeSite({ id: "s2", name: "Sprinkler 100kW", capacity_kwp: 100, has_sprinklers: true })
  );
  assert.equal(spr.setupOverheadMins, 10);
  assert.equal(spr.effectiveWashMins, 50);
  assert.equal(spr.totalStopMins, 60);

  const staged = computeEffectiveStopMinutes(
    makeSite({ id: "s3", name: "Staged 40kW", capacity_kwp: 40, equipment_staged: true, estimated_wash_mins: 55 })
  );
  assert.equal(staged.setupOverheadMins, 10);
  assert.equal(staged.effectiveWashMins, 55);
  assert.equal(staged.totalStopMins, 65);
});

test("2. Team daily Mon-Fri budget enforces 85% shift cap (360 / 420 mins)", () => {
  const team = makeTeam({ id: "t1", name: "Team A", daily_shift_mins: 420, buffer_reserve_pct: 0.15 });
  assert.equal(getTeamDailyBudgetMins(team), 360);
});

test("3. Corridor stacking packs 3 Panvel roofs (<=6km) onto 1 team on 1 weekday within 360m", () => {
  const s1 = makeSite({
    id: "p1",
    name: "Panvel Roof 1",
    latitude: 18.9894,
    longitude: 73.1175,
    capacity_kwp: 30,
    corridor_tag: "Panvel-Khandeshwar",
    equipment_staged: true,
    last_cleaned_on: "2026-12-06",
  });
  const s2 = makeSite({
    id: "p2",
    name: "Panvel Roof 2",
    latitude: 18.994,
    longitude: 73.121,
    capacity_kwp: 25,
    corridor_tag: "Panvel-Khandeshwar",
    equipment_staged: true,
    last_cleaned_on: "2026-12-06",
  });
  const s3 = makeSite({
    id: "p3",
    name: "Panvel Roof 3",
    latitude: 19.001,
    longitude: 73.115,
    capacity_kwp: 20,
    corridor_tag: "Panvel-Khandeshwar",
    equipment_staged: true,
    last_cleaned_on: "2026-12-06",
  });

  const coreTeam = makeTeam({ id: "t-core", name: "Team Core", team_pod_type: "core_amc" });
  const trialTeam = makeTeam({ id: "t-trial", name: "Team Overflow", team_pod_type: "trial_overflow" });

  const plan = generateMonthlyCleaningPlan({
    year: 2027,
    month: 1,
    sites: [s1, s2, s3],
    rules: [makeRule("p1"), makeRule("p2"), makeRule("p3")],
    teams: [coreTeam, trialTeam],
    planningCapacityMins: 420,
  });

  assert.equal(plan.assignments.length, 3);
  const dates = new Set(plan.assignments.map((a) => a.scheduled_date));
  const teamsUsed = new Set(plan.assignments.map((a) => a.team_id));
  assert.equal(dates.size, 1, `Expected all 3 corridor roofs stacked on 1 date, got: ${Array.from(dates).join(", ")}`);
  assert.deepEqual(Array.from(teamsUsed), ["t-core"], "Trial & overflow pod must remain unallocated");

  // Verify Saturday spillover buffer is preserved (none scheduled on Saturday)
  for (const a of plan.assignments) {
    const wk = getIsoWeekday(new Date(`${a.scheduled_date}T12:00:00Z`));
    assert.notEqual(wk, 6, "Saturday must stay reserved as Spillover Buffer");
  }
});

test("4. Pod isolation routes Pune-PCMC strictly to pune_regional and locks Heavy C&I multi-day on heavy_ci", () => {
  const omyaLoc: CleaningLocation = {
    id: "loc-omya",
    org_id: "org-1",
    name: "Omya",
    address: "Taloja MIDC",
    latitude: 19.075,
    longitude: 73.112,
    required_technicians: 4,
    estimated_duration_days: 6,
    cleaning_cycle_days: 30,
    allowed_weekdays: [1, 2, 3, 4, 5],
    corridor_tag: "Taloja-MIDC",
    created_at: "2025-01-01T00:00:00Z",
    updated_at: "2025-01-01T00:00:00Z",
  };

  const omyaSite = makeSite({
    id: "s-omya",
    name: "Omya 1000kW",
    location: "Taloja MIDC",
    capacity_kwp: 1000,
    cleaning_location_id: "loc-omya",
    corridor_tag: "Taloja-MIDC",
    last_cleaned_on: "2026-12-05",
  });

  const puneSite = makeSite({
    id: "s-pune",
    name: "Chakan Factory",
    location: "Chakan, Pune",
    latitude: 18.7606,
    longitude: 73.8636,
    capacity_kwp: 80,
    corridor_tag: "Pune-PCMC",
    last_cleaned_on: "2026-12-08",
  });

  const teams = [
    makeTeam({ id: "t-core", name: "Core Team", team_pod_type: "core_amc" }),
    makeTeam({ id: "t-heavy-1", name: "Heavy 1", team_pod_type: "heavy_ci" }),
    makeTeam({ id: "t-heavy-2", name: "Heavy 2", team_pod_type: "heavy_ci" }),
    makeTeam({ id: "t-pune", name: "Pune Pod", team_pod_type: "pune_regional", base_latitude: 18.62, base_longitude: 73.8 }),
    makeTeam({ id: "t-trial", name: "Trial Pod", team_pod_type: "trial_overflow" }),
  ];

  const plan = generateMonthlyCleaningPlan({
    year: 2027,
    month: 1,
    sites: [omyaSite, puneSite],
    locations: [omyaLoc],
    rules: [
      makeRule("s-omya", { required_teams: 2, allowed_weekdays: [1, 2, 3, 4, 5] }),
      makeRule("s-pune", { allowed_weekdays: [1, 2, 3, 4, 5] }),
    ],
    teams,
  });

  const puneAssigns = plan.assignments.filter((a) => a.site_id === "s-pune");
  assert.equal(puneAssigns.length, 1);
  assert.equal(puneAssigns[0].team_id, "t-pune", "Pune-PCMC site must route strictly to pune_regional pod");

  const omyaAssigns = plan.assignments.filter((a) => a.site_id === "s-omya");
  assert.equal(omyaAssigns.length, 2, "Omya (4 techs = 2 teams) must lock 2 heavy_ci teams");
  assert.ok(
    omyaAssigns.every((a) => a.team_id === "t-heavy-1" || a.team_id === "t-heavy-2"),
    "Omya must lock on heavy_ci pods"
  );
  assert.equal(
    plan.assignments.filter((a) => a.team_id === "t-trial").length,
    0,
    "trial_overflow pod must remain completely free"
  );
});

test("5. Friction-aware scheduling avoids last_gate_rejection_weekday when gate_rejection_count >= 2", () => {
  // 2027-01-05 is Tuesday (ISO weekday 2)
  const site = makeSite({
    id: "s-fric",
    name: "Strict Gate Society",
    last_cleaned_on: "2026-12-06", // target = 2027-01-05 (Tuesday)
    gate_rejection_count: 3,
    last_gate_rejection_weekday: 2, // Tuesday
  });
  const plan = generateMonthlyCleaningPlan({
    year: 2027,
    month: 1,
    sites: [site],
    rules: [makeRule("s-fric")],
    teams: [makeTeam({ id: "t1", name: "Team A" })],
  });
  assert.equal(plan.assignments.length, 1);
  const scheduledWk = getIsoWeekday(new Date(`${plan.assignments[0].scheduled_date}T12:00:00Z`));
  assert.notEqual(scheduledWk, 2, "Scheduler should penalize and avoid repeatedly rejected Tuesday");
});

test("6. Zero-Domino spillover moves blocked Tuesday visit to next Saturday (2027-01-09)", () => {
  const spillover = findNextSpilloverBufferDate("2027-01-05", { avoidWeekday: 2 });
  assert.equal(spillover, "2027-01-09");
  assert.equal(getIsoWeekday(new Date(`${spillover}T12:00:00Z`)), 6);

  // Mon-Fri only site skips Saturday and picks Wednesday 2027-01-06
  const monFriSpillover = findNextSpilloverBufferDate("2027-01-05", {
    allowedWeekdays: [1, 2, 3, 4, 5],
    avoidWeekday: 2,
  });
  assert.equal(monFriSpillover, "2027-01-06");
});

test("7. 6 km Standby Auto-Pivot selects closest pre-approved standby site fitting remaining shift", () => {
  const ranked = rankStandbyCandidates({
    originLat: 18.9894,
    originLng: 73.1175,
    todayDateStr: "2027-01-05",
    remainingShiftMins: 200,
    excludeSiteIds: ["blocked-1"],
    candidates: [
      {
        visit_id: "v-blocked",
        site_id: "blocked-1",
        name: "Blocked Site",
        latitude: 18.9894,
        longitude: 73.1175,
        is_standby_eligible: true,
        target_due_date: "2027-01-05",
        scheduled_date: "2027-01-05",
        estimated_cleaning_mins: 60,
      },
      {
        visit_id: "v-far",
        site_id: "far-1",
        name: "Too Far (15 km)",
        latitude: 19.12,
        longitude: 73.1175,
        is_standby_eligible: true,
        target_due_date: "2027-01-06",
        scheduled_date: "2027-01-06",
        estimated_cleaning_mins: 60,
      },
      {
        visit_id: "v-not-eligible",
        site_id: "no-standby",
        name: "Not Standby Eligible",
        latitude: 18.991,
        longitude: 73.118,
        is_standby_eligible: false,
        target_due_date: "2027-01-06",
        scheduled_date: "2027-01-06",
        estimated_cleaning_mins: 60,
      },
      {
        visit_id: "v-good-2",
        site_id: "good-2",
        name: "Nearby Standby B (3.5 km)",
        latitude: 19.02,
        longitude: 73.1175,
        is_standby_eligible: true,
        target_due_date: "2027-01-07",
        scheduled_date: "2027-01-07",
        estimated_cleaning_mins: 80,
      },
      {
        visit_id: "v-good-1",
        site_id: "good-1",
        name: "Closest Standby A (1.3 km)",
        latitude: 19.001,
        longitude: 73.1175,
        is_standby_eligible: true,
        target_due_date: "2027-01-09",
        scheduled_date: "2027-01-09",
        estimated_cleaning_mins: 90,
      },
      {
        visit_id: "v-too-long",
        site_id: "long-1",
        name: "Exceeds Remaining Shift",
        latitude: 18.992,
        longitude: 73.118,
        is_standby_eligible: true,
        target_due_date: "2027-01-06",
        scheduled_date: "2027-01-06",
        estimated_cleaning_mins: 240,
      },
    ],
  });

  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].visit_id, "v-good-1");
  assert.ok(ranked[0].distance_km <= 6);
  assert.equal(ranked[1].visit_id, "v-good-2");
});

test("8. Self-Calibrating Duration Engine computes EMA and clamps outliers", () => {
  const cal = calibrateWashDurationEma({
    startedAtIso: "2027-01-05T04:00:00Z",
    completedAtIso: "2027-01-05T06:00:00Z", // 120 mins total
    previousWashEstMins: 100,
    setupOverheadMins: 20, // actual wash = 100 -> EMA = 100
  });
  assert.ok(cal);
  assert.equal(cal.actualDurationMins, 120);
  assert.equal(cal.calibratedWashMins, 100);

  const faster = calibrateWashDurationEma({
    startedAtIso: "2027-01-05T04:00:00Z",
    completedAtIso: "2027-01-05T05:10:00Z", // 70 mins total
    previousWashEstMins: 100,
    setupOverheadMins: 10, // actual wash = 60 -> 0.7*100 + 0.3*60 = 88
  });
  assert.ok(faster);
  assert.equal(faster.calibratedWashMins, 88);
});

test("9. T-24h Pre-Confirm HMAC token validates genuine tokens and rejects tampered ones", () => {
  const visitId = "11111111-2222-4333-8444-555555555555";
  const token = createPreConfirmToken(visitId, "confirm");
  assert.equal(verifyPreConfirmToken(visitId, "confirm", token), true);
  assert.equal(verifyPreConfirmToken(visitId, "reschedule", token), false);
  assert.equal(verifyPreConfirmToken(visitId, "confirm", "00000000000000000000000000000000"), false);
});

test("10. Fixed anchors are preserved and soft windows (Jan 1-7) guarantee placement inside window", () => {
  const anchoredSite = makeSite({
    id: "s-anchor",
    name: "Anchored Roof",
    last_cleaned_on: "2026-12-06",
    capacity_kwp: 40,
  });
  const windowedSite = makeSite({
    id: "s-win",
    name: "First Week Promise",
    last_cleaned_on: "2026-12-18", // natural due would be Jan 17, but soft window forces Jan 1-7
    capacity_kwp: 30,
  });
  const teamA = makeTeam({ id: "t-a", name: "Team A", team_pod_type: "core_amc" });

  const plan = generateMonthlyCleaningPlan({
    year: 2027,
    month: 1,
    sites: [anchoredSite, windowedSite],
    rules: [makeRule("s-anchor"), makeRule("s-win")],
    teams: [teamA],
    existingVisits: [
      {
        site_id: "s-anchor",
        visit_sequence_in_month: 1,
        target_due_date: "2027-01-05",
        scheduled_date: "2027-01-04",
        assigned_team_id: "t-a",
        status: "published",
        estimated_cleaning_mins: 120,
        estimated_travel_mins: 20,
        estimated_distance_km: 5,
      },
      {
        site_id: "s-win",
        visit_sequence_in_month: 1,
        target_due_date: "2027-01-05",
        scheduled_date: null,
        assigned_team_id: null,
        status: "required",
        window_start_date: "2027-01-01",
        window_end_date: "2027-01-07",
      },
    ],
  });

  const anchorA = plan.assignments.find((a) => a.site_id === "s-anchor");
  assert.ok(anchorA);
  assert.equal(anchorA.scheduled_date, "2027-01-04", "Fixed anchor date must never be overwritten");
  assert.equal(anchorA.team_id, "t-a");

  const winA = plan.assignments.find((a) => a.site_id === "s-win");
  assert.ok(winA);
  assert.ok(
    winA.scheduled_date >= "2027-01-01" && winA.scheduled_date <= "2027-01-07",
    `Soft-windowed site must be placed within Jan 1-7, got ${winA.scheduled_date}`
  );
});

test("11. All-Crew Swarm Day locks all active Mumbai core_amc/heavy_ci teams simultaneously", () => {
  const swarmSite = makeSite({
    id: "s-swarm",
    name: "Mega One-Off Swarm",
    last_cleaned_on: "2026-12-06",
    capacity_kwp: 500,
  });
  const teams = [
    makeTeam({ id: "t-m1", name: "Team A", team_pod_type: "core_amc" }),
    makeTeam({ id: "t-m2", name: "Team B", team_pod_type: "heavy_ci" }),
    makeTeam({ id: "t-pune", name: "Team Pune", team_pod_type: "pune_regional" }),
    makeTeam({ id: "t-f", name: "Team F (Nilesh)", team_pod_type: "core_amc" }),
  ];

  const plan = generateMonthlyCleaningPlan({
    year: 2027,
    month: 1,
    sites: [swarmSite],
    rules: [makeRule("s-swarm")],
    teams,
    existingVisits: [
      {
        site_id: "s-swarm",
        visit_sequence_in_month: 1,
        target_due_date: "2027-01-05",
        scheduled_date: null,
        assigned_team_id: null,
        status: "required",
        requires_all_region_teams: true,
      },
    ],
  });

  const swarmAssigns = plan.assignments.filter((a) => a.site_id === "s-swarm");
  assert.equal(swarmAssigns.length, 2, "Only Mumbai core_amc/heavy_ci teams participate in swarm");
  assert.deepEqual(
    swarmAssigns.map((a) => a.team_id).sort(),
    ["t-m1", "t-m2"],
    "Pune regional and Team F (Nilesh) must not be pulled into Mumbai swarm"
  );
  assert.equal(
    new Set(swarmAssigns.map((a) => a.scheduled_date)).size,
    1,
    "All Mumbai swarm teams must be locked on the exact same date"
  );
});

test("12. Exclusive Team F (Nilesh Morya) <-> Ramdev Lock", () => {
  const ramdev = makeSite({ id: "s-ramdev", name: "Ramdev Society", last_cleaned_on: "2026-12-06" });
  const other = makeSite({ id: "s-other", name: "Maxima CHS", last_cleaned_on: "2026-12-06" });
  const teamA = makeTeam({ id: "t-a", name: "Team A", team_pod_type: "core_amc" });
  const teamF = makeTeam({ id: "t-f", name: "Team F", team_pod_type: "core_amc" });

  const plan = generateMonthlyCleaningPlan({
    year: 2027,
    month: 1,
    sites: [ramdev, other],
    rules: [makeRule("s-ramdev"), makeRule("s-other")],
    teams: [teamA, teamF],
  });

  const ramdevAssign = plan.assignments.find((a) => a.site_id === "s-ramdev");
  const otherAssign = plan.assignments.find((a) => a.site_id === "s-other");
  assert.equal(ramdevAssign?.team_id, "t-f", "Ramdev must be exclusively assigned to Team F");
  assert.equal(otherAssign?.team_id, "t-a", "Non-Ramdev sites must never be assigned to Team F");
});

test("13. Historical Team-Site Familiarity retains Primary Familiar team over closer unfamiliar team", () => {
  const maxima = makeSite({
    id: "s-maxima",
    name: "Maxima CHS",
    latitude: 19.16,
    longitude: 73.08,
    corridor_tag: "Palava-Shilphata",
    last_cleaned_on: "2026-12-06",
  });
  const teamCloserUnfamiliar = makeTeam({
    id: "t-new",
    name: "Team New (Closer)",
    base_latitude: 19.16,
    base_longitude: 73.08,
  });
  const teamFamiliar = makeTeam({
    id: "t-fam",
    name: "Team Familiar",
    base_latitude: 19.05,
    base_longitude: 72.99,
  });

  const plan = generateMonthlyCleaningPlan({
    year: 2027,
    month: 1,
    sites: [maxima],
    rules: [makeRule("s-maxima")],
    teams: [teamCloserUnfamiliar, teamFamiliar],
    teamAffinityMap: {
      "site:s-maxima": { "t-fam": 4 },
    },
  });

  assert.equal(plan.assignments.length, 1);
  assert.equal(plan.assignments[0].team_id, "t-fam", "Primary familiar team must beat closer unfamiliar team");
  assert.ok(
    !plan.assignments[0].scheduler_rationale.includes("Unfamiliar Crew Fallback"),
    "Familiar crew must not be flagged as unfamiliar fallback"
  );
});

test("14. Unfamiliar Crew Fallback flags rationale with Coordinator Review when familiar team is full", () => {
  const targetSite = makeSite({
    id: "s-target",
    name: "Europa CHS",
    corridor_tag: "Palava-Shilphata",
    last_cleaned_on: "2026-12-06",
    capacity_kwp: 60,
  });
  const blockerSite = makeSite({
    id: "s-blocker",
    name: "Other Plant",
    latitude: 19.08,
    longitude: 73.12,
    corridor_tag: "Taloja-MIDC",
    last_cleaned_on: "2026-12-06",
  });
  const teamFam = makeTeam({ id: "t-fam", name: "Team A" });
  const teamNew = makeTeam({ id: "t-new", name: "Team G (New)" });

  // Fill Team A to 100% of its 360m budget across the entire soft window Jan 4-6 via fixed anchors
  const plan = generateMonthlyCleaningPlan({
    year: 2027,
    month: 1,
    sites: [targetSite, blockerSite],
    rules: [makeRule("s-target"), makeRule("s-blocker")],
    teams: [teamFam, teamNew],
    teamAffinityMap: {
      "site:s-target": { "t-fam": 5 },
    },
    existingVisits: [
      {
        site_id: "s-target",
        visit_sequence_in_month: 1,
        target_due_date: "2027-01-05",
        scheduled_date: null,
        assigned_team_id: null,
        status: "required",
        window_start_date: "2027-01-04",
        window_end_date: "2027-01-06",
      },
      {
        site_id: "s-blocker",
        visit_sequence_in_month: 1,
        target_due_date: "2027-01-04",
        scheduled_date: "2027-01-04",
        assigned_team_id: "t-fam",
        status: "published",
        estimated_cleaning_mins: 360,
      },
      {
        site_id: "s-blocker",
        visit_sequence_in_month: 2,
        target_due_date: "2027-01-05",
        scheduled_date: "2027-01-05",
        assigned_team_id: "t-fam",
        status: "published",
        estimated_cleaning_mins: 360,
      },
      {
        site_id: "s-blocker",
        visit_sequence_in_month: 3,
        target_due_date: "2027-01-06",
        scheduled_date: "2027-01-06",
        assigned_team_id: "t-fam",
        status: "published",
        estimated_cleaning_mins: 360,
      },
    ],
  });

  const targetAssign = plan.assignments.find((a) => a.site_id === "s-target");
  assert.ok(targetAssign, "Target site should still be scheduled onto fallback crew");
  assert.equal(targetAssign.team_id, "t-new");
  assert.ok(
    targetAssign.scheduler_rationale.includes("⚠️ Unfamiliar Crew Fallback — Coordinator Review"),
    `Expected unfamiliar fallback warning, got: ${targetAssign.scheduler_rationale}`
  );
});

test("15. Multi-team site (Riverview, required_teams=2) pairs top 2 most historically familiar teams", () => {
  const riverview = makeSite({
    id: "s-riverview",
    name: "Riverview Society",
    corridor_tag: "Palava-Shilphata",
    capacity_kwp: 150,
    estimated_wash_mins: 240,
    last_cleaned_on: "2026-12-06",
  });
  const teams = [
    makeTeam({ id: "t-a", name: "Team A", team_pod_type: "core_amc" }),
    makeTeam({ id: "t-b", name: "Team B", team_pod_type: "core_amc" }),
    makeTeam({ id: "t-c", name: "Team C", team_pod_type: "core_amc" }),
    makeTeam({ id: "t-d", name: "Team D", team_pod_type: "core_amc" }),
  ];

  const plan = generateMonthlyCleaningPlan({
    year: 2027,
    month: 1,
    sites: [riverview],
    rules: [makeRule("s-riverview", { required_teams: 2 })],
    teams,
    teamAffinityMap: {
      "site:s-riverview": {
        "t-a": 1,
        "t-b": 5,
        "t-d": 3,
      },
    },
  });

  const rvAssigns = plan.assignments.filter((a) => a.site_id === "s-riverview");
  assert.equal(rvAssigns.length, 2, "Riverview requires 2 paired teams");
  assert.deepEqual(
    rvAssigns.map((a) => a.team_id).sort(),
    ["t-b", "t-d"],
    "Must pair the top 2 teams with highest historical cleaning_logs count (t-b: 5, t-d: 3)"
  );
  assert.equal(new Set(rvAssigns.map((a) => a.scheduled_date)).size, 1, "Paired teams must be on the same date");
});

console.log(`\nTotal passed: ${passed}/15\n`);
if (process.exitCode && process.exitCode !== 0) {
  process.exit(1);
}
