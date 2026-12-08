import { createClient } from "@/lib/supabase/server";
import { evaluateActionDecision } from "./decision-engine";
import { getAlarmIntelligence } from "./alarm-intelligence";
import {
  resolveSeniorTechnicianForOrg,
  recordTicketActivity,
  createUserNotification,
} from "./senior-routing";
import { ActionDecisionClass } from "@/lib/types";

export interface AutomationResult {
  alert_id: string;
  ticket_id: string | null;
  work_order_id: string | null;
  decision_class: ActionDecisionClass;
  confidence_pct: number;
  reasoning: string;
  action: "created" | "reused" | "skipped" | "monitored" | "notified";
  reason?: string;
}

const severityToPriority: Record<string, "p1" | "p2" | "p3" | "p4"> = {
  critical: "p1",
  high: "p2",
  medium: "p3",
  low: "p4",
};

/**
 * Idempotent Action Decision Automation Engine:
 * Evaluates Alert -> Runs Decision Classification (MONITOR/NOTIFY/INVESTIGATE/SCHEDULE/DISPATCH/ESCALATE)
 * -> Creates Ticket/Job & assigns nearest technician where pre-authorized.
 */
export async function processAlertAutomation(
  alertId: string,
  clientOverride?: any
): Promise<AutomationResult> {
  const sb = clientOverride || (await createClient());

  // 1. Fetch Alert
  const { data: alert, error: alertErr } = await sb
    .from("alerts")
    .select("*")
    .eq("id", alertId)
    .single();

  if (alertErr || !alert) {
    return {
      alert_id: alertId,
      ticket_id: null,
      work_order_id: null,
      decision_class: "MONITOR",
      confidence_pct: 0,
      reasoning: `Alert not found: ${alertErr?.message || "Unknown error"}`,
      action: "skipped",
      reason: "Alert record not found",
    };
  }

  // 2. Fetch Context: Site, Recent Alerts Count (Recurrence), and Senior Technician Owner (NEVER auto-assign junior technicians)
  const [siteRes, recentAlertsRes, seniorTech] = await Promise.all([
    sb.from("sites").select("*").eq("id", alert.site_id).maybeSingle(),
    sb
      .from("alerts")
      .select("id", { count: "exact", head: true })
      .eq("site_id", alert.site_id)
      .eq("code", alert.code)
      .gte("triggered_at", new Date(Date.now() - 7 * 86400_000).toISOString()),
    resolveSeniorTechnicianForOrg(sb, alert.org_id),
  ]);

  const site = siteRes.data || null;
  const recentAlertsCount = recentAlertsRes.count || 1;

  // 3. Evaluate Decision Engine Logic (all technical issues route to Senior Technician queue)
  const decision = evaluateActionDecision({
    alert,
    site,
    recentAlertsCount,
    availableTechnicians: [],
    techWorkloads: {},
  });

  // Update alert record with decision classification
  await sb
    .from("alerts")
    .update({
      action_decision_class: decision.decision_class,
      decision_confidence_pct: decision.confidence_pct,
      decision_reasoning: decision.reasoning,
    })
    .eq("id", alert.id);

  // If MONITOR or NOTIFY, return early without creating physical tickets/jobs
  if (decision.decision_class === "MONITOR") {
    return {
      alert_id: alertId,
      ticket_id: null,
      work_order_id: null,
      decision_class: decision.decision_class,
      confidence_pct: decision.confidence_pct,
      reasoning: decision.reasoning,
      action: "monitored",
    };
  }

  if (decision.decision_class === "NOTIFY") {
    return {
      alert_id: alertId,
      ticket_id: null,
      work_order_id: null,
      decision_class: decision.decision_class,
      confidence_pct: decision.confidence_pct,
      reasoning: decision.reasoning,
      action: "notified",
    };
  }

  const priority = severityToPriority[alert.severity] || "p3";
  const intelligence = getAlarmIntelligence(alert.alarm_code || alert.code, alert.oem || "solis");

  // 4. Idempotent Ticket Lookup / Creation
  let activeTicket: any = null;
  const { data: existingTicketByAlert } = await sb
    .from("tickets")
    .select("*")
    .eq("alert_id", alert.id)
    .in("status", ["open", "in_progress", "on_hold"])
    .maybeSingle();

  if (existingTicketByAlert) {
    activeTicket = existingTicketByAlert;
  }

  let ticketId = activeTicket?.id || null;
  let isNewTicket = false;

  if (!activeTicket) {
    const needsPhysicalHint =
      decision.decision_class === "DISPATCH_IMMEDIATELY" ||
      decision.decision_class === "ESCALATE";

    const { data: newTicket, error: ticketErr } = await sb
      .from("tickets")
      .insert({
        org_id: alert.org_id,
        site_id: alert.site_id,
        inverter_id: alert.inverter_id || null,
        alert_id: alert.id,
        title: `[${decision.decision_class}] ${alert.title}`,
        description: `Action Decision: ${decision.decision_class} (${decision.confidence_pct}% Confidence)\nReasoning: ${decision.reasoning}\n\n` +
          (intelligence
            ? `OEM Event: ${intelligence.oem_definition}\nRecommended Action: ${intelligence.recommended_action}`
            : `Automated ticket created for alert code ${alert.code}. ${alert.description || ""}`),
        status: "open",
        priority,
        assignee_id: seniorTech?.id || null,
        senior_owner_id: seniorTech?.id || null,
        troubleshooting_stage: "new",
        requires_physical_inspection: needsPhysicalHint,
        severity_level: alert.severity || "medium",
        source: `oem_${alert.oem || "monitoring"}`,
        sla_due_at: new Date(Date.now() + (priority === "p1" ? 4 : priority === "p2" ? 12 : 24) * 3600 * 1000).toISOString(),
      })
      .select()
      .single();

    if (ticketErr) {
      // Concurrency protection: Handle PostgreSQL unique_violation (23505) gracefully
      if (
        ticketErr.code === "23505" ||
        ticketErr.message?.includes("idx_tickets_active_alert_unique") ||
        ticketErr.message?.includes("duplicate key")
      ) {
        const { data: racedTicket } = await sb
          .from("tickets")
          .select("*")
          .eq("alert_id", alert.id)
          .in("status", ["open", "in_progress", "on_hold"])
          .maybeSingle();

        if (racedTicket) {
          activeTicket = racedTicket;
          ticketId = racedTicket.id;
          isNewTicket = false;
        } else {
          return {
            alert_id: alertId,
            ticket_id: null,
            work_order_id: null,
            decision_class: decision.decision_class,
            confidence_pct: decision.confidence_pct,
            reasoning: decision.reasoning,
            action: "skipped",
            reason: `Unique violation caught but active ticket could not be resolved: ${ticketErr.message}`,
          };
        }
      } else {
        return {
          alert_id: alertId,
          ticket_id: null,
          work_order_id: null,
          decision_class: decision.decision_class,
          confidence_pct: decision.confidence_pct,
          reasoning: decision.reasoning,
          action: "skipped",
          reason: `Failed to create ticket: ${ticketErr?.message}`,
        };
      }
    } else if (newTicket) {
      ticketId = newTicket.id;
      isNewTicket = true;

      // Link ticket to alert
      await sb.from("alerts").update({ ticket_id: ticketId }).eq("id", alert.id);

      // Record audit history & notify Senior Technician
      await recordTicketActivity(sb, {
        ticketId,
        activityType: "issue_created",
        message: `Technical issue automatically created from ${(alert.oem || "OEM").toUpperCase()} alert (${alert.alarm_code || alert.code}) and routed to ${seniorTech ? `Senior Technician ${seniorTech.full_name}` : "Senior Technician queue"}.`,
        actorName: "Solar Assist Monitoring",
        actorRole: "system",
        metadata: { oem: alert.oem, code: alert.alarm_code || alert.code, decision_class: decision.decision_class },
      });

      if (seniorTech?.id) {
        await createUserNotification(sb, {
          orgId: alert.org_id,
          recipientId: seniorTech.id,
          ticketId,
          eventType: "senior_issue_assigned",
          title: `[${priority.toUpperCase()}] New Technical Issue: ${site?.name || "Site"}`,
          message: `${alert.title} (${(alert.oem || "OEM").toUpperCase()} · ${alert.alarm_code || alert.code}) has been assigned to your troubleshooting queue.`,
        });
      }
    }
  }

  // Technical troubleshooting issues ALWAYS remain in the Senior Technician's queue until manually delegated.
  // Junior technicians are NEVER auto-dispatched.
  return {
    alert_id: alertId,
    ticket_id: ticketId,
    work_order_id: null,
    decision_class: decision.decision_class,
    confidence_pct: decision.confidence_pct,
    reasoning: decision.reasoning,
    action: isNewTicket ? "created" : "reused",
  };
}

