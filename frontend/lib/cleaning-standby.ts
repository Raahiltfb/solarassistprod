import { haversineDistanceKm } from "./cleaning-scheduler";

export interface StandbyVisitInput {
  visit_id: string;
  site_id: string | null;
  cleaning_location_id?: string | null;
  name: string;
  address?: string | null;
  latitude: number | null;
  longitude: number | null;
  is_standby_eligible: boolean;
  target_due_date: string;
  scheduled_date: string | null;
  estimated_cleaning_mins: number;
  corridor_tag?: string | null;
  gate_contact_name?: string | null;
  gate_contact_phone?: string | null;
}

export interface StandbyCandidate extends StandbyVisitInput {
  distance_km: number;
  estimated_travel_mins: number;
  days_until_due: number;
  fits_remaining_shift: boolean;
}

/**
 * Pure standby ranking helper:
 * Filters uncompleted visits where:
 *  1. is_standby_eligible === true
 *  2. Haversine distance <= maxDistanceKm (default 6 km) from technician's current GPS
 *  3. target_due_date <= today + maxDueWindowDays (default 7 days)
 *  4. estimated_cleaning_mins + estimated_travel_mins <= remainingShiftMins
 * Returns top N sorted by nearest distance, then earliest due date.
 */
export function rankStandbyCandidates(params: {
  originLat: number;
  originLng: number;
  todayDateStr: string;
  remainingShiftMins: number;
  candidates: StandbyVisitInput[];
  excludeSiteIds?: string[];
  excludeLocationIds?: string[];
  maxDistanceKm?: number;
  maxDueWindowDays?: number;
  limit?: number;
}): StandbyCandidate[] {
  const {
    originLat,
    originLng,
    todayDateStr,
    remainingShiftMins,
    candidates,
    excludeSiteIds = [],
    excludeLocationIds = [],
    maxDistanceKm = 6,
    maxDueWindowDays = 7,
    limit = 3,
  } = params;

  const exclSites = new Set(excludeSiteIds);
  const exclLocs = new Set(excludeLocationIds);
  const todayMs = new Date(`${todayDateStr}T12:00:00Z`).getTime();

  const ranked: StandbyCandidate[] = [];

  for (const c of candidates) {
    if (!c.is_standby_eligible) continue;
    if (c.site_id && exclSites.has(c.site_id)) continue;
    if (c.cleaning_location_id && exclLocs.has(c.cleaning_location_id)) continue;
    if (typeof c.latitude !== "number" || typeof c.longitude !== "number") continue;
    if (!Number.isFinite(c.latitude) || !Number.isFinite(c.longitude)) continue;

    const distKm = Math.round(haversineDistanceKm(originLat, originLng, c.latitude, c.longitude) * 100) / 100;
    if (distKm > maxDistanceKm) continue;

    const dueMs = new Date(`${c.target_due_date}T12:00:00Z`).getTime();
    const daysUntilDue = Math.round((dueMs - todayMs) / 86400_000);
    if (daysUntilDue > maxDueWindowDays) continue;

    const estTravelMins = Math.max(8, Math.round(distKm * 3.5));
    const totalNeeded = (c.estimated_cleaning_mins || 90) + estTravelMins;
    if (totalNeeded > remainingShiftMins) continue;

    ranked.push({
      ...c,
      distance_km: distKm,
      estimated_travel_mins: estTravelMins,
      days_until_due: daysUntilDue,
      fits_remaining_shift: true,
    });
  }

  ranked.sort((a, b) => {
    if (Math.abs(a.distance_km - b.distance_km) > 0.3) return a.distance_km - b.distance_km;
    return a.days_until_due - b.days_until_due;
  });

  return ranked.slice(0, limit);
}

/**
 * Self-Calibrating Duration Engine (Upgrade 5):
 * Computes clamped actual duration (20–480 mins) from GPS check-in/check-out timestamps
 * and updates estimated_wash_mins via Exponential Moving Average:
 *   new_est = Math.round(0.7 * old_est + 0.3 * actual_wash_mins)
 */
export function calibrateWashDurationEma(params: {
  startedAtIso: string | null | undefined;
  completedAtIso: string | null | undefined;
  previousWashEstMins: number | null | undefined;
  setupOverheadMins?: number;
  fallbackCapacityKwp?: number;
  hasSprinklers?: boolean;
}): { actualDurationMins: number; actualWashMins: number; calibratedWashMins: number } | null {
  const {
    startedAtIso,
    completedAtIso,
    previousWashEstMins,
    setupOverheadMins = 35,
    fallbackCapacityKwp = 30,
    hasSprinklers = false,
  } = params;

  if (!startedAtIso || !completedAtIso) return null;
  const startMs = new Date(startedAtIso).getTime();
  const endMs = new Date(completedAtIso).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;

  const rawMins = Math.round((endMs - startMs) / 60_000);
  // Ignore clearly invalid/accidental <5m or >12h forgotten timers before clamping
  if (rawMins < 5 || rawMins > 720) return null;

  const actualDurationMins = Math.min(480, Math.max(20, rawMins));
  const actualWashMins = Math.max(15, actualDurationMins - Math.max(0, setupOverheadMins));

  const oldEst =
    previousWashEstMins && previousWashEstMins > 0
      ? previousWashEstMins
      : Math.max(45, Math.round(fallbackCapacityKwp * (hasSprinklers ? 0.5 : 1.5)));

  const calibratedWashMins = Math.max(20, Math.round(0.7 * oldEst + 0.3 * actualWashMins));

  return {
    actualDurationMins,
    actualWashMins,
    calibratedWashMins,
  };
}
