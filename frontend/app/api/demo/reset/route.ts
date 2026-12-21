import { NextResponse } from "next/server";
import { ensureAndResetDemoData } from "@/lib/demo-seed";
import { requireAuth } from "@/lib/security/auth-guard";

export async function POST() {
  try {
    const auth = await requireAuth({ requireOrgForStaff: false });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    // Authoritative DB check: only accounts belonging to DEMO_ORG_ID may reset demo data.
    // Never trust user-modifiable user_metadata.is_demo!
    if (!ctx.isDemoOrg) {
      return NextResponse.json(
        { error: "Demo reset is only available inside a Demo session." },
        { status: 403 }
      );
    }

    await ensureAndResetDemoData(ctx.service);

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("[demo/reset] Error:", err);
    return NextResponse.json(
      { error: "Failed to reset demo data" },
      { status: 500 }
    );
  }
}
