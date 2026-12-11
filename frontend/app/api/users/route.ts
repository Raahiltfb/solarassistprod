import { NextRequest, NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { DEMO_ORG_ID } from "@/lib/demo-seed";

export const dynamic = "force-dynamic";

const INTERNAL_AUTH_DOMAIN = "solarassist.co.in";
const DEFAULT_ORG_ID = "ac763745-aed5-469d-9956-459fb00a337e";
const SUPER_ADMIN_CREATABLE_ROLES = new Set([
  "super_admin",
  "epc_admin",
  "senior_technician",
  "technician",
  "client",
]);
const ADMIN_CREATABLE_ROLES = new Set(["senior_technician", "technician", "client"]);

async function requireAdmin() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();

  if (!user) {
    return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }

  const service = createServiceClient();
  const { data: profile } = await service
    .from("profiles")
    .select("id, role, org_id")
    .eq("id", user.id)
    .single();

  if (!profile || (profile.role !== "super_admin" && profile.role !== "epc_admin")) {
    return {
      error: NextResponse.json(
        { error: "Forbidden: Admin privileges required" },
        { status: 403 }
      ),
    };
  }

  return { user, profile, service };
}

function sanitizeUsername(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/@.*$/, "")
    .replace(/[^a-z0-9._-]/g, "");
}

