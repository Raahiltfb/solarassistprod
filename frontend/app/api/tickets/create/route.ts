import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import {
  resolveSeniorTechnicianForOrg,
  recordTicketActivity,
  createUserNotification,
} from "@/lib/automation/senior-routing";
import { canAccessOrg, isValidUuid, requireAuth } from "@/lib/security/auth-guard";

export async function POST(req: Request) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin", "senior_technician"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const body = await req.json();
    const {
      site_id,
      inverter_id,
      title,
      description,
      priority = "p3",
      root_cause = "inverter_fault",
      dispatch_technician = false,
      technician_id = null,
      team_id = null,
    } = body;

    if (!isValidUuid(site_id) || typeof title !== "string" || !title.trim()) {
      return NextResponse.json({ error: "Valid site_id and title are required" }, { status: 400 });
    }

    const { data: site } = await ctx.service
      .from("sites")
      .select("id, name, org_id")
      .eq("id", site_id)
      .maybeSingle();

    if (!site) {
      return NextResponse.json({ error: "Site not found" }, { status: 404 });
    }
    if (!canAccessOrg(ctx, site.org_id)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    if (inverter_id) {
      if (!isValidUuid(inverter_id)) {
        return NextResponse.json({ error: "Invalid inverter_id" }, { status: 400 });
      }
      const { data: inv } = await ctx.service
        .from("inverters")
        .select("id, site_id")
        .eq("id", inverter_id)
        .maybeSingle();
      if (!inv || inv.site_id !== site_id) {
        return NextResponse.json({ error: "Invalid inverter for this site" }, { status: 400 });
      }
    }

    if (technician_id) {
      if (!isValidUuid(technician_id)) {
        return NextResponse.json({ error: "Invalid technician_id" }, { status: 400 });
      }
      const { data: tech } = await ctx.service
        .from("profiles")
        .select("id, org_id")
        .eq("id", technician_id)
        .maybeSingle();
      if (!tech || !canAccessOrg(ctx, tech.org_id)) {
        return NextResponse.json({ error: "Forbidden: invalid technician" }, { status: 403 });
      }
    }

    if (team_id) {
      if (!isValidUuid(team_id)) {
        return NextResponse.json({ error: "Invalid team_id" }, { status: 400 });
      }
      const { data: team } = await ctx.service
        .from("technician_teams")
        .select("id, org_id")
        .eq("id", team_id)
        .maybeSingle();
      if (!team || !canAccessOrg(ctx, team.org_id)) {
        return NextResponse.json({ error: "Forbidden: invalid team" }, { status: 403 });
      }
    }

    const orgId = site.org_id;
    const seniorTech = await resolveSeniorTechnicianForOrg(ctx.service, orgId);
    const seniorOwnerId =
      ctx.role === "senior_technician" ? ctx.profile.id : seniorTech?.id || null;

    if (root_cause === "internet_outage") {
      const { data: existingTicket } = await ctx.service
        .from("tickets")
        .select("*")
        .eq("site_id", site_id)
        .eq("org_id", orgId)
        .eq("ticket_type", "connectivity")
        .not("status", "in", "(resolved,closed)")
        .limit(1)
        .maybeSingle();

      if (existingTicket) {
        revalidatePath("/dashboard");
        revalidatePath("/tickets");
        return NextResponse.json({
          success: true,
          ticket: existingTicket,
          message: "Site is already marked as Internet Down.",
        });
      }
    }

    const formattedDesc = `${description || "Incident logged via Command Center."}\n\n[Root Cause Classification]: ${String(root_cause).replace(/_/g, " ").toUpperCase()}${
      root_cause === "internet_outage"
        ? "\nNote: Connectivity/Datalogger issue acknowledged. Non-emergency inverter operational scope."
        : ""
    }`;

    const isManualDelegation = Boolean(dispatch_technician && technician_id);
    const slaHours = priority === "p1" ? 4 : priority === "p2" ? 12 : 24;

    const { data: ticket, error: ticketErr } = await ctx.service
      .from("tickets")
      .insert({
        org_id: orgId,
        site_id,
        inverter_id: inverter_id || null,
        title: title.trim(),
        description: formattedDesc,
        priority,
        status: isManualDelegation ? "in_progress" : "open",
        assignee_id: seniorOwnerId,
        senior_owner_id: seniorOwnerId,
        delegated_technician_id: isManualDelegation ? technician_id : null,
        delegated_by: isManualDelegation ? ctx.user.id : null,
        delegated_at: isManualDelegation ? new Date().toISOString() : null,
        troubleshooting_stage: isManualDelegation ? "delegated" : "new",
        requires_physical_inspection: isManualDelegation,
        ticket_type: root_cause === "internet_outage" ? "connectivity" : "hardware",
        severity_level: priority === "p1" ? "critical" : priority === "p2" ? "high" : "medium",
        source: "command_center",
        created_by: ctx.user.id,
        sla_due_at: new Date(Date.now() + slaHours * 3600_000).toISOString(),
      })
      .select()
      .single();

    if (ticketErr || !ticket) {
      console.error("[api/tickets/create] Insert error:", ticketErr);
      return NextResponse.json({ error: "Failed to create ticket" }, { status: 500 });
    }

    await recordTicketActivity(ctx.service, {
      ticketId: ticket.id,
      activityType: "issue_created",
      message: `Technical ticket created by ${ctx.profile.full_name || "Admin"} and routed to Senior Technician ${seniorTech?.full_name || "Queue"}.`,
      actorId: ctx.user.id,
      actorName: ctx.profile.full_name,
      actorRole: ctx.profile.role,
      metadata: { root_cause, priority },
    });

    if (seniorOwnerId && seniorOwnerId !== ctx.user.id) {
      await createUserNotification(ctx.service, {
        orgId,
        recipientId: seniorOwnerId,
        actorId: ctx.user.id,
        ticketId: ticket.id,
        eventType: "senior_issue_assigned",
        title: `[${String(priority).toUpperCase()}] New Technical Ticket: ${site.name}`,
        message: `${title.trim()} has been assigned to your troubleshooting queue.`,
      });
    }

    let workOrder = null;
    if (isManualDelegation) {
      const todayStr = new Date().toISOString().slice(0, 10);
      const { data: wo, error: woErr } = await ctx.service
        .from("work_orders")
        .insert({
          org_id: orgId,
          site_id,
          ticket_id: ticket.id,
          title: `Delegated Inspection: ${site.name} — ${title.trim()}`,
          description: formattedDesc,
          type: "alarm_investigation",
          status: "scheduled",
          scheduled_date: todayStr,
          estimated_duration_mins: 120,
          technician_id,
          team_id: team_id || null,
          delegated_by: ctx.user.id,
          delegation_instructions: description || title.trim(),
          created_by: ctx.user.id,
        })
        .select()
        .single();

      if (!woErr && wo) {
        workOrder = wo;
        await createUserNotification(ctx.service, {
          orgId,
          recipientId: technician_id,
          actorId: ctx.user.id,
          ticketId: ticket.id,
          workOrderId: wo.id,
          eventType: "delegated_job_assigned",
          title: `Delegated Technical Visit: ${site.name}`,
          message: `You have been manually delegated to inspect ${site.name}: ${title.trim()}`,
        });
      }
    }

    revalidatePath("/dashboard");
    revalidatePath("/tickets");
    revalidatePath("/senior-technician");
    revalidatePath(`/sites/${site_id}`);

    return NextResponse.json({
      success: true,
      ticket,
      workOrder,
      message: isManualDelegation
        ? `Ticket created under Senior Technician ownership & manually delegated.`
        : `Ticket created and routed to Senior Technician troubleshooting queue.`,
    });
  } catch (err) {
    console.error("[api/tickets/create] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
