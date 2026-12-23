import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/security/auth-guard";
import { computeDirectorsViewPayload } from "@/lib/directors-view-server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin", "senior_technician"],
    });
    if (auth.error) return auth.error;

    const sp = req.nextUrl.searchParams;
    const payload = await computeDirectorsViewPayload(auth.ctx, {
      preset: sp.get("preset"),
      start: sp.get("start"),
      end: sp.get("end"),
      compare: sp.get("compare"),
    });

    return NextResponse.json(payload, {
      status: 200,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (err: any) {
    console.error("[directors-view] fatal error:", err);
    return NextResponse.json(
      { error: err?.message || "Failed to load Director's View analytics." },
      { status: 500 }
    );
  }
}
