import { NextRequest, NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { DEMO_ORG_ID } from "@/lib/demo-seed";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const sb = await createClient();
    const {
      data: { user },
    } = await sb.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const service = createServiceClient();
    const { data: profile } = await service
      .from("profiles")
      .select("id, role, org_id, full_name")
      .eq("id", user.id)
      .single();

    if (!profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 403 });
    }

    const isDemoOrg = profile.org_id === DEMO_ORG_ID;

    if (profile.role === "client") {
      let sitesQ = service.from("sites").select("id, name");
      if (profile.org_id) {
        sitesQ = sitesQ.or(`client_id.eq.${profile.id},client_org_id.eq.${profile.org_id},org_id.eq.${profile.org_id}`);
      } else {
        sitesQ = sitesQ.eq("client_id", profile.id);
      }
      const { data: sites } = await sitesQ;
      const siteIds = (sites ?? []).map((s) => s.id);

      if (siteIds.length === 0) {
        return NextResponse.json({ requests: [] });
      }

      const { data: requests } = await service
        .from("tickets")
        .select("id, site_id, title, description, status, priority, troubleshooting_stage, resolution_mode, requested_visit_type, requested_preferred_date, requester_phone, assignee_id, created_at, resolved_at, sites(name)")
        .in("site_id", siteIds)
        .eq("request_source", "client_portal")
        .order("created_at", { ascending: false })
        .limit(25);

      return NextResponse.json({ requests: requests ?? [] });
    }

    if (!["super_admin", "epc_admin", "senior_technician"].includes(profile.role)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    let reqQ = service
      .from("tickets")
      .select("id, org_id, site_id, title, description, status, priority, troubleshooting_stage, resolution_mode, requested_visit_type, requested_preferred_date, requester_phone, assignee_id, created_by, created_at, resolved_at, sites(id, name, location)")
      .eq("request_source", "client_portal")
      .order("created_at", { ascending: false })
      .limit(50);

    let staffQ = service
      .from("profiles")
      .select("id, full_name, username, role, org_id")
      .in("role", ["senior_technician", "technician"])
      .order("full_name");

    if (isDemoOrg) {
      reqQ = reqQ.eq("org_id", DEMO_ORG_ID);
      staffQ = staffQ.eq("org_id", DEMO_ORG_ID);
    } else if (profile.role !== "super_admin" && profile.org_id) {
      reqQ = reqQ.eq("org_id", profile.org_id);
      staffQ = staffQ.eq("org_id", profile.org_id);
    } else {
      reqQ = reqQ.neq("org_id", DEMO_ORG_ID);
      staffQ = staffQ.neq("org_id", DEMO_ORG_ID);
    }

    const [reqRes, staffRes] = await Promise.all([reqQ, staffQ]);
    const staff = staffRes.data ?? [];

    return NextResponse.json({
      requests: reqRes.data ?? [],
      seniorTechs: staff.filter((p) => p.role === "senior_technician"),
      juniorTechs: staff.filter((p) => p.role === "technician"),
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to load visit requests" }, { status: 500 });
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

    const service = createServiceClient();
    const { data: profile } = await service
      .from("profiles")
      .select("id, role, org_id, full_name")
      .eq("id", user.id)
      .single();

    if (!profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 403 });
    }

    const body = await req.json();
    const {
      site_id,
      visit_type = "Physical / Roof Inspection",
      urgency = "normal",
      preferred_date,
      phone,
      description,
    } = body;

    if (!site_id || !description?.trim()) {
      return NextResponse.json(
        { error: "Site selection and issue details are required." },
        { status: 400 }
      );
    }

    const { data: site } = await service
      .from("sites")
      .select("id, name, org_id, client_id, client_org_id")
      .eq("id", site_id)
      .single();

    if (!site) {
      return NextResponse.json({ error: "Site not found" }, { status: 404 });
    }

    // Verify client owns this site
    if (profile.role === "client") {
      const owns =
        site.client_id === profile.id ||
        (profile.org_id && (site.client_org_id === profile.org_id || site.org_id === profile.org_id));
      if (!owns) {
        return NextResponse.json({ error: "Forbidden: You do not have access to this site" }, { status: 403 });
      }
    }

    const priority = urgency === "urgent" ? "p1" : "p2";
    const title = `Client Visit Request: ${visit_type} — ${site.name}`;

    const { data: ticket, error: insErr } = await service
      .from("tickets")
      .insert({
        org_id: site.org_id,
        site_id: site.id,
        created_by: profile.id,
        title,
        description: description.trim(),
        status: "open",
        priority,
        troubleshooting_stage: "new",
        request_source: "client_portal",
        requested_visit_type: visit_type,
        requested_preferred_date: preferred_date || null,
        requester_phone: phone?.trim() || null,
      })
      .select("id, site_id, title, description, status, priority, troubleshooting_stage, requested_visit_type, requested_preferred_date, requester_phone, created_at, sites(name)")
      .single();

    if (insErr) {
      return NextResponse.json({ error: insErr.message }, { status: 500 });
    }

    // Notify admins & senior technicians in this org (non-blocking)
    try {
      const { data: recipients } = await service
        .from("profiles")
        .select("id")
        .eq("org_id", site.org_id)
        .in("role", ["epc_admin", "super_admin", "senior_technician"]);

      if (recipients && recipients.length > 0) {
        await service.from("notifications").insert(
          recipients.map((r) => ({
            org_id: site.org_id,
            user_id: r.id,
            title: `New Client Visit Request: ${site.name}`,
            body: `${profile.full_name || "Client"} requested "${visit_type}" (${urgency.toUpperCase()}).`,
            type: "ticket",
            read: false,
          }))
        );
      }
    } catch {
      // Non-blocking notification failure
    }

    return NextResponse.json({ success: true, request: ticket }, { status: 201 });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to submit visit request" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const sb = await createClient();
    const {
      data: { user },
    } = await sb.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const service = createServiceClient();
    const { data: profile } = await service
      .from("profiles")
      .select("id, role, org_id, full_name")
      .eq("id", user.id)
      .single();

    if (!profile || !["super_admin", "epc_admin", "senior_technician"].includes(profile.role)) {
      return NextResponse.json({ error: "Forbidden: Admin or Senior Technician access required" }, { status: 403 });
    }

    const body = await req.json();
    const {
      ticket_id,
      action, // "handle_remotely" | "assign_senior_tech" | "assign_junior_tech"
      technician_id,
      scheduled_date,
      notes,
      resolve_now = false,
    } = body;

    if (!ticket_id || !action) {
      return NextResponse.json({ error: "ticket_id and action are required" }, { status: 400 });
    }

    const { data: ticket } = await service
      .from("tickets")
      .select("*, sites(id, name)")
      .eq("id", ticket_id)
      .single();

    if (!ticket) {
      return NextResponse.json({ error: "Request not found" }, { status: 404 });
    }

    const nowIso = new Date().toISOString();
    const todayStr = nowIso.slice(0, 10);

    if (action === "handle_remotely") {
      const nextStatus = resolve_now ? "resolved" : "in_progress";
      const nextStage = resolve_now ? "resolved" : "diagnosing";

      const { error: upErr } = await service
        .from("tickets")
        .update({
          status: nextStatus,
          troubleshooting_stage: nextStage,
          resolution_mode: "remote_resolved",
          assignee_id: profile.id,
          resolved_at: resolve_now ? nowIso : null,
        })
        .eq("id", ticket.id);

      if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });

      if (notes?.trim()) {
        await service.from("maintenance_remarks").insert({
          ticket_id: ticket.id,
          author_id: profile.id,
          body: `[Remote Handling by ${profile.full_name || "Operations"}]: ${notes.trim()}`,
        });
      }

      return NextResponse.json({
        success: true,
        message: resolve_now ? "Request resolved remotely." : "Marked as handling remotely.",
      });
    }

    if (action === "assign_senior_tech" || action === "assign_junior_tech") {
      if (!technician_id) {
        return NextResponse.json({ error: "Please select a technician to assign." }, { status: 400 });
      }

      const isSenior = action === "assign_senior_tech";
      const visitDate = scheduled_date || ticket.requested_preferred_date || todayStr;
      const isCleaningReq = /cleaning/i.test(ticket.requested_visit_type || "");

      const { error: upErr } = await service
        .from("tickets")
        .update({
          status: "in_progress",
          troubleshooting_stage: isSenior ? "physical_inspection_required" : "delegated",
          assignee_id: technician_id,
        })
        .eq("id", ticket.id);

      if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });

      // Create scheduled Work Order so the visit enters the technician's route & schedule
      const { error: woErr } = await service.from("work_orders").insert({
        org_id: ticket.org_id,
        site_id: ticket.site_id,
        ticket_id: ticket.id,
        technician_id,
        created_by: profile.id,
        title: `Client Visit: ${ticket.requested_visit_type || "Site Inspection"} — ${(ticket.sites as any)?.name || "Site"}`,
        description: [ticket.description, notes?.trim() ? `Dispatch Notes: ${notes.trim()}` : null]
          .filter(Boolean)
          .join("\n\n"),
        type: isCleaningReq ? "cleaning" : "inspection",
        status: "scheduled",
        scheduled_date: visitDate,
        estimated_duration_mins: 90,
      });

      if (woErr) return NextResponse.json({ error: woErr.message }, { status: 500 });

      if (notes?.trim()) {
        await service.from("maintenance_remarks").insert({
          ticket_id: ticket.id,
          author_id: profile.id,
          body: `[Assigned to ${isSenior ? "Senior Tech" : "Field Tech"} for ${visitDate}]: ${notes.trim()}`,
        });
      }

      return NextResponse.json({
        success: true,
        message: `Assigned to ${isSenior ? "Senior Technician" : "Field Technician"} for ${visitDate}.`,
      });
    }

    return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to update request" }, { status: 500 });
  }
}