export async function GET() {
  try {
    const auth = await requireAdmin();
    if ("error" in auth) return auth.error;
    const { profile, service } = auth;

    const isDemoOrg = profile.org_id === DEMO_ORG_ID;
    const scopeOrg = (q: any) =>
      isDemoOrg
        ? q.eq("org_id", DEMO_ORG_ID)
        : q.or(`org_id.is.null,org_id.neq.${DEMO_ORG_ID}`);

    const [profilesRes, sitesRes, locsRes, teamsRes, teamMembersRes] = await Promise.all([
      scopeOrg(
        service
          .from("profiles")
          .select("id, org_id, username, full_name, role, base_address, created_at")
          .order("created_at", { ascending: false })
      ),
      scopeOrg(
        service
          .from("sites")
          .select("id, name, location, service_tier, client_id, cleaning_location_id, capacity_kwp")
          .order("name")
      ),
      scopeOrg(
        service
          .from("cleaning_locations")
          .select("id, name, address")
          .order("name")
      ),
      scopeOrg(
        service
          .from("technician_teams")
          .select("id, name, color_code, is_active")
          .eq("is_active", true)
          .order("name")
      ),
      service
        .from("technician_team_members")
        .select("team_id, technician_id"),
    ]);

    return NextResponse.json({
      users: profilesRes.data ?? [],
      sites: sitesRes.data ?? [],
      locations: locsRes.data ?? [],
      teams: teamsRes.data ?? [],
      teamMembers: teamMembersRes.data ?? [],
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to load users" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin();
    if ("error" in auth) return auth.error;
    const { profile: adminProfile, service } = auth;

    const body = await req.json();
    const role = (body.role || "technician").trim();
    const fullName = (body.full_name || "").trim();
    const username = sanitizeUsername(body.username || "");
    const password = (body.password || "").trim() || "SolarAssist@1234";
    const baseAddress = typeof body.base_address === "string" && body.base_address.trim() ? body.base_address.trim() : null;
    const siteIds: string[] = Array.isArray(body.site_ids)
      ? body.site_ids.filter((id: any) => typeof id === "string" && id.trim().length > 0)
      : [];
    const teamId: string | null =
      typeof body.team_id === "string" && body.team_id.trim() ? body.team_id.trim() : null;

    const allowedRoles =
      adminProfile.role === "super_admin" ? SUPER_ADMIN_CREATABLE_ROLES : ADMIN_CREATABLE_ROLES;

    if (!allowedRoles.has(role)) {
      return NextResponse.json(
        {
          error:
            adminProfile.role === "epc_admin"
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
    if (password.length < 6) {
      return NextResponse.json({ error: "Password must be at least 6 characters" }, { status: 400 });
    }
    if (role === "client" && siteIds.length === 0) {
      return NextResponse.json(
        { error: "Please select at least one site or location group for this client login" },
        { status: 400 }
      );
    }

    // Check username uniqueness in profiles first
    const { data: existingProf } = await service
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
    const orgId =
      role === "client" || role === "super_admin"
        ? null
        : adminProfile.org_id || DEFAULT_ORG_ID;

    // 1. Create Supabase Auth user
    const { data: authData, error: authErr } = await service.auth.admin.createUser({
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
      return NextResponse.json(
        { error: authErr?.message || "Failed to create auth account" },
        { status: 400 }
      );
    }

    const newUserId = authData.user.id;

    // 2. Insert/Upsert profile (username-only, email = null)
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

    const { data: createdProfile, error: profErr } = await service
      .from("profiles")
      .upsert(profilePayload)
      .select("id, org_id, username, full_name, role, base_address, created_at")
      .single();

    if (profErr) {
      await service.auth.admin.deleteUser(newUserId).catch(() => null);
      return NextResponse.json(
        { error: `Failed to save user profile: ${profErr.message}` },
        { status: 500 }
      );
    }

    // 3. For Clients: assign selected sites (strict tenant scoping via sites.client_id)
    let assignedSitesCount = 0;
    if (role === "client" && siteIds.length > 0) {
      const { error: siteErr } = await service
        .from("sites")
        .update({ client_id: newUserId })
        .in("id", siteIds);

      if (siteErr) {
        return NextResponse.json(
          { error: `Login created, but failed to assign sites: ${siteErr.message}` },
          { status: 500 }
        );
      }
      assignedSitesCount = siteIds.length;
    }

    // 4. For Technicians: optionally assign to a cleaning team
    if (role === "technician" && teamId) {
      await service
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
          password,
          role,
          full_name: fullName,
        },
        assignedSitesCount,
      },
      { status: 201 }
    );
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to create user login" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const auth = await requireAdmin();
    if ("error" in auth) return auth.error;
    const { profile: adminProfile, service } = auth;

    const body = await req.json();
    const action = body.action;
    const targetUserId = body.user_id;

    if (!targetUserId) {
      return NextResponse.json({ error: "user_id is required" }, { status: 400 });
    }

    const { data: targetProfile } = await service
      .from("profiles")
      .select("id, role")
      .eq("id", targetUserId)
      .maybeSingle();

    if (
      adminProfile.role === "epc_admin" &&
      targetProfile &&
      (targetProfile.role === "super_admin" || targetProfile.role === "epc_admin")
    ) {
      return NextResponse.json(
        { error: "Admins can only manage accounts below the Admin role." },
        { status: 403 }
      );
    }

    if (action === "reset_password") {
      const newPassword = (body.new_password || "").trim();
      if (newPassword.length < 6) {
        return NextResponse.json(
          { error: "New password must be at least 6 characters" },
          { status: 400 }
        );
      }

      const { error } = await service.auth.admin.updateUserById(targetUserId, {
        password: newPassword,
      });

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      return NextResponse.json({
        success: true,
        message: "Password updated successfully.",
      });
    }

    if (action === "assign_sites") {
      const siteIds: string[] = Array.isArray(body.site_ids)
        ? body.site_ids.filter((id: any) => typeof id === "string" && id.trim().length > 0)
        : [];

      // Clear previous site links for this client, then assign the new list
      await service.from("sites").update({ client_id: null }).eq("client_id", targetUserId);

      if (siteIds.length > 0) {
        const { error: assignErr } = await service
          .from("sites")
          .update({ client_id: targetUserId })
          .in("id", siteIds);

        if (assignErr) {
          return NextResponse.json({ error: assignErr.message }, { status: 500 });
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

        // Check uniqueness across other users
        const { data: conflict } = await service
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

        const { data: authUserRes } = await service.auth.admin.getUserById(targetUserId);
        const existingMeta = authUserRes?.user?.user_metadata ?? {};
        const nextInternalEmail = `${nextUsername}@${INTERNAL_AUTH_DOMAIN}`;

        const { error: authUpdErr } = await service.auth.admin.updateUserById(targetUserId, {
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
            { error: `Failed to update login email/username: ${authUpdErr.message}` },
            { status: 400 }
          );
        }

        updates.username = nextUsername;
        updatedUsername = nextUsername;
      }

      if (Object.keys(updates).length > 0) {
        const { error } = await service
          .from("profiles")
          .update(updates)
          .eq("id", targetUserId);
        if (error) {
          return NextResponse.json({ error: error.message }, { status: 500 });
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
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to update user" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireAdmin();
    if ("error" in auth) return auth.error;
    const { user: currentUser, profile: adminProfile, service } = auth;

    const { searchParams } = new URL(req.url);
    const targetUserId = searchParams.get("id");

    if (!targetUserId) {
      return NextResponse.json({ error: "User ID is required" }, { status: 400 });
    }
    if (targetUserId === currentUser.id) {
      return NextResponse.json(
        { error: "You cannot delete your own active admin account." },
        { status: 400 }
      );
    }

    const { data: targetProfile } = await service
      .from("profiles")
      .select("id, role")
      .eq("id", targetUserId)
      .maybeSingle();

    if (
      adminProfile.role === "epc_admin" &&
      targetProfile &&
      (targetProfile.role === "super_admin" || targetProfile.role === "epc_admin")
    ) {
      return NextResponse.json(
        { error: "Admins can only remove accounts below the Admin role." },
        { status: 403 }
      );
    }

    // Cleanly unlink sites & team memberships before removing the user
    await Promise.all([
      service.from("sites").update({ client_id: null }).eq("client_id", targetUserId),
      service.from("technician_team_members").delete().eq("technician_id", targetUserId),
    ]);

    const { error: delProfErr } = await service
      .from("profiles")
      .delete()
      .eq("id", targetUserId);

    if (delProfErr) {
      return NextResponse.json({ error: delProfErr.message }, { status: 500 });
    }

    await service.auth.admin.deleteUser(targetUserId).catch(() => null);

    return NextResponse.json({ success: true, message: "User login deleted." });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to delete user" },
      { status: 500 }
    );
  }
}
