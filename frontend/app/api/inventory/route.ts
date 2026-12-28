import { NextRequest, NextResponse } from "next/server";
import {
  calculateInventoryValuation,
  recordInventoryTransaction,
} from "@/lib/inventory/inventory-engine";
import {
  applyOrgScope,
  canAccessOrg,
  isValidUuid,
  requireAuth,
  resolveWritableOrgId,
  sanitizePostgrestSearch,
} from "@/lib/security/auth-guard";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin"] });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const { searchParams } = new URL(req.url);
    const category = searchParams.get("category");
    const rawSearch = searchParams.get("search");
    const itemId = searchParams.get("item_id");

    if (itemId) {
      if (!isValidUuid(itemId)) {
        return NextResponse.json({ error: "Invalid item_id" }, { status: 400 });
      }
      const { data: item, error: itemErr } = await ctx.service
        .from("inventory_items")
        .select("*")
        .eq("id", itemId)
        .maybeSingle();

      if (itemErr || !item) {
        return NextResponse.json({ error: "Inventory item not found" }, { status: 404 });
      }
      if (!canAccessOrg(ctx, item.org_id)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }

      const { data: txData } = await ctx.service
        .from("inventory_transactions")
        .select("*, sites(name), profiles(full_name)")
        .eq("item_id", itemId)
        .eq("org_id", item.org_id)
        .order("created_at", { ascending: false })
        .limit(20);

      return NextResponse.json({
        item,
        transactions: txData ?? [],
      });
    }

    let query = applyOrgScope(
      ctx.service.from("inventory_items").select("*").order("name", { ascending: true }),
      ctx
    );

    if (category && category !== "all") {
      query = query.eq("category", category);
    }
    if (rawSearch) {
      const safeSearch = sanitizePostgrestSearch(rawSearch);
      if (safeSearch) {
        query = query.or(`name.ilike.%${safeSearch}%,sku.ilike.%${safeSearch}%`);
      }
    }

    const { data: items, error: itemsErr } = await query;
    if (itemsErr) {
      console.error("[api/inventory GET] Error:", itemsErr);
      return NextResponse.json({ error: "Failed to load inventory" }, { status: 500 });
    }

    const recentTxQ = applyOrgScope(
      ctx.service
        .from("inventory_transactions")
        .select("*, inventory_items(name, sku, unit_of_measure), sites(name), profiles(full_name)")
        .order("created_at", { ascending: false })
        .limit(10),
      ctx
    );
    const { data: recentTransactions } = await recentTxQ;

    const valuation = calculateInventoryValuation(items ?? []);

    return NextResponse.json({
      items: items ?? [],
      valuation,
      recentTransactions: recentTransactions ?? [],
    });
  } catch (err) {
    console.error("[api/inventory GET] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin"] });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const body = await req.json();
    const targetOrgId = await resolveWritableOrgId(ctx, body.org_id);
    if (!targetOrgId) {
      return NextResponse.json({ error: "Organization context is required" }, { status: 400 });
    }

    const action = body.action || "create_item";

    if (action === "record_transaction") {
      const {
        item_id,
        transaction_type,
        quantity,
        site_id,
        ticket_id,
        work_order_id,
        unit_cost_inr,
        notes,
      } = body;

      if (!isValidUuid(item_id) || !transaction_type || !quantity) {
        return NextResponse.json({ error: "Missing required transaction fields" }, { status: 400 });
      }

      // Verify item belongs to caller's org
      const { data: item } = await ctx.service
        .from("inventory_items")
        .select("id, org_id")
        .eq("id", item_id)
        .maybeSingle();

      if (!item) {
        return NextResponse.json({ error: "Inventory item not found" }, { status: 404 });
      }
      if (!canAccessOrg(ctx, item.org_id)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }

      // Verify optional cross-entity references belong to the same org
      if (site_id) {
        if (!isValidUuid(site_id)) return NextResponse.json({ error: "Invalid site_id" }, { status: 400 });
        const { data: s } = await ctx.service.from("sites").select("org_id").eq("id", site_id).maybeSingle();
        if (!s || !canAccessOrg(ctx, s.org_id)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      if (ticket_id) {
        if (!isValidUuid(ticket_id)) return NextResponse.json({ error: "Invalid ticket_id" }, { status: 400 });
        const { data: t } = await ctx.service.from("tickets").select("org_id").eq("id", ticket_id).maybeSingle();
        if (!t || !canAccessOrg(ctx, t.org_id)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      if (work_order_id) {
        if (!isValidUuid(work_order_id)) return NextResponse.json({ error: "Invalid work_order_id" }, { status: 400 });
        const { data: w } = await ctx.service.from("work_orders").select("org_id").eq("id", work_order_id).maybeSingle();
        if (!w || !canAccessOrg(ctx, w.org_id)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }

      const res = await recordInventoryTransaction(ctx.service, {
        orgId: item.org_id,
        itemId: item_id,
        transactionType: transaction_type,
        quantity: Number(quantity),
        siteId: site_id || null,
        ticketId: ticket_id || null,
        workOrderId: work_order_id || null,
        performedBy: ctx.user.id,
        unitCostInr: unit_cost_inr !== undefined ? Number(unit_cost_inr) : undefined,
        notes: notes || null,
      });

      if (!res.success) {
        return NextResponse.json({ error: res.error }, { status: 422 });
      }

      return NextResponse.json(res, { status: 201 });
    }

    const {
      sku,
      name,
      category = "inverter_spare",
      description,
      unit_of_measure = "pcs",
      unit_cost_inr = 0,
      quantity_on_hand = 0,
      min_reorder_level = 5,
      storage_location = "Central Warehouse",
    } = body;

    if (!sku || !name) {
      return NextResponse.json({ error: "SKU and part name are required" }, { status: 400 });
    }

    const { data: newItem, error: createErr } = await ctx.service
      .from("inventory_items")
      .insert({
        org_id: targetOrgId,
        sku: String(sku).trim().toUpperCase(),
        name: String(name).trim(),
        category,
        description: description || null,
        unit_of_measure: unit_of_measure || "pcs",
        unit_cost_inr: Number(unit_cost_inr || 0),
        quantity_on_hand: Number(quantity_on_hand || 0),
        min_reorder_level: Number(min_reorder_level || 5),
        storage_location: storage_location || "Central Warehouse",
        is_active: true,
      })
      .select()
      .single();

    if (createErr) {
      console.error("[api/inventory POST] Create error:", createErr);
      return NextResponse.json({ error: "Failed to create inventory item" }, { status: 422 });
    }

    if (Number(quantity_on_hand) > 0) {
      await ctx.service.from("inventory_transactions").insert({
        org_id: targetOrgId,
        item_id: newItem.id,
        transaction_type: "stock_in",
        quantity: Number(quantity_on_hand),
        unit_cost_inr: Number(unit_cost_inr || 0),
        performed_by: ctx.user.id,
        notes: "Initial inventory setup receipt.",
      });
    }

    return NextResponse.json({ success: true, item: newItem }, { status: 201 });
  } catch (err) {
    console.error("[api/inventory POST] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
