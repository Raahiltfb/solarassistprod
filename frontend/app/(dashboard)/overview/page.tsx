import { createClient, createServiceClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { DirectorsDashboard } from "@/components/directors-view/directors-dashboard";

export const dynamic = "force-dynamic";

const ALLOWED_ROLES = new Set(["super_admin", "epc_admin", "senior_technician"]);

export default async function DirectorsViewPage() {
  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const serviceClient = createServiceClient();
  const { data: profile } = await serviceClient
    .from("profiles")
    .select("id, role")
    .eq("id", user.id)
    .single();

  if (!profile || !ALLOWED_ROLES.has(profile.role)) {
    redirect("/");
  }

  return <DirectorsDashboard />;
}
