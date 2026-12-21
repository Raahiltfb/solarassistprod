import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { checkRateLimit, getClientIp, requireAuth } from "@/lib/security/auth-guard";

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req);
    const limit = checkRateLimit(`chgpw:${ip}`, 10, 15 * 60 * 1000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: "Too many password change attempts. Please try again later." },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } }
      );
    }

    const auth = await requireAuth({ requireOrgForStaff: false });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    // Prevent shared demo accounts from locking out the demo environment
    if (ctx.isDemoOrg) {
      return NextResponse.json(
        { error: "Password changes are disabled for demo accounts." },
        { status: 403 }
      );
    }

    const body = await req.json();
    const { newPassword, currentPassword } = body;

    if (!newPassword || typeof newPassword !== "string") {
      return NextResponse.json(
        { error: "New password is required." },
        { status: 400 }
      );
    }

    const trimmedPassword = newPassword.trim();
    if (trimmedPassword.length < 8) {
      return NextResponse.json(
        { error: "Password must be at least 8 characters long." },
        { status: 400 }
      );
    }

    const sb = await createClient();

    // If currentPassword is supplied by the form, verify it before allowing password change
    if (typeof currentPassword === "string" && currentPassword.length > 0 && ctx.user.email) {
      const { error: verifyErr } = await sb.auth.signInWithPassword({
        email: ctx.user.email,
        password: currentPassword,
      });
      if (verifyErr) {
        return NextResponse.json(
          { error: "Current password is incorrect." },
          { status: 400 }
        );
      }
    }

    const { error: updateError } = await ctx.service.auth.admin.updateUserById(
      ctx.user.id,
      { password: trimmedPassword }
    );

    if (updateError) {
      return NextResponse.json(
        { error: "Failed to update password." },
        { status: 400 }
      );
    }

    // Refresh current user session
    await sb.auth.updateUser({ password: trimmedPassword }).catch(() => {});

    return NextResponse.json({
      success: true,
      message: "Password updated successfully.",
    });
  } catch (err) {
    console.error("[auth/change-password] Error:", err);
    return NextResponse.json(
      { error: "Internal server error occurred." },
      { status: 500 }
    );
  }
}