export interface DispatchWorkOrderParams {
  org_id: string;
  site_id: string;
  ticket_id: string;
  technician_id?: string | null;
  title: string;
  description?: string | null;
  type?: string;
  status?: string;
  scheduled_date?: string | null;
  estimated_duration_mins?: number;
}

export interface DispatchWorkOrderResult {
  work_order: any;
  action: "created" | "reused";
  error?: string;
}

/**
 * Concurrency-safe, idempotent work order dispatcher.
 * Handles PostgreSQL unique_violation (23505) on idx_work_orders_active_ticket_unique gracefully,
 * ensuring competing dispatch requests return the existing canonical active work order without duplicate creation.
 */
export async function dispatchWorkOrderSafely(
  params: DispatchWorkOrderParams,
  clientOverride?: any
): Promise<DispatchWorkOrderResult> {
  const sb = clientOverride || (await createClient());

  // 1. Check existing active work order for this ticket
  const { data: existingWO } = await sb
    .from("work_orders")
    .select("*")
    .eq("ticket_id", params.ticket_id)
    .in("status", ["draft", "scheduled", "en_route", "in_progress"])
    .maybeSingle();

  if (existingWO) {
    return {
      work_order: existingWO,
      action: "reused",
    };
  }

  // 2. Attempt insert
  const { data: newWO, error: woErr } = await sb
    .from("work_orders")
    .insert({
      org_id: params.org_id,
      site_id: params.site_id,
      ticket_id: params.ticket_id,
      technician_id: params.technician_id || null,
      title: params.title,
      description: params.description || null,
      type: params.type || "alarm_investigation",
      status: params.status || "scheduled",
      scheduled_date: params.scheduled_date || new Date().toISOString().split("T")[0],
      estimated_duration_mins: params.estimated_duration_mins || 60,
    })
    .select()
    .single();

  if (woErr) {
    // 3. Gracefully catch unique_violation (23505) under concurrency race
    if (
      woErr.code === "23505" ||
      woErr.message?.includes("idx_work_orders_active_ticket_unique") ||
      woErr.message?.includes("duplicate key")
    ) {
      const { data: racedWO } = await sb
        .from("work_orders")
        .select("*")
        .eq("ticket_id", params.ticket_id)
        .in("status", ["draft", "scheduled", "en_route", "in_progress"])
        .maybeSingle();

      if (racedWO) {
        return {
          work_order: racedWO,
          action: "reused",
        };
      }
    }

    return {
      work_order: null,
      action: "reused",
      error: woErr.message,
    };
  }

  return {
    work_order: newWO,
    action: "created",
  };
}

