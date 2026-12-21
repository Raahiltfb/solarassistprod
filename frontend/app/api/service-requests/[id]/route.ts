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
      return NextResponse.json({ error: "Invalid service request id" }, { status: 400 });
    }

    const { data: woData, error } = await ctx.service
      .from("work_orders")
      .select(`
        *,
        sites(*),
        tickets(id, title, priority, status, description, alert_id, alerts!tickets_alert_id_fkey(id, code, alarm_code, oem, title, description, severity))
      `)
      .eq("id", id)
      .maybeSingle();

    if (error || !woData) {
      return NextResponse.json({ error: "Service Request Not Found" }, { status: 404 });
    }

    if (ctx.role === "client") {
      if (!canClientAccessSite(ctx, (woData as any).sites)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    } else if (ctx.role === "technician") {
      if (!canAccessOrg(ctx, woData.org_id)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      let authorized = woData.technician_id === ctx.user.id;
      if (!authorized && woData.team_id) {
        const { data: tm } = await ctx.service
          .from("technician_team_members")
          .select("team_id")
          .eq("team_id", woData.team_id)
          .eq("technician_id", ctx.user.id)
          .maybeSingle();
        authorized = Boolean(tm);
      }
      if (!authorized) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    } else {
      if (!canAccessOrg(ctx, woData.org_id)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }

    let assignedTechProfile = null;
    if (woData.technician_id) {
      const cols = ctx.role === "client" ? "id, full_name" : "id, full_name, email, phone";
      const { data: techProf } = await ctx.service
        .from("profiles")
        .select(cols)
        .eq("id", woData.technician_id)
        .maybeSingle();
      assignedTechProfile = techProf;
    }

    const payload = {
      ...woData,
      profiles: assignedTechProfile,
    };

    return NextResponse.json({
      success: true,
      work_order: payload,
      service_request: payload,
    });
  } catch (err) {
    console.error("[api/service-requests/[id]] Error:", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
