import { NextRequest, NextResponse } from "next/server";
import { DEMO_ORG_ID } from "@/lib/demo-seed";
import {
  applyOrgScope,
  canAccessOrg,
  isValidUuid,
  requireAuth,
  resolveWritableOrgId,
  type AuthContext,
} from "@/lib/security/auth-guard";

export const dynamic = "force-dynamic";

const INTERNAL_AUTH_DOMAIN = "solarassist.co.in";
const SUPER_ADMIN_CREATABLE_ROLES = new Set([
  "super_admin",
  "epc_admin",
  "senior_technician",
  "technician",
  "client",
]);
const ADMIN_CREATABLE_ROLES = new Set(["senior_technician", "technician", "client"]);

function sanitizeUsername(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/@.*$/, "")
    .replace(/[^a-z0-9._-]/g, "");
}

/**
 * Verifies whether an admin can manage targetProfile without crossing tenant boundaries.
 * Handles legacy client accounts with org_id = null by checking their assigned sites.
 */
async function canAdminManageTarget(
  ctx: AuthContext,
  targetProfile: { id: string; role: string; org_id: string | null }
): Promise<boolean> {
  // Never allow demo org to touch non-demo org or vice versa
  if (targetProfile.org_id) {
    if (!canAccessOrg(ctx, targetProfile.org_id)) return false;
  } else {
    // targetProfile.org_id is null (e.g., legacy client or super_admin)
    if (ctx.isDemoOrg) return false;
    if (!ctx.isSuperAdmin) {
      if (targetProfile.role !== "client") return false;
      const { data: linkedSites } = await ctx.service
        .from("sites")
        .select("id, org_id")
        .eq("client_id", targetProfile.id);
      const sites = linkedSites ?? [];
      if (sites.length > 0 && !sites.every((s: any) => s.org_id === ctx.orgId)) {
        return false;
      }
    }
  }

  if (
    ctx.role === "epc_admin" &&
    (targetProfile.role === "super_admin" || targetProfile.role === "epc_admin")
  ) {
    return false;
  }

  return true;
}

