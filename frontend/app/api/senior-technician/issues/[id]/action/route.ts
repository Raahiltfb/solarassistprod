import { NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import {
  recordTicketActivity,
  createUserNotification,
} from "@/lib/automation/senior-routing";

export const dynamic = "force-dynamic";

const ALLOWED_ROLES = new Set(["senior_technician", "epc_admin", "super_admin"]);

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: ticketId } = await params;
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
      .select("id, role, org_id, full_name, username")
      .eq("id", user.id)
      .single();

    if (!profile || !ALLOWED_ROLES.has(profile.role)) {
      return NextResponse.json(
        { error: "Forbidden: Only Senior Technicians or Admins can perform troubleshooting actions." },
        { status: 403 }
      );
    }

    const { data: ticket } = await service
      .from("tickets")
      .select("*, sites(id, name, org_id)")
      .eq("id", ticketId)
      .maybeSingle();

    if (!ticket) {
      return NextResponse.json({ error: "Issue not found" }, { status: 404 });
    }

    // Strict tenant boundary enforcement (fail closed on missing org_id)
    if (profile.role !== "super_admin" && (!profile.org_id || !ticket.org_id || profile.org_id !== ticket.org_id)) {
      return NextResponse.json({ error: "Forbidden: cross-organisation action denied" }, { status: 403 });
    }

    const body = await req.json();
    const action = String(body.action || "").trim();
    const nowIso = new Date().toISOString();
    const actorName = profile.full_name || profile.username || "Senior Technician";

    // Preserve Senior Technician ownership on every action
    const ensuredSeniorOwner =
      ticket.senior_owner_id || (profile.role === "senior_technician" ? profile.id : null);

    if (action === "acknowledge") {
      const { error } = await service
        .from("tickets")
        .update({
          senior_owner_id: ensuredSeniorOwner,
          assignee_id: ticket.assignee_id || ensuredSeniorOwner,
          troubleshooting_stage: "acknowledged",
          acknowledged_at: nowIso,
          acknowledged_by: user.id,
        })
        .eq("id", ticketId);

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      if (ticket.alert_id) {
        await service
          .from("alerts")
          .update({ status: "acknowledged", acknowledged_at: nowIso })
          .eq("id", ticket.alert_id)
          .eq("status", "open");
      }

      await recordTicketActivity(service, {
        ticketId,
        activityType: "acknowledged",
        message: `Issue acknowledged by ${actorName}.`,
        actorId: user.id,
        actorName,
        actorRole: profile.role,
      });

      return NextResponse.json({ success: true, message: "Issue acknowledged." });
    }

    if (action === "start_diagnosis") {
      const { error } = await service
        .from("tickets")
        .update({
          senior_owner_id: ensuredSeniorOwner,
          assignee_id: ticket.assignee_id || ensuredSeniorOwner,
          status: "in_progress",
          troubleshooting_stage: "diagnosing",
          diagnosis_started_at: ticket.diagnosis_started_at || nowIso,
          acknowledged_at: ticket.acknowledged_at || nowIso,
          acknowledged_by: ticket.acknowledged_by || user.id,
        })
        .eq("id", ticketId);

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      await recordTicketActivity(service, {
        ticketId,
        activityType: "diagnosis_started",
        message: `Technical diagnosis started by ${actorName}.`,
        actorId: user.id,
        actorName,
        actorRole: profile.role,
      });

      return NextResponse.json({ success: true, message: "Diagnosis started." });
    }

    if (action === "mark_physical_required") {
      const required = body.required !== false;
      const { error } = await service
        .from("tickets")
        .update({
          senior_owner_id: ensuredSeniorOwner,
          requires_physical_inspection: required,
          troubleshooting_stage: required
            ? ticket.delegated_technician_id
              ? ticket.troubleshooting_stage
              : "physical_inspection_required"
            : "diagnosing",
        })
        .eq("id", ticketId);

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      await recordTicketActivity(service, {
        ticketId,
        activityType: "physical_inspection_flagged",
        message: required
          ? `Marked as requiring physical site inspection by ${actorName}.`
          : `Cleared physical inspection requirement by ${actorName}.`,
        actorId: user.id,
        actorName,
        actorRole: profile.role,
      });

      return NextResponse.json({
        success: true,
        message: required ? "Marked as requiring physical inspection." : "Updated physical inspection flag.",
      });
    }

    if (action === "add_diagnostic_note") {
      const note = String(body.note || "").trim();
      if (!note) {
        return NextResponse.json({ error: "Diagnostic note cannot be empty." }, { status: 400 });
      }
      const existingNotes = ticket.diagnostic_notes ? `${ticket.diagnostic_notes}\n\n` : "";
      const stamped = `[${new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} — ${actorName}]\n${note}`;

      const { error } = await service
        .from("tickets")
        .update({
          senior_owner_id: ensuredSeniorOwner,
          diagnostic_notes: `${existingNotes}${stamped}`,
        })
        .eq("id", ticketId);

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      await service.from("maintenance_remarks").insert({
        ticket_id: ticketId,
        author_id: user.id,
        body: `[Diagnostic Note] ${note}`,
      });

      await recordTicketActivity(service, {
        ticketId,
        activityType: "diagnostic_note",
        message: `Diagnostic note added by ${actorName}: ${note.slice(0, 180)}`,
        actorId: user.id,
        actorName,
        actorRole: profile.role,
      });

      return NextResponse.json({ success: true, message: "Diagnostic note saved." });
    }

    if (action === "change_priority") {
      const newPriority = String(body.priority || "").toLowerCase();
      if (!["p1", "p2", "p3", "p4"].includes(newPriority)) {
        return NextResponse.json({ error: "Invalid priority value (p1–p4)." }, { status: 400 });
      }
      const slaHours = newPriority === "p1" ? 4 : newPriority === "p2" ? 12 : 24;
      const newSla = new Date(Date.now() + slaHours * 3600_000).toISOString();

      const { error } = await service
        .from("tickets")
        .update({
          priority: newPriority,
          severity_level: newPriority === "p1" ? "critical" : newPriority === "p2" ? "high" : newPriority === "p3" ? "medium" : "low",
          sla_due_at: newSla,
        })
        .eq("id", ticketId);

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      await recordTicketActivity(service, {
        ticketId,
        activityType: "priority_changed",
        message: `Priority changed from ${String(ticket.priority).toUpperCase()} to ${newPriority.toUpperCase()} by ${actorName}.`,
        actorId: user.id,
        actorName,
        actorRole: profile.role,
        metadata: { old_priority: ticket.priority, new_priority: newPriority },
      });

      return NextResponse.json({ success: true, message: `Priority updated to ${newPriority.toUpperCase()}.` });
    }

    if (action === "delegate") {
      const juniorTechId = String(body.technician_id || "").trim();
      const instructions = String(body.instructions || "").trim();
      const reason = String(body.reason || "Physical site inspection / checks required").trim();
      const expectedVisitDate = body.expected_visit_date ? String(body.expected_visit_date).slice(0, 10) : new Date().toISOString().slice(0, 10);
      const workType = ["inspection", "maintenance", "alarm_investigation"].includes(body.work_type)
        ? body.work_type
        : "inspection";

      if (!juniorTechId) {
        return NextResponse.json({ error: "Please select a site technician to delegate to." }, { status: 400 });
      }
      if (!instructions) {
        return NextResponse.json({ error: "Please provide technical instructions or diagnostic observations for the site technician." }, { status: 400 });
      }

      // Verify target is a valid site technician in the same org
      const { data: targetTech } = await service
        .from("profiles")
        .select("id, full_name, username, role, org_id")
        .eq("id", juniorTechId)
        .maybeSingle();

      if (!targetTech || targetTech.role !== "technician") {
        return NextResponse.json({ error: "Target user must be an active Site Technician." }, { status: 400 });
      }
      if (ticket.org_id && targetTech.org_id && targetTech.org_id !== ticket.org_id) {
        return NextResponse.json({ error: "Cannot delegate to a technician outside this organisation." }, { status: 403 });
      }

      // Update Ticket: PRESERVE senior_owner_id, record delegated_technician_id separately
      const { error: tErr } = await service
        .from("tickets")
        .update({
          senior_owner_id: ensuredSeniorOwner,
          assignee_id: ensuredSeniorOwner || ticket.assignee_id,
          delegated_technician_id: targetTech.id,
          delegated_by: user.id,
          delegated_at: nowIso,
          delegation_instructions: instructions,
          delegation_reason: reason,
          expected_visit_date: expectedVisitDate,
          requires_physical_inspection: true,
          status: "in_progress",
          troubleshooting_stage: "delegated",
        })
        .eq("id", ticketId);

      if (tErr) return NextResponse.json({ error: tErr.message }, { status: 500 });

      // Create or update active delegated non-cleaning Work Order for the junior technician
      const { data: existingWo } = await service
        .from("work_orders")
        .select("id")
        .eq("ticket_id", ticketId)
        .neq("type", "cleaning")
        .in("status", ["draft", "scheduled", "en_route", "in_progress"])
        .maybeSingle();

      const siteName = ticket.sites?.name || "Solar Site";
      let workOrderId: string | null = null;

      if (existingWo?.id) {
        const { error: woUpdErr } = await service
          .from("work_orders")
          .update({
            technician_id: targetTech.id,
            delegated_by: user.id,
            delegation_instructions: instructions,
            scheduled_date: expectedVisitDate,
            type: workType,
            status: "scheduled",
            description: `Delegated by ${actorName} (${reason})\n\nInstructions:\n${instructions}`,
            updated_at: nowIso,
          })
          .eq("id", existingWo.id);
        if (woUpdErr) return NextResponse.json({ error: woUpdErr.message }, { status: 500 });
        workOrderId = existingWo.id;
      } else {
        const { data: newWo, error: woInsErr } = await service
          .from("work_orders")
          .insert({
            org_id: ticket.org_id,
            site_id: ticket.site_id,
            ticket_id: ticketId,
            technician_id: targetTech.id,
            delegated_by: user.id,
            delegation_instructions: instructions,
            created_by: user.id,
            title: `[Delegated] ${siteName} — ${ticket.title}`,
            description: `Delegated by ${actorName} (${reason})\n\nInstructions:\n${instructions}`,
            type: workType,
            status: "scheduled",
            scheduled_date: expectedVisitDate,
            estimated_duration_mins: ticket.priority === "p1" ? 120 : 60,
          })
          .select("id")
          .single();

        if (woInsErr) return NextResponse.json({ error: woInsErr.message }, { status: 500 });
        workOrderId = newWo?.id || null;
      }

      await recordTicketActivity(service, {
        ticketId,
        activityType: "delegated",
        message: `Site visit manually delegated to ${targetTech.full_name} by ${actorName} (Expected visit: ${expectedVisitDate}). Reason: ${reason}. Senior ownership retained.`,
        actorId: user.id,
        actorName,
        actorRole: profile.role,
        metadata: {
          delegated_technician_id: targetTech.id,
          delegated_technician_name: targetTech.full_name,
          expected_visit_date: expectedVisitDate,
          work_order_id: workOrderId,
          reason,
        },
      });

      await createUserNotification(service, {
        orgId: ticket.org_id,
        recipientId: targetTech.id,
        actorId: user.id,
        ticketId,
        workOrderId,
        eventType: "delegated_job_assigned",
        title: `[${String(ticket.priority).toUpperCase()}] Delegated Technical Visit: ${siteName}`,
        message: `${actorName} assigned you a technical inspection at ${siteName} (target date: ${expectedVisitDate}). Instructions: ${instructions.slice(0, 160)}`,
      });

      return NextResponse.json({
        success: true,
        work_order_id: workOrderId,
        message: `Delegated to ${targetTech.full_name}. Senior Technician ownership preserved.`,
      });
    }

    if (action === "review_delegated_work") {
      const outcome = String(body.outcome || "").trim(); // 'approve_and_resolve' | 'request_further_work'
      const reviewNotes = String(body.review_notes || "").trim();
      const closeImmediately = Boolean(body.close_immediately);

      const { data: latestWo } = await service
        .from("work_orders")
        .select("*")
        .eq("ticket_id", ticketId)
        .neq("type", "cleaning")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!latestWo || latestWo.status !== "completed") {
        return NextResponse.json(
          { error: "No completed delegated site visit is awaiting review." },
          { status: 400 }
        );
      }

      if (outcome === "approve_and_resolve") {
        const hasPhysicalEvidence = Boolean(
          latestWo.execution_findings ||
            (Array.isArray(latestWo.evidence_photos) && latestWo.evidence_photos.length > 0) ||
            ticket.after_photo_url ||
            ticket.before_photo_url
        );
        if (!hasPhysicalEvidence) {
          return NextResponse.json(
            { error: "Cannot verify physical resolution without submitted findings or photographic evidence." },
            { status: 400 }
          );
        }

        await service
          .from("work_orders")
          .update({
            senior_reviewed_at: nowIso,
            senior_reviewed_by: user.id,
            senior_review_outcome: "approved",
            senior_review_notes: reviewNotes || "Verified physical completion and evidence.",
          })
          .eq("id", latestWo.id);

        const nextStatus = closeImmediately ? "closed" : "resolved";
        const { error: tErr } = await service
          .from("tickets")
          .update({
            status: nextStatus,
            troubleshooting_stage: nextStatus,
            resolution_mode: "physically_resolved",
            verified_by: user.id,
            verified_at: nowIso,
            resolved_at: nowIso,
            verification_notes: reviewNotes || "Physical work verified by Senior Technician.",
          })
          .eq("id", ticketId);

        if (tErr) return NextResponse.json({ error: tErr.message }, { status: 500 });

        // Resolve linked alert and any duplicate open tickets for same site + title
        if (ticket.alert_id) {
          await service
            .from("alerts")
            .update({ status: "resolved", resolved_at: nowIso })
            .eq("id", ticket.alert_id)
            .in("status", ["open", "acknowledged"]);
        }
        await service
          .from("tickets")
          .update({
            status: nextStatus,
            troubleshooting_stage: nextStatus,
            resolution_mode: "physically_resolved",
            verified_by: user.id,
            verified_at: nowIso,
            resolved_at: nowIso,
          })
          .eq("site_id", ticket.site_id)
          .eq("title", ticket.title)
          .neq("id", ticketId)
          .in("status", ["open", "in_progress", "on_hold"]);

        await recordTicketActivity(service, {
          ticketId,
          activityType: "senior_review_approved",
          message: `Senior Technician ${actorName} verified physical visit outcome and marked issue ${nextStatus.toUpperCase()} (physically resolved). ${reviewNotes}`,
          actorId: user.id,
          actorName,
          actorRole: profile.role,
          metadata: { work_order_id: latestWo.id, resolution_mode: "physically_resolved" },
        });

        // Notify org admins that Senior Tech verified physical resolution
        const { data: adminsToNotify } = await service
          .from("profiles")
          .select("id")
          .or(`org_id.eq.${ticket.org_id},role.eq.super_admin`)
          .in("role", ["epc_admin", "super_admin"]);
        for (const adm of adminsToNotify ?? []) {
          if (adm.id === user.id) continue;
          await createUserNotification(service, {
            orgId: ticket.org_id,
            recipientId: adm.id,
            actorId: user.id,
            ticketId,
            workOrderId: latestWo.id,
            eventType: "senior_issue_resolved",
            title: `Physically Resolved & Verified: ${ticket.sites?.name || "Site"}`,
            message: `${actorName} verified field work for "${ticket.title}". ${reviewNotes}`.trim(),
          });
        }

        return NextResponse.json({
          success: true,
          message: `Delegated work verified and issue marked ${nextStatus} (Physically Resolved).`,
        });
      }

      if (outcome === "request_further_work") {
        if (!reviewNotes) {
          return NextResponse.json(
            { error: "Please provide notes explaining what further work or re-inspection is required." },
            { status: 400 }
          );
        }

        await service
          .from("work_orders")
          .update({
            senior_reviewed_at: nowIso,
            senior_reviewed_by: user.id,
            senior_review_outcome: "further_action_required",
            senior_review_notes: reviewNotes,
            status: "scheduled",
          })
          .eq("id", latestWo.id);

        await service
          .from("tickets")
          .update({
            status: "in_progress",
            troubleshooting_stage: "delegated",
            delegation_instructions: `${ticket.delegation_instructions ? ticket.delegation_instructions + "\n\n" : ""}[Follow-up requested by ${actorName}]: ${reviewNotes}`,
          })
          .eq("id", ticketId);

        await recordTicketActivity(service, {
          ticketId,
          activityType: "senior_review_rework",
          message: `${actorName} reviewed submission and requested further work: ${reviewNotes}`,
          actorId: user.id,
          actorName,
          actorRole: profile.role,
          metadata: { work_order_id: latestWo.id },
        });

        if (latestWo.technician_id) {
          await createUserNotification(service, {
            orgId: ticket.org_id,
            recipientId: latestWo.technician_id,
            actorId: user.id,
            ticketId,
            workOrderId: latestWo.id,
            eventType: "delegated_rework_requested",
            title: `Further Action Required: ${ticket.sites?.name || "Site"}`,
            message: `${actorName} reviewed your visit and requested follow-up: ${reviewNotes.slice(0, 180)}`,
          });
        }

        return NextResponse.json({
          success: true,
          message: "Further action requested and site technician notified.",
        });
      }

      return NextResponse.json({ error: "Invalid review outcome." }, { status: 400 });
    }

    if (action === "resolve_remote") {
      const notes = String(body.notes || "").trim();
      if (!notes) {
        return NextResponse.json(
          { error: "Please provide remote diagnosis/resolution notes." },
          { status: 400 }
        );
      }

      // Explicitly distinguish remote resolution — never falsely marks physically_resolved
      const { error } = await service
        .from("tickets")
        .update({
          senior_owner_id: ensuredSeniorOwner,
          status: "resolved",
          troubleshooting_stage: "resolved",
          resolution_mode: "remote_resolved",
          resolved_at: nowIso,
          verified_by: user.id,
          verified_at: nowIso,
          verification_notes: notes,
        })
        .eq("id", ticketId);

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      // Resolve linked alert and any duplicate open tickets for same site + title
      if (ticket.alert_id) {
        await service
          .from("alerts")
          .update({ status: "resolved", resolved_at: nowIso })
          .eq("id", ticket.alert_id)
          .in("status", ["open", "acknowledged"]);
      }
      await service
        .from("tickets")
        .update({
          status: "resolved",
          troubleshooting_stage: "resolved",
          resolution_mode: "remote_resolved",
          resolved_at: nowIso,
          verified_by: user.id,
          verified_at: nowIso,
          verification_notes: notes,
        })
        .eq("site_id", ticket.site_id)
        .eq("title", ticket.title)
        .neq("id", ticketId)
        .in("status", ["open", "in_progress", "on_hold"]);

      await recordTicketActivity(service, {
        ticketId,
        activityType: "resolved_remote",
        message: `Resolved remotely by ${actorName} (no physical site visit). Notes: ${notes}`,
        actorId: user.id,
        actorName,
        actorRole: profile.role,
        metadata: { resolution_mode: "remote_resolved" },
      });

      const { data: adminsRemote } = await service
        .from("profiles")
        .select("id")
        .or(`org_id.eq.${ticket.org_id},role.eq.super_admin`)
        .in("role", ["epc_admin", "super_admin"]);
      for (const adm of adminsRemote ?? []) {
        if (adm.id === user.id) continue;
        await createUserNotification(service, {
          orgId: ticket.org_id,
          recipientId: adm.id,
          actorId: user.id,
          ticketId,
          eventType: "senior_issue_resolved_remote",
          title: `Resolved Remotely: ${ticket.sites?.name || "Site"}`,
          message: `${actorName} resolved "${ticket.title}" remotely. Notes: ${notes.slice(0, 160)}`,
        });
      }

      return NextResponse.json({ success: true, message: "Issue marked Resolved (Remote Resolution)." });
    }

    if (action === "close") {
      const { error } = await service
        .from("tickets")
        .update({
          status: "closed",
          troubleshooting_stage: "closed",
          resolved_at: ticket.resolved_at || nowIso,
          verified_by: ticket.verified_by || user.id,
          verified_at: ticket.verified_at || nowIso,
        })
        .eq("id", ticketId);

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      await recordTicketActivity(service, {
        ticketId,
        activityType: "closed",
        message: `Issue closed by ${actorName}.`,
        actorId: user.id,
        actorName,
        actorRole: profile.role,
      });

      return NextResponse.json({ success: true, message: "Issue closed." });
    }

    if (action === "escalate") {
      const reason = String(body.reason || "").trim();
      if (!reason) {
        return NextResponse.json({ error: "Please provide an escalation reason." }, { status: 400 });
      }

      const { error } = await service
        .from("tickets")
        .update({
          priority: "p1",
          severity_level: "critical",
          status: "in_progress",
          troubleshooting_stage: "escalated",
          escalated_at: nowIso,
          escalation_reason: reason,
        })
        .eq("id", ticketId);

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      await recordTicketActivity(service, {
        ticketId,
        activityType: "escalated",
        message: `Issue escalated to P1 Critical by ${actorName}. Reason: ${reason}`,
        actorId: user.id,
        actorName,
        actorRole: profile.role,
        metadata: { reason },
      });

      // Notify org admins
      const { data: admins } = await service
        .from("profiles")
        .select("id")
        .eq("org_id", ticket.org_id)
        .in("role", ["epc_admin", "super_admin"]);

      for (const adm of admins ?? []) {
        await createUserNotification(service, {
          orgId: ticket.org_id,
          recipientId: adm.id,
          actorId: user.id,
          ticketId,
          eventType: "issue_escalated",
          title: `[ESCALATED P1] ${ticket.sites?.name || "Site"} — ${ticket.title}`,
          message: `Escalated by ${actorName}: ${reason}`,
        });
      }

      return NextResponse.json({ success: true, message: "Issue escalated to P1 and admins notified." });
    }

    if (action === "reopen") {
      const reason = String(body.reason || "Reopened for further investigation").trim();
      const { error } = await service
        .from("tickets")
        .update({
          status: "in_progress",
          troubleshooting_stage: "diagnosing",
          reopened_count: (ticket.reopened_count || 0) + 1,
          reopened_at: nowIso,
        })
        .eq("id", ticketId);

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      await recordTicketActivity(service, {
        ticketId,
        activityType: "reopened",
        message: `Issue reopened by ${actorName}: ${reason}`,
        actorId: user.id,
        actorName,
        actorRole: profile.role,
      });

      return NextResponse.json({ success: true, message: "Issue reopened." });
    }

    return NextResponse.json({ error: `Unsupported action: ${action}` }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to execute troubleshooting action" },
      { status: 500 }
    );
  }
}
