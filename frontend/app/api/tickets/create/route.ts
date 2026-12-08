import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import {
  resolveSeniorTechnicianForOrg,
  recordTicketActivity,
  createUserNotification,
} from "@/lib/automation/senior-routing";

export async function POST(req: Request) {
  try {
    const sb = await createClient();
    const serviceClient = createServiceClient();

    const {
      data: { user },
    } = await sb.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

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

    if (!site_id || !title) {
      return NextResponse.json({ error: "site_id and title are required" }, { status: 400 });
    }

    const [{ data: site }, { data: profile }] = await Promise.all([
      serviceClient.from("sites").select("id, name, org_id").eq("id", site_id).single(),
      serviceClient.from("profiles").select("id, org_id, role, full_name").eq("id", user.id).single(),
    ]);

    if (!site) {
      return NextResponse.json({ error: "Site not found" }, { status: 404 });
    }
    if (!profile || !["super_admin", "epc_admin", "senior_technician"].includes(profile.role)) {
      return NextResponse.json({ error: "Forbidden: insufficient role to create technical tickets" }, { status: 403 });
    }

    const orgId = site.org_id || profile.org_id || "ac763745-aed5-469d-9956-459fb00a337e";
    const seniorTech = await resolveSeniorTechnicianForOrg(serviceClient, orgId);
    const seniorOwnerId = profile.role === "senior_technician" ? profile.id : (seniorTech?.id || null);

    // Deduplicate internet outage tickets if an open one already exists for this site
    if (root_cause === "internet_outage") {
      const { data: existingTicket } = await serviceClient
        .from("tickets")
        .select("*")
        .eq("site_id", site_id)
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

    const formattedDesc = `${description || "Incident logged via Command Center."}\n\n[Root Cause Classification]: ${root_cause.replace(/_/g, " ").toUpperCase()}${
      root_cause === "internet_outage"
        ? "\nNote: Connectivity/Datalogger issue acknowledged. Non-emergency inverter operational scope."
        : ""
    }`;

    const isManualDelegation = Boolean(dispatch_technician && technician_id);
    const slaHours = priority === "p1" ? 4 : priority === "p2" ? 12 : 24;

    // 1. Create Ticket owned by Senior Technician (NEVER auto-assign junior technician)
    const { data: ticket, error: ticketErr } = await serviceClient
      .from("tickets")
      .insert({
        org_id: orgId,
        site_id,
        inverter_id: inverter_id || null,
        title,
        description: formattedDesc,
        priority,
        status: isManualDelegation ? "in_progress" : "open",
        assignee_id: seniorOwnerId,
        senior_owner_id: seniorOwnerId,
        delegated_technician_id: isManualDelegation ? technician_id : null,
        delegated_by: isManualDelegation ? user.id : null,
        delegated_at: isManualDelegation ? new Date().toISOString() : null,
        troubleshooting_stage: isManualDelegation ? "delegated" : "new",
        requires_physical_inspection: isManualDelegation,
        ticket_type: root_cause === "internet_outage" ? "connectivity" : "hardware",
        severity_level: priority === "p1" ? "critical" : priority === "p2" ? "high" : "medium",
        source: "command_center",
        created_by: user.id,
        sla_due_at: new Date(Date.now() + slaHours * 3600_000).toISOString(),
      })
      .select()
      .single();

    if (ticketErr || !ticket) {
      return NextResponse.json({ error: ticketErr?.message || "Failed to create ticket" }, { status: 500 });
    }

    await recordTicketActivity(serviceClient, {
      ticketId: ticket.id,
      activityType: "issue_created",
      message: `Technical ticket created by ${profile.full_name || "Admin"} and routed to Senior Technician ${seniorTech?.full_name || "Queue"}.`,
      actorId: user.id,
      actorName: profile.full_name,
      actorRole: profile.role,
      metadata: { root_cause, priority },
    });

    if (seniorOwnerId && seniorOwnerId !== user.id) {
      await createUserNotification(serviceClient, {
        orgId,
        recipientId: seniorOwnerId,
        actorId: user.id,
        ticketId: ticket.id,
        eventType: "senior_issue_assigned",
        title: `[${String(priority).toUpperCase()}] New Technical Ticket: ${site.name}`,
        message: `${title} has been assigned to your troubleshooting queue.`,
      });
    }

    // 2. Only create delegated physical work order when explicitly delegated to a chosen technician
    let workOrder = null;
    if (isManualDelegation) {
      const todayStr = new Date().toISOString().slice(0, 10);
      const { data: wo, error: woErr } = await serviceClient
        .from("work_orders")
        .insert({
          org_id: orgId,
          site_id,
          ticket_id: ticket.id,
          title: `Delegated Inspection: ${site.name} — ${title}`,
          description: formattedDesc,
          type: "alarm_investigation",
          status: "scheduled",
          scheduled_date: todayStr,
          estimated_duration_mins: 120,
          technician_id,
          team_id: team_id || null,
          delegated_by: user.id,
          delegation_instructions: description || title,
          created_by: user.id,
        })
        .select()
        .single();

      if (!woErr && wo) {
        workOrder = wo;
        await createUserNotification(serviceClient, {
          orgId,
          recipientId: technician_id,
          actorId: user.id,
          ticketId: ticket.id,
          workOrderId: wo.id,
          eventType: "delegated_job_assigned",
          title: `Delegated Technical Visit: ${site.name}`,
          message: `You have been manually delegated to inspect ${site.name}: ${title}`,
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
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Internal server error" }, { status: 500 });
  }
}
