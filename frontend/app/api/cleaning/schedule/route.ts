import { NextResponse } from "next/server";
import { getTodayIST } from "@/lib/cleaning-schedule-sync";
import { canAccessOrg, requireAuth } from "@/lib/security/auth-guard";

export const dynamic = "force-dynamic";

const GROUP_TAG_REGEX = /^\[GROUP:([^:\]]+):([^:\]]+):(\d+)\]\s*/;

function buildGroupTag(locationId: string, locationName: string, count: number): string {
  const safeName = (locationName || "Location Group").replace(/[:\]]/g, " ").trim();
  return `[GROUP:${locationId}:${safeName}:${count}] `;
}

function parseGroupTag(text: string | null | undefined): { locationId: string; locationName: string; count: number } | null {
  if (!text) return null;
  const match = text.match(GROUP_TAG_REGEX);
  if (!match) return null;
  return {
    locationId: match[1],
    locationName: match[2],
    count: Number(match[3]) || 1,
  };
}

function stripGroupTag(text: string | null | undefined): string {
  if (!text) return "";
  return text.replace(GROUP_TAG_REGEX, "").trim();
}

function isValidUuid(val: unknown): val is string {
  if (typeof val !== "string") return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);
}

function isValidDateStr(val: unknown): val is string {
  if (typeof val !== "string") return false;
  return /^\d{4}-\d{2}-\d{2}$/.test(val.slice(0, 10));
}

async function authorizeAdmin() {
  const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin"] });
  if (auth.error) return { error: auth.error };
  return { user: auth.ctx.user, profile: auth.ctx.profile, service: auth.ctx.service, ctx: auth.ctx };
}

async function ensureMonthlyPlan(service: any, orgId: string, scheduledDate: string, userId: string) {
  const year = Number(scheduledDate.slice(0, 4));
  const month = Number(scheduledDate.slice(5, 7));

  const { data: existing } = await service
    .from("cleaning_plans")
    .select("*")
    .eq("org_id", orgId)
    .eq("year", year)
    .eq("month", month)
    .maybeSingle();

  if (existing) return existing;

  const nowIso = new Date().toISOString();
  const { data: created, error } = await service
    .from("cleaning_plans")
    .insert({
      org_id: orgId,
      year,
      month,
      status: "published",
      created_by: userId,
      published_at: nowIso,
    })
    .select("*")
    .single();

  if (error || !created) {
    throw new Error(error?.message || "Failed to initialize monthly cleaning plan");
  }
  return created;
}

async function resolveTeamAndTechnicians(
  service: any,
  orgId: string,
  requestedTeamId: string | null | undefined,
  requestedTechId: string | null | undefined
): Promise<{ teamId: string | null; leadTechId: string | null; allTechIds: string[] }> {
  let teamId: string | null = isValidUuid(requestedTeamId) ? requestedTeamId : null;
  const explicitTechId: string | null = isValidUuid(requestedTechId) ? requestedTechId : null;

  // If technician specified without a team, derive their active team so it appears in the Monthly Planner matrix
  if (!teamId && explicitTechId) {
    const { data: membership } = await service
      .from("technician_team_members")
      .select("team_id")
      .eq("technician_id", explicitTechId)
      .limit(1)
      .maybeSingle();

    if (membership?.team_id) {
      teamId = membership.team_id;
    }
  }

  // If still no team, fall back to the first active team in the organization so the visit is visible on the planner grid
  if (!teamId) {
    const { data: defaultTeam } = await service
      .from("technician_teams")
      .select("id")
      .eq("org_id", orgId)
      .eq("is_active", true)
      .order("name")
      .limit(1)
      .maybeSingle();

    if (defaultTeam?.id) {
      teamId = defaultTeam.id;
    }
  }

  const techSet = new Set<string>();
  let leadTechId: string | null = explicitTechId;

  if (teamId) {
    const { data: members } = await service
      .from("technician_team_members")
      .select("technician_id")
      .eq("team_id", teamId);

    for (const m of members || []) {
      if (m.technician_id) {
        techSet.add(m.technician_id);
        if (!leadTechId) leadTechId = m.technician_id;
      }
    }
  }

  if (explicitTechId) {
    techSet.add(explicitTechId);
  }

  return {
    teamId,
    leadTechId,
    allTechIds: Array.from(techSet),
  };
}

