import { NextRequest, NextResponse } from "next/server";
import { getTodayIST } from "@/lib/cleaning-schedule-sync";
import {
  applyOrgScope,
  canAccessOrg,
  canClientAccessSite,
  isValidUuid,
  requireAuth,
  sanitizeHttpUrlList,
} from "@/lib/security/auth-guard";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin", "senior_technician", "client"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const { searchParams } = new URL(req.url);
    const siteId = searchParams.get("site_id");
    const limit = Math.min(Math.max(1, Number(searchParams.get("limit") || 50)), 100);

    if (siteId && !isValidUuid(siteId)) {
      return NextResponse.json({ error: "Invalid site_id" }, { status: 400 });
    }

    let query = ctx.service
      .from("work_orders")
      .select("*, sites(id, name, location, capacity_kwp, org_id, client_id, client_org_id), profiles:technician_id(id, full_name, role)")
      .neq("type", "cleaning")
      .eq("status", "completed")
      .order("completed_at", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false })
      .limit(limit);

    if (ctx.role === "client") {
      let sitesQ = ctx.service.from("sites").select("id, org_id, client_id, client_org_id");
      if (ctx.orgId) {
        sitesQ = sitesQ.or(`client_id.eq.${ctx.user.id},client_org_id.eq.${ctx.orgId}`);
      } else {
        sitesQ = sitesQ.eq("client_id", ctx.user.id);
      }
      const { data: clientSites } = await sitesQ;
      const allowedSiteIds = (clientSites ?? [])
        .filter((s: any) => canClientAccessSite(ctx, s))
        .map((s: any) => s.id);

      if (allowedSiteIds.length === 0) {
        return NextResponse.json({ visits: [] });
      }
      if (siteId && !allowedSiteIds.includes(siteId)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      query = query.in("site_id", siteId ? [siteId] : allowedSiteIds);
    } else {
      query = applyOrgScope(query, ctx);
      if (siteId) {
        query = query.eq("site_id", siteId);
      }
    }

    const { data: rows, error } = await query;
    if (error) {
      console.error("[api/technical-visits GET] Error:", error);
      return NextResponse.json({ error: "Failed to load technical visits" }, { status: 500 });
    }

    const visits =
      ctx.role === "client"
        ? (rows ?? []).filter(
            (r: any) => (r.measurements_json as any)?.visible_to_client !== false
          )
        : rows ?? [];

    return NextResponse.json({ visits });
  } catch (err) {
    console.error("[api/technical-visits GET] Error:", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["senior_technician", "epc_admin", "super_admin"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const body = await req.json();
    const siteId = String(body.site_id || "").trim();
    const title = String(body.title || "").trim();
    const workDone = String(body.work_done || "").trim();
    const visitCategory = String(body.visit_category || "Fault Resolution & Repair").trim();
    const visitTypeRaw = String(body.visit_type || "maintenance").trim();
    const visitType: "maintenance" | "inspection" | "alarm_investigation" =
      visitTypeRaw === "inspection" || visitTypeRaw === "alarm_investigation"
        ? visitTypeRaw
        : "maintenance";
    const visitDate = String(body.visit_date || getTodayIST()).trim().slice(0, 10);
    const inverterId = body.inverter_id ? String(body.inverter_id).trim() : null;
    const inverterLabel = body.inverter_label ? String(body.inverter_label).trim() : null;
    const ticketId = body.ticket_id ? String(body.ticket_id).trim() : null;
    const partsReplaced = String(body.parts_replaced || "").trim();
    const equipmentObservations = String(body.equipment_observations || "").trim();
    const followUpRecommendation = String(body.follow_up_recommendation || "").trim();
    const dcVoltage = String(body.dc_voltage || "").trim();
    const acVoltage = String(body.ac_voltage || "").trim();
    const stringCurrent = String(body.string_current || "").trim();
    const beforePhotos = sanitizeHttpUrlList(body.before_photos, ctx);
    const afterPhotos = sanitizeHttpUrlList(body.after_photos, ctx);
    const visibleToClient = body.visible_to_client !== false;
    const resolveLinkedTicket = body.resolve_linked_ticket !== false;
    const latitude = typeof body.latitude === "number" ? body.latitude : null;
    const longitude = typeof body.longitude === "number" ? body.longitude : null;

    if (!isValidUuid(siteId)) {
      return NextResponse.json({ error: "Please select a valid site." }, { status: 400 });
    }
    if (!title) {
      return NextResponse.json({ error: "Please enter a short visit title." }, { status: 400 });
    }
    if (!workDone) {
      return NextResponse.json({ error: "Please describe the work done and findings." }, { status: 400 });
    }

    const { data: site, error: siteErr } = await ctx.service
      .from("sites")
      .select("id, name, org_id")
      .eq("id", siteId)
      .maybeSingle();

    if (siteErr || !site) {
      return NextResponse.json({ error: "Selected site not found." }, { status: 404 });
    }
    if (!canAccessOrg(ctx, site.org_id)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    if (ticketId) {
      if (!isValidUuid(ticketId)) {
        return NextResponse.json({ error: "Invalid ticket_id" }, { status: 400 });
      }
      const { data: linkedTicket } = await ctx.service
        .from("tickets")
        .select("id, org_id")
        .eq("id", ticketId)
        .maybeSingle();
      if (!linkedTicket || !canAccessOrg(ctx, linkedTicket.org_id)) {
        return NextResponse.json({ error: "Forbidden: invalid linked ticket" }, { status: 403 });
      }
    }

    const orgId = site.org_id;
    const nowIso = new Date().toISOString();
    const todayIst = getTodayIST();
    const completedAtIso = visitDate === todayIst ? nowIso : `${visitDate}T12:00:00+05:30`;

    const allEvidencePhotos = [...beforePhotos, ...afterPhotos];
    const measurements: Record<string, any> = {
      is_senior_technical_visit: true,
      visit_category: visitCategory,
      logged_by_id: ctx.profile.id,
      logged_by_name: ctx.profile.full_name || ctx.profile.username || "Senior Technician",
      logged_by_role: ctx.profile.role,
      visible_to_client: visibleToClient,
      before_photos: beforePhotos,
      after_photos: afterPhotos,
    };
    if (inverterId) measurements.inverter_id = inverterId;
    if (inverterLabel) measurements.inverter_label = inverterLabel;
    if (partsReplaced) measurements.parts_replaced = partsReplaced;
    if (dcVoltage) measurements.dc_voltage = dcVoltage;
    if (acVoltage) measurements.ac_voltage = acVoltage;
    if (stringCurrent) measurements.string_current = stringCurrent;

    const { data: workOrder, error: woErr } = await ctx.service
      .from("work_orders")
      .insert({
        org_id: orgId,
        site_id: siteId,
        ticket_id: ticketId,
        technician_id: ctx.profile.id,
        created_by: ctx.profile.id,
        title,
        description: workDone,
        type: visitType,
        status: "completed",
        scheduled_date: visitDate,
        completed_at: completedAtIso,
        check_in_at: completedAtIso,
        check_in_lat: latitude,
        check_in_lng: longitude,
        execution_findings: workDone,
        equipment_observations: equipmentObservations || null,
        follow_up_recommendation: followUpRecommendation || null,
        evidence_photos: allEvidencePhotos,
        measurements_json: measurements,
        senior_reviewed_at: nowIso,
        senior_reviewed_by: ctx.profile.id,
        senior_review_outcome: "approved",
        senior_review_notes: `Technical site visit logged directly by ${ctx.profile.full_name || "Senior Technician"}.`,
        updated_at: nowIso,
      })
      .select("*, sites(id, name)")
      .single();

    if (woErr || !workOrder) {
      console.error("[api/technical-visits POST] Insert error:", woErr);
      return NextResponse.json(
        { error: "Failed to save technical visit log." },
        { status: 500 }
      );
    }

    if (ticketId) {
      const ticketUpdates: Record<string, any> = {
        technician_remarks: workDone,
        verified_by: ctx.profile.id,
        verified_at: nowIso,
      };
      if (beforePhotos[0]) ticketUpdates.before_photo_url = beforePhotos[0];
      if (afterPhotos[0]) ticketUpdates.after_photo_url = afterPhotos[0];
      if (resolveLinkedTicket) {
        ticketUpdates.status = "resolved";
        ticketUpdates.troubleshooting_stage = "resolved";
        ticketUpdates.resolution_mode = "physically_resolved";
        ticketUpdates.resolved_at = nowIso;
      }

      await ctx.service
        .from("tickets")
        .update(ticketUpdates)
        .eq("id", ticketId)
        .eq("org_id", orgId);

      await ctx.service.from("ticket_activity").insert({
        ticket_id: ticketId,
        activity_type: "visit_logged",
        message: `${ctx.profile.full_name || "Senior Technician"} logged physical site visit (${visitCategory}): "${title}" with ${allEvidencePhotos.length} photo(s).${resolveLinkedTicket ? " Issue marked Physically Resolved." : ""}`,
        actor_name: ctx.profile.full_name || ctx.profile.username || "Senior Technician",
        actor_role: ctx.profile.role,
        metadata: {
          work_order_id: workOrder.id,
          visit_category: visitCategory,
          photos_count: allEvidencePhotos.length,
          visible_to_client: visibleToClient,
        },
      });
    }

    return NextResponse.json({
      ok: true,
      visit: workOrder,
      message: visibleToClient
        ? `Technical visit logged for ${site.name} and published to Client Portal & Reports.`
        : `Technical visit logged internally for ${site.name}.`,
    });
  } catch (err) {
    console.error("[api/technical-visits POST] Error:", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
