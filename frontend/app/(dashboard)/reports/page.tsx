import { createClient, createServiceClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { ClientReportView } from "@/components/client-report-view";
import { buildMonthlyReportData } from "@/lib/report-builder";
import { DEMO_ORG_ID } from "@/lib/demo-seed";

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<{ site_id?: string; month?: string; client_id?: string }>;
}) {
  const { site_id, month, client_id } = await searchParams;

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

  if (profile.role === "client") {
    redirect("/client/reports");
  }

  if (!["super_admin", "epc_admin", "senior_technician"].includes(profile.role)) {
    redirect("/dashboard");
  }

  const isDemoOrg = profile.org_id === DEMO_ORG_ID;

  let sitesQuery = serviceClient.from("sites").select("*").order("name");
  let clientsQuery = serviceClient
    .from("profiles")
    .select("id, full_name, org_id")
    .eq("role", "client")
    .order("full_name");

  if (isDemoOrg) {
    sitesQuery = sitesQuery.eq("org_id", DEMO_ORG_ID);
    clientsQuery = clientsQuery.eq("org_id", DEMO_ORG_ID);
  } else if (profile.role === "super_admin") {
    sitesQuery = sitesQuery.neq("org_id", DEMO_ORG_ID);
    clientsQuery = clientsQuery.or(`org_id.is.null,org_id.neq.${DEMO_ORG_ID}`);
  } else if (profile.org_id) {
    sitesQuery = sitesQuery.eq("org_id", profile.org_id);
    clientsQuery = clientsQuery.eq("org_id", profile.org_id);
  } else {
    redirect("/dashboard");
  }

  const [sitesRes, clientsRes, orgRes] = await Promise.all([
    sitesQuery,
    clientsQuery,
    profile.org_id
      ? serviceClient.from("organizations").select("name").eq("id", profile.org_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const allSites = sitesRes.data ?? [];
  const clientProfiles = clientsRes.data ?? [];

  const clientFilterOptions = clientProfiles
    .filter((c) => allSites.some((s) => s.client_id === c.id || (c.org_id && s.client_org_id === c.org_id)))
    .map((c) => ({
      id: c.id,
      label: c.full_name || "Client",
    }));

  const selectedClient =
    client_id && client_id !== "all"
      ? clientProfiles.find((c) => c.id === client_id) ?? null
      : null;

  const scopedSites = selectedClient
    ? allSites.filter(
        (s) =>
          s.client_id === selectedClient.id ||
          (selectedClient.org_id && s.client_org_id === selectedClient.org_id)
      )
    : allSites;

  const selectedClientFilter = selectedClient ? selectedClient.id : "all";
  const clientName = selectedClient?.full_name || profile.full_name || "Operations Team";
  const organizationName = selectedClient
    ? `${selectedClient.full_name} Portfolio`
    : orgRes.data?.name || "Solar Assist Fleet Portfolio";

  const { reportProps } = await buildMonthlyReportData({
    serviceClient,
    sites: scopedSites,
    siteIdParam: site_id,
    monthParam: month,
    clientName,
    organizationName,
    persistMetadata: false,
  });

  return (
    <div className="space-y-6" data-testid="reports-page">
      <ClientReportView
        {...reportProps}
        clientFilterOptions={clientFilterOptions}
        selectedClientFilter={selectedClientFilter}
        collapsible
      />
    </div>
  );
}
