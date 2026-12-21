import { NextResponse } from "next/server";
import { processAlertAutomation } from "@/lib/automation/engine";
import { canAccessOrg, isValidUuid, requireAuth } from "@/lib/security/auth-guard";

export async function POST(req: Request) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin", "senior_technician"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const body = await req.json();
    const { alert_id } = body;

    if (!isValidUuid(alert_id)) {
      return NextResponse.json(
        { error: "Valid alert_id is required" },
        { status: 400 }
      );
    }

    const { data: alert } = await ctx.service
      .from("alerts")
      .select("id, org_id")
      .eq("id", alert_id)
      .maybeSingle();

    if (!alert) {
      return NextResponse.json({ error: "Alert not found" }, { status: 404 });
    }
    if (!canAccessOrg(ctx, alert.org_id)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const result = await processAlertAutomation(alert_id);
    return NextResponse.json(result);
  } catch (err) {
    console.error("[api/automation/process-alert] Error:", err);
    return NextResponse.json(
      { error: "Automation server error" },
      { status: 500 }
    );
  }
}
