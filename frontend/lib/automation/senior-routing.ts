/**
 * Canonical Senior Technician Routing, Audit Trail & Notification Helpers.
 * Guarantees all new technical troubleshooting issues enter the org's Senior Technician queue
 * and NEVER auto-assign to standard site technicians.
 */

export async function resolveSeniorTechnicianForOrg(
  sb: any,
  orgId: string | null | undefined
): Promise<{ id: string; full_name: string; username: string | null } | null> {
  if (!orgId) return null;

  const { data } = await sb
    .from("profiles")
    .select("id, full_name, username")
    .eq("role", "senior_technician")
    .eq("org_id", orgId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (data) return data;
  return null;
}

export async function recordTicketActivity(
  sb: any,
  params: {
    ticketId: string;
    activityType: string;
    message: string;
    actorId?: string | null;
    actorName?: string | null;
    actorRole?: string | null;
    metadata?: Record<string, any>;
  }
) {
  try {
    await sb.from("ticket_activity").insert({
      ticket_id: params.ticketId,
      activity_type: params.activityType,
      message: params.message,
      created_by: params.actorId || null,
      actor_name: params.actorName || null,
      actor_role: params.actorRole || null,
      metadata: params.metadata || {},
    });
  } catch (err) {
    console.warn("[recordTicketActivity] non-blocking warning:", err);
  }
}

export async function createUserNotification(
  sb: any,
  params: {
    orgId: string;
    recipientId: string;
    actorId?: string | null;
    ticketId?: string | null;
    workOrderId?: string | null;
    eventType: string;
    title: string;
    message: string;
  }
) {
  if (!params.recipientId || !params.orgId) return;
  try {
    await sb.from("user_notifications").insert({
      org_id: params.orgId,
      recipient_id: params.recipientId,
      actor_id: params.actorId || null,
      ticket_id: params.ticketId || null,
      work_order_id: params.workOrderId || null,
      event_type: params.eventType,
      title: params.title,
      message: params.message,
    });
  } catch (err) {
    console.warn("[createUserNotification] non-blocking warning:", err);
  }
}
