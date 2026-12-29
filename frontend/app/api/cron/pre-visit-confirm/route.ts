import { NextResponse, type NextRequest } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { sendEmail } from "@/lib/integrations/resend";
import { verifyCronSecret } from "@/lib/security/auth-guard";
import { DEMO_ORG_ID } from "@/lib/demo-seed";
import { buildWhatsAppPreFlightLink, createPreConfirmToken } from "@/lib/pre-confirm-token";

export const dynamic = "force-dynamic";

/**
 * Daily T-24h Pre-Flight Confirmation Cron (10:30 UTC / 4:00 PM IST).
 * Scans tomorrow's IST scheduled cleaning visits and sends tokenized 1-tap confirmation links
 * via Email and optional WhatsApp webhook (WHATSAPP_WEBHOOK_URL).
 */
export async function GET(req: NextRequest) {
  if (!verifyCronSecret(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const service = createServiceClient();
  const IST_OFFSET_MS = 5.5 * 3600_000;
  const tomorrowIstStr = new Date(Date.now() + IST_OFFSET_MS + 86400_000).toISOString().slice(0, 10);
  const baseUrl = (process.env.NEXT_PUBLIC_APP_URL || "https://app.solarassist.co.in").replace(/\/$/, "");

  const { data: visits, error } = await service
    .from("cleaning_visits")
    .select(
      "id, org_id, site_id, cleaning_location_id, scheduled_date, status, pre_visit_confirmed, sites(id, name, client_id, gate_contact_name, gate_contact_phone), cleaning_locations(id, name, approver_client_id, gate_contact_name, gate_contact_phone)"
    )
    .eq("scheduled_date", tomorrowIstStr)
    .neq("org_id", DEMO_ORG_ID)
    .eq("pre_visit_confirmed", false)
    .in("status", ["planned", "approved", "published"]);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const whatsappWebhookUrl = process.env.WHATSAPP_WEBHOOK_URL || null;
  let notifiedCount = 0;
  const dispatches: Array<{ visitId: string; siteName: string; whatsappUrl: string }> = [];

  for (const v of visits ?? []) {
    const loc = (v as any).cleaning_locations;
    const site = (v as any).sites;
    const siteName = loc?.name || site?.name || "Solar Site";
    const gatePhone = loc?.gate_contact_phone || site?.gate_contact_phone || null;
    const gateName = loc?.gate_contact_name || site?.gate_contact_name || "Site Coordinator";

    const confirmToken = createPreConfirmToken(v.id, "confirm");
    const rescheduleToken = createPreConfirmToken(v.id, "reschedule");
    const confirmUrl = `${baseUrl}/api/cleaning/pre-confirm?visitId=${v.id}&action=confirm&token=${confirmToken}`;
    const rescheduleUrl = `${baseUrl}/api/cleaning/pre-confirm?visitId=${v.id}&action=reschedule&token=${rescheduleToken}`;
    const whatsappUrl = buildWhatsAppPreFlightLink({
      phone: gatePhone,
      siteName,
      scheduledDate: tomorrowIstStr,
      confirmUrl,
      rescheduleUrl,
    });

    dispatches.push({ visitId: v.id, siteName, whatsappUrl });

    // 1. Send email to linked client contact (if any)
    const clientProfileId = loc?.approver_client_id || site?.client_id || null;
    if (clientProfileId) {
      const { data: clientProf } = await service
        .from("profiles")
        .select("email")
        .eq("id", clientProfileId)
        .maybeSingle();

      if (clientProf?.email) {
        await sendEmail({
          to: [clientProf.email],
          subject: `Confirm Tomorrow's Solar Cleaning — ${siteName} (${tomorrowIstStr})`,
          html: `
            <div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#0f172a;">
              <h2 style="margin:0 0 12px;">Solar Cleaning Scheduled Tomorrow</h2>
              <p>Hello ${gateName},</p>
              <p>Our Solar Assist crew is scheduled to clean <strong>${siteName}</strong> tomorrow (<strong>${tomorrowIstStr}</strong>).</p>
              <p>Please confirm gate &amp; water access in one tap:</p>
              <p style="margin:20px 0;">
                <a href="${confirmUrl}" style="display:inline-block;background:#059669;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600;margin-right:10px;">Confirm Gate &amp; Water Access</a>
                <a href="${rescheduleUrl}" style="display:inline-block;background:#f59e0b;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600;">Request Reschedule</a>
              </p>
            </div>
          `,
        });
      }
    }

    // 2. Optional WhatsApp webhook dispatch if configured
    if (whatsappWebhookUrl && gatePhone) {
      try {
        await fetch(whatsappWebhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            event: "cleaning_pre_flight_t24h",
            visit_id: v.id,
            site_name: siteName,
            scheduled_date: tomorrowIstStr,
            gate_contact_name: gateName,
            gate_contact_phone: gatePhone,
            confirm_url: confirmUrl,
            reschedule_url: rescheduleUrl,
            whatsapp_deep_link: whatsappUrl,
          }),
          signal: AbortSignal.timeout(5000),
        });
      } catch (whErr) {
        console.warn("[cron/pre-visit-confirm] WhatsApp webhook error:", whErr);
      }
    }

    notifiedCount++;
  }

  return NextResponse.json({
    ok: true,
    tomorrowIstStr,
    notifiedCount,
    dispatches,
  });
}