async function syncRouteStopsForWorkOrder(
  service: any,
  {
    orgId,
    workOrderId,
    scheduledDate,
    teamId,
    techIds,
    travelMins = 0,
    distanceKm = 0,
  }: {
    orgId: string;
    workOrderId: string;
    scheduledDate: string;
    teamId: string | null;
    techIds: string[];
    travelMins?: number;
    distanceKm?: number;
  }
): Promise<string | null> {
  // Always clear stale route stops for this work order first (handles date/team changes cleanly)
  await service.from("route_stops").delete().eq("work_order_id", workOrderId);

  let primaryRouteId: string | null = null;

  for (const techId of techIds) {
    const { data: routeRow, error: routeErr } = await service
      .from("daily_routes")
      .upsert(
        {
          org_id: orgId,
          technician_id: techId,
          team_id: teamId,
          date: scheduledDate,
          status: "published",
        },
        { onConflict: "technician_id,date" }
      )
      .select("id")
      .single();

    if (routeErr || !routeRow) {
      console.error("Error upserting daily_route for tech:", techId, routeErr);
      continue;
    }

    if (!primaryRouteId) primaryRouteId = routeRow.id;

    // Pick next sequence_order safely so we never collide with existing stops on this route
    const { data: existingStops } = await service
      .from("route_stops")
      .select("sequence_order")
      .eq("route_id", routeRow.id);

    const maxSeq = (existingStops || []).reduce(
      (max: number, s: any) => Math.max(max, Number(s.sequence_order) || 0),
      0
    );

    const { error: stopErr } = await service.from("route_stops").insert({
      route_id: routeRow.id,
      work_order_id: workOrderId,
      sequence_order: maxSeq + 1,
      travel_time_mins: travelMins,
      distance_km: distanceKm,
    });

    if (stopErr) {
      console.error("Error inserting route_stop:", stopErr);
    }
  }

  return primaryRouteId;
}

async function refreshSiteNextCleaningDate(service: any, siteIds: string[]) {
  const uniqueIds = Array.from(new Set(siteIds.filter(Boolean)));
  if (uniqueIds.length === 0) return;

  const todayStr = getTodayIST();

  const { data: sites } = await service
    .from("sites")
    .select("id, cleaning_location_id")
    .in("id", uniqueIds);

  for (const site of sites || []) {
    const candidateDates: string[] = [];

    // 1. Upcoming site-level cleaning visits
    const { data: siteVisits } = await service
      .from("cleaning_visits")
      .select("scheduled_date")
      .eq("site_id", site.id)
      .gte("scheduled_date", todayStr)
      .in("status", ["published", "planned", "approved", "en_route", "in_progress"])
      .order("scheduled_date", { ascending: true })
      .limit(1);

    if (siteVisits?.[0]?.scheduled_date) {
      candidateDates.push(siteVisits[0].scheduled_date);
    }

    // 2. Upcoming location-level cleaning visits
    if (site.cleaning_location_id) {
      const { data: locVisits } = await service
        .from("cleaning_visits")
        .select("scheduled_date")
        .eq("cleaning_location_id", site.cleaning_location_id)
        .gte("scheduled_date", todayStr)
        .in("status", ["published", "planned", "approved", "en_route", "in_progress"])
        .order("scheduled_date", { ascending: true })
        .limit(1);

      if (locVisits?.[0]?.scheduled_date) {
        candidateDates.push(locVisits[0].scheduled_date);
      }
    }

    // 3. Upcoming cleaning work orders
    const { data: wos } = await service
      .from("work_orders")
      .select("scheduled_date")
      .eq("site_id", site.id)
      .eq("type", "cleaning")
      .gte("scheduled_date", todayStr)
      .in("status", ["scheduled", "en_route", "in_progress"])
      .order("scheduled_date", { ascending: true })
      .limit(1);

    if (wos?.[0]?.scheduled_date) {
      candidateDates.push(wos[0].scheduled_date);
    }

    candidateDates.sort();
    const earliest = candidateDates[0] || null;

    await service
      .from("sites")
      .update({
        next_cleaning_date: earliest,
        cleaning_schedule_acknowledged_at: earliest ? undefined : null,
      })
      .eq("id", site.id);
  }
}

