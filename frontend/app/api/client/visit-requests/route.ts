import { NextRequest, NextResponse } from "next/server";
import {
  applyOrgScope,
  canAccessOrg,
  canAccessSite,
  canClientAccessSite,
  isValidUuid,
  requireAuth,
} from "@/lib/security/auth-guard";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin", "senior_technician", "client"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    if (ctx.role === "client") {
      // Strictly scope clients to sites where client_id === user.id or client_org_id === orgId
      let sitesQ = ctx.service.from("sites").select("id, name, org_id, client_id, client_org_id");
      if (ctx.orgId) {
        sitesQ = sitesQ.or(`client_id.eq.${ctx.user.id},client_org_id.eq.${ctx.orgId}`);
      } else {
        sitesQ = sitesQ.eq("client_id", ctx.user.id);
      }
      const { data: sites } = await sitesQ;
      const siteIds = (sites ?? [])
        .filter((s: any) => canClientAccessSite(ctx, s))
        .map((s: any) => s.id);

      if (siteIds.length === 0) {
        return NextResponse.json({ requests: [] });
      }

      const { data: requests } = await ctx.service
        .from("tickets")
        .select(
          "id, site_id, title, description, status, priority, troubleshooting_stage, resolution_mode, requested_visit_type, requested_preferred_date, requester_phone, assignee_id, created_at, resolved_at, sites(name)"
        )
        .in("site_id", siteIds)
        .eq("request_source", "client_portal")
        .order("created_at", { ascending: false })
        .limit(25);

      return NextResponse.json({ requests: requests ?? [] });
    }

    const reqQ = applyOrgScope(
      ctx.service
        .from("tickets")
        .select(
          "id, org_id, site_id, title, description, status, priority, troubleshooting_stage, resolution_mode, requested_visit_type, requested_preferred_date, requester_phone, assignee_id, created_by, created_at, resolved_at, sites(id, name, location)"
        )
        .eq("request_source", "client_portal")
        .order("created_at", { ascending: false })
        .limit(50),
      ctx
    );

    const staffQ = applyOrgScope(
      ctx.service
        .from("profiles")
        .select("id, full_name, username, role, org_id")
        .in("role", ["senior_technician", "technician"])
        .order("full_name"),
      ctx
    );

    const [reqRes, staffRes] = await Promise.all([reqQ, staffQ]);
    const staff = staffRes.data ?? [];

    return NextResponse.json({
      requests: reqRes.data ?? [],
      seniorTechs: staff.filter((p: any) => p.role === "senior_technician"),
      juniorTechs: staff.filter((p: any) => p.role === "technician"),
    });
  } catch (err) {
    console.error("[api/client/visit-requests GET] Error:", err);
    return NextResponse.json({ error: "Failed to load visit requests" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin", "senior_technician", "client"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const body = await req.json();
    const {
      site_id,
      visit_type = "Physical / Roof Inspection",
      urgency = "normal",
      preferred_date,
      phone,
      description,
    } = body;

    if (!isValidUuid(site_id) || typeof description !== "string" || !description.trim()) {
      return NextResponse.json(
        { error: "Valid site selection and issue details are required." },
        { status: 400 }
      );
    }

    const { data: site } = await ctx.service
      .from("sites")
      .select("id, name, org_id, client_id, client_org_id")
      .eq("id", site_id)
      .maybeSingle();

    if (!site) {
      return NextResponse.json({ error: "Site not found" }, { status: 404 });
    }

    if (!canAccessSite(ctx, site)) {
      return NextResponse.json(
        { error: "Forbidden: You do not have access to this site" },
        { status: 403 }
      );
    }

    const priority = urgency === "urgent" ? "p1" : "p2";
    const title = `Client Visit Request: ${visit_type} — ${site.name}`;

    const { data: ticket, error: insErr } = await ctx.service
      .from("tickets")
      .insert({
        org_id: site.org_id,
        site_id: site.id,
        created_by: ctx.profile.id,
        title,
        description: description.trim(),
        status: "open",
        priority,
        troubleshooting_stage: "new",
        request_source: "client_portal",
        requested_visit_type: visit_type,
        requested_preferred_date: preferred_date || null,
        requester_phone: typeof phone === "string" ? phone.trim() || null : null,
      })
      .select(
        "id, site_id, title, description, status, priority, troubleshooting_stage, requested_visit_type, requested_preferred_date, requester_phone, created_at, sites(name)"
      )
      .single();

    if (insErr) {
      console.error("[api/client/visit-requests POST] Insert error:", insErr);
      return NextResponse.json({ error: "Failed to create visit request" }, { status: 500 });
    }

    try {
      const { data: recipients } = await ctx.service
        .from("profiles")
        .select("id")
        .eq("org_id", site.org_id)
        .in("role", ["epc_admin", "super_admin", "senior_technician"]);

      if (recipients && recipients.length > 0) {
        await ctx.service.from("user_notifications").insert(
          recipients.map((r: any) => ({
            org_id: site.org_id,
            recipient_id: r.id,
            actor_id: ctx.profile.id,
            ticket_id: ticket.id,
            event_type: "client_visit_request",
            title: `New Client Visit Request: ${site.name}`,
            message: `${ctx.profile.full_name || "Client"} requested "${visit_type}" (${String(urgency).toUpperCase()}).`,
          }))
        );
      }
    } catch {
      // Non-blocking notification failure
    }

    return NextResponse.json({ success: true, request: ticket }, { status: 201 });
  } catch (err) {
    console.error("[api/client/visit-requests POST] Error:", err);
    return NextResponse.json({ error: "Failed to submit visit request" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin", "senior_technician"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const body = await req.json();
    const {
      ticket_id,
      action,
      technician_id,
      scheduled_date,
      notes,
      resolve_now = false,
    } = body;

    if (!isValidUuid(ticket_id) || !action) {
      return NextResponse.json({ error: "Valid ticket_id and action are required" }, { status: 400 });
    }

    const { data: ticket } = await ctx.service
      .from("tickets")
      .select("*, sites(id, name)")
      .eq("id", ticket_id)
      .maybeSingle();

    if (!ticket) {
      return NextResponse.json({ error: "Request not found" }, { status: 404 });
    }
    if (!canAccessOrg(ctx, ticket.org_id)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const nowIso = new Date().toISOString();
    const todayStr = nowIso.slice(0, 10);

    if (action === "handle_remotely") {
      const nextStatus = resolve_now ? "resolved" : "in_progress";
      const nextStage = resolve_now ? "resolved" : "diagnosing";

      const { error: upErr } = await ctx.service
        .from("tickets")
        .update({
          status: nextStatus,
          troubleshooting_stage: nextStage,
          resolution_mode: "remote_resolved",
          assignee_id: ctx.profile.id,
          resolved_at: resolve_now ? nowIso : null,
        })
        .eq("id", ticket.id)
        .eq("org_id", ticket.org_id);

      if (upErr) {
        console.error("[api/client/visit-requests PATCH remote] Error:", upErr);
        return NextResponse.json({ error: "Failed to update request" }, { status: 500 });
      }

      if (typeof notes === "string" && notes.trim()) {
        await ctx.service.from("maintenance_remarks").insert({
          ticket_id: ticket.id,
          author_id: ctx.profile.id,
          body: `[Remote Handling by ${ctx.profile.full_name || "Operations"}]: ${notes.trim()}`,
        });
      }

      return NextResponse.json({
        success: true,
        message: resolve_now ? "Request resolved remotely." : "Marked as handling remotely.",
      });
    }

    if (action === "assign_senior_tech" || action === "assign_junior_tech") {
      if (!isValidUuid(technician_id)) {
        return NextResponse.json({ error: "Please select a valid technician to assign." }, { status: 400 });
      }

      const { data: targetTech } = await ctx.service
        .from("profiles")
        .select("id, org_id, role")
        .eq("id", technician_id)
        .maybeSingle();

      if (!targetTech || !canAccessOrg(ctx, targetTech.org_id)) {
        return NextResponse.json(
          { error: "Forbidden: target technician is outside your organization" },
          { status: 403 }
        );
      }

      const isSenior = action === "assign_senior_tech";
      const visitDate = scheduled_date || ticket.requested_preferred_date || todayStr;
      const isCleaningReq = /cleaning/i.test(ticket.requested_visit_type || "");

      const { error: upErr } = await ctx.service
        .from("tickets")
        .update({
          status: "in_progress",
          troubleshooting_stage: isSenior ? "physical_inspection_required" : "delegated",
          assignee_id: technician_id,
        })
        .eq("id", ticket.id)
        .eq("org_id", ticket.org_id);

      if (upErr) {
        console.error("[api/client/visit-requests PATCH assign] Error:", upErr);
        return NextResponse.json({ error: "Failed to update ticket" }, { status: 500 });
      }

      const { error: woErr } = await ctx.service.from("work_orders").insert({
        org_id: ticket.org_id,
        site_id: ticket.site_id,
        ticket_id: ticket.id,
        technician_id,
        created_by: ctx.profile.id,
        title: `Client Visit: ${ticket.requested_visit_type || "Site Inspection"} — ${(ticket.sites as any)?.name || "Site"}`,
        description: [ticket.description, typeof notes === "string" && notes.trim() ? `Dispatch Notes: ${notes.trim()}` : null]
          .filter(Boolean)
          .join("\n\n"),
        type: isCleaningReq ? "cleaning" : "inspection",
        status: "scheduled",
        scheduled_date: visitDate,
        estimated_duration_mins: 90,
      });

      if (woErr) {
        console.error("[api/client/visit-requests PATCH WO] Error:", woErr);
        return NextResponse.json({ error: "Failed to schedule visit work order" }, { status: 500 });
      }

      if (typeof notes === "string" && notes.trim()) {
        await ctx.service.from("maintenance_remarks").insert({
          ticket_id: ticket.id,
          author_id: ctx.profile.id,
          body: `[Assigned to ${isSenior ? "Senior Tech" : "Field Tech"} for ${visitDate}]: ${notes.trim()}`,
        });
      }

      return NextResponse.json({
        success: true,
        message: `Assigned to ${isSenior ? "Senior Technician" : "Field Technician"} for ${visitDate}.`,
      });
    }

    return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
  } catch (err) {
    console.error("[api/client/visit-requests PATCH] Error:", err);
    return NextResponse.json({ error: "Failed to update request" }, { status: 500 });
  }
}
