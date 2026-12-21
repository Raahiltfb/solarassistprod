import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { canAccessOrg, isValidUuid, requireAuth } from "@/lib/security/auth-guard";

/**
 * DELETE: remove the "Internet Down" label from a site by closing its open
 * connectivity ticket(s). Restricted to authorized org admins/senior technicians.
 */
export async function DELETE(req: Request) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin", "senior_technician"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const { site_id, ticket_id } = await req.json();
    if (!isValidUuid(site_id)) {
      return NextResponse.json({ error: "Valid site_id is required" }, { status: 400 });
    }

    const { data: site } = await ctx.service
      .from("sites")
      .select("id, org_id")
      .eq("id", site_id)
      .maybeSingle();

    if (!site) {
      return NextResponse.json({ error: "Site not found" }, { status: 404 });
    }
    if (!canAccessOrg(ctx, site.org_id)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { data: open, error: fetchErr } = await ctx.service
      .from("tickets")
      .select("id, title, ticket_type, description")
      .eq("site_id", site_id)
      .eq("org_id", site.org_id)
      .not("status", "in", "(resolved,closed)");
    if (fetchErr) {
      console.error("[api/tickets/internet-ack] Fetch error:", fetchErr);
      return NextResponse.json({ error: "Failed to query tickets" }, { status: 500 });
    }

    // Strictly restrict closure to connectivity/internet tickets only
    const ids = (open ?? [])
      .filter((t) => {
        const isConnectivity =
          t.ticket_type === "connectivity" ||
          t.title?.includes("[Internet/WiFi Down]") ||
          t.description?.includes("[Root Cause Classification]: INTERNET OUTAGE");
        if (!isConnectivity) return false;
        return !ticket_id || t.id === ticket_id;
      })
      .map((t) => t.id);

    if (ids.length === 0) return NextResponse.json({ success: true, closed: 0 });

    const { error: updErr } = await ctx.service
      .from("tickets")
      .update({ status: "closed", resolved_at: new Date().toISOString() })
      .in("id", ids)
      .eq("org_id", site.org_id);
    if (updErr) {
      console.error("[api/tickets/internet-ack] Update error:", updErr);
      return NextResponse.json({ error: "Failed to close connectivity ticket" }, { status: 500 });
    }

    revalidatePath("/dashboard");
    revalidatePath("/tickets");
    revalidatePath(`/sites/${site_id}`);

    return NextResponse.json({ success: true, closed: ids.length });
  } catch (err) {
    console.error("[api/tickets/internet-ack] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
