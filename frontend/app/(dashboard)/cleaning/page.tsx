import { redirect } from "next/navigation";
import { getServerSessionContext } from "@/lib/security/server-auth";
import { fetchCleaningOverviewData } from "@/lib/cleaning-overview-data";
import { CleaningOverviewClient } from "@/components/cleaning/cleaning-overview-client";

export const dynamic = "force-dynamic";

const ALLOWED_ROLES = new Set(["super_admin", "epc_admin", "senior_technician"]);

export default async function CleaningPage() {
  const session = await getServerSessionContext();
  if (!session) {
    redirect("/login");
  }

  if (session.ctx.role === "technician") {
    redirect("/technician/cleaning");
  }
  if (session.ctx.role === "client") {
    redirect("/client");
  }
  if (!ALLOWED_ROLES.has(session.ctx.role)) {
    redirect("/dashboard");
  }

  const initialData = await fetchCleaningOverviewData(session.ctx);
  return <CleaningOverviewClient initialData={initialData} />;
}
