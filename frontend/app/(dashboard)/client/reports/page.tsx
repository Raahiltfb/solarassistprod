import { createClient, createServiceClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { ClientReportView } from "@/components/client-report-view";
import { ClientGlobalPopups } from "@/components/client-global-popups";
import { buildMonthlyReportData } from "@/lib/report-builder";

export default async function ClientReportsPage({
  searchParams,
}: {
  searchParams: Promise<{ site_id?: string; month?: string }>;
}) {
  const { site_id, month } = await searchParams;

  const sb = await createClient();
  const serviceClient = createServiceClient();

  const {
    data: { user },
  } = await sb.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: profile } = await serviceClient
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .single();

  if (!profile) {
    redirect("/login");
  }

  let customerOrg = null;
  if (profile.org_id) {
    const { data: org } = await serviceClient
      .from("organizations")
      .select("*")
      .eq("id", profile.org_id)
      .single();
    customerOrg = org;
  }

  let sitesQuery = serviceClient.from("sites").select("*").order("name");
  if (profile.role === "client") {
    if (profile.org_id) {
      sitesQuery = sitesQuery
        .or(`client_id.eq.${profile.id},client_org_id.eq.${profile.org_id}`)
        .limit(25);
    } else {
      sitesQuery = sitesQuery.eq("client_id", profile.id).limit(25);
    }
  } else if (profile.role === "super_admin") {
    sitesQuery = sitesQuery.neq("org_id", "d0000000-0000-4000-a000-000000000001").limit(50);
  } else if (profile.org_id) {
    sitesQuery = sitesQuery.eq("org_id", profile.org_id).limit(50);
  } else {
    redirect("/login");
  }
  const { data: sitesRes } = await sitesQuery;
  const sites = sitesRes ?? [];

  const clientName = profile.full_name || "Valued Solar Client";
  const organizationName = customerOrg?.name || profile.organization || "Solar Energy Portfolio";

  const { serviceEvents, reportProps } = await buildMonthlyReportData({
    serviceClient,
    sites,
    siteIdParam: site_id,
    monthParam: month,
    clientName,
    organizationName,
    persistMetadata: true,
  });

  return (
    <div className="space-y-6" data-testid="client-reports-page">
      <ClientGlobalPopups events={serviceEvents} />
      <ClientReportView {...reportProps} />
    </div>
  );
}
