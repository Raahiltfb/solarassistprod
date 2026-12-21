import { NextResponse, type NextRequest } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { verifyTicketResolution } from "@/lib/verification-engine";
import { verifyCronSecret } from "@/lib/security/auth-guard";

export async function GET(req: NextRequest) {
  try {
    if (!verifyCronSecret(req)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const sb = createServiceClient();

    const { data: tickets, error: ticketErr } = await sb
      .from("tickets")
      .select(`
        *,
        alerts (
          id,
          code,
          title,
          inverter_id,
          inverters (
            id,
            status,
            last_seen_at,
            serial_number,
            model
          )
        )
      `)
      .eq("status", "resolved")
      .in("verification_status", ["pending", "under_verification"])
      .order("created_at", { ascending: true })
      .limit(50);

    if (ticketErr) throw ticketErr;

    const results = [];

    for (const ticket of tickets || []) {
      const alert = Array.isArray(ticket.alerts) ? ticket.alerts[0] : ticket.alerts;
      const inv = alert?.inverters || null;
      const invId = alert?.inverter_id || ticket.inverter_id || null;

      let postRepairTel: any[] = [];
      let peerTel: any[] = [];

      if (invId) {
        const { data: invStrings } = await sb
          .from("strings")
          .select("id")
          .eq("inverter_id", invId);

        const strIds = (invStrings || []).map((s: any) => s.id);

        if (strIds.length > 0) {
          const { data: stData } = await sb
            .from("string_telemetry")
            .select("*")
            .in("string_id", strIds)
            .order("timestamp", { ascending: false })
            .limit(40);

          postRepairTel = (stData || []).filter((t: any) => {
            if (!t.timestamp || !ticket.resolved_at) return true;
            return new Date(t.timestamp).getTime() >= new Date(ticket.resolved_at).getTime() - 15 * 60 * 1000;
          });

          peerTel = (stData || []).filter((t: any) => (t.current_a || 0) > 0.5);
        }
      }

      const evalResult = verifyTicketResolution({
        ticket: {
          id: ticket.id,
          title: ticket.title,
          description: ticket.description,
          status: ticket.status,
          priority: ticket.priority,
          resolved_at: ticket.resolved_at || ticket.created_at,
          created_at: ticket.created_at,
          reopened_count: ticket.reopened_count || 0,
          verification_status: ticket.verification_status,
        },
        postRepairTelemetry: postRepairTel,
        peerTelemetry: peerTel,
        inverter: inv
          ? {
              id: inv.id,
              status: inv.status,
              last_seen_at: inv.last_seen_at,
              serial_number: inv.serial_number,
            }
          : undefined,
      });

      if (evalResult.verification_status !== ticket.verification_status || evalResult.new_status !== ticket.status) {
        const updateData: any = {
          verification_status: evalResult.verification_status,
          status: evalResult.new_status,
          pre_repair_metric: evalResult.pre_repair_metric,
          post_repair_metric: evalResult.post_repair_metric,
          verification_notes: evalResult.explanation_notes,
          reopened_count: evalResult.reopened_count,
        };

        if (evalResult.is_recovered) {
          updateData.verified_at = new Date().toISOString();
        }
        if (evalResult.new_status === "open") {
          updateData.reopened_at = new Date().toISOString();
          if (evalResult.new_priority) {
            updateData.priority = evalResult.new_priority;
          }
        }

        await sb.from("tickets").update(updateData).eq("id", ticket.id);
      }

      results.push(evalResult);
    }

    return NextResponse.json({
      success: true,
      timestamp: new Date().toISOString(),
      evaluated_count: results.length,
    });
  } catch (err) {
    console.error("[cron/verify-resolutions] Error:", err);
    return NextResponse.json({ success: false, error: "Verification run failed" }, { status: 500 });
  }
}
