import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/security/auth-guard";
import { fetchCleaningOverviewData } from "@/lib/cleaning-overview-data";

export const dynamic = "force-dynamic";

/**
 * Fast, tenant-scoped Cleaning Operations Overview API.
 * Enforces strict org + Demo Org isolation via requireAuth() + fetchCleaningOverviewData().
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin", "senior_technician"],
    });
    if (auth.error) return auth.error;

    const rawCycle = req.nextUrl.searchParams.get("cycle_period");
    const payload = await fetchCleaningOverviewData(auth.ctx, rawCycle);

    return NextResponse.json(payload, {
      status: 200,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (err) {
    console.error("[api/cleaning/overview GET] Error:", err);
    return NextResponse.json(
      { error: "Failed to load cleaning overview" },
      { status: 500 }
    );
  }
}
