import { NextRequest, NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getTodayIST } from "@/lib/cleaning-schedule-sync";
import { DEMO_ORG_ID } from "@/lib/demo-seed";

export const dynamic = "force-dynamic";

const ALLOWED_LOG_ROLES = new Set(["senior_technician", "epc_admin", "super_admin"]);

export async function GET(req: NextRequest) {
  try {
    const sb = await createClient();
    const {
      data: { user },
    } = await sb.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const serviceClient = createServiceClient();
    const { data: profile } = await serviceClient
      .from("profiles")
      .select("id, role, org_id, full_name")
      .eq("id", user.id)
      .single();

    if (!profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const siteId = searchParams.get("site_id");
    const limit = Math.min(Number(searchParams.get("limit") || 50), 100);

    let query = serviceClient
      .from("work_orders")
      .select("*, sites(id, name, location, capacity_kwp), profiles:technician_id(id, full_name, role)")
      .neq("type", "cleaning")
      .eq("status", "completed")
      .order("completed_at", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false })
      .limit(limit);

    if (siteId) {
      query = query.eq("site_id", siteId);
    }

    if (profile.org_id === DEMO_ORG_ID) {
      query = query.eq("org_id", DEMO_ORG_ID);
    } else if (profile.role !== "super_admin" && profile.org_id) {
      query = query.eq("org_id", profile.org_id);
    } else if (profile.role === "super_admin") {
      query = query.neq("org_id", DEMO_ORG_ID);
    }

    const { data: rows, error } = await query;
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ visits: rows ?? [] });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Server error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const sb = await createClient();
    const {
      data: { user },
    } = await sb.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const serviceClient = createServiceClient();
    const { data: profile } = await serviceClient
      .from("profiles")
      .select("id, role, org_id, full_name, username")
      .eq("id", user.id)
      .single();

    if (!profile || !ALLOWED_LOG_ROLES.has(profile.role)) {
      return NextResponse.json(
        { error: "Only Senior Technicians and Admins can log technical site visits." },
        { status: 403 }
      );
    }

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
    const beforePhotos: string[] = Array.isArray(body.before_photos)
      ? body.before_photos.filter((u: any) => typeof u === "string" && u.trim().length > 0)
      : [];
    const afterPhotos: string[] = Array.isArray(body.after_photos)
      ? body.after_photos.filter((u: any) => typeof u === "string" && u.trim().length > 0)
      : [];
    const visibleToClient = body.visible_to_client !== false;
    const resolveLinkedTicket = body.resolve_linked_ticket !== false;
    const latitude = typeof body.latitude === "number" ? body.latitude : null;
    const longitude = typeof body.longitude === "number" ? body.longitude : null;

    if (!siteId) {
      return NextResponse.json({ error: "Please select a site." }, { status: 400 });
    }
    if (!title) {
      return NextResponse.json({ error: "Please enter a short visit title." }, { status: 400 });
    }
    if (!workDone) {
      return NextResponse.json({ error: "Please describe the work done and findings." }, { status: 400 });
    }

    const { data: site, error: siteErr } = await serviceClient
      .from("sites")
      .select("id, name, org_id")
      .eq("id", siteId)
      .single();

    if (siteErr || !site) {
      return NextResponse.json({ error: "Selected site not found." }, { status: 404 });
    }

    const orgId = site.org_id || profile.org_id;
    const nowIso = new Date().toISOString();
    const todayIst = getTodayIST();
    const completedAtIso = visitDate === todayIst ? nowIso : `${visitDate}T12:00:00+05:30`;

    const allEvidencePhotos = [...beforePhotos, ...afterPhotos];
    const measurements: Record<string, any> = {
      is_senior_technical_visit: true,
      visit_category: visitCategory,
      logged_by_id: profile.id,
      logged_by_name: profile.full_name || profile.username || "Senior Technician",
      logged_by_role: profile.role,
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

    const { data: workOrder, error: woErr } = await serviceClient
      .from("work_orders")
      .insert({
        org_id: orgId,
        site_id: siteId,
        ticket_id: ticketId,
        technician_id: profile.id,
        created_by: profile.id,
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
        senior_reviewed_by: profile.id,
        senior_review_outcome: "approved",
        senior_review_notes: `Technical site visit logged directly by ${profile.full_name || "Senior Technician"}.`,
        updated_at: nowIso,
      })
      .select("*, sites(id, name)")
      .single();

    if (woErr || !workOrder) {
      return NextResponse.json(
        { error: woErr?.message || "Failed to save technical visit log." },
        { status: 500 }
      );
    }

    // If linked to an open ticket or client visit request, attach evidence & mark physically resolved
    if (ticketId) {
      const ticketUpdates: Record<string, any> = {
        technician_remarks: workDone,
        verified_by: profile.id,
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

      await serviceClient.from("tickets").update(ticketUpdates).eq("id", ticketId);

      await serviceClient.from("ticket_activity").insert({
        ticket_id: ticketId,
        activity_type: "visit_logged",
        message: `${profile.full_name || "Senior Technician"} logged physical site visit (${visitCategory}): "${title}" with ${allEvidencePhotos.length} photo(s).${resolveLinkedTicket ? " Issue marked Physically Resolved." : ""}`,
        actor_name: profile.full_name || profile.username || "Senior Technician",
        actor_role: profile.role,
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
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Server error" }, { status: 500 });
  }
}
