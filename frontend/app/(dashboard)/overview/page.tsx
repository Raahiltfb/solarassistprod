import { redirect } from "next/navigation";
import { getServerSessionContext } from "@/lib/security/server-auth";
import { computeDirectorsViewPayload } from "@/lib/directors-view-server";
import { DirectorsDashboard } from "@/components/directors-view/directors-dashboard";

export const dynamic = "force-dynamic";

const ALLOWED_ROLES = new Set(["super_admin", "epc_admin", "senior_technician"]);

export default async function DirectorsViewPage() {
  const session = await getServerSessionContext();
  if (!session) {
    redirect("/login");
  }

  if (!ALLOWED_ROLES.has(session.ctx.role)) {
    redirect("/");
  }

  const initialData = await computeDirectorsViewPayload(session.ctx, {
    preset: "last_30_days",
    compare: "previous_period",
  });

  return <DirectorsDashboard initialData={initialData} />;
}
