import { NextRequest, NextResponse } from "next/server";
import {
  applyOrgScope,
  canAccessOrg,
  isValidUuid,
  requireAuth,
  resolveWritableOrgId,
} from "@/lib/security/auth-guard";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin", "senior_technician", "technician"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const profilesQ = applyOrgScope(
      ctx.service
        .from("profiles")
        .select("id, username, full_name, role, org_id, base_address, created_at")
        .eq("role", "technician")
        .order("full_name"),
      ctx
    );

    const teamsQ = applyOrgScope(
      ctx.service
        .from("technician_teams")
        .select("id, name, color_code, is_active"),
      ctx
    );

    const [profilesRes, teamsRes] = await Promise.all([profilesQ, teamsQ]);
    const teamIds = (teamsRes.data ?? []).map((t: any) => t.id);

    const membersRes =
      teamIds.length > 0
        ? await ctx.service
            .from("technician_team_members")
            .select("id, team_id, technician_id")
            .in("team_id", teamIds)
        : { data: [] };

    const teamMap = new Map<string, any>();
    (teamsRes.data ?? []).forEach((t: any) => teamMap.set(t.id, t));

    const techTeamMap = new Map<string, any>();
    (membersRes.data ?? []).forEach((m: any) => {
      const team = teamMap.get(m.team_id);
      if (team) {
        techTeamMap.set(m.technician_id, team);
      }
    });

    const technicians = (profilesRes.data ?? []).map((p: any) => ({
      ...p,
      assigned_team: techTeamMap.get(p.id) || null,
    }));

    return NextResponse.json({ technicians });
  } catch (err) {
    console.error("[api/technicians GET] Error:", err);
    return NextResponse.json({ error: "Failed to load technicians" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const body = await req.json();
    const fullName = typeof body.full_name === "string"
      ? body.full_name.trim()
      : typeof body.name === "string"
      ? body.name.trim()
      : "";
    const rawUsername = (typeof body.username === "string" ? body.username : "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, "");
    const phone = typeof body.phone === "string" ? body.phone.trim() : "";
    const password = typeof body.password === "string" ? body.password.trim() : "";
    const baseAddress =
      typeof body.base_address === "string" && body.base_address.trim()
        ? body.base_address.trim()
        : null;

    const targetOrgId = await resolveWritableOrgId(ctx, body.org_id);
    if (!targetOrgId) {
      return NextResponse.json(
        { error: "Organization context is required to create technicians" },
        { status: 400 }
      );
    }

    if (!fullName || fullName.length < 2) {
      return NextResponse.json({ error: "Full name must be at least 2 characters" }, { status: 400 });
    }

    if (!rawUsername || rawUsername.length < 2) {
      return NextResponse.json(
        { error: "A valid username (min 2 characters) is required" },
        { status: 400 }
      );
    }

    if (password.length < 8) {
      return NextResponse.json(
        { error: "A password of at least 8 characters is required" },
        { status: 400 }
      );
    }

    // Check username collision upfront and NEVER overwrite existing accounts
    const { data: existingProf } = await ctx.service
      .from("profiles")
      .select("id")
      .ilike("username", rawUsername)
      .maybeSingle();

    if (existingProf) {
      return NextResponse.json(
        { error: `Username "${rawUsername}" already exists` },
        { status: 409 }
      );
    }

    const internalAuthEmail = `${rawUsername}@solarassist.co.in`;
    const { data: authData, error: authErr } = await ctx.service.auth.admin.createUser({
      email: internalAuthEmail,
      password,
      email_confirm: true,
      user_metadata: {
        username: rawUsername,
        full_name: fullName,
        role: "technician",
        phone,
      },
    });

    if (authErr || !authData?.user) {
      const isConflict =
        authErr?.message?.toLowerCase().includes("already registered") ||
        authErr?.message?.toLowerCase().includes("unique constraint");
      return NextResponse.json(
        { error: isConflict ? `Username "${rawUsername}" already exists` : "Failed to create technician login" },
        { status: isConflict ? 409 : 400 }
      );
    }

    const userId = authData.user.id;
    const { data: profile, error: profErr } = await ctx.service
      .from("profiles")
      .upsert({
        id: userId,
        org_id: targetOrgId,
        username: rawUsername,
        email: null,
        full_name: fullName,
        role: "technician",
        base_address: baseAddress,
        updated_at: new Date().toISOString(),
      })
      .select("id, org_id, username, full_name, role, base_address, created_at")
      .single();

    if (profErr) {
      await ctx.service.auth.admin.deleteUser(userId).catch(() => null);
      console.error("[api/technicians POST] Profile upsert error:", profErr);
      return NextResponse.json({ error: "Failed to create technician profile" }, { status: 500 });
    }

    return NextResponse.json(
      {
        success: true,
        message: `Technician ${fullName} created successfully`,
        technician: profile,
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("[api/technicians POST] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const { searchParams } = new URL(req.url);
    const techId = searchParams.get("id");

    if (!isValidUuid(techId)) {
      return NextResponse.json({ error: "Valid technician ID is required" }, { status: 400 });
    }

    if (techId === ctx.user.id) {
      return NextResponse.json({ error: "Cannot delete your own account" }, { status: 400 });
    }

    const { data: targetProfile } = await ctx.service
      .from("profiles")
      .select("id, role, org_id")
      .eq("id", techId)
      .maybeSingle();

    if (!targetProfile) {
      return NextResponse.json({ error: "Technician not found" }, { status: 404 });
    }

    // Strict role & tenant isolation: only technicians within the caller's organization may be deleted here
    if (targetProfile.role !== "technician") {
      return NextResponse.json(
        { error: "Forbidden: target account is not a technician" },
        { status: 403 }
      );
    }

    if (!canAccessOrg(ctx, targetProfile.org_id)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    await ctx.service.from("technician_team_members").delete().eq("technician_id", techId);

    const { error: delProfErr } = await ctx.service.from("profiles").delete().eq("id", techId);
    if (delProfErr) {
      console.error("[api/technicians DELETE] Error:", delProfErr);
      return NextResponse.json({ error: "Failed to delete technician" }, { status: 500 });
    }

    await ctx.service.auth.admin.deleteUser(techId).catch(() => null);

    return NextResponse.json({ success: true, message: "Technician removed" });
  } catch (err) {
    console.error("[api/technicians DELETE] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
