import { NextResponse } from "next/server";
import { canAccessOrg, canClientAccessSite, isValidUuid, requireAuth } from "@/lib/security/auth-guard";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireAuth();
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const { id } = await params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ error: "Invalid ticket id" }, { status: 400 });
    }

    const { data: ticketData, error } = await ctx.service
      .from("tickets")
      .select(`
        *,
        organizations(name),
        sites(id, name, org_id, client_id, client_org_id),
        alerts!tickets_alert_id_fkey(id, title, code, alarm_code, oem, description)
      `)
      .eq("id", id)
      .maybeSingle();

    if (error || !ticketData) {
      return NextResponse.json({ error: "Ticket Not Found" }, { status: 404 });
    }

    const site = (ticketData as any).sites;
    if (ctx.role === "client") {
      if (!canClientAccessSite(ctx, site)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    } else if (ctx.role === "technician") {
      if (!canAccessOrg(ctx, ticketData.org_id)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      const isDirectlyAssigned =
        ticketData.assignee_id === ctx.user.id ||
        ticketData.delegated_technician_id === ctx.user.id;
      if (!isDirectlyAssigned) {
        const { data: linkedWo } = await ctx.service
          .from("work_orders")
          .select("id")
          .eq("ticket_id", id)
          .eq("technician_id", ctx.user.id)
          .limit(1)
          .maybeSingle();
        if (!linkedWo) {
          return NextResponse.json({ error: "Forbidden" }, { status: 403 });
        }
      }
    } else {
      if (!canAccessOrg(ctx, ticketData.org_id)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }

    let assigneeProfile = null;
    if (ticketData.assignee_id) {
      const cols = ctx.role === "client" ? "id, full_name" : "id, full_name, email, phone";
      const { data: profData } = await ctx.service
        .from("profiles")
        .select(cols)
        .eq("id", ticketData.assignee_id)
        .maybeSingle();
      assigneeProfile = profData;
    }

    return NextResponse.json({
      success: true,
      ticket: {
        ...ticketData,
        profiles: assigneeProfile,
      },
    });
  } catch (err) {
    console.error("[api/tickets/[id]] Error:", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