async function resolveLinkedBundle(
  service: any,
  { visitId, assignmentId, workOrderId }: { visitId?: string | null; assignmentId?: string | null; workOrderId?: string | null }
) {
  let visit: any = null;
  let assignment: any = null;
  let workOrder: any = null;

  if (isValidUuid(visitId)) {
    const { data } = await service
      .from("cleaning_visits")
      .select("*, cleaning_locations(*), cleaning_visit_items(id, site_id, status)")
      .eq("id", visitId)
      .maybeSingle();
    visit = data;
  }

  if (isValidUuid(assignmentId)) {
    const { data } = await service
      .from("cleaning_plan_assignments")
      .select("*, sites(id, name, org_id, cleaning_location_id)")
      .eq("id", assignmentId)
      .maybeSingle();
    assignment = data;
  }

  if (isValidUuid(workOrderId)) {
    const { data } = await service
      .from("work_orders")
      .select("*, sites(id, name, org_id, cleaning_location_id)")
      .eq("id", workOrderId)
      .maybeSingle();
    workOrder = data;
  }

  // Cross-link: workOrder -> assignment
  if (!assignment && workOrder?.plan_assignment_id) {
    const { data } = await service
      .from("cleaning_plan_assignments")
      .select("*, sites(id, name, org_id, cleaning_location_id)")
      .eq("id", workOrder.plan_assignment_id)
      .maybeSingle();
    assignment = data;
  }

  // Cross-link: assignment -> workOrder
  if (!workOrder && assignment?.id) {
    const { data: woByAssign } = await service
      .from("work_orders")
      .select("*, sites(id, name, org_id, cleaning_location_id)")
      .eq("plan_assignment_id", assignment.id)
      .maybeSingle();

    if (woByAssign) {
      workOrder = woByAssign;
    } else if (assignment.site_id && assignment.scheduled_date) {
      const { data: woBySite } = await service
        .from("work_orders")
        .select("*, sites(id, name, org_id, cleaning_location_id)")
        .eq("site_id", assignment.site_id)
        .eq("scheduled_date", assignment.scheduled_date)
        .eq("type", "cleaning")
        .neq("status", "cancelled")
        .maybeSingle();
      workOrder = woBySite;
    }
  }

  // Detect group context from visit or assignment rationale tag
  const tagInfo = parseGroupTag(assignment?.scheduler_rationale);
  const locationId: string | null = visit?.cleaning_location_id || tagInfo?.locationId || null;

  // Cross-link: assignment/workOrder -> visit
  if (!visit) {
    const refDate = assignment?.scheduled_date || workOrder?.scheduled_date;
    const refSiteId = assignment?.site_id || workOrder?.site_id;
    if (locationId && refDate) {
      const { data } = await service
        .from("cleaning_visits")
        .select("*, cleaning_locations(*), cleaning_visit_items(id, site_id, status)")
        .eq("cleaning_location_id", locationId)
        .eq("scheduled_date", refDate)
        .neq("status", "cancelled")
        .maybeSingle();
      visit = data;
    } else if (refSiteId && refDate) {
      const { data } = await service
        .from("cleaning_visits")
        .select("*, cleaning_locations(*), cleaning_visit_items(id, site_id, status)")
        .eq("site_id", refSiteId)
        .eq("scheduled_date", refDate)
        .neq("status", "cancelled")
        .maybeSingle();
      visit = data;
    }
  }

  // Cross-link: visit -> assignment & workOrder
  if (visit) {
    const itemSiteIds: string[] = (visit.cleaning_visit_items || []).map((it: any) => it.site_id).filter(Boolean);
    const primarySiteId = visit.site_id || itemSiteIds[0] || null;

    if (!assignment && visit.scheduled_date) {
      if (visit.cleaning_location_id) {
        // Look up assignment by primarySiteId or group tag on that date
        const { data: candidates } = await service
          .from("cleaning_plan_assignments")
          .select("*, sites(id, name, org_id, cleaning_location_id)")
          .eq("scheduled_date", visit.scheduled_date);

        assignment =
          (candidates || []).find((c: any) => {
            const t = parseGroupTag(c.scheduler_rationale);
            return t?.locationId === visit.cleaning_location_id;
          }) ||
          (primarySiteId ? (candidates || []).find((c: any) => c.site_id === primarySiteId) : null) ||
          null;
      } else if (visit.site_id) {
        const { data } = await service
          .from("cleaning_plan_assignments")
          .select("*, sites(id, name, org_id, cleaning_location_id)")
          .eq("site_id", visit.site_id)
          .eq("scheduled_date", visit.scheduled_date)
          .maybeSingle();
        assignment = data;
      }
    }

    if (!workOrder) {
      if (assignment?.id) {
        const { data } = await service
          .from("work_orders")
          .select("*, sites(id, name, org_id, cleaning_location_id)")
          .eq("plan_assignment_id", assignment.id)
          .maybeSingle();
        workOrder = data;
      }
      if (!workOrder && primarySiteId && visit.scheduled_date) {
        const { data } = await service
          .from("work_orders")
          .select("*, sites(id, name, org_id, cleaning_location_id)")
          .eq("site_id", primarySiteId)
          .eq("scheduled_date", visit.scheduled_date)
          .eq("type", "cleaning")
          .neq("status", "cancelled")
          .maybeSingle();
        workOrder = data;
      }
    }
  }

  // Collect all covered site IDs
  const coveredSet = new Set<string>();
  if (visit?.site_id) coveredSet.add(visit.site_id);
  for (const it of visit?.cleaning_visit_items || []) {
    if (it.site_id) coveredSet.add(it.site_id);
  }
  if (assignment?.site_id) coveredSet.add(assignment.site_id);
  if (workOrder?.site_id) coveredSet.add(workOrder.site_id);

  // If location group exists but visit_items weren't populated, include all location member sites
  const finalLocationId = visit?.cleaning_location_id || locationId || null;
  if (finalLocationId && coveredSet.size <= 1) {
    const { data: locSites } = await service
      .from("sites")
      .select("id")
      .eq("cleaning_location_id", finalLocationId);
    for (const s of locSites || []) {
      coveredSet.add(s.id);
    }
  }

  return {
    visit,
    assignment,
    workOrder,
    locationId: finalLocationId,
    coveredSiteIds: Array.from(coveredSet),
  };
}

/**
 * POST /api/cleaning/schedule
 * Unified scheduling endpoint used by /cleaning, /cleaning/locations, /cleaning/planner, and /service-requests.
 * Atomically syncs: cleaning_plans, cleaning_plan_assignments, cleaning_visits (+ cleaning_visit_items),
 * work_orders, daily_routes + route_stops, and sites.next_cleaning_date.
 */
