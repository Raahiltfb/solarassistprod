import {
  Site,
  CleaningLocation,
  SiteCleaningRule,
  TechnicianTeam,
  ConstraintSeverity,
  DEFAULT_SYSTEM_CLEANING_POLICY,
  CleaningPlanAssignment,
} from "./types";
import { CleaningVisit, CleaningVisitStatus, UnscheduledReason } from "./cleaning-domain";

/**
 * Helper to parse a date string YYYY-MM-DD into a local Date object at noon to prevent timezone shifts.
 */
function parseDateStr(dateStr: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, m - 1, d, 12, 0, 0);
}

/**
 * Helper to format a local Date object to YYYY-MM-DD.
 */
function formatDateStr(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Converts JS Date day (0=Sun..6=Sat) to ISO weekday (1=Mon..7=Sun)
 */
export function getIsoWeekday(date: Date): number {
  const day = date.getDay();
  return day === 0 ? 7 : day;
}

/**
 * Checks if a given Date falls within a site's monsoon period (MM-DD format e.g. 06-01 to 09-30)
 */
function isMonsoonDate(date: Date, startMD = "06-01", endMD = "09-30"): boolean {
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  const currentMD = `${mm}-${dd}`;

  if (startMD <= endMD) {
    return currentMD >= startMD && currentMD <= endMD;
  } else {
    // Crosses year boundary (e.g. Nov to Feb)
    return currentMD >= startMD || currentMD <= endMD;
  }
}

/**
 * Calculates distance in KM using Haversine formula between two lat/lng points
 */
export function haversineDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371; // Radius of Earth in KM
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * Helper to check if two locations belong to compatible regions (rejects Bangalore on Thane/Pune routes)
 */
function isCompatibleRegion(loc1?: string, loc2?: string): boolean {
  if (!loc1 || !loc2) return true;
  const l1 = loc1.toLowerCase();
  const l2 = loc2.toLowerCase();

  const isBangalore1 = l1.includes("bangalore") || l1.includes("bengaluru");
  const isBangalore2 = l2.includes("bangalore") || l2.includes("bengaluru");

  if (isBangalore1 !== isBangalore2) return false;
  return true;
}

export function isPuneLocation(location?: string | null, corridorTag?: string | null): boolean {
  if (corridorTag && corridorTag.toLowerCase().includes("pune")) return true;
  if (!location) return false;
  return /pune|pcmc|pimpri|chinchwad|lonavala|chakan|hinjewadi|baner|wakad/i.test(location);
}

export function isPuneCluster(cluster: GeographicCluster): boolean {
  if (cluster.corridor_tag && cluster.corridor_tag.toLowerCase().includes("pune")) return true;
  return cluster.sites.some((s) => isPuneLocation(s.location, s.corridor_tag));
}

export function isPuneTeam(team: TechnicianTeam): boolean {
  if (team.team_pod_type === "pune_regional") return true;
  const hay = `${team.name || ""} ${team.base_address || ""}`;
  return /pune|pcmc/i.test(hay);
}

export function isRamdevSite(site?: Pick<Site, "name"> | null): boolean {
  return Boolean(site?.name && /ramdev/i.test(site.name));
}

export function isRamdevCluster(cluster: GeographicCluster): boolean {
  if (/ramdev/i.test(cluster.cluster_name || "")) return true;
  return cluster.sites.some((s) => isRamdevSite(s));
}

export function isTeamFOrNilesh(team: TechnicianTeam & { technician_team_members?: any[] }): boolean {
  if (/\bteam\s*f\b|nilesh/i.test(team.name || "")) return true;
  const members = Array.isArray((team as any).technician_team_members)
    ? (team as any).technician_team_members
    : [];
  return members.some((m: any) =>
    /nilesh/i.test(`${m?.profiles?.full_name || ""} ${m?.profiles?.username || ""}`)
  );
}

export function isTeamRegionPermitted(cluster: GeographicCluster, team: TechnicianTeam): boolean {
  // Trial & overflow teams are held back from initial monthly auto-planning
  if (team.team_pod_type === "trial_overflow") return false;

  // Exclusive Team F (Nilesh Morya) <-> Ramdev Lock
  const ramdev = isRamdevCluster(cluster);
  const teamF = isTeamFOrNilesh(team);
  if (ramdev) return teamF;
  if (teamF) return false;

  const puneCluster = isPuneCluster(cluster);
  const puneTeam = isPuneTeam(team);
  if (puneCluster) return puneTeam;
  if (puneTeam) return false;
  return true;
}

/**
 * Computes effective stop duration (setup overhead + roof wash duration) for a site or location group.
 * - Setup overhead automatically drops from 35 mins to 10 mins when has_sprinklers or equipment_staged is true.
 * - Wash duration uses calibrated estimated_wash_mins if available, else capacity-based physics formula.
 */
export function computeEffectiveStopMinutes(
  site: Site,
  location?: CleaningLocation | null,
  overrideCapacityKwp?: number
): { setupOverheadMins: number; effectiveWashMins: number; totalStopMins: number } {
  const hasSprinklers = Boolean(location?.has_sprinklers ?? site.has_sprinklers);
  const equipmentStaged = Boolean(location?.equipment_staged ?? site.equipment_staged);
  const rawSetup = location?.setup_overhead_mins ?? site.setup_overhead_mins ?? 35;
  const setupOverheadMins = hasSprinklers || equipmentStaged ? 10 : Math.max(10, rawSetup);

  const calibratedWash = location?.estimated_wash_mins ?? site.estimated_wash_mins;
  const kwp = overrideCapacityKwp ?? (Number(site.capacity_kwp) || 0);
  const effectiveWashMins =
    calibratedWash && calibratedWash > 0
      ? calibratedWash
      : Math.max(45, Math.round(kwp * (hasSprinklers ? 0.5 : 1.5)));

  return {
    setupOverheadMins,
    effectiveWashMins,
    totalStopMins: setupOverheadMins + effectiveWashMins,
  };
}

/**
 * Computes a team's Mon-Fri active scheduling budget (default 85% of 420 mins = 360 mins).
 */
export function getTeamDailyBudgetMins(team: TechnicianTeam, fallbackMaxMins = 420): number {
  const shift = team.daily_shift_mins ?? fallbackMaxMins;
  const reservePct = Number(team.buffer_reserve_pct ?? 0.15);
  const rawBudget = shift * (1 - Math.min(0.5, Math.max(0, reservePct)));
  // Round to nearest 5 mins (e.g. 420 * 0.85 = 357 -> 360)
  return Math.max(120, Math.ceil(rawBudget / 5) * 5);
}

/**
 * Zero-Domino Spillover Helper:
 * Finds the next open Saturday (or spillover buffer weekday if Saturday is disallowed)
 * within the current cycle window without shifting any already-scheduled visits.
 */
export function findNextSpilloverBufferDate(
  fromDateStr: string,
  options?: {
    allowedWeekdays?: number[] | null;
    blackoutDates?: string[] | null;
    maxLookaheadDays?: number;
    avoidWeekday?: number | null;
  }
): string {
  const maxDays = options?.maxLookaheadDays ?? 14;
  const blackouts = new Set(options?.blackoutDates ?? []);
  const allowed = options?.allowedWeekdays && options.allowedWeekdays.length > 0 ? options.allowedWeekdays : null;
  const avoidWk = options?.avoidWeekday ?? null;

  const base = parseDateStr(fromDateStr);

  // Pass 1: Prefer the very next Saturday (ISO weekday 6) that isn't blacked out
  for (let offset = 1; offset <= maxDays; offset++) {
    const d = new Date(base.getTime() + offset * 86400_000);
    const dStr = formatDateStr(d);
    const wk = getIsoWeekday(d);
    if (wk === 6 && !blackouts.has(dStr) && (!allowed || allowed.includes(6))) {
      return dStr;
    }
  }

  // Pass 2: If Saturday is disallowed by site rules (e.g. Mon-Fri only), pick next valid non-rejected weekday
  for (let offset = 1; offset <= maxDays; offset++) {
    const d = new Date(base.getTime() + offset * 86400_000);
    const dStr = formatDateStr(d);
    const wk = getIsoWeekday(d);
    if (wk === 7) continue;
    if (blackouts.has(dStr)) continue;
    if (allowed && !allowed.includes(wk)) continue;
    if (avoidWk && wk === avoidWk) continue;
    return dStr;
  }

  // Final fallback: next non-Sunday day
  for (let offset = 1; offset <= 7; offset++) {
    const d = new Date(base.getTime() + offset * 86400_000);
    if (getIsoWeekday(d) !== 7) return formatDateStr(d);
  }
  return fromDateStr;
}

function extractBuildingBaseName(name: string): string {
  return name
    .replace(/\s+society.*/i, "")
    .replace(/\s+wing.*/i, "")
    .replace(/\s+building.*/i, "")
    .replace(/\s+tower.*/i, "")
    .replace(/\s+club house.*/i, "")
    .replace(/\s+\d+(\.\d+)?(kw|kwh)?$/i, "")
    .trim();
}

export interface GeographicCluster {
  cluster_id: string;
  cluster_name: string;
  sites: Site[];
  center_lat: number;
  center_lng: number;
  owner_team_id: string | null;
  corridor_tag?: string | null;
  cleaning_location_id?: string | null;
  total_capacity_kwp?: number;
}

/**
 * Builds physical location clusters by grouping sites within 1.5km radius or matching building/property names.
 */
export function buildGeographicClusters(
  sites: Site[],
  locations?: CleaningLocation[]
): GeographicCluster[] {
  const clusters: GeographicCluster[] = [];
  const locationMap = new Map<string, CleaningLocation>();
  (locations ?? []).forEach((loc) => locationMap.set(loc.id, loc));

  sites.forEach((site) => {
    let matchedCluster: GeographicCluster | undefined = undefined;
    const siteBaseName = extractBuildingBaseName(site.name);
    const siteLoc = site.cleaning_location_id ? locationMap.get(site.cleaning_location_id) : undefined;
    const siteCorridor = siteLoc?.corridor_tag || site.corridor_tag || null;

    for (const c of clusters) {
      // 1. Explicit cleaning_location_id grouping takes highest priority
      if (site.cleaning_location_id && c.cleaning_location_id === site.cleaning_location_id) {
        matchedCluster = c;
        break;
      }

      // Never merge an exclusive Ramdev site into a non-Ramdev cluster (or vice-versa)
      if (isRamdevSite(site) !== isRamdevCluster(c)) {
        continue;
      }

      const dist = haversineDistanceKm(site.latitude, site.longitude, c.center_lat, c.center_lng);

      if (dist <= 1.5 && (site.latitude !== 19 || site.longitude !== 73)) {
        matchedCluster = c;
        break;
      }

      const clusterBaseName = extractBuildingBaseName(c.sites[0].name);

      if (
        siteBaseName.length >= 3 &&
        clusterBaseName.length >= 3 &&
        (siteBaseName.toLowerCase().includes(clusterBaseName.toLowerCase()) ||
          clusterBaseName.toLowerCase().includes(siteBaseName.toLowerCase()))
      ) {
        matchedCluster = c;
        break;
      }
    }

    if (matchedCluster) {
      matchedCluster.sites.push(site);
      matchedCluster.total_capacity_kwp =
        (matchedCluster.total_capacity_kwp || 0) + (Number(site.capacity_kwp) || 0);
      if (!matchedCluster.corridor_tag && siteCorridor) {
        matchedCluster.corridor_tag = siteCorridor;
      }
    } else {
      clusters.push({
        cluster_id: site.cleaning_location_id ? `loc-${site.cleaning_location_id}` : `cluster-${site.id}`,
        cluster_name: siteLoc?.name || siteBaseName + " Cluster",
        sites: [site],
        center_lat: siteLoc?.latitude ?? site.latitude,
        center_lng: siteLoc?.longitude ?? site.longitude,
        owner_team_id: null,
        corridor_tag: siteCorridor,
        cleaning_location_id: site.cleaning_location_id || null,
        total_capacity_kwp: Number(site.capacity_kwp) || 0,
      });
    }
  });

  return clusters;
}

/**
 * Resolves effective cleaning rule for a site.
 */
export function resolveEffectiveSiteCleaningRule(
  siteId: string,
  rule?: SiteCleaningRule | null
): SiteCleaningRule {
  if (rule && rule.is_override && rule.is_configured) {
    return {
      ...rule,
      required_teams: rule.required_teams || 1,
    };
  }
  return {
    id: rule?.id || `default-${siteId}`,
    site_id: siteId,
    is_configured: true,
    is_override: false,
    normal_interval_days: rule?.normal_interval_days ?? DEFAULT_SYSTEM_CLEANING_POLICY.normal_interval_days,
    monsoon_interval_days: rule?.monsoon_interval_days ?? DEFAULT_SYSTEM_CLEANING_POLICY.monsoon_interval_days,
    monsoon_start_md: rule?.monsoon_start_md || DEFAULT_SYSTEM_CLEANING_POLICY.monsoon_start_md,
    monsoon_end_md: rule?.monsoon_end_md || DEFAULT_SYSTEM_CLEANING_POLICY.monsoon_end_md,
    allowed_weekdays: rule?.allowed_weekdays || DEFAULT_SYSTEM_CLEANING_POLICY.allowed_weekdays,
    blackout_dates: rule?.blackout_dates || [],
    estimated_cleaning_mins: rule?.estimated_cleaning_mins || DEFAULT_SYSTEM_CLEANING_POLICY.estimated_cleaning_mins,
    required_teams: rule?.required_teams || DEFAULT_SYSTEM_CLEANING_POLICY.required_teams || 1,
    created_at: rule?.created_at || new Date().toISOString(),
    updated_at: rule?.updated_at || new Date().toISOString(),
  };
}

export type TeamAffinityMap = Record<string, Record<string, number>>;

export interface MacroScheduleRequest {
  year: number;
  month: number;
  sites: Site[];
  rules: SiteCleaningRule[];
  teams: TechnicianTeam[];
  locations?: CleaningLocation[];
  existingVisits?: Partial<CleaningVisit>[];
  /** Historical completed cleaning_logs count keyed by `loc:<id>`, `site:<id>`, or raw `<id>` -> { [teamId]: count } */
  teamAffinityMap?: TeamAffinityMap;
  /** Optional corridor-level completed cleaning_logs count keyed by corridor_tag -> { [teamId]: count } */
  corridorAffinityMap?: TeamAffinityMap;
  planningCapacityMins?: number;
  schedulingToleranceDays?: number;
  previousTeamAssignments?: Map<string, string>;
  workforceAllowedWeekdays?: number[]; // Workforce calendar (default Mon-Fri active + Sat spillover buffer)
}

export interface ProposedAssignment {
  site_id: string;
  team_id: string;
  target_date: string;
  scheduled_date: string;
  sequence_order: number;
  estimated_cleaning_mins: number;
  estimated_travel_mins: number;
  estimated_distance_km: number;
  constraint_state: ConstraintSeverity;
  constraint_notes: string | null;
  scheduler_rationale: string;
}

export interface ProposedVisit {
  site_id: string;
  cycle_period: string;
  visit_sequence_in_month: number;
  target_due_date: string;
  scheduled_date: string | null;
  assigned_team_id: string | null;
  status: CleaningVisitStatus;
  constraint_state: ConstraintSeverity;
  constraint_notes: string | null;
  unscheduled_reason: UnscheduledReason | null;
  planner_rationale: string;
  estimated_cleaning_mins: number;
  estimated_travel_mins: number;
  estimated_distance_km: number;
  window_start_date?: string | null;
  window_end_date?: string | null;
  requires_all_region_teams?: boolean;
  is_fixed_anchor?: boolean;
}

export interface PreScheduleAuditItem {
  site_id: string;
  site_name: string;
  cluster_id: string;
  cluster_name: string;
  required_visits_count: number;
  target_due_dates: string[];
  eligible_teams: string[];
}

export interface PreScheduleAuditReport {
  total_sites: number;
  total_required_visits: number;
  total_clusters: number;
  audit_items: PreScheduleAuditItem[];
}

export interface MacroScheduleResult {
  assignments: ProposedAssignment[];
  proposedVisits: ProposedVisit[];
  unconfiguredSites: Site[];
  unscheduledSites: Array<{ site: Site; targetDate: string; reason: string }>;
  rationaleLog: string[];
  clusters: GeographicCluster[];
  auditReport: PreScheduleAuditReport;
}

export function getMinimumPermittedInterval(intervalDays: number): number {
  if (intervalDays <= 10) return 9;
  if (intervalDays <= 15) return 13;
  if (intervalDays <= 30) return 28;
  return Math.max(1, intervalDays - 2);
}

/**
 * Validates constraints for a specific site assignment on a target team/date
 */
export function validateAssignmentConstraint(
  site: Site,
  rule: SiteCleaningRule | undefined,
  targetDateStr: string,
  scheduledDateStr: string,
  teamDayWorkloadMins: number,
  planningCapacityMins = 480,
  siteMonthVisitsCount = 1,
  priorCleaningDateStr?: string | null
): { state: ConstraintSeverity; notes: string | null } {
  if (!rule || !rule.is_configured) {
    return {
      state: "blocking",
      notes: "BLOCKING: Site cleaning rules have not been configured.",
    };
  }

  // 0. Hard Monthly Limit Check (Max 3 visits per calendar month)
  if (siteMonthVisitsCount > 3) {
    return {
      state: "blocking",
      notes: "BLOCKING: Site would exceed the hard maximum limit of 3 cleaning visits for this calendar month.",
    };
  }

  // 0.5. Hard Minimum Cleaning Interval Check
  if (priorCleaningDateStr && rule && rule.is_configured) {
    const minGap = getMinimumPermittedInterval(rule.normal_interval_days || 15);
    const scheduledMs = parseDateStr(scheduledDateStr).getTime();
    const priorMs = parseDateStr(priorCleaningDateStr).getTime();
    const gapDays = Math.round((scheduledMs - priorMs) / 86400_000);
    
    if (gapDays < minGap && scheduledDateStr > priorCleaningDateStr) {
      return {
        state: "blocking",
        notes: `BLOCKING: Minimum cleaning interval is ${minGap} days (attempted gap is ${gapDays} days from prior visit).`,
      };
    }
  }

  const schDate = parseDateStr(scheduledDateStr);
  const weekday = getIsoWeekday(schDate);

  // 1. Allowed Weekdays Check
  if (rule.allowed_weekdays && rule.allowed_weekdays.length > 0) {
    if (!rule.allowed_weekdays.includes(weekday)) {
      const dayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
      const allowedNames = rule.allowed_weekdays.map((d) => dayNames[d - 1]).join(", ");
      return {
        state: "blocking",
        notes: `BLOCKING: Site cannot be cleaned on ${dayNames[weekday - 1]}. Allowed days: ${allowedNames}.`,
      };
    }
  }

  // 2. Blackout Dates Check
  if (rule.blackout_dates && rule.blackout_dates.includes(scheduledDateStr)) {
    return {
      state: "blocking",
      notes: `BLOCKING: Scheduled date ${scheduledDateStr} is a configured site blackout date.`,
    };
  }

  // 3. Workload Capacity Warning Check
  if (teamDayWorkloadMins > planningCapacityMins) {
    const hours = (teamDayWorkloadMins / 60).toFixed(1);
    const capHours = (planningCapacityMins / 60).toFixed(1);
    return {
      state: "warning",
      notes: `WARNING: Team planned workload (${hours}h) exceeds recommended planning capacity assumption (${capHours}h).`,
    };
  }

  // 4. Target Date Deviation Warning
  if (scheduledDateStr !== targetDateStr) {
    const diffDays = Math.round(
      (parseDateStr(scheduledDateStr).getTime() - parseDateStr(targetDateStr).getTime()) / 86400_000
    );
    if (Math.abs(diffDays) > 2) {
      return {
        state: "warning",
        notes: `WARNING: Visit scheduled ${diffDays > 0 ? `${diffDays} days after` : `${Math.abs(diffDays)} days before`} ideal target date.`,
      };
    }
  }

  // 5. Unknown Prior Cleaning History Warning (Explicit flag for admin review, non-blocking)
  if (!site.last_cleaned_on && (!priorCleaningDateStr || priorCleaningDateStr === scheduledDateStr)) {
    return {
      state: "warning",
      notes: "WARNING: Unknown cleaning history. Baseline scheduled from start of period; verify physical service logs.",
    };
  }

  return { state: "valid", notes: null };
}

export function isTeamPermittedOnCluster(
  dateStr: string,
  cluster: GeographicCluster,
  teamId: string,
  locationDayTeamLockMap: Map<string, Set<string>>,
  effectiveRuleMap: Map<string, SiteCleaningRule>
): boolean {
  const lockKey = `${dateStr}:${cluster.cluster_id}`;
  const lockedTeams = locationDayTeamLockMap.get(lockKey);
  if (!lockedTeams || lockedTeams.size === 0) return true;
  if (lockedTeams.has(teamId)) return true;

  const maxAllowedTeams = Math.max(
    1,
    ...cluster.sites.map((s) => effectiveRuleMap.get(s.id)?.required_teams || 1)
  );

  return lockedTeams.size < maxAllowedTeams;
}

export function lockTeamOnCluster(
  dateStr: string,
  clusterId: string,
  teamId: string,
  locationDayTeamLockMap: Map<string, Set<string>>
) {
  const lockKey = `${dateStr}:${clusterId}`;
  let lockedTeams = locationDayTeamLockMap.get(lockKey);
  if (!lockedTeams) {
    lockedTeams = new Set<string>();
    locationDayTeamLockMap.set(lockKey, lockedTeams);
  }
  lockedTeams.add(teamId);
}

/**
 * Adaptive Time-Budgeted VRP Macro-Scheduler (Upgrade 2):
 * - Effective Visit Time: setup_overhead_mins (10m if sprinklers/staged, else 35m) + calibrated/kWp wash_mins
 * - Multi-Day Heavy C&I Locking: locks consecutive working days on heavy_ci pods first
 * - Corridor Stacking (<= 6 km or matching corridor_tag) within 85% shift budget (360/420m)
 * - Pod Isolation: pune_regional <-> Pune-PCMC, heavy_ci >= 250 kWp / multi-team, trial_overflow held free
 * - Zero-Domino Buffer: Saturday reserved as spillover buffer unless site explicitly requires Saturday
 * - Friction-Aware Day Selection: penalizes last_gate_rejection_weekday when gate_rejection_count >= 2
 */
export function generateMonthlyCleaningPlan({
  year,
  month,
  sites,
  rules,
  teams,
  locations = [],
  existingVisits = [],
  teamAffinityMap = {},
  corridorAffinityMap,
  planningCapacityMins = 420,
  schedulingToleranceDays = 2,
  previousTeamAssignments,
  workforceAllowedWeekdays = [1, 2, 3, 4, 5, 6],
}: MacroScheduleRequest): MacroScheduleResult {
  // LEVEL 0: Helper for prior cleaning date
  function getPriorCleaningDateStr(siteId: string, siteLastCleanedOn?: string | null): string | null {
    const siteAssigns = assignments.filter((a) => a.site_id === siteId);
    if (siteAssigns.length > 0) {
      siteAssigns.sort((a, b) => b.scheduled_date.localeCompare(a.scheduled_date));
      return siteAssigns[0].scheduled_date;
    }
    return siteLastCleanedOn || null;
  }

  const cyclePeriod = `${year}-${String(month).padStart(2, "0")}`;
  const locationMap = new Map<string, CleaningLocation>();
  locations.forEach((loc) => locationMap.set(loc.id, loc));

  const ruleMap = new Map<string, SiteCleaningRule>();
  rules.forEach((r) => ruleMap.set(r.site_id, r));

  const effectiveRuleMap = new Map<string, SiteCleaningRule>();
  const configuredSites: Site[] = [];
  const unconfiguredSites: Site[] = [];

  sites.forEach((s) => {
    const rawRule = ruleMap.get(s.id);
    const effectiveRule = resolveEffectiveSiteCleaningRule(s.id, rawRule);
    effectiveRuleMap.set(s.id, effectiveRule);
    configuredSites.push(s);
  });

  // Pod Isolation: Keep trial_overflow teams unallocated during initial monthly plan generation
  const activeTeams = teams.filter((t) => t.is_active && t.team_pod_type !== "trial_overflow");
  const fallbackAllActiveTeams = activeTeams.length > 0 ? activeTeams : teams.filter((t) => t.is_active);
  const assignments: ProposedAssignment[] = [];
  const proposedVisits: ProposedVisit[] = [];
  const unscheduledSites: Array<{ site: Site; targetDate: string; reason: string }> = [];
  const rationaleLog: string[] = [];

  const daysInMonth = new Date(year, month, 0).getDate();
  const monthStartStr = `${year}-${String(month).padStart(2, "0")}-01`;
  const monthEndStr = `${year}-${String(month).padStart(2, "0")}-${String(daysInMonth).padStart(2, "0")}`;

  const allMonthDates: string[] = [];
  for (let d = 1; d <= daysInMonth; d++) {
    allMonthDates.push(`${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
  }

  // LEVEL 1: Group physical locations / clusters (honoring cleaning_location_id & corridor_tag)
  const clusters = buildGeographicClusters(configuredSites, locations);
  const teamClusterWorkloadMap = new Map<string, number>();

  // Build effective corridor-level affinity map (explicit corridorAffinityMap + derived from teamAffinityMap)
  const effectiveCorridorAffinity: TeamAffinityMap = {};
  if (corridorAffinityMap) {
    for (const [corr, teamCounts] of Object.entries(corridorAffinityMap)) {
      effectiveCorridorAffinity[corr] = { ...teamCounts };
    }
  }
  const hasAnyAffinityData =
    Object.keys(teamAffinityMap).length > 0 || Object.keys(effectiveCorridorAffinity).length > 0;

  // Helper: compute a team's site/group familiarity and corridor familiarity for a cluster
  function getClusterTeamFamiliarity(
    cluster: GeographicCluster,
    teamId: string
  ): { siteFamiliarity: number; corridorFamiliarity: number; tier: 1 | 2 | 3 } {
    let siteFamiliarity = 0;
    if (cluster.cleaning_location_id) {
      siteFamiliarity = Math.max(
        siteFamiliarity,
        teamAffinityMap[`loc:${cluster.cleaning_location_id}`]?.[teamId] || 0,
        teamAffinityMap[cluster.cleaning_location_id]?.[teamId] || 0
      );
    }
    let siteSum = 0;
    for (const s of cluster.sites) {
      const cnt =
        (teamAffinityMap[`site:${s.id}`]?.[teamId] || 0) +
        (teamAffinityMap[s.id]?.[teamId] || 0);
      siteSum = Math.max(siteSum, cnt);
    }
    siteFamiliarity = Math.max(siteFamiliarity, siteSum);

    const corrTag = cluster.corridor_tag || cluster.sites[0]?.corridor_tag || null;
    const corridorFamiliarity = corrTag ? effectiveCorridorAffinity[corrTag]?.[teamId] || 0 : 0;

    const tier: 1 | 2 | 3 =
      siteFamiliarity >= 1 ? 1 : corridorFamiliarity >= 2 ? 2 : 3;
    return { siteFamiliarity, corridorFamiliarity, tier };
  }

  // Derive corridor counts from teamAffinityMap if not already provided
  if (!corridorAffinityMap && Object.keys(teamAffinityMap).length > 0) {
    for (const c of clusters) {
      const corrTag = c.corridor_tag || c.sites[0]?.corridor_tag || null;
      if (!corrTag) continue;
      const seenKeys = new Set<string>();
      const candidateKeys: string[] = [];
      if (c.cleaning_location_id) {
        candidateKeys.push(`loc:${c.cleaning_location_id}`, c.cleaning_location_id);
      }
      for (const s of c.sites) {
        candidateKeys.push(`site:${s.id}`, s.id);
      }
      for (const k of candidateKeys) {
        if (seenKeys.has(k) || !teamAffinityMap[k]) continue;
        seenKeys.add(k);
        if (!effectiveCorridorAffinity[corrTag]) effectiveCorridorAffinity[corrTag] = {};
        for (const [tId, cnt] of Object.entries(teamAffinityMap[k])) {
          effectiveCorridorAffinity[corrTag][tId] =
            (effectiveCorridorAffinity[corrTag][tId] || 0) + cnt;
        }
      }
    }
  }

  function rankTeamsByFamiliarity(cluster: GeographicCluster, pool: TechnicianTeam[]): TechnicianTeam[] {
    return [...pool].sort((a, b) => {
      const fa = getClusterTeamFamiliarity(cluster, a.id);
      const fb = getClusterTeamFamiliarity(cluster, b.id);
      if (fa.tier !== fb.tier) return fa.tier - fb.tier;
      if (fa.siteFamiliarity !== fb.siteFamiliarity) return fb.siteFamiliarity - fa.siteFamiliarity;
      if (fa.corridorFamiliarity !== fb.corridorFamiliarity) {
        return fb.corridorFamiliarity - fa.corridorFamiliarity;
      }
      return 0;
    });
  }

  function getClusterPodEligibleTeams(cluster: GeographicCluster, isHeavyJob: boolean): TechnicianTeam[] {
    const regionEligible = fallbackAllActiveTeams.filter((t) => isTeamRegionPermitted(cluster, t));
    const pool = regionEligible.length > 0 ? regionEligible : fallbackAllActiveTeams;

    let podOrdered: TechnicianTeam[];
    if (isHeavyJob) {
      const heavyTeams = pool.filter((t) => t.team_pod_type === "heavy_ci");
      if (heavyTeams.length > 0) {
        const rest = pool.filter((t) => t.team_pod_type !== "heavy_ci");
        podOrdered = [...heavyTeams, ...rest];
      } else {
        podOrdered = pool;
      }
    } else {
      const coreTeams = pool.filter((t) => t.team_pod_type !== "heavy_ci");
      if (coreTeams.length > 0) {
        const heavyFallback = pool.filter((t) => t.team_pod_type === "heavy_ci");
        podOrdered = [...coreTeams, ...heavyFallback];
      } else {
        podOrdered = pool;
      }
    }

    // Familiar-Team-First Ranking: Tier 1 (Primary Familiar) -> Tier 2 (Corridor-Familiar) -> Tier 3 (Unfamiliar)
    if (hasAnyAffinityData) {
      return rankTeamsByFamiliarity(cluster, podOrdered);
    }
    return podOrdered;
  }

  clusters.forEach((cluster) => {
    const loc = cluster.cleaning_location_id ? locationMap.get(cluster.cleaning_location_id) : null;
    const totalKwp =
      cluster.total_capacity_kwp ??
      cluster.sites.reduce((sum, s) => sum + (Number(s.capacity_kwp) || 0), 0);
    const reqTeamsFromLoc = loc?.required_technicians ? Math.max(1, Math.ceil(loc.required_technicians / 2)) : 1;
    const reqTeamsFromRules = Math.max(1, ...cluster.sites.map((s) => effectiveRuleMap.get(s.id)?.required_teams || 1));
    const isHeavy = totalKwp >= 250 || Math.max(reqTeamsFromLoc, reqTeamsFromRules) >= 2 || (Number(loc?.estimated_duration_days) || 1) >= 2;

    const candidateTeams = getClusterPodEligibleTeams(cluster, isHeavy);
    const topFamiliarTeam = hasAnyAffinityData
      ? candidateTeams.find((t) => getClusterTeamFamiliarity(cluster, t.id).tier === 1)
      : undefined;
    const histTeamId = cluster.sites.map((s) => previousTeamAssignments?.get(s.id)).find((id) => !!id);
    const historicalTeam = candidateTeams.find((t) => t.id === histTeamId);

    if (topFamiliarTeam) {
      cluster.owner_team_id = topFamiliarTeam.id;
    } else if (historicalTeam) {
      cluster.owner_team_id = historicalTeam.id;
    } else if (candidateTeams.length > 0) {
      let bestTeam = candidateTeams[0];
      let bestScore = -Infinity;

      for (const t of candidateTeams) {
        const dist = haversineDistanceKm(
          cluster.center_lat,
          cluster.center_lng,
          t.base_latitude || cluster.center_lat,
          t.base_longitude || cluster.center_lng
        );
        let score = 1000 - dist * 10;
        if (isHeavy && t.team_pod_type === "heavy_ci") score += 250;
        const currentWorkload = teamClusterWorkloadMap.get(t.id) || 0;
        score -= currentWorkload * 0.1;

        if (score > bestScore) {
          bestScore = score;
          bestTeam = t;
        }
      }
      cluster.owner_team_id = bestTeam.id;
    }

    if (cluster.owner_team_id) {
      const current = teamClusterWorkloadMap.get(cluster.owner_team_id) || 0;
      teamClusterWorkloadMap.set(cluster.owner_team_id, current + cluster.sites.length * 120);
    }
  });

  const clusterMap = new Map<string, GeographicCluster>();
  clusters.forEach((c) => {
    c.sites.forEach((s) => clusterMap.set(s.id, c));
  });

  // Tracking daily workload per team, daily sequence order, daily sites per team, and location-day team lock
  const teamWorkloadMap = new Map<string, number>();
  const teamDaySequenceMap = new Map<string, number>();
  const teamDaySitesMap = new Map<string, Site[]>();
  const teamDayCorridorsMap = new Map<string, Set<string>>();
  const locationDayTeamLockMap = new Map<string, Set<string>>();

  function getTeamEffectiveCap(team: TechnicianTeam): number {
    return Math.min(planningCapacityMins, getTeamDailyBudgetMins(team, planningCapacityMins));
  }

  // LEVEL 1.5: Preserve Existing Committed Visits as Fixed Anchors & Capture Soft Windows / Swarm Flags
  const anchoredSiteSeqKeys = new Set<string>();
  const softWindowBySiteSeq = new Map<
    string,
    { windowStart: string | null; windowEnd: string | null; requiresAllRegionTeams: boolean }
  >();
  const siteByIdMap = new Map<string, Site>();
  configuredSites.forEach((s) => siteByIdMap.set(s.id, s));
  const teamByIdMap = new Map<string, TechnicianTeam>();
  teams.forEach((t) => teamByIdMap.set(t.id, t));

  const mumbaiSwarmTeams = fallbackAllActiveTeams.filter(
    (t) =>
      (t.team_pod_type === "core_amc" || t.team_pod_type === "heavy_ci" || !t.team_pod_type) &&
      !isPuneTeam(t) &&
      !isTeamFOrNilesh(t)
  );

  for (const ev of existingVisits) {
    if (!ev || ev.status === "cancelled") continue;
    const evSiteId = ev.site_id;
    const seqNum = ev.visit_sequence_in_month || 1;
    if (!evSiteId) continue;
    const key = `${evSiteId}:${seqNum}`;

    if (ev.window_start_date || ev.window_end_date || ev.requires_all_region_teams) {
      softWindowBySiteSeq.set(key, {
        windowStart: ev.window_start_date || null,
        windowEnd: ev.window_end_date || null,
        requiresAllRegionTeams: Boolean(ev.requires_all_region_teams),
      });
    }

    // Treat existing visits that already have a scheduled_date AND assigned_team_id as immutable Fixed Anchors
    if (ev.scheduled_date && ev.assigned_team_id && ev.status !== "unscheduled") {
      const site = siteByIdMap.get(evSiteId);
      const cluster = clusterMap.get(evSiteId);
      const team = teamByIdMap.get(ev.assigned_team_id);
      if (!site || !cluster || !team) continue;

      anchoredSiteSeqKeys.add(key);
      const schDate = String(ev.scheduled_date).slice(0, 10);
      const cleanMins = ev.estimated_cleaning_mins || 90;
      const travelMins = ev.estimated_travel_mins || 0;
      const distKm = ev.estimated_distance_km || 0;

      // If this anchored visit is an All-Crew Swarm day, reserve the full day across all active Mumbai teams
      if (ev.requires_all_region_teams && mumbaiSwarmTeams.length > 0) {
        for (const st of mumbaiSwarmTeams) {
          const dk = `${st.id}:${schDate}`;
          teamWorkloadMap.set(dk, getTeamEffectiveCap(st));
          lockTeamOnCluster(schDate, cluster.cluster_id, st.id, locationDayTeamLockMap);
        }
      } else {
        const dayKey = `${team.id}:${schDate}`;
        teamWorkloadMap.set(dayKey, (teamWorkloadMap.get(dayKey) || 0) + cleanMins + travelMins);
        lockTeamOnCluster(schDate, cluster.cluster_id, team.id, locationDayTeamLockMap);
        const exList = teamDaySitesMap.get(dayKey) || [];
        exList.push(site);
        teamDaySitesMap.set(dayKey, exList);
        if (site.corridor_tag || cluster.corridor_tag) {
          const cSet = teamDayCorridorsMap.get(dayKey) || new Set<string>();
          cSet.add((site.corridor_tag || cluster.corridor_tag)!);
          teamDayCorridorsMap.set(dayKey, cSet);
        }
      }

      const dayKey = `${team.id}:${schDate}`;
      const seq = (teamDaySequenceMap.get(dayKey) || 0) + 1;
      teamDaySequenceMap.set(dayKey, seq);

      const rationale =
        ev.planner_rationale ||
        `Fixed Anchor (preserved existing commitment on ${team.name} for ${schDate}).`;

      assignments.push({
        site_id: site.id,
        team_id: team.id,
        target_date: ev.target_due_date || schDate,
        scheduled_date: schDate,
        sequence_order: seq,
        estimated_cleaning_mins: cleanMins,
        estimated_travel_mins: travelMins,
        estimated_distance_km: distKm,
        constraint_state: (ev.constraint_state as ConstraintSeverity) || "valid",
        constraint_notes: ev.constraint_notes || null,
        scheduler_rationale: rationale,
      });

      proposedVisits.push({
        site_id: site.id,
        cycle_period: cyclePeriod,
        visit_sequence_in_month: seqNum,
        target_due_date: ev.target_due_date || schDate,
        scheduled_date: schDate,
        assigned_team_id: team.id,
        status: (ev.status as CleaningVisitStatus) || "planned",
        constraint_state: (ev.constraint_state as ConstraintSeverity) || "valid",
        constraint_notes: ev.constraint_notes || null,
        unscheduled_reason: null,
        planner_rationale: rationale,
        estimated_cleaning_mins: cleanMins,
        estimated_travel_mins: travelMins,
        estimated_distance_km: distKm,
        window_start_date: ev.window_start_date || null,
        window_end_date: ev.window_end_date || null,
        requires_all_region_teams: Boolean(ev.requires_all_region_teams),
        is_fixed_anchor: true,
      });
    }
  }

  // LEVEL 2: Recurrence Visit Generation & Pre-Schedule Audit
  interface RequiredVisitItem {
    visitId: string;
    site: Site;
    location: CleaningLocation | null;
    cluster: GeographicCluster;
    rule: SiteCleaningRule;
    targetDateStr: string;
    visitSequenceInMonth: number;
    cleaningMins: number;
    setupOverheadMins: number;
    travelMins: number;
    travelKm: number;
    preferredTeam: TechnicianTeam | null;
    validCandidateDates: string[];
    teamSlotIndex: number;
    requiredTeamsCount: number;
    estimatedDurationDays: number;
    isHeavyJob: boolean;
    corridorTag: string | null;
    gateRejectionCount: number;
    lastGateRejectionWeekday: number | null;
    windowStartDate: string | null;
    windowEndDate: string | null;
    requiresAllRegionTeams: boolean;
  }

  const visitsToSchedule: RequiredVisitItem[] = [];
  const auditItems: PreScheduleAuditItem[] = [];

  for (const site of configuredSites) {
    const rule = effectiveRuleMap.get(site.id)!;
    const cluster = clusterMap.get(site.id)!;
    const loc = site.cleaning_location_id ? locationMap.get(site.cleaning_location_id) || null : null;

    const totalClusterKwp =
      cluster.total_capacity_kwp ??
      cluster.sites.reduce((sum, s) => sum + (Number(s.capacity_kwp) || 0), 0);
    const locDurationDays = Math.max(1, Math.ceil(Number(loc?.estimated_duration_days) || 1));
    const reqTeamsFromLoc = loc?.required_technicians ? Math.max(1, Math.ceil(loc.required_technicians / 2)) : 1;
    const requiredTeamsCount = Math.max(1, rule.required_teams || 1, reqTeamsFromLoc);
    const isHeavyJob = totalClusterKwp >= 250 || requiredTeamsCount >= 2 || locDurationDays >= 2;

    const clusterEligibleTeams = getClusterPodEligibleTeams(cluster, isHeavyJob);
    const preferredTeam =
      clusterEligibleTeams.find((t) => t.id === cluster.owner_team_id) || clusterEligibleTeams[0] || null;

    // Effective Stop Duration calculation (setup overhead + wash time)
    // For multi-site location groups, distribute location calibrated wash time proportionally by kWp if set
    const isMultiWing = cluster.sites.length > 1;
    const stopCalc = computeEffectiveStopMinutes(
      site,
      isMultiWing ? null : loc,
      Number(site.capacity_kwp) || 0
    );
    let siteStopMins = stopCalc.totalStopMins;
    if (isMultiWing && loc?.estimated_wash_mins && loc.estimated_wash_mins > 0 && totalClusterKwp > 0) {
      const share = (Number(site.capacity_kwp) || 0) / totalClusterKwp;
      const setupShare = Math.round(stopCalc.setupOverheadMins / cluster.sites.length);
      siteStopMins = Math.max(15, Math.round(loc.estimated_wash_mins * share) + setupShare);
    }

    const baseDist =
      preferredTeam && preferredTeam.base_latitude && preferredTeam.base_longitude
        ? haversineDistanceKm(site.latitude, site.longitude, preferredTeam.base_latitude, preferredTeam.base_longitude)
        : 12;
    const minTravelKm = Math.round(baseDist * 1.25 * 10) / 10;
    const minTravelMins = isMultiWing ? 10 : Math.min(45, Math.max(15, Math.round(minTravelKm * 2.5)));

    const siteTargetDates: string[] = [];

    if (!site.last_cleaned_on) {
      let currentTarget = parseDateStr(monthStartStr);
      while (formatDateStr(currentTarget) <= monthEndStr) {
        siteTargetDates.push(formatDateStr(currentTarget));
        const inMonsoon = isMonsoonDate(
          currentTarget,
          rule.monsoon_start_md || "06-01",
          rule.monsoon_end_md || "09-30"
        );
        const activeInterval =
          inMonsoon && rule.monsoon_interval_days
            ? rule.monsoon_interval_days
            : rule.normal_interval_days || loc?.cleaning_cycle_days || 15;

        currentTarget.setDate(currentTarget.getDate() + activeInterval);
      }
    } else {
      let currentTarget = parseDateStr(site.last_cleaned_on);
      while (true) {
        const nextStepDate = new Date(currentTarget.getTime() + 86400_000);
        const inMonsoon = isMonsoonDate(
          nextStepDate,
          rule.monsoon_start_md || "06-01",
          rule.monsoon_end_md || "09-30"
        );
        const activeInterval =
          inMonsoon && rule.monsoon_interval_days
            ? rule.monsoon_interval_days
            : rule.normal_interval_days || loc?.cleaning_cycle_days || 15;

        currentTarget.setDate(currentTarget.getDate() + activeInterval);
        const targetStr = formatDateStr(currentTarget);
        if (targetStr >= monthStartStr) break;
      }

      while (formatDateStr(currentTarget) <= monthEndStr) {
        siteTargetDates.push(formatDateStr(currentTarget));
        const inMonsoon = isMonsoonDate(
          currentTarget,
          rule.monsoon_start_md || "06-01",
          rule.monsoon_end_md || "09-30"
        );
        const activeInterval =
          inMonsoon && rule.monsoon_interval_days
            ? rule.monsoon_interval_days
            : rule.normal_interval_days || loc?.cleaning_cycle_days || 15;

        currentTarget.setDate(currentTarget.getDate() + activeInterval);
      }
    }

    const configuredInterval = rule.normal_interval_days || loc?.cleaning_cycle_days || 15;
    const maxAllowedMonthlyVisits = configuredInterval >= 28 ? 1 : configuredInterval >= 14 ? 2 : 3;
    if (siteTargetDates.length > maxAllowedMonthlyVisits) {
      siteTargetDates.length = maxAllowedMonthlyVisits;
    }

    auditItems.push({
      site_id: site.id,
      site_name: site.name,
      cluster_id: cluster.cluster_id,
      cluster_name: cluster.cluster_name,
      required_visits_count: siteTargetDates.length,
      target_due_dates: siteTargetDates,
      eligible_teams: clusterEligibleTeams.map((t) => t.name),
    });

    const effectiveAllowedWeekdays =
      rule.allowed_weekdays && rule.allowed_weekdays.length > 0
        ? rule.allowed_weekdays
        : loc?.allowed_weekdays && loc.allowed_weekdays.length > 0
          ? loc.allowed_weekdays
          : [1, 2, 3, 4, 5];

    // Zero-Domino Buffer: Reserve Saturday (6) unless the site explicitly requires Saturday (no Mon-Fri allowed)
    const explicitlyRequiresSaturday =
      effectiveAllowedWeekdays.includes(6) && !effectiveAllowedWeekdays.some((d) => d >= 1 && d <= 5);

    siteTargetDates.forEach((targetDateStr, idx) => {
      const seqNum = idx + 1;
      const anchorKey = `${site.id}:${seqNum}`;
      // Never overwrite an already-committed Fixed Anchor visit
      if (anchoredSiteSeqKeys.has(anchorKey)) return;

      const softMeta = softWindowBySiteSeq.get(anchorKey);
      const windowStartDate = softMeta?.windowStart || null;
      const windowEndDate = softMeta?.windowEnd || null;
      const requiresAllRegionTeams = Boolean(
        softMeta?.requiresAllRegionTeams || loc?.requires_all_region_teams
      );

      let validCandidateDates = allMonthDates.filter((dStr) => {
        const dObj = parseDateStr(dStr);
        const isoWk = getIsoWeekday(dObj);

        if (!workforceAllowedWeekdays.includes(isoWk)) return false;
        if (isoWk === 6 && !explicitlyRequiresSaturday) return false; // Reserve Saturday as Spillover Buffer
        if (isoWk === 7) return false;
        if (!effectiveAllowedWeekdays.includes(isoWk)) return false;
        if (rule.blackout_dates && rule.blackout_dates.includes(dStr)) return false;
        if (windowStartDate && dStr < windowStartDate) return false;
        if (windowEndDate && dStr > windowEndDate) return false;

        return true;
      });

      // If strict window+weekday filter left 0 dates, allow Saturday inside the promised soft window
      if (validCandidateDates.length === 0 && (windowStartDate || windowEndDate)) {
        validCandidateDates = allMonthDates.filter((dStr) => {
          const isoWk = getIsoWeekday(parseDateStr(dStr));
          if (isoWk === 7) return false;
          if (rule.blackout_dates && rule.blackout_dates.includes(dStr)) return false;
          if (windowStartDate && dStr < windowStartDate) return false;
          if (windowEndDate && dStr > windowEndDate) return false;
          return true;
        });
      }

      const perTeamCleaningMins = Math.ceil(siteStopMins / requiredTeamsCount);

      for (let slot = 0; slot < requiredTeamsCount; slot++) {
        visitsToSchedule.push({
          visitId: `visit-${site.id}-${idx}-slot-${slot}`,
          site,
          location: loc,
          cluster,
          rule,
          targetDateStr,
          visitSequenceInMonth: seqNum,
          cleaningMins: perTeamCleaningMins,
          setupOverheadMins: stopCalc.setupOverheadMins,
          travelMins: minTravelMins,
          travelKm: minTravelKm,
          preferredTeam,
          validCandidateDates,
          teamSlotIndex: slot,
          requiredTeamsCount,
          estimatedDurationDays: locDurationDays,
          isHeavyJob,
          corridorTag: loc?.corridor_tag || site.corridor_tag || cluster.corridor_tag || null,
          gateRejectionCount: Math.max(loc?.gate_rejection_count || 0, site.gate_rejection_count || 0),
          lastGateRejectionWeekday: loc?.last_gate_rejection_weekday ?? site.last_gate_rejection_weekday ?? null,
          windowStartDate,
          windowEndDate,
          requiresAllRegionTeams,
        });
      }
    });
  }

  const auditReport: PreScheduleAuditReport = {
    total_sites: configuredSites.length,
    total_required_visits: visitsToSchedule.length + anchoredSiteSeqKeys.size,
    total_clusters: clusters.length,
    audit_items: auditItems,
  };

  function computeInterStopTravel(
    existingSitesOnDay: Site[],
    cluster: GeographicCluster,
    defaultDepotTravelMins: number
  ): { travelMins: number; distanceKm: number; isCorridorStack: boolean } {
    if (existingSitesOnDay.length === 0) {
      return { travelMins: defaultDepotTravelMins, distanceKm: 0, isCorridorStack: false };
    }
    const alreadySameCluster = existingSitesOnDay.some((s) => cluster.sites.some((cs) => cs.id === s.id));
    if (alreadySameCluster) {
      return { travelMins: 0, distanceKm: 0, isCorridorStack: true };
    }
    const lastSite = existingSitesOnDay[existingSitesOnDay.length - 1];
    const distKm = haversineDistanceKm(lastSite.latitude, lastSite.longitude, cluster.center_lat, cluster.center_lng);
    const sameCorridor =
      Boolean(cluster.corridor_tag) &&
      existingSitesOnDay.some((s) => s.corridor_tag && s.corridor_tag === cluster.corridor_tag);
    const isCorridorStack = sameCorridor || distKm <= 6;
    const travelMins = isCorridorStack
      ? Math.max(10, Math.round(distKm * 3.5))
      : Math.min(60, Math.max(20, Math.round(distKm * 3.0)));
    return {
      travelMins,
      distanceKm: Math.round(distKm * 1.25 * 10) / 10,
      isCorridorStack,
    };
  }

  // Group visits by (cluster_id, visitSequenceInMonth)
  const clusterCycleMap = new Map<string, RequiredVisitItem[]>();
  visitsToSchedule.forEach((v) => {
    const key = `${v.cluster.cluster_id}:seq-${v.visitSequenceInMonth}`;
    const list = clusterCycleMap.get(key) || [];
    list.push(v);
    clusterCycleMap.set(key, list);
  });

  // Sort cluster groups so:
  // 1. All-Crew Swarm days lock across all active Mumbai teams FIRST
  // 2. Soft-windowed client commitments place inside their promised window NEXT
  // 3. Multi-Day Heavy C&I jobs lock consecutive working days
  // 4. Corridor-tagged clusters group together, then by earliest target date
  const orderedClusterGroups = Array.from(clusterCycleMap.entries()).sort(([, a], [, b]) => {
    const aSwarm = a[0].requiresAllRegionTeams ? 1 : 0;
    const bSwarm = b[0].requiresAllRegionTeams ? 1 : 0;
    if (aSwarm !== bSwarm) return bSwarm - aSwarm;

    const aWin = a[0].windowStartDate || a[0].windowEndDate ? 1 : 0;
    const bWin = b[0].windowStartDate || b[0].windowEndDate ? 1 : 0;
    if (aWin !== bWin) return bWin - aWin;

    const aMulti = a[0].estimatedDurationDays >= 2 ? 1 : 0;
    const bMulti = b[0].estimatedDurationDays >= 2 ? 1 : 0;
    if (aMulti !== bMulti) return bMulti - aMulti;

    const aHeavy = a[0].isHeavyJob ? 1 : 0;
    const bHeavy = b[0].isHeavyJob ? 1 : 0;
    if (aHeavy !== bHeavy) return bHeavy - aHeavy;

    const aCorr = a[0].corridorTag || "zzz";
    const bCorr = b[0].corridorTag || "zzz";
    if (aCorr !== bCorr) return aCorr.localeCompare(bCorr);

    return a[0].targetDateStr.localeCompare(b[0].targetDateStr);
  });

  // Process each cluster cycle group
  orderedClusterGroups.forEach(([, cycleVisits]) => {
    if (cycleVisits.length === 0) return;

    const head = cycleVisits[0];
    const cluster = head.cluster;
    const preferredTeam = head.preferredTeam;
    const isHeavyJob = head.isHeavyJob;
    const avgTargetMs =
      cycleVisits.reduce((acc, v) => acc + parseDateStr(v.targetDateStr).getTime(), 0) / cycleVisits.length;
    const avgTargetStr = formatDateStr(new Date(avgTargetMs));

    // Intersection of valid candidate dates across ALL sites in this cycle group
    let candidateDates = allMonthDates.filter((dStr) =>
      cycleVisits.every((v) => v.validCandidateDates.includes(dStr))
    );
    if (candidateDates.length === 0) {
      const unionSet = new Set<string>();
      cycleVisits.forEach((v) => v.validCandidateDates.forEach((d) => unionSet.add(d)));
      candidateDates = Array.from(unionSet);
    }

    // Friction-Aware Day Selection: penalize last_gate_rejection_weekday when gate_rejection_count >= 2
    const rejectPenaltyWeekday =
      head.gateRejectionCount >= 2 && head.lastGateRejectionWeekday ? head.lastGateRejectionWeekday : null;

    candidateDates.sort((a, b) => {
      const wkA = getIsoWeekday(parseDateStr(a));
      const wkB = getIsoWeekday(parseDateStr(b));
      const penA = rejectPenaltyWeekday && wkA === rejectPenaltyWeekday ? 1 : 0;
      const penB = rejectPenaltyWeekday && wkB === rejectPenaltyWeekday ? 1 : 0;
      if (penA !== penB) return penA - penB;

      const diffA = Math.abs(parseDateStr(a).getTime() - avgTargetMs);
      const diffB = Math.abs(parseDateStr(b).getTime() - avgTargetMs);
      if (diffA !== diffB) return diffA - diffB;

      const prefA = a >= avgTargetStr ? 0 : 1;
      const prefB = b >= avgTargetStr ? 0 : 1;
      if (prefA !== prefB) return prefA - prefB;
      return a.localeCompare(b);
    });

    const candidatePool = getClusterPodEligibleTeams(cluster, isHeavyJob);
    const teamsToTry =
      preferredTeam && candidatePool.some((t) => t.id === preferredTeam.id)
        ? [preferredTeam, ...candidatePool.filter((t) => t.id !== preferredTeam.id)]
        : candidatePool;

    // SPECIAL PATH 1B: Multi-team single-day sites (e.g. Riverview, required_teams = 2, duration = 1d)
    // Pair the top N teams with the highest historical cleaning_logs count at this site on the same date!
    if (head.estimatedDurationDays < 2 && head.requiredTeamsCount >= 2 && !head.requiresAllRegionTeams) {
      const reqTeams = head.requiredTeamsCount;
      const rankedForMulti = rankTeamsByFamiliarity(cluster, teamsToTry);
      const pairedTeams = rankedForMulti.slice(0, reqTeams);

      if (pairedTeams.length >= 2) {
        const pairDate = candidateDates.find((dStr) =>
          pairedTeams.every((t) => {
            const dk = `${t.id}:${dStr}`;
            const cur = teamWorkloadMap.get(dk) || 0;
            const cap = getTeamEffectiveCap(t);
            const needed = head.cleaningMins + head.travelMins;
            return cur + needed <= cap;
          })
        );

        if (pairDate) {
          cycleVisits.forEach((vItem, idx) => {
            const team = pairedTeams[vItem.teamSlotIndex % pairedTeams.length];
            const fam = getClusterTeamFamiliarity(cluster, team.id);
            const fallbackFlag =
              hasAnyAffinityData && fam.tier === 3
                ? " ⚠️ Unfamiliar Crew Fallback — Coordinator Review"
                : "";
            const dayKey = `${team.id}:${pairDate}`;
            const cur = teamWorkloadMap.get(dayKey) || 0;
            teamWorkloadMap.set(dayKey, cur + vItem.cleaningMins + (idx < pairedTeams.length ? vItem.travelMins : 0));
            lockTeamOnCluster(pairDate, cluster.cluster_id, team.id, locationDayTeamLockMap);

            const seq = (teamDaySequenceMap.get(dayKey) || 0) + 1;
            teamDaySequenceMap.set(dayKey, seq);
            const existing = teamDaySitesMap.get(dayKey) || [];
            existing.push(vItem.site);
            teamDaySitesMap.set(dayKey, existing);

            const famTag =
              fam.siteFamiliarity > 0
                ? ` [Familiar Crew: ${fam.siteFamiliarity} logs]`
                : fam.corridorFamiliarity >= 2
                ? ` [Corridor Familiar: ${fam.corridorFamiliarity} logs]`
                : "";
            const rationale = `Multi-Team Pairing (${vItem.teamSlotIndex + 1}/${reqTeams}) on ${team.name} (${pairDate})${famTag}.${fallbackFlag}`;

            assignments.push({
              site_id: vItem.site.id,
              team_id: team.id,
              target_date: vItem.targetDateStr,
              scheduled_date: pairDate,
              sequence_order: seq,
              estimated_cleaning_mins: vItem.cleaningMins,
              estimated_travel_mins: idx < pairedTeams.length ? vItem.travelMins : 0,
              estimated_distance_km: idx < pairedTeams.length ? vItem.travelKm : 0,
              constraint_state: "valid",
              constraint_notes: null,
              scheduler_rationale: rationale,
            });
            proposedVisits.push({
              site_id: vItem.site.id,
              cycle_period: cyclePeriod,
              visit_sequence_in_month: vItem.visitSequenceInMonth,
              target_due_date: vItem.targetDateStr,
              scheduled_date: pairDate,
              assigned_team_id: team.id,
              status: "planned",
              constraint_state: "valid",
              constraint_notes: null,
              unscheduled_reason: null,
              planner_rationale: rationale,
              estimated_cleaning_mins: vItem.cleaningMins,
              estimated_travel_mins: idx < pairedTeams.length ? vItem.travelMins : 0,
              estimated_distance_km: idx < pairedTeams.length ? vItem.travelKm : 0,
            });
          });
          return;
        }
      }
    }

    // SPECIAL PATH 0: All-Crew Swarm Day (reserves entire day across ALL active Mumbai core_amc / heavy_ci teams)
    if (head.requiresAllRegionTeams && mumbaiSwarmTeams.length > 0) {
      const swarmDate = candidateDates.find((dStr) =>
        mumbaiSwarmTeams.every((t) => (teamWorkloadMap.get(`${t.id}:${dStr}`) || 0) === 0)
      );

      if (swarmDate) {
        for (const t of mumbaiSwarmTeams) {
          const dk = `${t.id}:${swarmDate}`;
          teamWorkloadMap.set(dk, getTeamEffectiveCap(t));
          lockTeamOnCluster(swarmDate, cluster.cluster_id, t.id, locationDayTeamLockMap);
          const existing = teamDaySitesMap.get(dk) || [];
          existing.push(head.site);
          teamDaySitesMap.set(dk, existing);

          const seq = (teamDaySequenceMap.get(dk) || 0) + 1;
          teamDaySequenceMap.set(dk, seq);

          const rationale = `All-Crew Swarm Day (${mumbaiSwarmTeams.length} Mumbai teams locked simultaneously on ${swarmDate}).`;
          assignments.push({
            site_id: head.site.id,
            team_id: t.id,
            target_date: head.targetDateStr,
            scheduled_date: swarmDate,
            sequence_order: seq,
            estimated_cleaning_mins: getTeamEffectiveCap(t),
            estimated_travel_mins: head.travelMins,
            estimated_distance_km: head.travelKm,
            constraint_state: "valid",
            constraint_notes: null,
            scheduler_rationale: rationale,
          });
        }

        // Canonical proposedVisit (assigned to lead swarm team, flagged requires_all_region_teams = true)
        cycleVisits.forEach((vItem) => {
          proposedVisits.push({
            site_id: vItem.site.id,
            cycle_period: cyclePeriod,
            visit_sequence_in_month: vItem.visitSequenceInMonth,
            target_due_date: vItem.targetDateStr,
            scheduled_date: swarmDate,
            assigned_team_id: mumbaiSwarmTeams[0].id,
            status: "planned",
            constraint_state: "valid",
            constraint_notes: null,
            unscheduled_reason: null,
            planner_rationale: `All-Crew Swarm Day (${mumbaiSwarmTeams.length} Mumbai teams locked on ${swarmDate}).`,
            estimated_cleaning_mins: vItem.cleaningMins,
            estimated_travel_mins: vItem.travelMins,
            estimated_distance_km: vItem.travelKm,
            window_start_date: vItem.windowStartDate,
            window_end_date: vItem.windowEndDate,
            requires_all_region_teams: true,
          });
        });

        rationaleLog.push(
          `Locked All-Crew Swarm Day for ${cluster.cluster_name} on ${swarmDate} across ${mumbaiSwarmTeams.length} Mumbai teams.`
        );
        return;
      }
    }

    // SPECIAL PATH 1: Multi-day Heavy C&I locking (e.g. Omya 6 days, 2 teams)
    if (head.estimatedDurationDays >= 2) {
      const durationDays = head.estimatedDurationDays;
      const requiredTeams = head.requiredTeamsCount;
      const lockTeams = teamsToTry.slice(0, requiredTeams);

      // Find consecutive valid working dates near target
      const chronologicalCandidates = [...candidateDates].sort((a, b) => a.localeCompare(b));
      let bestStartIdx = -1;
      let bestStartDist = Infinity;
      for (let i = 0; i <= chronologicalCandidates.length - durationDays; i++) {
        const block = chronologicalCandidates.slice(i, i + durationDays);
        const allFree = lockTeams.every((t) =>
          block.every((dStr) => (teamWorkloadMap.get(`${t.id}:${dStr}`) || 0) === 0)
        );
        if (!allFree) continue;
        const dist = Math.abs(parseDateStr(block[0]).getTime() - avgTargetMs);
        if (dist < bestStartDist) {
          bestStartDist = dist;
          bestStartIdx = i;
        }
      }

      if (bestStartIdx >= 0 && lockTeams.length > 0) {
        const lockedBlock = chronologicalCandidates.slice(bestStartIdx, bestStartIdx + durationDays);
        const startDateStr = lockedBlock[0];

        // Reserve all consecutive days for the locked heavy_ci team(s)
        for (const t of lockTeams) {
          const cap = getTeamEffectiveCap(t);
          for (const dStr of lockedBlock) {
            const dk = `${t.id}:${dStr}`;
            teamWorkloadMap.set(dk, cap);
            lockTeamOnCluster(dStr, cluster.cluster_id, t.id, locationDayTeamLockMap);
          }
        }

        // Record canonical assignment on startDateStr for each team slot / site
        cycleVisits.forEach((vItem, idx) => {
          const team = lockTeams[vItem.teamSlotIndex % lockTeams.length];
          const dayKey = `${team.id}:${startDateStr}`;
          const seq = (teamDaySequenceMap.get(dayKey) || 0) + 1;
          teamDaySequenceMap.set(dayKey, seq);
          const existing = teamDaySitesMap.get(dayKey) || [];
          existing.push(vItem.site);
          teamDaySitesMap.set(dayKey, existing);

          const fam = getClusterTeamFamiliarity(cluster, team.id);
          const fallbackFlag =
            hasAnyAffinityData && fam.tier === 3
              ? " ⚠️ Unfamiliar Crew Fallback — Coordinator Review"
              : "";
          const famTag =
            fam.siteFamiliarity > 0 ? ` [Familiar Crew: ${fam.siteFamiliarity} logs]` : "";
          const rationale = `Multi-day Heavy C&I Lock (${durationDays}d, ${lockTeams.length} team(s)) on ${team.name} from ${startDateStr} to ${lockedBlock[lockedBlock.length - 1]}${famTag}.${fallbackFlag}`;
          assignments.push({
            site_id: vItem.site.id,
            team_id: team.id,
            target_date: vItem.targetDateStr,
            scheduled_date: startDateStr,
            sequence_order: seq,
            estimated_cleaning_mins: vItem.cleaningMins,
            estimated_travel_mins: idx === 0 ? vItem.travelMins : 0,
            estimated_distance_km: idx === 0 ? vItem.travelKm : 0,
            constraint_state: "valid",
            constraint_notes: null,
            scheduler_rationale: rationale,
          });
          proposedVisits.push({
            site_id: vItem.site.id,
            cycle_period: cyclePeriod,
            visit_sequence_in_month: vItem.visitSequenceInMonth,
            target_due_date: vItem.targetDateStr,
            scheduled_date: startDateStr,
            assigned_team_id: team.id,
            status: "planned",
            constraint_state: "valid",
            constraint_notes: null,
            unscheduled_reason: null,
            planner_rationale: rationale,
            estimated_cleaning_mins: vItem.cleaningMins,
            estimated_travel_mins: idx === 0 ? vItem.travelMins : 0,
            estimated_distance_km: idx === 0 ? vItem.travelKm : 0,
          });
        });

        rationaleLog.push(
          `Locked ${cluster.cluster_name} (${durationDays}d) on ${lockTeams.map((t) => t.name).join(" + ")} starting ${startDateStr}.`
        );
        return;
      }
    }

    const totalCleaningMins = cycleVisits.reduce((sum, v) => sum + v.cleaningMins, 0);
    const baseTravelMins = head.travelMins;
    let cycleScheduled = false;

    // Step 1: Time-Budgeted Corridor Stacking — try placing the entire cluster on a single date,
    // scoring (team, date) pairs so corridor-matched / <=6km days with remaining budget win!
    interface CandidatePlacement {
      team: TechnicianTeam;
      dateStr: string;
      score: number;
      travelMins: number;
      distanceKm: number;
      isCorridorStack: boolean;
      newWorkload: number;
      validations: { state: ConstraintSeverity; notes: string | null }[];
    }

    const placements: CandidatePlacement[] = [];
    const maxToleranceMs = Math.max(2, schedulingToleranceDays) * 86400_000;

    for (const candidateStr of candidateDates) {
      const dateDiffMs = Math.abs(parseDateStr(candidateStr).getTime() - avgTargetMs);
      const isRejectedWk =
        rejectPenaltyWeekday !== null && getIsoWeekday(parseDateStr(candidateStr)) === rejectPenaltyWeekday;

      for (const team of teamsToTry) {
        if (!isTeamPermittedOnCluster(candidateStr, cluster, team.id, locationDayTeamLockMap, effectiveRuleMap)) {
          continue;
        }

        const teamCap = getTeamEffectiveCap(team);
        const dayKey = `${team.id}:${candidateStr}`;
        const existingSitesOnDay = teamDaySitesMap.get(dayKey) || [];

        let geoSanityPassed = true;
        for (const exSite of existingSitesOnDay) {
          const dist = haversineDistanceKm(exSite.latitude, exSite.longitude, cluster.center_lat, cluster.center_lng);
          if (dist > 60 || !isCompatibleRegion(exSite.location, cluster.sites[0]?.location)) {
            geoSanityPassed = false;
            break;
          }
        }
        if (!geoSanityPassed) continue;

        const currentWorkload = teamWorkloadMap.get(dayKey) || 0;
        const travel = computeInterStopTravel(existingSitesOnDay, cluster, baseTravelMins);
        const neededWorkload = totalCleaningMins + travel.travelMins;

        if (currentWorkload + neededWorkload > teamCap) continue;

        let isBlocked = false;
        const validations: { state: ConstraintSeverity; notes: string | null }[] = [];
        for (const vItem of cycleVisits) {
          const hasExplicitWindow = Boolean(vItem.windowStartDate || vItem.windowEndDate);
          const priorCleaningDateStr = hasExplicitWindow
            ? null
            : getPriorCleaningDateStr(vItem.site.id, vItem.site.last_cleaned_on);
          const vRes = validateAssignmentConstraint(
            vItem.site,
            vItem.rule,
            vItem.targetDateStr,
            candidateStr,
            currentWorkload + neededWorkload,
            teamCap,
            1,
            priorCleaningDateStr
          );
          validations.push(vRes);
          if (vRes.state === "blocking") {
            isBlocked = true;
            break;
          }
        }
        if (isBlocked) continue;

        // Score placement with Strong Historical Team-Site Familiarity Weighting:
        // Tier 1 (Primary Familiar, siteFamiliarity >= 1) within tolerance: +2500 + up to +500 by log count
        // Tier 2 (Corridor-Familiar, corridorFamiliarity >= 2) within tolerance: +1000 + up to +200
        // Tier 3 (Unfamiliar / New Team): -1500 (strictly last resort when Tier 1 & 2 are >= 85% full across tolerance window)
        const fam = getClusterTeamFamiliarity(cluster, team.id);
        const withinTolerance = dateDiffMs <= maxToleranceMs;
        const dayCorridors = teamDayCorridorsMap.get(dayKey);
        const sameCorridorDay = Boolean(head.corridorTag && dayCorridors?.has(head.corridorTag));
        let score = 0;

        if (hasAnyAffinityData) {
          if (fam.tier === 1) {
            score += withinTolerance
              ? 2500 + Math.min(500, fam.siteFamiliarity * 50)
              : 1400 + Math.min(300, fam.siteFamiliarity * 30);
          } else if (fam.tier === 2) {
            score += withinTolerance
              ? 1000 + Math.min(200, fam.corridorFamiliarity * 20)
              : 600 + Math.min(100, fam.corridorFamiliarity * 10);
          } else {
            score -= 1500;
          }
        }

        if (existingSitesOnDay.length > 0 && (travel.isCorridorStack || sameCorridorDay)) {
          score += 500 - travel.distanceKm * 10;
        } else if (existingSitesOnDay.length === 0) {
          score += 100;
        } else {
          score -= travel.distanceKm * 5;
        }
        if (preferredTeam && team.id === preferredTeam.id) score += 150;
        const diffDays = dateDiffMs / 86400_000;
        score -= diffDays * (withinTolerance ? 25 : 60);
        if (isRejectedWk) score -= 1000;

        placements.push({
          team,
          dateStr: candidateStr,
          score,
          travelMins: travel.travelMins,
          distanceKm: travel.distanceKm || head.travelKm,
          isCorridorStack: travel.isCorridorStack || sameCorridorDay,
          newWorkload: currentWorkload + neededWorkload,
          validations,
        });
      }
    }

    if (placements.length > 0) {
      placements.sort((a, b) => b.score - a.score);
      const best = placements[0];
      const dayKey = `${best.team.id}:${best.dateStr}`;
      const existingSitesOnDay = teamDaySitesMap.get(dayKey) || [];

      teamWorkloadMap.set(dayKey, best.newWorkload);
      lockTeamOnCluster(best.dateStr, cluster.cluster_id, best.team.id, locationDayTeamLockMap);
      if (head.corridorTag) {
        const cSet = teamDayCorridorsMap.get(dayKey) || new Set<string>();
        cSet.add(head.corridorTag);
        teamDayCorridorsMap.set(dayKey, cSet);
      }

      cycleVisits.forEach((vItem, idx) => {
        const seq = (teamDaySequenceMap.get(dayKey) || 0) + 1;
        teamDaySequenceMap.set(dayKey, seq);
        existingSitesOnDay.push(vItem.site);
        teamDaySitesMap.set(dayKey, existingSitesOnDay);

        const constraintValidation = best.validations[idx];
        const stackTag = best.isCorridorStack ? ` [Corridor Stacked: ${head.corridorTag || "≤6km"}]` : "";
        const bestFam = getClusterTeamFamiliarity(cluster, best.team.id);
        const famTag =
          bestFam.siteFamiliarity > 0
            ? ` [Familiar Crew: ${bestFam.siteFamiliarity} logs]`
            : bestFam.corridorFamiliarity >= 2
            ? ` [Corridor Familiar: ${bestFam.corridorFamiliarity} logs]`
            : "";
        const unfamiliarWarning =
          hasAnyAffinityData && bestFam.tier === 3
            ? " ⚠️ Unfamiliar Crew Fallback — Coordinator Review"
            : "";
        let rationale = `Scheduled on ${best.team.name} (${best.dateStr}, ${vItem.cleaningMins}m stop)${stackTag}${famTag}. Target: ${vItem.targetDateStr}.${unfamiliarWarning}`;
        if (!vItem.site.last_cleaned_on) {
          rationale += " (Preventive baseline scheduled).";
        }

        assignments.push({
          site_id: vItem.site.id,
          team_id: best.team.id,
          target_date: vItem.targetDateStr,
          scheduled_date: best.dateStr,
          sequence_order: seq,
          estimated_cleaning_mins: vItem.cleaningMins,
          estimated_travel_mins: idx === 0 ? best.travelMins : 0,
          estimated_distance_km: idx === 0 ? best.distanceKm : 0,
          constraint_state: constraintValidation.state,
          constraint_notes: constraintValidation.notes,
          scheduler_rationale: rationale,
        });

        proposedVisits.push({
          site_id: vItem.site.id,
          cycle_period: cyclePeriod,
          visit_sequence_in_month: vItem.visitSequenceInMonth,
          target_due_date: vItem.targetDateStr,
          scheduled_date: best.dateStr,
          assigned_team_id: best.team.id,
          status: "planned",
          constraint_state: constraintValidation.state,
          constraint_notes: constraintValidation.notes,
          unscheduled_reason: null,
          planner_rationale: rationale,
          estimated_cleaning_mins: vItem.cleaningMins,
          estimated_travel_mins: idx === 0 ? best.travelMins : 0,
          estimated_distance_km: idx === 0 ? best.distanceKm : 0,
        });
      });

      cycleScheduled = true;
    }

    // Step 2: Multi-day split if cluster total exceeds single-day team budget
    if (!cycleScheduled) {
      let visitIdx = 0;
      const totalVisits = cycleVisits.length;

      for (const candidateStr of candidateDates) {
        if (visitIdx >= totalVisits) break;

        for (const team of teamsToTry) {
          if (visitIdx >= totalVisits) break;
          if (!isTeamPermittedOnCluster(candidateStr, cluster, team.id, locationDayTeamLockMap, effectiveRuleMap)) continue;

          const teamCap = getTeamEffectiveCap(team);
          const dayKey = `${team.id}:${candidateStr}`;
          const existingSitesOnDay = teamDaySitesMap.get(dayKey) || [];
          let currentWorkload = teamWorkloadMap.get(dayKey) || 0;

          while (visitIdx < totalVisits) {
            const vItem = cycleVisits[visitIdx];
            if (!vItem.validCandidateDates.includes(candidateStr)) {
              visitIdx++;
              continue;
            }

            const travel = computeInterStopTravel(existingSitesOnDay, cluster, baseTravelMins);
            const neededMins = vItem.cleaningMins + travel.travelMins;
            if (currentWorkload + neededMins > teamCap) break;

            const priorCleaningDateStr = getPriorCleaningDateStr(vItem.site.id, vItem.site.last_cleaned_on);
            const constraintValidation = validateAssignmentConstraint(
              vItem.site,
              vItem.rule,
              vItem.targetDateStr,
              candidateStr,
              currentWorkload + neededMins,
              teamCap,
              1,
              priorCleaningDateStr
            );
            if (constraintValidation.state === "blocking") {
              visitIdx++;
              continue;
            }

            currentWorkload += neededMins;
            teamWorkloadMap.set(dayKey, currentWorkload);
            lockTeamOnCluster(candidateStr, cluster.cluster_id, team.id, locationDayTeamLockMap);

            const seq = (teamDaySequenceMap.get(dayKey) || 0) + 1;
            teamDaySequenceMap.set(dayKey, seq);
            existingSitesOnDay.push(vItem.site);
            teamDaySitesMap.set(dayKey, existingSitesOnDay);

            const rationale = `Multi-day / multi-team split for ${team.name} on ${candidateStr} (${vItem.cleaningMins}m).`;
            assignments.push({
              site_id: vItem.site.id,
              team_id: team.id,
              target_date: vItem.targetDateStr,
              scheduled_date: candidateStr,
              sequence_order: seq,
              estimated_cleaning_mins: vItem.cleaningMins,
              estimated_travel_mins: travel.travelMins,
              estimated_distance_km: travel.distanceKm || vItem.travelKm,
              constraint_state: constraintValidation.state,
              constraint_notes: constraintValidation.notes,
              scheduler_rationale: rationale,
            });
            proposedVisits.push({
              site_id: vItem.site.id,
              cycle_period: cyclePeriod,
              visit_sequence_in_month: vItem.visitSequenceInMonth,
              target_due_date: vItem.targetDateStr,
              scheduled_date: candidateStr,
              assigned_team_id: team.id,
              status: "planned",
              constraint_state: constraintValidation.state,
              constraint_notes: constraintValidation.notes,
              unscheduled_reason: null,
              planner_rationale: rationale,
              estimated_cleaning_mins: vItem.cleaningMins,
              estimated_travel_mins: travel.travelMins,
              estimated_distance_km: travel.distanceKm || vItem.travelKm,
            });
            visitIdx++;
          }
        }
      }

      while (visitIdx < totalVisits) {
        const vItem = cycleVisits[visitIdx];
        const rationale = `Unscheduled (team_capacity): Exhausted Mon-Fri 85% shift capacity (Saturday reserved for spillover).`;
        unscheduledSites.push({ site: vItem.site, targetDate: vItem.targetDateStr, reason: rationale });
        proposedVisits.push({
          site_id: vItem.site.id,
          cycle_period: cyclePeriod,
          visit_sequence_in_month: vItem.visitSequenceInMonth,
          target_due_date: vItem.targetDateStr,
          scheduled_date: null,
          assigned_team_id: null,
          status: "unscheduled",
          constraint_state: "blocking",
          constraint_notes: rationale,
          unscheduled_reason: "team_capacity",
          planner_rationale: rationale,
          estimated_cleaning_mins: vItem.cleaningMins,
          estimated_travel_mins: vItem.travelMins,
          estimated_distance_km: vItem.travelKm,
        });
        visitIdx++;
      }
    }
  });

  // STEP 3: Nearest-Neighbor Sequence Optimization per (team, date)
  const assignmentsByTeamDay = new Map<string, ProposedAssignment[]>();
  const siteLookup = new Map<string, Site>();
  configuredSites.forEach((s) => siteLookup.set(s.id, s));
  const teamLookup = new Map<string, TechnicianTeam>();
  teams.forEach((t) => teamLookup.set(t.id, t));

  assignments.forEach((a) => {
    const key = `${a.team_id}:${a.scheduled_date}`;
    const list = assignmentsByTeamDay.get(key) || [];
    list.push(a);
    assignmentsByTeamDay.set(key, list);
  });

  assignmentsByTeamDay.forEach((dayList) => {
    if (dayList.length <= 1) return;
    const team = teamLookup.get(dayList[0].team_id);
    let curLat = team?.base_latitude ?? siteLookup.get(dayList[0].site_id)?.latitude ?? 19.07;
    let curLng = team?.base_longitude ?? siteLookup.get(dayList[0].site_id)?.longitude ?? 72.99;

    const remaining = [...dayList];
    let seq = 1;
    while (remaining.length > 0) {
      let nearestIdx = 0;
      let nearestDist = Infinity;
      for (let i = 0; i < remaining.length; i++) {
        const s = siteLookup.get(remaining[i].site_id);
        if (!s) continue;
        const d = haversineDistanceKm(curLat, curLng, s.latitude, s.longitude);
        if (d < nearestDist) {
          nearestDist = d;
          nearestIdx = i;
        }
      }
      const picked = remaining.splice(nearestIdx, 1)[0];
      picked.sequence_order = seq++;
      const ps = siteLookup.get(picked.site_id);
      if (ps) {
        curLat = ps.latitude;
        curLng = ps.longitude;
      }
    }
  });

  return {
    assignments,
    proposedVisits,
    unconfiguredSites,
    unscheduledSites,
    rationaleLog,
    clusters,
    auditReport,
  };
}


export function validateDragDropCellPlacement(
  draggedAssignment: CleaningPlanAssignment,
  targetTeamId: string,
  targetDateStr: string,
  allAssignments: CleaningPlanAssignment[],
  sites: Site[],
  rules: SiteCleaningRule[],
  planningCapacityMins = 480
): { isValid: boolean; reason: string } {
  const site = sites.find(s => s.id === draggedAssignment.site_id);
  if (!site) return { isValid: false, reason: "Site not found" };
  const rule = rules.find(r => r.site_id === site.id);

  // Get prior cleaning date for minimum gap
  const siteAssigns = allAssignments
    .filter(a => a.site_id === site.id && a.id !== draggedAssignment.id)
    .sort((a, b) => b.scheduled_date.localeCompare(a.scheduled_date));
  const priorCleaningDateStr = siteAssigns.length > 0 ? siteAssigns[0].scheduled_date : site.last_cleaned_on;

  // Monthly count
  const siteMonthVisitsCount = siteAssigns.length + 1; // +1 for the dragged one

  // Team workload
  const existingAssignsOnTargetDay = allAssignments.filter(
    a => a.team_id === targetTeamId && a.scheduled_date.startsWith(targetDateStr) && a.id !== draggedAssignment.id
  );
  let currentWorkloadMins = existingAssignsOnTargetDay.reduce(
    (sum, a) => sum + (a.estimated_cleaning_mins || 90) + (a.estimated_travel_mins || 0), 0
  );
  const newVisitMins = (draggedAssignment.estimated_cleaning_mins || 90) + (draggedAssignment.estimated_travel_mins || 15);
  currentWorkloadMins += newVisitMins;

  // Check physical location cluster grouping invariant!
  const clusters = buildGeographicClusters(sites);
  const cluster = clusters.find(c => c.sites.some(s => s.id === site.id));
  
  let clusterMinsToMove = 0;
  if (cluster && cluster.sites.length > 1) {
    const otherWingsToMove = allAssignments.filter(
      a => a.id !== draggedAssignment.id && 
           a.target_date === draggedAssignment.target_date &&
           cluster.sites.some(cs => cs.id === a.site_id && cs.id !== site.id)
    );
    
    // Auto-move feature in UI will move these too, so we must account for their workload
    clusterMinsToMove = otherWingsToMove.reduce(
      (sum, a) => sum + (a.estimated_cleaning_mins || 90) + (a.estimated_travel_mins || 0), 0
    );
  }

  if (cluster) {
    const existingAssignsOnClusterDay = allAssignments.filter(
      a => a.id !== draggedAssignment.id &&
           a.scheduled_date.startsWith(targetDateStr) &&
           cluster.sites.some(cs => cs.id === a.site_id)
    );
    const assignedTeamsOnClusterDay = new Set(existingAssignsOnClusterDay.map(a => a.team_id));
    const maxAllowedTeams = Math.max(1, ...cluster.sites.map(s => {
      const r = rules.find(rule => rule.site_id === s.id);
      return r?.required_teams || 1;
    }));

    if (!assignedTeamsOnClusterDay.has(targetTeamId) && assignedTeamsOnClusterDay.size >= maxAllowedTeams) {
      return {
        isValid: false,
        reason: `Blocked: ${site.name} location permits at most ${maxAllowedTeams} team(s) on ${targetDateStr}.`
      };
    }
  }

  // Workload check including auto-moved cluster wings
  if (currentWorkloadMins + clusterMinsToMove > planningCapacityMins + 60) {
    return {
      isValid: false,
      reason: `Blocked: moving ${site.name}${clusterMinsToMove > 0 ? " (and its cluster wings)" : ""} exceeds team capacity limit of ${planningCapacityMins}m`
    };
  }

  const constraint = validateAssignmentConstraint(
    site,
    rule,
    draggedAssignment.target_date,
    targetDateStr,
    currentWorkloadMins,
    planningCapacityMins,
    siteMonthVisitsCount,
    priorCleaningDateStr
  );

  if (constraint.state === "blocking") {
    return { isValid: false, reason: constraint.notes || "Blocked by scheduler constraints" };
  }

  return { isValid: true, reason: constraint.notes || "Valid placement target" };
}