export async function GET() {
  try {
    const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin"] });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const sitesQ = applyOrgScope(
      ctx.service
        .from("sites")
        .select("id, name, location, service_tier, client_id, cleaning_location_id, capacity_kwp")
        .order("name"),
      ctx
    );
    const locsQ = applyOrgScope(
      ctx.service
        .from("cleaning_locations")
        .select("id, name, address")
        .order("name"),
      ctx
    );
    const teamsQ = applyOrgScope(
      ctx.service
        .from("technician_teams")
        .select("id, name, color_code, is_active")
        .eq("is_active", true)
        .order("name"),
      ctx
    );

    const [sitesRes, locsRes, teamsRes] = await Promise.all([sitesQ, locsQ, teamsQ]);
    const orgSites = sitesRes.data ?? [];
    const orgTeams = teamsRes.data ?? [];
    const teamIds = orgTeams.map((t: any) => t.id);

    // Fetch profiles strictly scoped to caller's org (+ linked clients for non-demo orgs)
    let usersList: any[] = [];
    if (ctx.isDemoOrg) {
      const { data } = await ctx.service
        .from("profiles")
        .select("id, org_id, username, full_name, role, base_address, created_at")
        .eq("org_id", DEMO_ORG_ID)
        .order("created_at", { ascending: false });
      usersList = data ?? [];
    } else if (ctx.isSuperAdmin) {
      const { data } = await ctx.service
        .from("profiles")
        .select("id, org_id, username, full_name, role, base_address, created_at")
        .or(`org_id.is.null,org_id.neq.${DEMO_ORG_ID}`)
        .order("created_at", { ascending: false });
      usersList = data ?? [];
    } else {
      const linkedClientIds = Array.from(
        new Set(orgSites.map((s: any) => s.client_id).filter(Boolean))
      ) as string[];
      const [orgUsersRes, clientUsersRes] = await Promise.all([
        ctx.service
          .from("profiles")
          .select("id, org_id, username, full_name, role, base_address, created_at")
          .eq("org_id", ctx.orgId!)
          .order("created_at", { ascending: false }),
        linkedClientIds.length > 0
          ? ctx.service
              .from("profiles")
              .select("id, org_id, username, full_name, role, base_address, created_at")
              .in("id", linkedClientIds)
              .eq("role", "client")
          : Promise.resolve({ data: [] }),
      ]);
      const merged = new Map<string, any>();
      for (const u of [...(orgUsersRes.data ?? []), ...(clientUsersRes.data ?? [])]) {
        merged.set(u.id, u);
      }
      usersList = Array.from(merged.values());
    }

    const teamMembersRes =
      teamIds.length > 0
        ? await ctx.service
            .from("technician_team_members")
            .select("team_id, technician_id")
            .in("team_id", teamIds)
        : { data: [] };

    return NextResponse.json({
      users: usersList,
      sites: orgSites,
      locations: locsRes.data ?? [],
      teams: orgTeams,
      teamMembers: teamMembersRes.data ?? [],
    });
  } catch (err) {
    console.error("[api/users GET] Error:", err);
    return NextResponse.json({ error: "Failed to load users" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin"] });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const body = await req.json();
    const role = (typeof body.role === "string" ? body.role : "technician").trim();
    const fullName = (typeof body.full_name === "string" ? body.full_name : "").trim();
    const username = sanitizeUsername(typeof body.username === "string" ? body.username : "");
    const password = (typeof body.password === "string" ? body.password : "").trim();
    const baseAddress =
      typeof body.base_address === "string" && body.base_address.trim()
        ? body.base_address.trim()
        : null;
    const siteIds: string[] = Array.isArray(body.site_ids)
      ? body.site_ids.filter((id: any) => isValidUuid(id))
      : [];
    const teamId: string | null = isValidUuid(body.team_id) ? body.team_id : null;

    const allowedRoles = ctx.isSuperAdmin ? SUPER_ADMIN_CREATABLE_ROLES : ADMIN_CREATABLE_ROLES;
    if (!allowedRoles.has(role)) {
      return NextResponse.json(
        {
          error:
            ctx.role === "epc_admin"
              ? "Admins can only create Senior Technician, Technician, and Client accounts."
              : "Invalid role selected",
        },
        { status: 403 }
      );
    }
    if (!fullName || fullName.length < 2) {
      return NextResponse.json({ error: "Full name must be at least 2 characters" }, { status: 400 });
    }
    if (!username || username.length < 2) {
      return NextResponse.json(
        { error: "Username must be at least 2 characters (letters, numbers, ., _, -)" },
        { status: 400 }
      );
    }
    if (password.length < 8) {
      return NextResponse.json(
        { error: "Password must be at least 8 characters" },
        { status: 400 }
      );
    }
    if (role === "client" && siteIds.length === 0) {
      return NextResponse.json(
        { error: "Please select at least one site or location group for this client login" },
        { status: 400 }
      );
    }

    // Validate all requested siteIds belong to the caller's tenant BEFORE creating auth user
    if (role === "client" && siteIds.length > 0) {
      const { data: targetSites } = await ctx.service
        .from("sites")
        .select("id, org_id")
        .in("id", siteIds);
      if (!targetSites || targetSites.length !== siteIds.length) {
        return NextResponse.json({ error: "One or more selected sites do not exist" }, { status: 400 });
      }
      if (!targetSites.every((s: any) => canAccessOrg(ctx, s.org_id))) {
        return NextResponse.json(
          { error: "Forbidden: cannot assign sites outside your organization" },
          { status: 403 }
        );
      }
    }

    // Validate teamId belongs to caller's tenant
    if (role === "technician" && teamId) {
      const { data: targetTeam } = await ctx.service
        .from("technician_teams")
        .select("id, org_id")
        .eq("id", teamId)
        .maybeSingle();
      if (!targetTeam || !canAccessOrg(ctx, targetTeam.org_id)) {
        return NextResponse.json(
          { error: "Forbidden: invalid team for your organization" },
          { status: 403 }
        );
      }
    }

    // Check username uniqueness
    const { data: existingProf } = await ctx.service
      .from("profiles")
      .select("id, username")
      .ilike("username", username)
      .maybeSingle();

    if (existingProf) {
      return NextResponse.json(
        { error: `Username "${username}" is already taken. Please choose another username.` },
        { status: 409 }
      );
    }

    const internalEmail = `${username}@${INTERNAL_AUTH_DOMAIN}`;
    // Non-demo clients keep org_id=null so RLS sites_select (s.org_id = current_org()) never exposes sibling clients
    const orgId =
      role === "super_admin"
        ? null
        : role === "client"
        ? ctx.isDemoOrg
          ? DEMO_ORG_ID
          : null
        : await resolveWritableOrgId(ctx, body.org_id);

    if (role !== "super_admin" && role !== "client" && !orgId) {
      return NextResponse.json(
        { error: "Organization context is required for staff accounts" },
        { status: 400 }
      );
    }

    const { data: authData, error: authErr } = await ctx.service.auth.admin.createUser({
      email: internalEmail,
      password,
      email_confirm: true,
      user_metadata: {
        username,
        full_name: fullName,
        role,
      },
    });

    if (authErr || !authData?.user) {
      return NextResponse.json({ error: "Failed to create auth account" }, { status: 400 });
    }

    const newUserId = authData.user.id;
    const profilePayload: Record<string, any> = {
      id: newUserId,
      org_id: orgId,
      username,
      email: null,
      full_name: fullName,
      role,
    };
    if (role === "technician") {
      profilePayload.base_address = baseAddress;
    }

    const { data: createdProfile, error: profErr } = await ctx.service
      .from("profiles")
      .upsert(profilePayload)
      .select("id, org_id, username, full_name, role, base_address, created_at")
      .single();

    if (profErr) {
      await ctx.service.auth.admin.deleteUser(newUserId).catch(() => null);
      console.error("[api/users POST] Profile error:", profErr);
      return NextResponse.json({ error: "Failed to save user profile" }, { status: 500 });
    }

    let assignedSitesCount = 0;
    if (role === "client" && siteIds.length > 0) {
      const { error: siteErr } = await ctx.service
        .from("sites")
        .update({ client_id: newUserId })
        .in("id", siteIds);

      if (siteErr) {
        console.error("[api/users POST] Site assignment error:", siteErr);
        return NextResponse.json(
          { error: "Login created, but failed to assign sites" },
          { status: 500 }
        );
      }
      assignedSitesCount = siteIds.length;
    }

    if (role === "technician" && teamId) {
      await ctx.service
        .from("technician_team_members")
        .insert({ team_id: teamId, technician_id: newUserId })
        .then(() => null, () => null);
    }

    const roleDisplay =
      role === "client"
        ? "Client"
        : role === "senior_technician"
        ? "Senior Technician"
        : role === "technician"
        ? "Technician"
        : role === "super_admin"
        ? "Super Admin"
        : "Admin";

    return NextResponse.json(
      {
        success: true,
        message: `${roleDisplay} login "${username}" created successfully.`,
        user: createdProfile,
        credentials: {
          username,
          role,
          full_name: fullName,
        },
        assignedSitesCount,
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("[api/users POST] Error:", err);
    return NextResponse.json({ error: "Failed to create user login" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin"] });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const body = await req.json();
    const action = body.action;
    const targetUserId = body.user_id;

    if (!isValidUuid(targetUserId)) {
      return NextResponse.json({ error: "Valid user_id is required" }, { status: 400 });
    }

    const { data: targetProfile } = await ctx.service
      .from("profiles")
      .select("id, role, org_id")
      .eq("id", targetUserId)
      .maybeSingle();

    if (!targetProfile) {
      return NextResponse.json({ error: "Target user not found" }, { status: 404 });
    }

    if (!(await canAdminManageTarget(ctx, targetProfile))) {
      return NextResponse.json(
        { error: "Forbidden: cannot manage accounts outside your organization or authority" },
        { status: 403 }
      );
    }

    if (action === "reset_password") {
      const newPassword = (typeof body.new_password === "string" ? body.new_password : "").trim();
      if (newPassword.length < 8) {
        return NextResponse.json(
          { error: "New password must be at least 8 characters" },
          { status: 400 }
        );
      }

      const { error } = await ctx.service.auth.admin.updateUserById(targetUserId, {
        password: newPassword,
      });

      if (error) {
        return NextResponse.json({ error: "Failed to update password" }, { status: 400 });
      }

      return NextResponse.json({
        success: true,
        message: "Password updated successfully.",
      });
    }

    if (action === "assign_sites") {
      const siteIds: string[] = Array.isArray(body.site_ids)
        ? body.site_ids.filter((id: any) => isValidUuid(id))
        : [];

      if (siteIds.length > 0) {
        const { data: targetSites } = await ctx.service
          .from("sites")
          .select("id, org_id")
          .in("id", siteIds);
        if (!targetSites || targetSites.length !== siteIds.length) {
          return NextResponse.json({ error: "One or more selected sites do not exist" }, { status: 400 });
        }
        if (!targetSites.every((s: any) => canAccessOrg(ctx, s.org_id))) {
          return NextResponse.json(
            { error: "Forbidden: cannot assign sites outside your organization" },
            { status: 403 }
          );
        }
      }

      // Only clear previous site links within caller's tenant scope
      let clearQ = ctx.service.from("sites").update({ client_id: null }).eq("client_id", targetUserId);
      clearQ = applyOrgScope(clearQ, ctx);
      await clearQ;

      if (siteIds.length > 0) {
        const { error: assignErr } = await ctx.service
          .from("sites")
          .update({ client_id: targetUserId })
          .in("id", siteIds);

        if (assignErr) {
          console.error("[api/users PATCH assign_sites] Error:", assignErr);
          return NextResponse.json({ error: "Failed to assign sites" }, { status: 500 });
        }
      }

      return NextResponse.json({
        success: true,
        message: `Assigned ${siteIds.length} ${siteIds.length === 1 ? "site" : "sites"} to client.`,
      });
    }

    if (action === "update_profile") {
      const updates: Record<string, any> = {};
      if (typeof body.full_name === "string" && body.full_name.trim().length >= 2) {
        updates.full_name = body.full_name.trim();
      }
      if (typeof body.base_address === "string") {
        updates.base_address = body.base_address.trim();
      }

      let updatedUsername: string | null = null;
      if (typeof body.username === "string" && body.username.trim().length > 0) {
        const nextUsername = sanitizeUsername(body.username);
        if (!nextUsername || nextUsername.length < 2) {
          return NextResponse.json(
            { error: "Username must be at least 2 characters (letters, numbers, ., _, -)" },
            { status: 400 }
          );
        }

        const { data: conflict } = await ctx.service
          .from("profiles")
          .select("id, username")
          .ilike("username", nextUsername)
          .neq("id", targetUserId)
          .maybeSingle();

        if (conflict) {
          return NextResponse.json(
            { error: `Username "${nextUsername}" is already taken. Please choose another username.` },
            { status: 409 }
          );
        }

        const { data: authUserRes } = await ctx.service.auth.admin.getUserById(targetUserId);
        const existingMeta = authUserRes?.user?.user_metadata ?? {};
        const nextInternalEmail = `${nextUsername}@${INTERNAL_AUTH_DOMAIN}`;

        const { error: authUpdErr } = await ctx.service.auth.admin.updateUserById(targetUserId, {
          email: nextInternalEmail,
          email_confirm: true,
          user_metadata: {
            ...existingMeta,
            username: nextUsername,
            ...(updates.full_name ? { full_name: updates.full_name } : {}),
          },
        });

        if (authUpdErr) {
          return NextResponse.json(
            { error: "Failed to update login username" },
            { status: 400 }
          );
        }

        updates.username = nextUsername;
        updatedUsername = nextUsername;
      }

      if (Object.keys(updates).length > 0) {
        const { error } = await ctx.service
          .from("profiles")
          .update(updates)
          .eq("id", targetUserId);
        if (error) {
          console.error("[api/users PATCH update_profile] Error:", error);
          return NextResponse.json({ error: "Failed to update profile" }, { status: 500 });
        }
      }

      return NextResponse.json({
        success: true,
        username: updatedUsername,
        message: updatedUsername
          ? `Username updated to "${updatedUsername}".`
          : "Profile updated.",
      });
    }

    return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
  } catch (err) {
    console.error("[api/users PATCH] Error:", err);
    return NextResponse.json({ error: "Failed to update user" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin"] });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const { searchParams } = new URL(req.url);
    const targetUserId = searchParams.get("id");

    if (!isValidUuid(targetUserId)) {
      return NextResponse.json({ error: "Valid user ID is required" }, { status: 400 });
    }
    if (targetUserId === ctx.user.id) {
      return NextResponse.json(
        { error: "You cannot delete your own active admin account." },
        { status: 400 }
      );
    }

    const { data: targetProfile } = await ctx.service
      .from("profiles")
      .select("id, role, org_id")
      .eq("id", targetUserId)
      .maybeSingle();

    if (!targetProfile) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    if (!(await canAdminManageTarget(ctx, targetProfile))) {
      return NextResponse.json(
        { error: "Forbidden: cannot delete accounts outside your organization or authority" },
        { status: 403 }
      );
    }

    await Promise.all([
      ctx.service.from("sites").update({ client_id: null }).eq("client_id", targetUserId),
      ctx.service.from("technician_team_members").delete().eq("technician_id", targetUserId),
    ]);

    const { error: delProfErr } = await ctx.service
      .from("profiles")
      .delete()
      .eq("id", targetUserId);

    if (delProfErr) {
      console.error("[api/users DELETE] Error:", delProfErr);
      return NextResponse.json({ error: "Failed to delete user" }, { status: 500 });
    }

    await ctx.service.auth.admin.deleteUser(targetUserId).catch(() => null);

    return NextResponse.json({ success: true, message: "User login deleted." });
  } catch (err) {
    console.error("[api/users DELETE] Error:", err);
    return NextResponse.json({ error: "Failed to delete user" }, { status: 500 });
  }
}
