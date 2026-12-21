import { NextRequest, NextResponse } from "next/server";
import {
  calculateSlaPerformance,
  calculatePortfolioContractStats,
} from "@/lib/contracts/contracts-engine";
import { generateDefaultSlaPolicy } from "@/lib/onboarding/onboarding-engine";
import { Contract } from "@/lib/types";
import {
  applyOrgScope,
  canAccessOrg,
  isValidUuid,
  requireAuth,
} from "@/lib/security/auth-guard";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin"] });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const { searchParams } = new URL(req.url);
    const siteId = searchParams.get("site_id");
    if (siteId && !isValidUuid(siteId)) {
      return NextResponse.json({ error: "Invalid site_id" }, { status: 400 });
    }

    let query = ctx.service
      .from("contracts")
      .select("*, sites!inner(id, name, capacity_kwp, location, org_id), sla_policies(*)")
      .order("created_at", { ascending: false });

    query = applyOrgScope(query, ctx, "sites.org_id");

    if (siteId) {
      query = query.eq("site_id", siteId);
    }

    const { data: contracts, error: contractsErr } = await query;
    if (contractsErr) {
      console.error("[api/contracts GET] Error:", contractsErr);
      return NextResponse.json({ error: "Failed to load contracts" }, { status: 500 });
    }

    const siteIds = (contracts ?? []).map((c: any) => c.site_id);
    let allTickets: any[] = [];
    if (siteIds.length > 0) {
      const { data: tData } = await ctx.service
        .from("tickets")
        .select("id, site_id, priority, status, created_at, resolved_at, sla_due_at")
        .in("site_id", siteIds);
      allTickets = tData ?? [];
    }

    const contractsWithSla = (contracts ?? []).map((contract: Contract) => {
      const siteTickets = allTickets.filter((t) => t.site_id === contract.site_id);
      const slaPolicy =
        Array.isArray(contract.sla_policies) && contract.sla_policies.length > 0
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
  } catch (err) {
    console.error("[api/contracts GET] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin"] });
    if (auth.error) return auth.error;
    const { ctx } = auth;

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

    if (!isValidUuid(site_id) || !contract_number || !start_date || !end_date) {
      return NextResponse.json({ error: "Missing required contract fields" }, { status: 400 });
    }

    // Verify site exists and belongs to caller's organization
    const { data: site } = await ctx.service
      .from("sites")
      .select("id, org_id")
      .eq("id", site_id)
      .maybeSingle();

    if (!site) {
      return NextResponse.json({ error: "Site not found" }, { status: 404 });
    }
    if (!canAccessOrg(ctx, site.org_id)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const orgId = site.org_id;

    const { data: contract, error: contractErr } = await ctx.service
      .from("contracts")
      .insert({
        org_id: orgId,
        site_id,
        client_org_id: isValidUuid(client_org_id) ? client_org_id : null,
        contract_number: String(contract_number).trim().toUpperCase(),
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
      console.error("[api/contracts POST] Insert error:", contractErr);
      return NextResponse.json({ error: "Failed to create contract" }, { status: 422 });
    }

    const slaPolicyData = {
      ...generateDefaultSlaPolicy(contract.id, orgId, sla_tier),
      penalty_per_hour_breach_inr:
        penalty_per_hour_breach_inr !== undefined && penalty_per_hour_breach_inr !== ""
          ? Number(penalty_per_hour_breach_inr)
          : 0,
    };
    const { data: insertedPolicy } = await ctx.service
      .from("sla_policies")
      .insert(slaPolicyData)
      .select("*")
      .single();

    const fullContract = {
      ...contract,
      sla_policies: insertedPolicy ? [insertedPolicy] : [],
    };

    return NextResponse.json({ success: true, contract: fullContract }, { status: 201 });
  } catch (err) {
    console.error("[api/contracts POST] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin"] });
    if (auth.error) return auth.error;
    const { ctx } = auth;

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

    if (!isValidUuid(id)) {
      return NextResponse.json({ error: "Valid contract ID is required" }, { status: 400 });
    }

    const { data: existing } = await ctx.service
      .from("contracts")
      .select("id, org_id")
      .eq("id", id)
      .maybeSingle();

    if (!existing) {
      return NextResponse.json({ error: "Contract not found" }, { status: 404 });
    }
    if (!canAccessOrg(ctx, existing.org_id)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    if (site_id !== undefined) {
      if (!isValidUuid(site_id)) {
        return NextResponse.json({ error: "Invalid site_id" }, { status: 400 });
      }
      const { data: targetSite } = await ctx.service
        .from("sites")
        .select("id, org_id")
        .eq("id", site_id)
        .maybeSingle();
      if (!targetSite || !canAccessOrg(ctx, targetSite.org_id)) {
        return NextResponse.json({ error: "Forbidden: invalid site" }, { status: 403 });
      }
    }

    const updatePayload: Record<string, any> = {
      updated_at: new Date().toISOString(),
    };
    if (site_id !== undefined) updatePayload.site_id = site_id;
    if (contract_number !== undefined) updatePayload.contract_number = String(contract_number).trim().toUpperCase();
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

    const { data: updated, error } = await ctx.service
      .from("contracts")
      .update(updatePayload)
      .eq("id", id)
      .eq("org_id", existing.org_id)
      .select("*, sites(id, name, capacity_kwp, location), sla_policies(*)")
      .single();

    if (error) {
      console.error("[api/contracts PATCH] Error:", error);
      return NextResponse.json({ error: "Failed to update contract" }, { status: 422 });
    }

    return NextResponse.json({ success: true, contract: updated });
  } catch (err) {
    console.error("[api/contracts PATCH] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin"] });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!isValidUuid(id)) {
      return NextResponse.json({ error: "Valid contract ID is required" }, { status: 400 });
    }

    const { data: existing } = await ctx.service
      .from("contracts")
      .select("id, org_id")
      .eq("id", id)
      .maybeSingle();

    if (!existing) {
      return NextResponse.json({ error: "Contract not found" }, { status: 404 });
    }
    if (!canAccessOrg(ctx, existing.org_id)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    await ctx.service
      .from("billing_invoices")
      .delete()
      .eq("contract_id", id)
      .eq("org_id", existing.org_id);
    await ctx.service
      .from("sla_policies")
      .delete()
      .eq("contract_id", id)
      .eq("org_id", existing.org_id);
    const { error } = await ctx.service
      .from("contracts")
      .delete()
      .eq("id", id)
      .eq("org_id", existing.org_id);

    if (error) {
      console.error("[api/contracts DELETE] Error:", error);
      return NextResponse.json({ error: "Failed to delete contract" }, { status: 422 });
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("[api/contracts DELETE] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
