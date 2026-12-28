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

    const teamsQ = applyOrgScope(
      ctx.service
        .from("technician_teams")
        .select(
          "id, org_id, name, base_address, color_code, is_active, created_at, technician_team_members(id, team_id, technician_id, profiles(id, username, full_name, role, base_address))"
        )
        .order("name"),
      ctx
    );

    const { data: teams, error } = await teamsQ;
    if (error) {
      console.error("[api/teams GET] Error:", error);
      return NextResponse.json({ error: "Failed to load teams" }, { status: 500 });
    }

    return NextResponse.json({ teams: teams ?? [] });
  } catch (err) {
    console.error("[api/teams GET] Error:", err);
    return NextResponse.json({ error: "Failed to load teams" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin"] });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const body = await req.json();
    const name = (typeof body.name === "string" ? body.name : "").trim();
    const baseAddress =
      typeof body.base_address === "string" && body.base_address.trim()
        ? body.base_address.trim()
        : null;
    const colorCode =
      typeof body.color_code === "string" && /^#[0-9a-fA-F]{3,8}$/.test(body.color_code)
        ? body.color_code
        : "#3b82f6";
    const technicianIds: string[] = Array.isArray(body.technician_ids)
      ? body.technician_ids.filter((id: any) => isValidUuid(id))
      : [];

    const targetOrgId = await resolveWritableOrgId(ctx, body.org_id);
    if (!targetOrgId) {
      return NextResponse.json({ error: "Organization context is required" }, { status: 400 });
    }

    if (!name || name.length < 2) {
      return NextResponse.json({ error: "Team name must be at least 2 characters" }, { status: 400 });
    }

    if (technicianIds.length > 0) {
      const { data: techs } = await ctx.service
        .from("profiles")
        .select("id, org_id")
        .in("id", technicianIds);
      if (!techs || !techs.every((t: any) => canAccessOrg(ctx, t.org_id))) {
        return NextResponse.json(
          { error: "Forbidden: cannot assign technicians outside your organization" },
          { status: 403 }
        );
      }
    }

    const { data: newTeam, error: teamErr } = await ctx.service
      .from("technician_teams")
      .insert({
        org_id: targetOrgId,
        name,
        base_address: baseAddress,
        color_code: colorCode,
        is_active: true,
      })
      .select()
      .single();

    if (teamErr || !newTeam) {
      console.error("[api/teams POST] Error:", teamErr);
      return NextResponse.json({ error: "Failed to create team" }, { status: 500 });
    }

    if (technicianIds.length > 0) {
      const inserts = technicianIds.map((tId) => ({
        team_id: newTeam.id,
        technician_id: tId,
      }));
      await ctx.service.from("technician_team_members").insert(inserts);
    }

    return NextResponse.json(
      {
        success: true,
        message: `Team "${name}" created successfully`,
        team: newTeam,
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("[api/teams POST] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin"] });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const body = await req.json();
    const teamId = body.team_id;
    const technicianIds: string[] = Array.isArray(body.technician_ids)
      ? body.technician_ids.filter((id: any) => isValidUuid(id))
      : [];

    if (!isValidUuid(teamId)) {
      return NextResponse.json({ error: "Valid team_id is required" }, { status: 400 });
    }

    const { data: team } = await ctx.service
      .from("technician_teams")
      .select("id, org_id")
      .eq("id", teamId)
      .maybeSingle();

    if (!team) {
      return NextResponse.json({ error: "Team not found" }, { status: 404 });
    }
    if (!canAccessOrg(ctx, team.org_id)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    if (technicianIds.length > 0) {
      const { data: techs } = await ctx.service
        .from("profiles")
        .select("id, org_id")
        .in("id", technicianIds);
      if (!techs || !techs.every((t: any) => canAccessOrg(ctx, t.org_id))) {
        return NextResponse.json(
          { error: "Forbidden: cannot assign technicians outside your organization" },
          { status: 403 }
        );
      }
    }

    await ctx.service.from("technician_team_members").delete().eq("team_id", teamId);

    if (technicianIds.length > 0) {
      const inserts = technicianIds.map((tId) => ({
        team_id: teamId,
        technician_id: tId,
      }));
      const { error: insErr } = await ctx.service.from("technician_team_members").insert(inserts);
      if (insErr) {
        console.error("[api/teams PUT] Insert error:", insErr);
        return NextResponse.json({ error: "Failed to update team members" }, { status: 500 });
      }
    }

    return NextResponse.json({ success: true, message: "Team members updated" });
  } catch (err) {
    console.error("[api/teams PUT] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin"] });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const { searchParams } = new URL(req.url);
    const teamId = searchParams.get("id");

    if (!isValidUuid(teamId)) {
      return NextResponse.json({ error: "Valid Team ID is required" }, { status: 400 });
    }

    const { data: team } = await ctx.service
      .from("technician_teams")
      .select("id, org_id")
      .eq("id", teamId)
      .maybeSingle();

    if (!team) {
      return NextResponse.json({ error: "Team not found" }, { status: 404 });
    }
    if (!canAccessOrg(ctx, team.org_id)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    await ctx.service.from("technician_team_members").delete().eq("team_id", teamId);
    await ctx.service
      .from("cleaning_visits")
      .update({ assigned_team_id: null })
      .eq("assigned_team_id", teamId)
      .eq("org_id", team.org_id);
    await ctx.service
      .from("work_orders")
      .update({ team_id: null })
      .eq("team_id", teamId)
      .eq("org_id", team.org_id);

    const { error: delErr } = await ctx.service
      .from("technician_teams")
      .delete()
      .eq("id", teamId)
      .eq("org_id", team.org_id);

    if (delErr) {
      console.error("[api/teams DELETE] Error:", delErr);
      return NextResponse.json({ error: "Failed to delete team" }, { status: 500 });
    }

    return NextResponse.json({ success: true, message: "Team deleted successfully" });
  } catch (err) {
    console.error("[api/teams DELETE] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
