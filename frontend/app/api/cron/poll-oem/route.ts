import { NextResponse, type NextRequest } from "next/server";
import { verifyCronSecret } from "@/lib/security/auth-guard";

/**
 * Cron: poll every OEM integration, normalize into telemetry + alerts tables.
 * Delegates trigger to the Python FastAPI backend `/api/sync` endpoint.
 */
export async function GET(req: NextRequest) {
  if (!verifyCronSecret(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const cronSecret = process.env.CRON_SECRET!.trim();
  const backendUrl = process.env.PYTHON_BACKEND_URL?.trim();
  if (!backendUrl) {
    return NextResponse.json({ error: "Sync backend not configured" }, { status: 503 });
  }

  try {
    const res = await fetch(`${backendUrl}/api/sync`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cronSecret}`,
      },
      body: JSON.stringify({
        trigger_source: "vercel_cron",
      }),
      signal: AbortSignal.timeout(60000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      console.error(`[cron/poll-oem] Backend sync failed (${res.status}):`, errText.slice(0, 500));
      return NextResponse.json({ error: "Sync backend error" }, { status: 502 });
    }

    const data = await res.json();
    return NextResponse.json({ ok: true, backendResponse: data });
  } catch (err) {
    console.error("[cron/poll-oem] Sync communication error:", err);
    return NextResponse.json({ error: "Failed to communicate with sync backend" }, { status: 502 });
  }
}
