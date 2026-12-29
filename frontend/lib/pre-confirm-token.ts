import crypto from "crypto";

function getSigningSecret(): string {
  return (
    process.env.PRE_CONFIRM_SECRET ||
    process.env.CRON_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    "solarassist-pre-confirm-fallback"
  );
}

export function createPreConfirmToken(visitId: string, action: "confirm" | "reschedule"): string {
  return crypto
    .createHmac("sha256", getSigningSecret())
    .update(`${visitId}:${action}`)
    .digest("hex")
    .slice(0, 32);
}

export function verifyPreConfirmToken(
  visitId: string,
  action: "confirm" | "reschedule",
  token: string | null | undefined
): boolean {
  if (!token) return false;
  const expected = createPreConfirmToken(visitId, action);
  if (token.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected));
  } catch {
    return false;
  }
}

export function buildWhatsAppPreFlightLink(params: {
  phone?: string | null;
  siteName: string;
  scheduledDate: string;
  confirmUrl: string;
  rescheduleUrl: string;
}): string {
  const cleanPhone = (params.phone || "").replace(/[^0-9]/g, "");
  const normalizedPhone =
    cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;
  const text = [
    `Hello from Solar Assist O&M!`,
    `Our cleaning crew is scheduled for *${params.siteName}* tomorrow (${params.scheduledDate}).`,
    `Please confirm gate & water access in 1 tap:`,
    `Confirm: ${params.confirmUrl}`,
    `Need to reschedule: ${params.rescheduleUrl}`,
  ].join("\n");
  const encoded = encodeURIComponent(text);
  return normalizedPhone
    ? `https://wa.me/${normalizedPhone}?text=${encoded}`
    : `https://wa.me/?text=${encoded}`;
}
