import { NextRequest, NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { 
  calculateSlaPerformance, 
  calculatePortfolioContractStats 
} from "@/lib/contracts/contracts-engine";
import { generateDefaultSlaPolicy } from "@/lib/onboarding/onboarding-engine";
import { Contract } from "@/lib/types";
import { DEMO_ORG_ID } from "@/lib/demo-seed";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const sb = await createClient();
    const {
      data: { user },
    } = await sb.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const serviceClient = createServiceClient();
    const { data: profile } = await serviceClient
      .from("profiles")
      .select("role, org_id")
      .eq("id", user.id)
      .single();

    if (!profile || (profile.role !== "super_admin" && profile.role !== "epc_admin")) {
      return NextResponse.json({ error: "Access denied: Contracts and SLAs are restricted to administrators" }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const siteId = searchParams.get("site_id");

    // Contracts query
    let query = serviceClient
      .from("contracts")
      .select("*, sites!inner(id, name, capacity_kwp, location, org_id), sla_policies(*)")
      .order("created_at", { ascending: false });

    if (profile.org_id === DEMO_ORG_ID) {
      query = query.eq("sites.org_id", DEMO_ORG_ID);
    } else if (profile.role !== "super_admin" && profile.org_id) {
      query = query.eq("sites.org_id", profile.org_id);
    } else {
      query = query.neq("sites.org_id", DEMO_ORG_ID);
    }

    if (siteId) {
      query = query.eq("site_id", siteId);
    }

    // Role-based scoping for client
    if (profile.role === "client") {
      const { data: clientSites } = await serviceClient
        .from("sites")
        .select("id")
        .or(`client_id.eq.${user.id},client_org_id.eq.${profile.org_id || "null"}`);

      const allowedIds = (clientSites ?? []).map((s) => s.id);
      query = query.in("site_id", allowedIds.length > 0 ? allowedIds : ["00000000-0000-0000-0000-000000000000"]);
    }

    const { data: contracts, error: contractsErr } = await query;
    if (contractsErr) {
      return NextResponse.json({ error: contractsErr.message }, { status: 500 });
    }

    // Fetch tickets for SLA analysis across these contracts
    const siteIds = (contracts ?? []).map((c) => c.site_id);
    let allTickets: any[] = [];
    if (siteIds.length > 0) {
      const { data: tData } = await serviceClient
        .from("tickets")
        .select("id, site_id, priority, status, created_at, resolved_at, sla_due_at")
        .in("site_id", siteIds);
      allTickets = tData ?? [];
    }

    // Compute SLA performance report for each contract
    const contractsWithSla = (contracts ?? []).map((contract: Contract) => {
      const siteTickets = allTickets.filter((t) => t.site_id === contract.site_id);
      const slaPolicy = Array.isArray(contract.sla_policies) && contract.sla_policies.length > 0 
        ? contract.sla_policies[0] 
        : null;

      const slaPerformance = calculateSlaPerformance({
        contract,
        slaPolicy,
        tickets: siteTickets,
      });

      return {
        ...contract,
        slaPerformance,
      };
    });

    const portfolioStats = calculatePortfolioContractStats(contracts ?? []);

    return NextResponse.json({
      contracts: contractsWithSla,
      portfolioStats,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Internal server error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const sb = await createClient();
    const {
      data: { user },
    } = await sb.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const serviceClient = createServiceClient();
    const { data: profile } = await serviceClient
      .from("profiles")
      .select("role, org_id")
      .eq("id", user.id)
      .single();

    if (!profile || (profile.role !== "super_admin" && profile.role !== "epc_admin")) {
      return NextResponse.json({ error: "Forbidden: Admin privileges required" }, { status: 403 });
    }

    const orgId = profile.org_id || "ac763745-aed5-469d-9956-459fb00a337e";
    const body = await req.json();

    const {
      site_id,
      client_org_id,
      contract_number,
      contract_type = "full_om",
      start_date,
      end_date,
      billing_frequency = "monthly",
      contract_value_inr,
      billing_amount_per_cycle_inr,
      annual_escalation_pct = 0,
      sla_tier = "standard",
      payment_terms_days = 30,
      contracted_cleanings_count = 24,
      auto_renew = false,
      terms_notes,
      penalty_per_hour_breach_inr,
    } = body;

    if (!site_id || !contract_number || !start_date || !end_date) {
      return NextResponse.json({ error: "Missing required contract fields" }, { status: 400 });
    }

    // 1. Create contract
    const { data: contract, error: contractErr } = await serviceClient
      .from("contracts")
      .insert({
        org_id: orgId,
        site_id,
        client_org_id: client_org_id || null,
        contract_number: contract_number.trim().toUpperCase(),
        contract_type,
        start_date,
        end_date,
        status: "active",
        billing_frequency,
        contract_value_inr: Number(contract_value_inr || 0),
        billing_amount_per_cycle_inr: Number(billing_amount_per_cycle_inr || 0),
        annual_escalation_pct: Number(annual_escalation_pct || 0),
        sla_tier,
        payment_terms_days: Number(payment_terms_days || 30),
        contracted_cleanings_count: Math.max(0, Number(contracted_cleanings_count ?? 24)),
        auto_renew: Boolean(auto_renew),
        terms_notes: terms_notes || null,
      })
      .select("*, sites(id, name, capacity_kwp, location)")
      .single();

    if (contractErr) {
      return NextResponse.json({ error: contractErr.message }, { status: 422 });
    }

    // 2. Provision SLA policy (defaults to internal compliance tracking with ₹0 penalty unless explicitly configured)
    const slaPolicyData = {
      ...generateDefaultSlaPolicy(contract.id, orgId, sla_tier),
      penalty_per_hour_breach_inr:
        penalty_per_hour_breach_inr !== undefined && penalty_per_hour_breach_inr !== ""
          ? Number(penalty_per_hour_breach_inr)
          : 0,
    };
    const { data: insertedPolicy } = await serviceClient
      .from("sla_policies")
      .insert(slaPolicyData)
      .select("*")
      .single();

    const fullContract = {
      ...contract,
      sla_policies: insertedPolicy ? [insertedPolicy] : [],
    };

    return NextResponse.json({ success: true, contract: fullContract }, { status: 201 });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Internal server error" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const sb = await createClient();
    const {
      data: { user },
    } = await sb.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const serviceClient = createServiceClient();
    const { data: profile } = await serviceClient
      .from("profiles")
      .select("role, org_id")
      .eq("id", user.id)
      .single();

    if (!profile || (profile.role !== "super_admin" && profile.role !== "epc_admin")) {
      return NextResponse.json({ error: "Forbidden: Admin privileges required" }, { status: 403 });
    }

    const body = await req.json();
    const {
      id,
      site_id,
      contract_number,
      contract_type,
      start_date,
      end_date,
      status,
      billing_frequency,
      contract_value_inr,
      billing_amount_per_cycle_inr,
      annual_escalation_pct,
      sla_tier,
      payment_terms_days,
      contracted_cleanings_count,
      auto_renew,
      terms_notes,
    } = body;

    if (!id) {
      return NextResponse.json({ error: "Contract ID is required" }, { status: 400 });
    }

    const updatePayload: Record<string, any> = {
      updated_at: new Date().toISOString(),
    };
    if (site_id !== undefined) updatePayload.site_id = site_id;
    if (contract_number !== undefined) updatePayload.contract_number = contract_number.trim().toUpperCase();
    if (contract_type !== undefined) updatePayload.contract_type = contract_type;
    if (start_date !== undefined) updatePayload.start_date = start_date;
    if (end_date !== undefined) updatePayload.end_date = end_date;
    if (status !== undefined) updatePayload.status = status;
    if (billing_frequency !== undefined) updatePayload.billing_frequency = billing_frequency;
    if (contract_value_inr !== undefined) updatePayload.contract_value_inr = Number(contract_value_inr || 0);
    if (billing_amount_per_cycle_inr !== undefined) updatePayload.billing_amount_per_cycle_inr = Number(billing_amount_per_cycle_inr || 0);
    if (annual_escalation_pct !== undefined) updatePayload.annual_escalation_pct = Number(annual_escalation_pct || 0);
    if (sla_tier !== undefined) updatePayload.sla_tier = sla_tier;
    if (payment_terms_days !== undefined) updatePayload.payment_terms_days = Number(payment_terms_days || 30);
    if (contracted_cleanings_count !== undefined) updatePayload.contracted_cleanings_count = Math.max(0, Number(contracted_cleanings_count || 0));
    if (auto_renew !== undefined) updatePayload.auto_renew = Boolean(auto_renew);
    if (terms_notes !== undefined) updatePayload.terms_notes = terms_notes || null;

    const { data: updated, error } = await serviceClient
      .from("contracts")
      .update(updatePayload)
      .eq("id", id)
      .select("*, sites(id, name, capacity_kwp, location), sla_policies(*)")
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 422 });
    }

    return NextResponse.json({ success: true, contract: updated });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const sb = await createClient();
    const {
      data: { user },
    } = await sb.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const serviceClient = createServiceClient();
    const { data: profile } = await serviceClient
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .single();

    if (!profile || (profile.role !== "super_admin" && profile.role !== "epc_admin")) {
      return NextResponse.json({ error: "Forbidden: Admin privileges required" }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json({ error: "Contract ID is required" }, { status: 400 });
    }

    await serviceClient.from("billing_invoices").delete().eq("contract_id", id);
    await serviceClient.from("sla_policies").delete().eq("contract_id", id);
    const { error } = await serviceClient.from("contracts").delete().eq("id", id);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 422 });
    }

    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Internal server error" }, { status: 500 });
  }
}
