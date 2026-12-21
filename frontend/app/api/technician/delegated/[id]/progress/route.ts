import { NextResponse } from "next/server";
import {
  recordTicketActivity,
  createUserNotification,
} from "@/lib/automation/senior-routing";
import {
  canAccessOrg,
  isValidUuid,
  requireAuth,
  sanitizeHttpUrlList,
} from "@/lib/security/auth-guard";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin", "senior_technician", "technician"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const { id: workOrderId } = await params;
    if (!isValidUuid(workOrderId)) {
      return NextResponse.json({ error: "Invalid work order id" }, { status: 400 });
    }

    const { data: wo } = await ctx.service
      .from("work_orders")
      .select("*, sites(id, name), tickets(id, title, senior_owner_id, assignee_id, org_id)")
      .eq("id", workOrderId)
      .maybeSingle();

    if (!wo) {
      return NextResponse.json({ error: "Delegated job not found" }, { status: 404 });
    }

    // Strict tenant isolation for ALL roles (including epc_admin and senior_technician!)
    if (!canAccessOrg(ctx, wo.org_id)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    if (wo.type === "cleaning") {
      return NextResponse.json(
        { error: "Use the cleaning logging workflow for cleaning visits." },
        { status: 400 }
      );
    }

    const isAssignedTech = wo.technician_id === ctx.user.id;
    const isPrivileged = ["super_admin", "epc_admin", "senior_technician"].includes(ctx.role);

    if (!isAssignedTech && !isPrivileged) {
      return NextResponse.json(
        { error: "Forbidden: You can only update technical jobs delegated to you." },
        { status: 403 }
      );
    }

    const body = await req.json();
    const action = String(body.action || "").trim();
    const nowIso = new Date().toISOString();
    const actorName = ctx.profile.full_name || ctx.profile.username || "Site Technician";

    if (action === "accept") {
      const { error } = await ctx.service
        .from("work_orders")
        .update({
          accepted_at: nowIso,
          updated_at: nowIso,
        })
        .eq("id", workOrderId)
        .eq("org_id", wo.org_id);

      if (error) {
        console.error("[delegated/progress accept] Error:", error);
        return NextResponse.json({ error: "Failed to accept assignment" }, { status: 500 });
      }

      if (wo.ticket_id) {
        await recordTicketActivity(ctx.service, {
          ticketId: wo.ticket_id,
          activityType: "work_accepted",
          message: `Delegated visit accepted by ${actorName}.`,
          actorId: ctx.user.id,
          actorName,
          actorRole: ctx.profile.role,
          metadata: { work_order_id: workOrderId },
        });
      }

      return NextResponse.json({ success: true, message: "Delegated assignment accepted." });
    }

    if (action === "start_visit") {
      const { error } = await ctx.service
        .from("work_orders")
        .update({
          status: "in_progress",
          accepted_at: wo.accepted_at || nowIso,
          check_in_at: nowIso,
          updated_at: nowIso,
        })
        .eq("id", workOrderId)
        .eq("org_id", wo.org_id);

      if (error) {
        console.error("[delegated/progress start_visit] Error:", error);
        return NextResponse.json({ error: "Failed to start visit" }, { status: 500 });
      }

      if (wo.ticket_id) {
        await ctx.service
          .from("tickets")
          .update({
            status: "in_progress",
            troubleshooting_stage: "visit_in_progress",
          })
          .eq("id", wo.ticket_id)
          .eq("org_id", wo.org_id);

        await recordTicketActivity(ctx.service, {
          ticketId: wo.ticket_id,
          activityType: "visit_started",
          message: `Site inspection/work started by ${actorName}.`,
          actorId: ctx.user.id,
          actorName,
          actorRole: ctx.profile.role,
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
      // Sanitize evidence URLs — allows authorized media paths & safe http/https, blocks cross-org paths & XSS
      const evidencePhotos = sanitizeHttpUrlList(body.evidence_photos, ctx);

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

      const { error: woErr } = await ctx.service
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
        .eq("id", workOrderId)
        .eq("org_id", wo.org_id);

      if (woErr) {
        console.error("[delegated/progress submit_evidence] Error:", woErr);
        return NextResponse.json({ error: "Failed to submit evidence" }, { status: 500 });
      }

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

        await ctx.service
          .from("tickets")
          .update(ticketPatch)
          .eq("id", wo.ticket_id)
          .eq("org_id", wo.org_id);

        await ctx.service.from("maintenance_remarks").insert({
          ticket_id: wo.ticket_id,
          author_id: ctx.user.id,
          body: `[Delegated Visit Submitted — Awaiting Senior Technician Review]\n${combinedFindings}`,
        });

        await recordTicketActivity(ctx.service, {
          ticketId: wo.ticket_id,
          activityType: "evidence_submitted",
          message: `${actorName} completed delegated visit and submitted findings/evidence (${evidencePhotos.length} photo(s)). Issue is now AWAITING SENIOR TECHNICIAN REVIEW.`,
          actorId: ctx.user.id,
          actorName,
          actorRole: ctx.profile.role,
          metadata: {
            work_order_id: workOrderId,
            photo_count: evidencePhotos.length,
            has_incomplete_reason: Boolean(incompleteReason),
          },
        });

        const seniorRecipient =
          wo.tickets?.senior_owner_id || wo.delegated_by || wo.tickets?.assignee_id;
        if (seniorRecipient) {
          await createUserNotification(ctx.service, {
            orgId: wo.org_id,
            recipientId: seniorRecipient,
            actorId: ctx.user.id,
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
  } catch (err) {
    console.error("[delegated/progress] Error:", err);
    return NextResponse.json(
      { error: "Failed to update delegated work progress" },
      { status: 500 }
    );
  }
}
