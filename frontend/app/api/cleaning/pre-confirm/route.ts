import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { canAccessOrg, isValidUuid, requireAuth } from "@/lib/security/auth-guard";
import { verifyPreConfirmToken } from "@/lib/pre-confirm-token";
import { findNextSpilloverBufferDate } from "@/lib/cleaning-scheduler";

export const dynamic = "force-dynamic";

function renderHtmlPage(title: string, heading: string, message: string, tone: "emerald" | "amber" | "rose") {
  const bg = tone === "emerald" ? "#ecfdf5" : tone === "amber" ? "#fffbeb" : "#fff1f2";
  const accent = tone === "emerald" ? "#059669" : tone === "amber" ? "#d97706" : "#e11d48";
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} — Solar Assist</title></head>
<body style="margin:0;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;background:${bg};display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;">
  <div style="max-width:460px;width:100%;background:#fff;border-radius:16px;padding:32px;box-shadow:0 10px 30px rgba(0,0,0,0.08);text-align:center;">
    <div style="display:inline-block;padding:6px 14px;border-radius:999px;background:${bg};color:${accent};font-weight:700;font-size:12px;letter-spacing:0.05em;text-transform:uppercase;margin-bottom:14px;">Solar Assist O&amp;M</div>
    <h1 style="margin:0 0 12px;font-size:22px;color:#0f172a;">${heading}</h1>
    <p style="margin:0;font-size:15px;line-height:1.55;color:#475569;">${message}</p>
  </div>
</body>
</html>`;
  return new NextResponse(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * GET /api/cleaning/pre-confirm?visitId=...&action=confirm|reschedule&token=...
 * One-tap tokenized confirmation link for gate/society contacts.
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const visitId = searchParams.get("visitId") || "";
  const action = searchParams.get("action") as "confirm" | "reschedule" | null;
  const token = searchParams.get("token");

  if (!isValidUuid(visitId) || (action !== "confirm" && action !== "reschedule")) {
    return renderHtmlPage("Invalid Link", "Invalid Confirmation Link", "This cleaning confirmation link is missing required parameters.", "rose");
  }

  if (!verifyPreConfirmToken(visitId, action, token)) {
    return renderHtmlPage("Unauthorized", "Link Expired or Invalid", "This confirmation link could not be verified. Please contact Solar Assist Operations.", "rose");
  }

  const service = createServiceClient();
  const { data: visit } = await service
    .from("cleaning_visits")
    .select("id, scheduled_date, status, sites(name), cleaning_locations(name)")
    .eq("id", visitId)
    .maybeSingle();

  if (!visit) {
    return renderHtmlPage("Not Found", "Cleaning Visit Not Found", "This scheduled cleaning visit no longer exists.", "rose");
  }

  const siteName = (visit as any).cleaning_locations?.name || (visit as any).sites?.name || "your solar site";
  const nowIso = new Date().toISOString();

  if (action === "confirm") {
    await service
      .from("cleaning_visits")
      .update({
        pre_visit_confirmed: true,
        pre_visit_confirmed_at: nowIso,
        updated_at: nowIso,
      })
      .eq("id", visit.id);

    return renderHtmlPage(
      "Confirmed",
      "Gate & Water Access Confirmed",
      `Thank you! Our Solar Assist crew is confirmed for <strong>${siteName}</strong> on <strong>${visit.scheduled_date}</strong>.`,
      "emerald"
    );
  }

  // Reschedule into next Saturday / Spillover Buffer without shifting any other visits
  const nextBufferDate = findNextSpilloverBufferDate(visit.scheduled_date || nowIso.slice(0, 10));
  await service
    .from("cleaning_visits")
    .update({
      pre_visit_confirmed: false,
      scheduled_date: nextBufferDate,
      status: "planned",
      planner_rationale: `Client requested T-24h reschedule -> Auto-moved to Spillover Buffer ${nextBufferDate} (Zero-Domino).`,
      updated_at: nowIso,
    })
    .eq("id", visit.id);

  return renderHtmlPage(
    "Rescheduled",
    "Cleaning Visit Rescheduled",
    `We have moved the cleaning for <strong>${siteName}</strong> to our next spillover window (<strong>${nextBufferDate}</strong>). Our coordinator will follow up if needed.`,
    "amber"
  );
}

/**
 * POST /api/cleaning/pre-confirm
 * Authenticated coordinator endpoint to toggle pre_visit_confirmed or mark confirmed manually.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin", "senior_technician"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const body = await req.json();
    const { visitId, confirmed = true } = body;

    if (!isValidUuid(visitId)) {
      return NextResponse.json({ error: "Valid visitId is required" }, { status: 400 });
    }

    const { data: visit } = await ctx.service
      .from("cleaning_visits")
      .select("id, org_id")
      .eq("id", visitId)
      .maybeSingle();

    if (!visit) {
      return NextResponse.json({ error: "Visit not found" }, { status: 404 });
    }
    if (!canAccessOrg(ctx, visit.org_id)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const nowIso = new Date().toISOString();
    const { error } = await ctx.service
      .from("cleaning_visits")
      .update({
        pre_visit_confirmed: Boolean(confirmed),
        pre_visit_confirmed_at: confirmed ? nowIso : null,
        updated_at: nowIso,
      })
      .eq("id", visit.id);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, visitId: visit.id, pre_visit_confirmed: Boolean(confirmed) });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to update confirmation" }, { status: 500 });
  }
}
