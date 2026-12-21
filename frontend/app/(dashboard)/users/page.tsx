import { createClient, createServiceClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { SubNav } from "@/components/sub-nav";
import { DEMO_ORG_ID } from "@/lib/demo-seed";
import { UsersManager } from "@/components/users/users-manager";

export const dynamic = "force-dynamic";

export default async function UsersPage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const service = createServiceClient();
  const { data: currentProfile } = await service
    .from("profiles")
    .select("id, role, org_id")
    .eq("id", user.id)
    .single();

  if (!currentProfile || (currentProfile.role !== "super_admin" && currentProfile.role !== "epc_admin")) {
    redirect("/dashboard");
  }

  const isDemoOrg = currentProfile.org_id === DEMO_ORG_ID;
  const isSuperAdmin = currentProfile.role === "super_admin";
  if (!isSuperAdmin && !currentProfile.org_id) {
    redirect("/dashboard");
  }
  const scopeOrg = (q: any) =>
    isDemoOrg
      ? q.eq("org_id", DEMO_ORG_ID)
      : isSuperAdmin
      ? q.or(`org_id.is.null,org_id.neq.${DEMO_ORG_ID}`)
      : q.eq("org_id", currentProfile.org_id);

  const [usersRes, sitesRes, locsRes, teamsRes, membersRes] = await Promise.all([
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
        .select("id, name, color_code")
        .eq("is_active", true)
        .order("name")
    ),
    service
      .from("technician_team_members")
      .select("team_id, technician_id"),
  ]);

  return (
    <div className="space-y-6 pb-10" data-testid="users-page">
      <SubNav hub="configuration" />
      <UsersManager
        initialUsers={usersRes.data ?? []}
        initialSites={sitesRes.data ?? []}
        initialLocations={locsRes.data ?? []}
        initialTeams={teamsRes.data ?? []}
        initialTeamMembers={membersRes.data ?? []}
        currentUserId={user.id}
        currentUserRole={currentProfile.role}
      />
    </div>
  );
}
