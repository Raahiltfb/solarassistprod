import { NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import {
  recordTicketActivity,
  createUserNotification,
} from "@/lib/automation/senior-routing";

export const dynamic = "force-dynamic";

/**
 * Delegated Technical Site Visit Progress & Evidence Submission API.
 * Used by Site Technicians executing manually delegated technical troubleshooting jobs.
 * - NO GPS tracking required or collected.
 * - NEVER closes or resolves the underlying technical ticket (moves it to awaiting_senior_review).
 * - Automatically notifies the Senior Technician when evidence is submitted.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: workOrderId } = await params;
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

    if (!profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 403 });
    }

    const { data: wo } = await service
      .from("work_orders")
      .select("*, sites(id, name), tickets(id, title, senior_owner_id, assignee_id, org_id)")
      .eq("id", workOrderId)
      .maybeSingle();

    if (!wo) {
      return NextResponse.json({ error: "Delegated job not found" }, { status: 404 });
    }

    if (wo.type === "cleaning") {
      return NextResponse.json(
        { error: "Use the cleaning logging workflow for cleaning visits." },
        { status: 400 }
      );
    }

    // Only the delegated junior technician (or senior tech / admin) can update execution progress
    const isAssignedTech = wo.technician_id === user.id;
    const isPrivileged = ["super_admin", "epc_admin", "senior_technician"].includes(profile.role);

    if (!isAssignedTech && !isPrivileged) {
      return NextResponse.json(
        { error: "Forbidden: You can only update technical jobs delegated to you." },
        { status: 403 }
      );
    }

    const body = await req.json();
    const action = String(body.action || "").trim();
    const nowIso = new Date().toISOString();
    const actorName = profile.full_name || profile.username || "Site Technician";

    if (action === "accept") {
      const { error } = await service
        .from("work_orders")
        .update({
          accepted_at: nowIso,
          updated_at: nowIso,
        })
        .eq("id", workOrderId);

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      if (wo.ticket_id) {
        await recordTicketActivity(service, {
          ticketId: wo.ticket_id,
          activityType: "work_accepted",
          message: `Delegated visit accepted by ${actorName}.`,
          actorId: user.id,
          actorName,
          actorRole: profile.role,
          metadata: { work_order_id: workOrderId },
        });
      }

      return NextResponse.json({ success: true, message: "Delegated assignment accepted." });
    }

    if (action === "start_visit") {
      const { error } = await service
        .from("work_orders")
        .update({
          status: "in_progress",
          accepted_at: wo.accepted_at || nowIso,
          check_in_at: nowIso,
          updated_at: nowIso,
        })
        .eq("id", workOrderId);

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      if (wo.ticket_id) {
        await service
          .from("tickets")
          .update({
            status: "in_progress",
            troubleshooting_stage: "visit_in_progress",
          })
          .eq("id", wo.ticket_id);

        await recordTicketActivity(service, {
          ticketId: wo.ticket_id,
          activityType: "visit_started",
          message: `Site inspection/work started by ${actorName}.`,
          actorId: user.id,
          actorName,
          actorRole: profile.role,
          metadata: { work_order_id: workOrderId },
        });
      }

      return NextResponse.json({ success: true, message: "Site visit marked In Progress." });
    }

    if (action === "submit_evidence") {
      const workNotes = String(body.work_notes || "").trim();
      const inspectionFindings = String(body.inspection_findings || "").trim();
      const equipmentObservations = String(body.equipment_observations || "").trim();
      const incompleteReason = String(body.incomplete_reason || "").trim();
      const followUpRecommendation = String(body.follow_up_recommendation || "").trim();
      const measurements =
        body.measurements && typeof body.measurements === "object" ? body.measurements : {};
      const evidencePhotos: string[] = Array.isArray(body.evidence_photos)
        ? body.evidence_photos.filter((u: any) => typeof u === "string" && u.trim().length > 0)
        : [];

      if (!inspectionFindings && !workNotes) {
        return NextResponse.json(
          { error: "Inspection findings or work notes are required." },
          { status: 400 }
        );
      }

      const combinedFindings = [
        inspectionFindings ? `Inspection Findings: ${inspectionFindings}` : null,
        workNotes ? `Work Notes: ${workNotes}` : null,
        equipmentObservations ? `Equipment Observations: ${equipmentObservations}` : null,
        incompleteReason ? `Incomplete Work Reason: ${incompleteReason}` : null,
        followUpRecommendation ? `Recommendation: ${followUpRecommendation}` : null,
      ]
        .filter(Boolean)
        .join("\n");

      const { error: woErr } = await service
        .from("work_orders")
        .update({
          status: "completed",
          completed_at: nowIso,
          submitted_for_review_at: nowIso,
          execution_findings: combinedFindings,
          measurements_json: measurements,
          equipment_observations: equipmentObservations || null,
          incomplete_reason: incompleteReason || null,
          follow_up_recommendation: followUpRecommendation || null,
          evidence_photos: evidencePhotos,
          updated_at: nowIso,
        })
        .eq("id", workOrderId);

      if (woErr) return NextResponse.json({ error: woErr.message }, { status: 500 });

      // CRITICAL: Move underlying ticket to 'awaiting_senior_review' — NEVER close/resolve it automatically!
      if (wo.ticket_id) {
        const ticketPatch: Record<string, any> = {
          status: "in_progress",
          troubleshooting_stage: "awaiting_senior_review",
          technician_remarks: combinedFindings,
        };
        if (evidencePhotos.length > 0) {
          ticketPatch.after_photo_url = evidencePhotos[evidencePhotos.length - 1];
          if (evidencePhotos.length > 1) {
            ticketPatch.before_photo_url = evidencePhotos[0];
          }
        }

        await service.from("tickets").update(ticketPatch).eq("id", wo.ticket_id);

        await service.from("maintenance_remarks").insert({
          ticket_id: wo.ticket_id,
          author_id: user.id,
          body: `[Delegated Visit Submitted — Awaiting Senior Technician Review]\n${combinedFindings}`,
        });

        await recordTicketActivity(service, {
          ticketId: wo.ticket_id,
          activityType: "evidence_submitted",
          message: `${actorName} completed delegated visit and submitted findings/evidence (${evidencePhotos.length} photo(s)). Issue is now AWAITING SENIOR TECHNICIAN REVIEW.`,
          actorId: user.id,
          actorName,
          actorRole: profile.role,
          metadata: {
            work_order_id: workOrderId,
            photo_count: evidencePhotos.length,
            has_incomplete_reason: Boolean(incompleteReason),
          },
        });

        // Notify Senior Technician owner (or delegator)
        const seniorRecipient =
          wo.tickets?.senior_owner_id || wo.delegated_by || wo.tickets?.assignee_id;
        if (seniorRecipient) {
          await createUserNotification(service, {
            orgId: wo.org_id,
            recipientId: seniorRecipient,
            actorId: user.id,
            ticketId: wo.ticket_id,
            workOrderId,
            eventType: "delegated_work_awaiting_review",
            title: `Review Required: ${wo.sites?.name || "Site"}`,
            message: `${actorName} submitted inspection findings & ${evidencePhotos.length} photo(s) for "${wo.tickets?.title || wo.title}". Review and decide next step.`,
          });
        }
      }

      return NextResponse.json({
        success: true,
        message:
          "Findings and evidence submitted. The issue has been sent to the Senior Technician for review and verification.",
      });
    }

    return NextResponse.json({ error: `Unsupported action: ${action}` }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to update delegated work progress" },
      { status: 500 }
    );
  }
}
