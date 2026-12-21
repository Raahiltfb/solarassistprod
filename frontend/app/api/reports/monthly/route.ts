import { NextRequest, NextResponse } from "next/server";
import {
  applyOrgScope,
  canAccessOrg,
  canAccessSite,
  isValidUuid,
  requireAuth,
} from "@/lib/security/auth-guard";

export const dynamic = "force-dynamic";

async function getAuthorizedSiteIds(ctx: NonNullable<Awaited<ReturnType<typeof requireAuth>>["ctx"]>): Promise<string[]> {
  if (ctx.role === "client") {
    let q = ctx.service.from("sites").select("id, org_id, client_id, client_org_id");
    q = applyOrgScope(q, ctx, "org_id");
    const { data } = await q;
    return (data ?? [])
      .filter((s: any) => canAccessSite(ctx, s))
      .map((s: any) => s.id);
  }

  let q = ctx.service.from("sites").select("id");
  q = applyOrgScope(q, ctx, "org_id");
  const { data } = await q;
  return (data ?? []).map((s: any) => s.id);
}

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin", "senior_technician", "client"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const { searchParams } = new URL(req.url);
    const siteId = searchParams.get("site_id");
    const month = searchParams.get("month");
    const action = searchParams.get("action") || "status";

    if (siteId && siteId !== "all") {
      if (!isValidUuid(siteId)) {
        return NextResponse.json({ error: "Invalid site_id" }, { status: 400 });
      }
      const { data: site } = await ctx.service
        .from("sites")
        .select("id, client_id, client_org_id, org_id")
        .eq("id", siteId)
        .maybeSingle();

      if (!site) {
        return NextResponse.json({ error: "Site not found" }, { status: 404 });
      }
      if (!canAccessSite(ctx, site)) {
        return NextResponse.json({ error: "Access denied to this site" }, { status: 403 });
      }
    }

    const allowedSiteIds = await getAuthorizedSiteIds(ctx);

    if (action === "list") {
      if (allowedSiteIds.length === 0) {
        return NextResponse.json({ reports: [] });
      }

      let query = ctx.service
        .from("monthly_report_records")
        .select("*")
        .in("site_id", allowedSiteIds)
        .order("year_month", { ascending: false });

      if (siteId && siteId !== "all") {
        query = query.eq("site_id", siteId);
      }

      const { data: records, error } = await query;
      if (error) {
        console.error("[api/reports/monthly GET list] Error:", error);
        return NextResponse.json({ error: "Failed to load reports" }, { status: 500 });
      }

      return NextResponse.json({ reports: records ?? [] });
    }

    if (month) {
      let record = null;
      if (allowedSiteIds.length > 0) {
        let query = ctx.service
          .from("monthly_report_records")
          .select("*")
          .eq("year_month", month)
          .in("site_id", allowedSiteIds);

        if (siteId && siteId !== "all") {
          query = query.eq("site_id", siteId);
        }

        const { data: records } = await query.limit(1);
        record = records?.[0] || null;
      }

      return NextResponse.json({
        year_month: month,
        site_id: siteId || "all",
        exists: Boolean(record),
        record,
        readily_available: Boolean(record?.file_url),
        can_generate_on_demand: true,
      });
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[api/reports/monthly GET] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const body = await req.json();
    const {
      site_id,
      year_month,
      month_label,
      period_start,
      period_end,
      total_generation_kwh,
      specific_yield,
      performance_ratio,
      is_contractual_record = false,
      metadata = {},
    } = body;

    if (!year_month || !month_label || !period_start || !period_end) {
      return NextResponse.json({ error: "Missing required report parameters" }, { status: 400 });
    }

    const normalizedSiteId = site_id && site_id !== "all" ? site_id : null;
    if (normalizedSiteId) {
      if (!isValidUuid(normalizedSiteId)) {
        return NextResponse.json({ error: "Invalid site_id" }, { status: 400 });
      }
      const { data: site } = await ctx.service
        .from("sites")
        .select("id, org_id")
        .eq("id", normalizedSiteId)
        .maybeSingle();
      if (!site) {
        return NextResponse.json({ error: "Site not found" }, { status: 404 });
      }
      if (!canAccessOrg(ctx, site.org_id)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    } else if (!ctx.isSuperAdmin) {
      return NextResponse.json({ error: "site_id is required" }, { status: 400 });
    }

    const { data: record, error } = await ctx.service
      .from("monthly_report_records")
      .upsert(
        {
          site_id: normalizedSiteId,
          year_month,
          month_label,
          period_start,
          period_end,
          total_generation_kwh: Number(total_generation_kwh || 0),
          specific_yield: Number(specific_yield || 0),
          performance_ratio: performance_ratio ? Number(performance_ratio) : null,
          is_contractual_record: Boolean(is_contractual_record),
          template_version: "v2",
          generation_status: "ready",
          metadata,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "site_id,year_month" }
      )
      .select()
      .single();

    if (error) {
      console.error("[api/reports/monthly POST] Error:", error);
      return NextResponse.json({ error: "Failed to save report record" }, { status: 500 });
    }

    return NextResponse.json({ success: true, record });
  } catch (err) {
    console.error("[api/reports/monthly POST] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
