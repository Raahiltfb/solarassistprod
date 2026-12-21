import { NextRequest, NextResponse } from "next/server";
import { calculateInvoiceBreakdown } from "@/lib/contracts/contracts-engine";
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
    const contractId = searchParams.get("contract_id");
    const siteId = searchParams.get("site_id");

    if (contractId && !isValidUuid(contractId)) {
      return NextResponse.json({ error: "Invalid contract_id" }, { status: 400 });
    }
    if (siteId && !isValidUuid(siteId)) {
      return NextResponse.json({ error: "Invalid site_id" }, { status: 400 });
    }

    let query = ctx.service
      .from("billing_invoices")
      .select("*, sites(name, capacity_kwp), contracts(contract_number, contract_type, sla_tier)")
      .order("invoice_date", { ascending: false });

    query = applyOrgScope(query, ctx);

    if (contractId) {
      query = query.eq("contract_id", contractId);
    }
    if (siteId) {
      query = query.eq("site_id", siteId);
    }

    const { data: invoices, error } = await query;
    if (error) {
      console.error("[api/contracts/invoices GET] Error:", error);
      return NextResponse.json({ error: "Failed to load invoices" }, { status: 500 });
    }

    return NextResponse.json({ invoices: invoices ?? [] });
  } catch (err) {
    console.error("[api/contracts/invoices GET] Error:", err);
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
      contract_id,
      invoice_number,
      invoice_date = new Date().toISOString().slice(0, 10),
      due_date,
      period_start,
      period_end,
      spares_amount_inr = 0,
      penalty_credit_inr = 0,
      notes,
    } = body;

    if (!isValidUuid(contract_id) || !invoice_number || !due_date || !period_start || !period_end) {
      return NextResponse.json({ error: "Missing required billing invoice fields" }, { status: 400 });
    }

    const { data: contract, error: contractErr } = await ctx.service
      .from("contracts")
      .select("*")
      .eq("id", contract_id)
      .maybeSingle();

    if (contractErr || !contract) {
      return NextResponse.json({ error: "Contract not found" }, { status: 404 });
    }
    if (!canAccessOrg(ctx, contract.org_id)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const breakdown = calculateInvoiceBreakdown({
      contract,
      sparesAmountInr: Number(spares_amount_inr || 0),
      penaltyCreditInr: Number(penalty_credit_inr || 0),
    });

    const { data: newInvoice, error: invErr } = await ctx.service
      .from("billing_invoices")
      .insert({
        org_id: contract.org_id,
        contract_id,
        site_id: contract.site_id,
        invoice_number: String(invoice_number).trim().toUpperCase(),
        invoice_date,
        due_date,
        period_start,
        period_end,
        base_amount_inr: breakdown.base_amount_inr,
        spares_amount_inr: breakdown.spares_amount_inr,
        penalty_credit_inr: breakdown.penalty_credit_inr,
        tax_amount_inr: breakdown.tax_amount_inr,
        total_amount_inr: breakdown.total_amount_inr,
        status: "issued",
        notes: notes || null,
      })
      .select()
      .single();

    if (invErr) {
      console.error("[api/contracts/invoices POST] Error:", invErr);
      return NextResponse.json({ error: "Failed to create invoice" }, { status: 422 });
    }

    return NextResponse.json({ success: true, invoice: newInvoice }, { status: 201 });
  } catch (err) {
    console.error("[api/contracts/invoices POST] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin"] });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const body = await req.json();
    const { id, status, payment_reference } = body;

    if (!isValidUuid(id) || !status) {
      return NextResponse.json({ error: "Valid Invoice ID and new status are required" }, { status: 400 });
    }

    const { data: existing } = await ctx.service
      .from("billing_invoices")
      .select("id, org_id")
      .eq("id", id)
      .maybeSingle();

    if (!existing) {
      return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    }
    if (!canAccessOrg(ctx, existing.org_id)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const updatePayload: Record<string, any> = {
      status,
      updated_at: new Date().toISOString(),
    };

    if (status === "paid") {
      updatePayload.payment_date = new Date().toISOString();
      if (payment_reference) {
        updatePayload.payment_reference = String(payment_reference).trim();
      }
    }

    const { data: updated, error } = await ctx.service
      .from("billing_invoices")
      .update(updatePayload)
      .eq("id", id)
      .eq("org_id", existing.org_id)
      .select()
      .single();

    if (error) {
      console.error("[api/contracts/invoices PATCH] Error:", error);
      return NextResponse.json({ error: "Failed to update invoice" }, { status: 422 });
    }

    return NextResponse.json({ success: true, invoice: updated });
  } catch (err) {
    console.error("[api/contracts/invoices PATCH] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
