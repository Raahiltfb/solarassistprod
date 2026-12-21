import { redirect } from "next/navigation";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { ContractsBillingView } from "@/components/contracts/contracts-billing-view";
import { calculateSlaPerformance } from "@/lib/contracts/contracts-engine";
import { computeContractCleaningQuota } from "@/lib/contracts/cleaning-quota";
import { DEMO_ORG_ID } from "@/lib/demo-seed";
import { getInverterStatus } from "@/lib/status-utils";
import { FileCheck2, ShieldCheck } from "lucide-react";
import { Contract } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function ContractsPage() {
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
    .select("*")
    .eq("id", user.id)
    .single();

  if (!profile || (profile.role !== "super_admin" && profile.role !== "epc_admin")) {
    redirect("/dashboard");
  }

  const isDemoOrg = profile.org_id === DEMO_ORG_ID;
  const isSuperAdmin = profile.role === "super_admin";
  if (!isSuperAdmin && !profile.org_id) {
    redirect("/dashboard");
  }

  let sitesQ = serviceClient.from("sites").select("id, name, capacity_kwp, service_tier").order("name");
  let contractsQ = serviceClient
    .from("contracts")
    .select("*, sites(id, name, capacity_kwp, location, service_tier), sla_policies(*)")
    .order("created_at", { ascending: false });
  let invoicesQ = serviceClient
    .from("billing_invoices")
    .select("*, sites(name, capacity_kwp), contracts(contract_number, contract_type, sla_tier)")
    .order("invoice_date", { ascending: false });

  if (isDemoOrg) {
    sitesQ = sitesQ.eq("org_id", DEMO_ORG_ID);
    contractsQ = contractsQ.eq("org_id", DEMO_ORG_ID);
    invoicesQ = invoicesQ.eq("org_id", DEMO_ORG_ID);
  } else if (isSuperAdmin) {
    sitesQ = sitesQ.neq("org_id", DEMO_ORG_ID);
    contractsQ = contractsQ.neq("org_id", DEMO_ORG_ID);
    invoicesQ = invoicesQ.neq("org_id", DEMO_ORG_ID);
  } else {
    sitesQ = sitesQ.eq("org_id", profile.org_id);
    contractsQ = contractsQ.eq("org_id", profile.org_id);
    invoicesQ = invoicesQ.eq("org_id", profile.org_id);
  }

  const [contractsRes, invoicesRes, sitesRes] = await Promise.all([
    contractsQ,
    invoicesQ,
    sitesQ,
  ]);

  const rawContracts = contractsRes.data ?? [];
  const siteIds = Array.from(new Set(rawContracts.map((c) => c.site_id)));

  let allTickets: any[] = [];
  let allCleaningVisits: any[] = [];
  let allCleaningLogs: any[] = [];
  let allInverters: any[] = [];
  const latestTelMap = new Map<string, any>();

  if (siteIds.length > 0) {
    const [ticketsRes, visitsRes, logsRes, invsRes] = await Promise.all([
      serviceClient
        .from("tickets")
        .select("id, site_id, priority, status, created_at, resolved_at, sla_due_at")
        .in("site_id", siteIds),
      serviceClient
        .from("cleaning_visits")
        .select("id, site_id, status, target_due_date, scheduled_date, completed_at")
        .in("site_id", siteIds),
      serviceClient
        .from("cleaning_logs")
        .select("id, site_id, performed_at, attempt_status, is_cycle_complete")
        .in("site_id", siteIds),
      serviceClient
        .from("inverters")
        .select("id, site_id, status, last_seen_at")
        .in("site_id", siteIds),
    ]);

    allTickets = ticketsRes.data ?? [];
    allCleaningVisits = visitsRes.data ?? [];
    allCleaningLogs = logsRes.data ?? [];
    allInverters = invsRes.data ?? [];

    const invIds = allInverters.map((i) => i.id);
    if (invIds.length > 0) {
      const { data: latestTel } = await serviceClient.rpc("get_latest_telemetry", {
        inverter_ids: invIds,
      });
      for (const row of latestTel ?? []) {
        if (row?.inverter_id) latestTelMap.set(row.inverter_id, row);
      }
    }
  }

  // Compute live SLA performance report for each contract using real tickets, cleaning visits, and inverter uptime
  const contractsWithPerformance = rawContracts.map((contract: Contract) => {
    const siteTickets = allTickets.filter((t) => t.site_id === contract.site_id);
    const siteVisits = allCleaningVisits.filter((v) => v.site_id === contract.site_id);
    const siteInvs = allInverters.filter((i) => i.site_id === contract.site_id);

    const isCleaningOnly =
      contract.contract_type === "cleaning_only_amc" ||
      contract.contract_type === "preventive_cleaning" ||
      (contract.sites as any)?.service_tier === "cleaning_only";

    let realUptimePct: number | null = null;
    if (!isCleaningOnly && siteInvs.length > 0) {
      const healthyInvs = siteInvs.filter((inv) => {
        const st = getInverterStatus(inv, latestTelMap.get(inv.id));
        return st !== "OFFLINE" && st !== "FAULT";
      }).length;
      realUptimePct = Number(((healthyInvs / siteInvs.length) * 100).toFixed(2));
    }

    const slaPolicy =
      Array.isArray(contract.sla_policies) && contract.sla_policies.length > 0
        ? contract.sla_policies[0]
        : null;

    const slaPerformance = calculateSlaPerformance({
      contract,
      slaPolicy,
      tickets: siteTickets,
      actualUptimePct: realUptimePct,
      cleaningVisits: siteVisits,
    });

    const cleaningQuota = computeContractCleaningQuota(contract, allCleaningLogs);

    return {
      ...contract,
      slaPerformance,
      cleaningQuota,
    };
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b pb-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-primary font-semibold uppercase tracking-wider mb-1">
            <FileCheck2 className="h-4 w-4" />
            <span>Operational Infrastructure</span>
          </div>
          <h1 className="text-2xl font-bold font-display tracking-tight text-foreground flex items-center gap-2.5">
            <span>Contracts, SLA & Billing</span>
            <span className="text-xs px-2 py-0.5 rounded-full bg-primary/10 text-primary font-mono font-medium flex items-center gap-1">
              <ShieldCheck className="h-3 w-3" /> AMC Governance
            </span>
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Manage Cleaning-Only AMC and Full O&M agreements, track on-schedule cleanings & ticket turnaround SLAs, and issue billing invoices.
          </p>
        </div>
      </div>

      <ContractsBillingView
        initialContracts={contractsWithPerformance}
        initialInvoices={invoicesRes.data ?? []}
        sites={sitesRes.data ?? []}
      />
    </div>
  );
}