export async function POST(req: Request) {
  try {
    const auth = await authorizeAdmin();
    if ("error" in auth) return auth.error;
    const { user, profile, service, ctx } = auth;

    const body = await req.json();
    const {
      siteId,
      cleaningLocationId,
      siteIds,
      scheduledDate: rawDate,
      teamId,
      technicianId,
      notes = "",
      scheduleType = "manual",
      estimatedCleaningMins,
    } = body || {};

    if (!isValidDateStr(rawDate)) {
      return NextResponse.json({ error: "Valid scheduledDate (YYYY-MM-DD) is required" }, { status: 400 });
    }
    const scheduledDate = rawDate.slice(0, 10);
    const cyclePeriod = scheduledDate.slice(0, 7);
    const nowIso = new Date().toISOString();

    const isGroup = isValidUuid(cleaningLocationId);
    let orgId: string = profile.org_id || "";
    let location: any = null;
    let memberSites: any[] = [];
    let primarySite: any = null;
    let durationMins = Number(estimatedCleaningMins) || 90;

    if (isGroup) {
      const { data: locData, error: locErr } = await service
        .from("cleaning_locations")
        .select("*, sites(id, name, org_id, location, cleaning_cycle_days)")
        .eq("id", cleaningLocationId)
        .single();

      if (locErr || !locData) {
        return NextResponse.json({ error: "Cleaning location group not found" }, { status: 404 });
      }
      if (!canAccessOrg(ctx, locData.org_id)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      location = locData;
      orgId = locData.org_id;

      const allLocSites = (locData.sites || []).sort((a: any, b: any) => a.name.localeCompare(b.name));
      if (Array.isArray(siteIds) && siteIds.length > 0) {
        const allow = new Set(siteIds);
        memberSites = allLocSites.filter((s: any) => allow.has(s.id));
      } else {
        memberSites = allLocSites;
      }

      if (memberSites.length === 0) {
        return NextResponse.json({ error: "This location group has no member installations to schedule" }, { status: 400 });
      }
      primarySite = memberSites[0];
      const durDays = Number(locData.estimated_duration_days ?? 1);
      durationMins = Number(estimatedCleaningMins) || Math.max(60, Math.round(durDays * 480));
    } else {
      if (!isValidUuid(siteId)) {
        return NextResponse.json({ error: "Either siteId or cleaningLocationId is required" }, { status: 400 });
      }
      const { data: siteData, error: siteErr } = await service
        .from("sites")
        .select("id, name, org_id, location, cleaning_cycle_days, cleaning_location_id")
        .eq("id", siteId)
        .single();

      if (siteErr || !siteData) {
        return NextResponse.json({ error: "Site not found" }, { status: 404 });
      }
      if (!canAccessOrg(ctx, siteData.org_id)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      orgId = siteData.org_id;
      memberSites = [siteData];
      primarySite = siteData;

      const { data: rule } = await service
        .from("site_cleaning_rules")
        .select("estimated_cleaning_mins")
        .eq("site_id", siteData.id)
        .maybeSingle();
      if (!estimatedCleaningMins && rule?.estimated_cleaning_mins) {
        durationMins = Number(rule.estimated_cleaning_mins);
      }
    }

    const { teamId: resolvedTeamId, leadTechId, allTechIds } = await resolveTeamAndTechnicians(
      service,
      orgId,
      teamId,
      technicianId
    );

    const cleanNotes =
      (notes || "").trim() ||
      (isGroup
        ? `Coordinated cleaning for ${location.name} (${memberSites.length} installations)`
        : `Scheduled module cleaning for ${primarySite.name}`);

    // 1. Ensure Monthly Plan + Upsert Cleaning Plan Assignment (so it ALWAYS appears in Monthly Planner)
    const plan = await ensureMonthlyPlan(service, orgId, scheduledDate, user.id);
    let assignmentId: string | null = null;

    if (resolvedTeamId) {
      const rationale = isGroup
        ? `${buildGroupTag(location.id, location.name, memberSites.length)}${cleanNotes}`
        : cleanNotes;

      const { data: existingAssign } = await service
        .from("cleaning_plan_assignments")
        .select("id")
        .eq("plan_id", plan.id)
        .eq("site_id", primarySite.id)
        .eq("scheduled_date", scheduledDate)
        .eq("team_id", resolvedTeamId)
        .maybeSingle();

      if (existingAssign) {
        await service
          .from("cleaning_plan_assignments")
          .update({
            team_id: resolvedTeamId,
            target_date: scheduledDate,
            estimated_cleaning_mins: durationMins,
            scheduler_rationale: rationale,
            updated_at: nowIso,
          })
          .eq("id", existingAssign.id);
        assignmentId = existingAssign.id;
      } else {
        const { data: newAssign, error: assignErr } = await service
          .from("cleaning_plan_assignments")
          .insert({
            plan_id: plan.id,
            site_id: primarySite.id,
            team_id: resolvedTeamId,
            target_date: scheduledDate,
            scheduled_date: scheduledDate,
            sequence_order: 1,
            estimated_cleaning_mins: durationMins,
            estimated_travel_mins: 30,
            estimated_distance_km: 15,
            constraint_state: "valid",
            scheduler_rationale: rationale,
          })
          .select("id")
          .single();

        if (assignErr) {
          console.error("Error inserting cleaning_plan_assignments:", assignErr);
        } else {
          assignmentId = newAssign?.id || null;
        }
      }
    }

    // 2. Upsert Canonical cleaning_visits (+ cleaning_visit_items if coordinated group)
    let visitId: string | null = null;
    if (isGroup) {
      const { data: existingLocVisits } = await service
        .from("cleaning_visits")
        .select("id, scheduled_date, assigned_team_id, visit_sequence_in_month, status")
        .eq("cleaning_location_id", location.id)
        .eq("cycle_period", cyclePeriod)
        .neq("status", "cancelled");

      const visitOnDate = (existingLocVisits || []).find(
        (v: any) => v.scheduled_date === scheduledDate && v.assigned_team_id === resolvedTeamId
      );
      if (visitOnDate) {
        await service
          .from("cleaning_visits")
          .update({
            plan_id: plan.id,
            target_due_date: scheduledDate,
            assigned_team_id: resolvedTeamId,
            assigned_technician_id: leadTechId,
            status: "published",
            planner_rationale: cleanNotes,
            estimated_cleaning_mins: durationMins,
            acknowledged_at: null,
            updated_at: nowIso,
          })
          .eq("id", visitOnDate.id);
        visitId = visitOnDate.id;
      } else {
        const maxSeq = (existingLocVisits || []).reduce(
          (max: number, v: any) => Math.max(max, Number(v.visit_sequence_in_month) || 0),
          0
        );
        const { data: newVisit, error: vErr } = await service
          .from("cleaning_visits")
          .insert({
            org_id: orgId,
            site_id: null,
            cleaning_location_id: location.id,
            plan_id: plan.id,
            cycle_period: cyclePeriod,
            visit_sequence_in_month: maxSeq + 1,
            target_due_date: scheduledDate,
            scheduled_date: scheduledDate,
            assigned_team_id: resolvedTeamId,
            assigned_technician_id: leadTechId,
            status: "published",
            planner_rationale: cleanNotes,
            estimated_cleaning_mins: durationMins,
            acknowledged_at: null,
          })
          .select("id")
          .single();

        if (vErr || !newVisit) {
          throw new Error(vErr?.message || "Failed to create coordinated cleaning visit");
        }
        visitId = newVisit.id;
      }

      // Sync cleaning_visit_items for every selected installation in the location group
      if (visitId) {
        const itemsPayload = memberSites.map((s: any) => ({
          cleaning_visit_id: visitId,
          site_id: s.id,
          status: "pending",
        }));
        await service
          .from("cleaning_visit_items")
          .upsert(itemsPayload, { onConflict: "cleaning_visit_id,site_id", ignoreDuplicates: true });
      }
    } else {
      const { data: existingSiteVisits } = await service
        .from("cleaning_visits")
        .select("id, scheduled_date, assigned_team_id, visit_sequence_in_month, status")
        .eq("site_id", primarySite.id)
        .eq("cycle_period", cyclePeriod)
        .neq("status", "cancelled");

      const visitOnDate = (existingSiteVisits || []).find(
        (v: any) => v.scheduled_date === scheduledDate && v.assigned_team_id === resolvedTeamId
      );
      if (visitOnDate) {
        await service
          .from("cleaning_visits")
          .update({
            plan_id: plan.id,
            target_due_date: scheduledDate,
            assigned_team_id: resolvedTeamId,
            assigned_technician_id: leadTechId,
            status: "published",
            planner_rationale: cleanNotes,
            estimated_cleaning_mins: durationMins,
            acknowledged_at: null,
            updated_at: nowIso,
          })
          .eq("id", visitOnDate.id);
        visitId = visitOnDate.id;
      } else {
        const maxSeq = (existingSiteVisits || []).reduce(
          (max: number, v: any) => Math.max(max, Number(v.visit_sequence_in_month) || 0),
          0
        );
        const { data: newVisit, error: vErr } = await service
          .from("cleaning_visits")
          .insert({
            org_id: orgId,
            site_id: primarySite.id,
            plan_id: plan.id,
            cycle_period: cyclePeriod,
            visit_sequence_in_month: maxSeq + 1,
            target_due_date: scheduledDate,
            scheduled_date: scheduledDate,
            assigned_team_id: resolvedTeamId,
            assigned_technician_id: leadTechId,
            status: "published",
            planner_rationale: cleanNotes,
            estimated_cleaning_mins: durationMins,
            acknowledged_at: null,
          })
          .select("id")
          .single();

        if (vErr || !newVisit) {
          throw new Error(vErr?.message || "Failed to create cleaning visit");
        }
        visitId = newVisit.id;
      }
    }

    // 3. Upsert Work Order (so Technician Today's Work & Service Requests always reflect it)
    const woTitle = isGroup
      ? `Coordinated Cleaning: ${location.name} (${memberSites.length} sites)`
      : `Module Cleaning: ${primarySite.name}`;

    const { data: existingWo } = await service
      .from("work_orders")
      .select("id")
      .eq("site_id", primarySite.id)
      .eq("scheduled_date", scheduledDate)
      .eq("team_id", resolvedTeamId)
      .eq("type", "cleaning")
      .neq("status", "cancelled")
      .maybeSingle();

    let workOrderId: string;
    if (existingWo) {
      await service
        .from("work_orders")
        .update({
          title: woTitle,
          description: cleanNotes,
          team_id: resolvedTeamId,
          technician_id: leadTechId,
          plan_assignment_id: assignmentId,
          status: "scheduled",
          estimated_duration_mins: durationMins,
          client_acknowledged_at: null,
          updated_at: nowIso,
        })
        .eq("id", existingWo.id);
      workOrderId = existingWo.id;
    } else {
      const { data: newWo, error: woErr } = await service
        .from("work_orders")
        .insert({
          org_id: orgId,
          site_id: primarySite.id,
          team_id: resolvedTeamId,
          technician_id: leadTechId,
          plan_assignment_id: assignmentId,
          created_by: user.id,
          title: woTitle,
          description: cleanNotes,
          type: "cleaning",
          status: "scheduled",
          scheduled_date: scheduledDate,
          estimated_duration_mins: durationMins,
        })
        .select("id")
        .single();

      if (woErr || !newWo) {
        throw new Error(woErr?.message || "Failed to create cleaning work order");
      }
      workOrderId = newWo.id;
    }

    // 4. Sync Daily Routes + Route Stops for EVERY technician in the assigned team
    const routeId = await syncRouteStopsForWorkOrder(service, {
      orgId,
      workOrderId,
      scheduledDate,
      teamId: resolvedTeamId,
      techIds: allTechIds,
      travelMins: 30,
      distanceKm: 15,
    });

    if (visitId && routeId) {
      await service
        .from("cleaning_visits")
        .update({ route_id: routeId, updated_at: nowIso })
        .eq("id", visitId);
    }

    // 5. Update sites.next_cleaning_date + reset acknowledgment for all covered sites
    const coveredSiteIds = memberSites.map((s: any) => s.id);
    await service
      .from("sites")
      .update({
        next_cleaning_date: scheduledDate,
        cleaning_schedule_type: scheduleType || "manual",
        cleaning_schedule_notes: cleanNotes,
        cleaning_schedule_acknowledged_at: null,
      })
      .in("id", coveredSiteIds);

    return NextResponse.json({
      success: true,
      visitId,
      assignmentId,
      workOrderId,
      planId: plan.id,
      teamId: resolvedTeamId,
      scheduledDate,
      coveredSitesCount: coveredSiteIds.length,
    });
  } catch (err: any) {
    console.error("POST /api/cleaning/schedule error:", err);
    return NextResponse.json({ error: err?.message || "Failed to schedule cleaning" }, { status: 500 });
  }
}

/**
 * PATCH /api/cleaning/schedule
 * Edit / reschedule an existing scheduled cleaning from ANY page (planner, visits, locations, overview).
 */
export async function PATCH(req: Request) {
  try {
    const auth = await authorizeAdmin();
    if ("error" in auth) return auth.error;
    const { user, profile, service, ctx } = auth;

    const body = await req.json();
    const { visitId, assignmentId, workOrderId, scheduledDate: rawDate, teamId, technicianId, notes } = body || {};

    if (!visitId && !assignmentId && !workOrderId) {
      return NextResponse.json({ error: "Must provide visitId, assignmentId, or workOrderId" }, { status: 400 });
    }

    const bundle = await resolveLinkedBundle(service, { visitId, assignmentId, workOrderId });
    const { visit, assignment, workOrder, locationId, coveredSiteIds } = bundle;

    if (!visit && !assignment && !workOrder) {
      return NextResponse.json({ error: "Scheduled cleaning record not found" }, { status: 404 });
    }

    const targetOrgId =
      visit?.org_id ||
      workOrder?.org_id ||
      assignment?.sites?.org_id ||
      "";
    if (!canAccessOrg(ctx, targetOrgId)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    if (visit?.status === "completed" || workOrder?.status === "completed") {
      return NextResponse.json(
        { error: "Completed cleanings cannot be rescheduled. Please schedule a new visit instead." },
        { status: 400 }
      );
    }

    const oldDate = visit?.scheduled_date || assignment?.scheduled_date || workOrder?.scheduled_date;
    const newDate = isValidDateStr(rawDate) ? rawDate.slice(0, 10) : oldDate;
    if (!newDate) {
      return NextResponse.json({ error: "Valid scheduledDate is required" }, { status: 400 });
    }

    const dateChanged = newDate !== oldDate;
    const newCyclePeriod = newDate.slice(0, 7);
    const nowIso = new Date().toISOString();

    const orgId =
      visit?.org_id ||
      workOrder?.org_id ||
      assignment?.sites?.org_id ||
      "";
    if (!canAccessOrg(ctx, orgId)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const requestedTeamId = teamId !== undefined ? teamId : (visit?.assigned_team_id || assignment?.team_id || workOrder?.team_id);
    const requestedTechId = technicianId !== undefined ? technicianId : (visit?.assigned_technician_id || workOrder?.technician_id);

    const { teamId: resolvedTeamId, leadTechId, allTechIds } = await resolveTeamAndTechnicians(
      service,
      orgId,
      requestedTeamId,
      requestedTechId
    );

    const existingNotes = stripGroupTag(visit?.planner_rationale || assignment?.scheduler_rationale || workOrder?.description);
    const finalNotes = typeof notes === "string" && notes.trim().length > 0 ? notes.trim() : existingNotes;

    // Fetch location details if group
    let locationName = visit?.cleaning_locations?.name || parseGroupTag(assignment?.scheduler_rationale)?.locationName || "";
    if (locationId && !locationName) {
      const { data: loc } = await service.from("cleaning_locations").select("name").eq("id", locationId).maybeSingle();
      locationName = loc?.name || "Location Group";
    }

    const newPlan = await ensureMonthlyPlan(service, orgId, newDate, user.id);
    const primarySiteId = visit?.site_id || assignment?.site_id || workOrder?.site_id || coveredSiteIds[0];

    // 1. Update or Create Monthly Plan Assignment
    let finalAssignmentId = assignment?.id || null;
    if (resolvedTeamId && primarySiteId) {
      const rationale = locationId
        ? `${buildGroupTag(locationId, locationName, Math.max(1, coveredSiteIds.length))}${finalNotes}`
        : finalNotes || `Rescheduled to ${newDate}`;

      if (assignment?.id) {
        await service
          .from("cleaning_plan_assignments")
          .update({
            plan_id: newPlan.id,
            team_id: resolvedTeamId,
            scheduled_date: newDate,
            target_date: newDate,
            scheduler_rationale: rationale,
            updated_at: nowIso,
          })
          .eq("id", assignment.id);
      } else {
        const { data: newAssign } = await service
          .from("cleaning_plan_assignments")
          .insert({
            plan_id: newPlan.id,
            site_id: primarySiteId,
            team_id: resolvedTeamId,
            target_date: newDate,
            scheduled_date: newDate,
            sequence_order: 1,
            estimated_cleaning_mins: visit?.estimated_cleaning_mins || workOrder?.estimated_duration_mins || 90,
            estimated_travel_mins: 30,
            estimated_distance_km: 15,
            constraint_state: "valid",
            scheduler_rationale: rationale,
          })
          .select("id")
          .single();
        finalAssignmentId = newAssign?.id || null;
      }
    }

    // 2. Update or Create Canonical Cleaning Visit
    let finalVisitId = visit?.id || null;
    if (visit?.id) {
      const updatePayload: Record<string, any> = {
        plan_id: newPlan.id,
        scheduled_date: newDate,
        target_due_date: newDate,
        assigned_team_id: resolvedTeamId,
        assigned_technician_id: leadTechId,
        planner_rationale: finalNotes || visit.planner_rationale,
        status: visit.status === "planned" || visit.status === "unscheduled" ? "published" : visit.status,
        updated_at: nowIso,
      };
      if (dateChanged) {
        updatePayload.acknowledged_at = null;
        if (visit.cycle_period !== newCyclePeriod) {
          updatePayload.cycle_period = newCyclePeriod;
          // Ensure unique (site_id, cycle_period, visit_sequence_in_month) does not collide
          if (visit.site_id) {
            const { data: targetMonthVisits } = await service
              .from("cleaning_visits")
              .select("visit_sequence_in_month")
              .eq("site_id", visit.site_id)
              .eq("cycle_period", newCyclePeriod);
            const maxSeq = (targetMonthVisits || []).reduce(
              (m: number, r: any) => Math.max(m, Number(r.visit_sequence_in_month) || 0),
              0
            );
            updatePayload.visit_sequence_in_month = maxSeq + 1;
          }
        }
      }
      await service.from("cleaning_visits").update(updatePayload).eq("id", visit.id);
    } else if (primarySiteId) {
      const { data: existingMonthVisits } = await service
        .from("cleaning_visits")
        .select("visit_sequence_in_month")
        .eq("site_id", primarySiteId)
        .eq("cycle_period", newCyclePeriod);
      const maxSeq = (existingMonthVisits || []).reduce(
        (m: number, r: any) => Math.max(m, Number(r.visit_sequence_in_month) || 0),
        0
      );
      const { data: newVisit } = await service
        .from("cleaning_visits")
        .insert({
          org_id: orgId,
          site_id: locationId ? null : primarySiteId,
          cleaning_location_id: locationId || null,
          plan_id: newPlan.id,
          cycle_period: newCyclePeriod,
          visit_sequence_in_month: maxSeq + 1,
          target_due_date: newDate,
          scheduled_date: newDate,
          assigned_team_id: resolvedTeamId,
          assigned_technician_id: leadTechId,
          status: "published",
          planner_rationale: finalNotes,
          estimated_cleaning_mins: assignment?.estimated_cleaning_mins || 90,
        })
        .select("id")
        .single();
      finalVisitId = newVisit?.id || null;
    }

    // 3. Update or Create Work Order
    let finalWoId = workOrder?.id || null;
    if (workOrder?.id) {
      const woUpdate: Record<string, any> = {
        scheduled_date: newDate,
        team_id: resolvedTeamId,
        technician_id: leadTechId,
        plan_assignment_id: finalAssignmentId,
        description: finalNotes || workOrder.description,
        updated_at: nowIso,
      };
      if (dateChanged) {
        woUpdate.client_acknowledged_at = null;
      }
      await service.from("work_orders").update(woUpdate).eq("id", workOrder.id);
    } else if (primarySiteId) {
      const { data: pSite } = await service.from("sites").select("name").eq("id", primarySiteId).maybeSingle();
      const woTitle = locationId
        ? `Coordinated Cleaning: ${locationName} (${Math.max(1, coveredSiteIds.length)} sites)`
        : `Module Cleaning: ${pSite?.name || "Solar Site"}`;
      const { data: newWo } = await service
        .from("work_orders")
        .insert({
          org_id: orgId,
          site_id: primarySiteId,
          team_id: resolvedTeamId,
          technician_id: leadTechId,
          plan_assignment_id: finalAssignmentId,
          created_by: user.id,
          title: woTitle,
          description: finalNotes || `Scheduled solar panel module cleaning.`,
          type: "cleaning",
          status: "scheduled",
          scheduled_date: newDate,
          estimated_duration_mins: visit?.estimated_cleaning_mins || assignment?.estimated_cleaning_mins || 90,
        })
        .select("id")
        .single();
      finalWoId = newWo?.id || null;
    }

    // 4. Re-sync Daily Routes & Route Stops
    if (finalWoId) {
      const routeId = await syncRouteStopsForWorkOrder(service, {
        orgId,
        workOrderId: finalWoId,
        scheduledDate: newDate,
        teamId: resolvedTeamId,
        techIds: allTechIds,
        travelMins: 30,
        distanceKm: 15,
      });
      if (finalVisitId && routeId) {
        await service.from("cleaning_visits").update({ route_id: routeId, updated_at: nowIso }).eq("id", finalVisitId);
      }
    }

    // 5. Sync sites.next_cleaning_date for all covered sites
    if (coveredSiteIds.length > 0) {
      const sitePatch: Record<string, any> = {
        next_cleaning_date: newDate,
        cleaning_schedule_notes: finalNotes || `Cleaning scheduled for ${newDate}`,
      };
      if (dateChanged) {
        sitePatch.cleaning_schedule_acknowledged_at = null;
      }
      await service.from("sites").update(sitePatch).in("id", coveredSiteIds);
    }

    return NextResponse.json({
      success: true,
      visitId: finalVisitId,
      assignmentId: finalAssignmentId,
      workOrderId: finalWoId,
      scheduledDate: newDate,
      teamId: resolvedTeamId,
    });
  } catch (err: any) {
    console.error("PATCH /api/cleaning/schedule error:", err);
    return NextResponse.json({ error: err?.message || "Failed to update scheduled cleaning" }, { status: 500 });
  }
}

/**
 * DELETE /api/cleaning/schedule
 * Removes an uncompleted scheduled cleaning across planner, visits, work orders, technician routes, and sites.
 */
export async function DELETE(req: Request) {
  try {
    const auth = await authorizeAdmin();
    if ("error" in auth) return auth.error;
    const { service, ctx } = auth;

    const url = new URL(req.url);
    let visitId = url.searchParams.get("visitId");
    let assignmentId = url.searchParams.get("assignmentId");
    let workOrderId = url.searchParams.get("workOrderId");

    if (!visitId && !assignmentId && !workOrderId) {
      try {
        const body = await req.json();
        visitId = body?.visitId || null;
        assignmentId = body?.assignmentId || null;
        workOrderId = body?.workOrderId || null;
      } catch {
        // ignore empty body
      }
    }

    if (!visitId && !assignmentId && !workOrderId) {
      return NextResponse.json({ error: "Must provide visitId, assignmentId, or workOrderId" }, { status: 400 });
    }

    const bundle = await resolveLinkedBundle(service, { visitId, assignmentId, workOrderId });
    const { visit, assignment, workOrder, coveredSiteIds } = bundle;

    if (!visit && !assignment && !workOrder) {
      return NextResponse.json({ error: "Scheduled cleaning record not found" }, { status: 404 });
    }

    const targetOrgId =
      visit?.org_id ||
      workOrder?.org_id ||
      assignment?.sites?.org_id ||
      "";
    if (!canAccessOrg(ctx, targetOrgId)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    if (visit?.status === "completed" || workOrder?.status === "completed") {
      return NextResponse.json(
        { error: "Completed cleanings cannot be deleted to preserve service proof and audit history." },
        { status: 400 }
      );
    }

    // 1. Delete route_stops & work_order
    if (workOrder?.id) {
      await service.from("route_stops").delete().eq("work_order_id", workOrder.id);
      await service.from("work_orders").delete().eq("id", workOrder.id);
    }

    // 2. Delete cleaning_plan_assignments
    if (assignment?.id) {
      await service.from("cleaning_plan_assignments").delete().eq("id", assignment.id);
    }

    // 3. Delete cleaning_visits (cascades cleaning_visit_items)
    if (visit?.id) {
      await service.from("cleaning_visits").delete().eq("id", visit.id);
    }

    // 4. Recompute sites.next_cleaning_date so stale pop-ups vanish immediately
    await refreshSiteNextCleaningDate(service, coveredSiteIds);

    return NextResponse.json({
      success: true,
      deleted: {
        visitId: visit?.id || null,
        assignmentId: assignment?.id || null,
        workOrderId: workOrder?.id || null,
      },
      refreshedSites: coveredSiteIds.length,
    });
  } catch (err: any) {
    console.error("DELETE /api/cleaning/schedule error:", err);
    return NextResponse.json({ error: err?.message || "Failed to delete scheduled cleaning" }, { status: 500 });
  }
}
