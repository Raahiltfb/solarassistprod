import { NextRequest, NextResponse } from "next/server";
import { canAccessOrg, isValidUuid, requireAuth } from "@/lib/security/auth-guard";
import { getTodayIST } from "@/lib/cleaning-schedule-sync";

export const dynamic = "force-dynamic";

/**
 * POST /api/cleaning/reroute-standby
 * One-tap standby dispatch when a technician's scheduled site is blocked (Gate Denied / No Water).
 * Reassigns the pre-approved standby cleaning_visit to today's date & crew, creates a cleaning work_order,
 * and appends a route_stop to today's daily_route without shifting any other scheduled visits.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin", "senior_technician", "technician"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;
    const service = ctx.service;

    const body = await req.json();
    const {
      standbyVisitId,
      blockedVisitId = null,
      teamId = null,
      technicianId = null,
      distanceKm = 0,
      estimatedTravelMins = 15,
    } = body;

    if (!isValidUuid(standbyVisitId)) {
      return NextResponse.json({ error: "Valid standbyVisitId is required" }, { status: 400 });
    }

    const { data: visit, error: visitErr } = await service
      .from("cleaning_visits")
      .select("*, sites(id, name, org_id, latitude, longitude), cleaning_locations(id, name, org_id, latitude, longitude)")
      .eq("id", standbyVisitId)
      .maybeSingle();

    if (visitErr || !visit) {
      return NextResponse.json({ error: "Standby cleaning visit not found" }, { status: 404 });
    }

    if (!canAccessOrg(ctx, visit.org_id)) {
      return NextResponse.json({ error: "Forbidden: cross-organization access denied" }, { status: 403 });
    }

    const todayStr = getTodayIST();
    const effectiveTechId =
      technicianId && isValidUuid(technicianId) ? technicianId : ctx.user.id;

    let effectiveTeamId: string | null =
      teamId && isValidUuid(teamId) ? teamId : visit.assigned_team_id || null;

    if (!effectiveTeamId) {
      const { data: memberTeam } = await service
        .from("technician_team_members")
        .select("team_id")
        .eq("technician_id", effectiveTechId)
        .limit(1)
        .maybeSingle();
      effectiveTeamId = memberTeam?.team_id || null;
    }

    const nowIso = new Date().toISOString();
    const validBlockedId = blockedVisitId && isValidUuid(blockedVisitId) ? blockedVisitId : null;

    // 1. Update standby cleaning_visit to today's date & crew
    const { error: updErr } = await service
      .from("cleaning_visits")
      .update({
        scheduled_date: todayStr,
        assigned_team_id: effectiveTeamId,
        assigned_technician_id: effectiveTechId,
        status: "published",
        rerouted_from_visit_id: validBlockedId,
        planner_rationale: `Instant Standby Auto-Pivot dispatched on ${todayStr} (zero-domino reroute).`,
        updated_at: nowIso,
      })
      .eq("id", visit.id);

    if (updErr) {
      return NextResponse.json({ error: updErr.message }, { status: 500 });
    }

    // 2. Resolve target site_id for Work Order creation
    let targetSiteId: string | null = visit.site_id;
    let displayName: string = visit.sites?.name || visit.cleaning_locations?.name || "Standby Site";
    if (!targetSiteId && visit.cleaning_location_id) {
      const { data: firstSite } = await service
        .from("sites")
        .select("id, name")
        .eq("cleaning_location_id", visit.cleaning_location_id)
        .limit(1)
        .maybeSingle();
      if (firstSite) {
        targetSiteId = firstSite.id;
      }
    }

    let createdWorkOrderId: string | null = null;
    let dailyRouteId: string | null = null;

    if (targetSiteId) {
      // 3. Create or reuse today's cleaning Work Order
      const { data: existingWo } = await service
        .from("work_orders")
        .select("id")
        .eq("site_id", targetSiteId)
        .eq("scheduled_date", todayStr)
        .eq("type", "cleaning")
        .in("status", ["draft", "scheduled", "en_route", "in_progress"])
        .maybeSingle();

      if (existingWo) {
        createdWorkOrderId = existingWo.id;
        await service
          .from("work_orders")
          .update({
            technician_id: effectiveTechId,
            team_id: effectiveTeamId,
            status: "scheduled",
            updated_at: nowIso,
          })
          .eq("id", existingWo.id);
      } else {
        const { data: newWo } = await service
          .from("work_orders")
          .insert({
            org_id: visit.org_id,
            site_id: targetSiteId,
            team_id: effectiveTeamId,
            technician_id: effectiveTechId,
            created_by: ctx.user.id,
            title: `Standby Pivot Cleaning: ${displayName}`,
            description: `One-tap standby auto-pivot dispatched on ${todayStr}.`,
            type: "cleaning",
            status: "scheduled",
            scheduled_date: todayStr,
            estimated_duration_mins: visit.estimated_cleaning_mins || 90,
          })
          .select("id")
          .single();
        createdWorkOrderId = newWo?.id || null;
      }

      // 4. Append route_stop to today's daily_route (create route if none exists)
      if (createdWorkOrderId) {
        const { data: existingRoute } = await service
          .from("daily_routes")
          .select("id, total_distance_km, total_travel_mins")
          .eq("technician_id", effectiveTechId)
          .eq("date", todayStr)
          .maybeSingle();

        if (existingRoute) {
          dailyRouteId = existingRoute.id;
        } else {
          const { data: newRoute } = await service
            .from("daily_routes")
            .insert({
              org_id: visit.org_id,
              technician_id: effectiveTechId,
              team_id: effectiveTeamId,
              date: todayStr,
              status: "published",
              total_distance_km: Number(distanceKm) || 0,
              total_travel_mins: Number(estimatedTravelMins) || 15,
            })
            .select("id")
            .single();
          dailyRouteId = newRoute?.id || null;
        }

        if (dailyRouteId) {
          const { data: existingStops } = await service
            .from("route_stops")
            .select("sequence_order, work_order_id")
            .eq("route_id", dailyRouteId)
            .order("sequence_order", { ascending: false });

          const alreadyStopped = (existingStops ?? []).some(
            (s: any) => s.work_order_id === createdWorkOrderId
          );
          if (!alreadyStopped) {
            const nextSeq = ((existingStops ?? [])[0]?.sequence_order || 0) + 1;
            await service.from("route_stops").insert({
              route_id: dailyRouteId,
              work_order_id: createdWorkOrderId,
              sequence_order: nextSeq,
              travel_time_mins: Number(estimatedTravelMins) || 15,
              distance_km: Number(distanceKm) || 0,
            });
          }

          await service
            .from("cleaning_visits")
            .update({ route_id: dailyRouteId })
            .eq("id", visit.id);
        }
      }
    }

    return NextResponse.json({
      success: true,
      visitId: visit.id,
      siteName: displayName,
      scheduledDate: todayStr,
      workOrderId: createdWorkOrderId,
      dailyRouteId,
      latitude: visit.sites?.latitude ?? visit.cleaning_locations?.latitude ?? null,
      longitude: visit.sites?.longitude ?? visit.cleaning_locations?.longitude ?? null,
    });
  } catch (err: any) {
    console.error("[api/cleaning/reroute-standby POST] Error:", err);
    return NextResponse.json(
      { error: err?.message || "Failed to dispatch standby site" },
      { status: 500 }
    );
  }
}
