import { NextRequest, NextResponse } from "next/server";
import {
  validateOnboardingPayload,
  executePlantOnboarding,
  OnboardingRequest,
} from "@/lib/onboarding/onboarding-engine";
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
    const action = searchParams.get("action");

    if (action === "check-name") {
      const rawName = searchParams.get("name");
      if (!rawName) {
        return NextResponse.json({ error: "Name is required" }, { status: 400 });
      }
      const safeName = sanitizePostgrestSearch(rawName);
      const q = applyOrgScope(
        ctx.service.from("sites").select("id, name").ilike("name", safeName).limit(1),
        ctx
      );
      const { data: existing } = await q;

      return NextResponse.json({
        available: !existing || existing.length === 0,
        existing: existing?.[0] || null,
      });
    }

    if (action === "check-serial") {
      const rawSn = searchParams.get("sn");
      if (!rawSn) {
        return NextResponse.json({ error: "Serial number is required" }, { status: 400 });
      }
      const safeSn = sanitizePostgrestSearch(rawSn);
      const orgSitesRes = await applyOrgScope(
        ctx.service.from("sites").select("id"),
        ctx
      );
      const orgSiteIds = (orgSitesRes.data ?? []).map((s: any) => s.id);
      if (orgSiteIds.length === 0) {
        return NextResponse.json({ available: true, existing: null });
      }

      const { data: existing } = await ctx.service
        .from("inverters")
        .select("id, serial_number, site_id, sites(name)")
        .in("site_id", orgSiteIds)
        .ilike("serial_number", safeSn)
        .limit(1);

      return NextResponse.json({
        available: !existing || existing.length === 0,
        existing: existing?.[0] || null,
      });
    }

    // Tenant-scoped onboarding helpers
    const locationsQ = applyOrgScope(
      ctx.service.from("cleaning_locations").select("id, name, address").order("name"),
      ctx
    );
    const orgSitesQ = applyOrgScope(
      ctx.service.from("sites").select("client_id"),
      ctx
    );

    const [locationsRes, orgSitesRes] = await Promise.all([locationsQ, orgSitesQ]);
    const linkedClientIds = Array.from(
      new Set((orgSitesRes.data ?? []).map((s: any) => s.client_id).filter(Boolean))
    ) as string[];

    let clientProfiles: any[] = [];
    if (ctx.isDemoOrg) {
      const { data } = await ctx.service
        .from("profiles")
        .select("id, full_name, role")
        .eq("role", "client")
        .eq("org_id", ctx.orgId!)
        .order("full_name");
      clientProfiles = data ?? [];
    } else if (ctx.isSuperAdmin) {
      const { data } = await ctx.service
        .from("profiles")
        .select("id, full_name, role")
        .eq("role", "client")
        .or("org_id.is.null,org_id.neq.d0000000-0000-4000-a000-000000000001")
        .order("full_name");
      clientProfiles = data ?? [];
    } else if (linkedClientIds.length > 0) {
      const { data } = await ctx.service
        .from("profiles")
        .select("id, full_name, role")
        .eq("role", "client")
        .in("id", linkedClientIds)
        .order("full_name");
      clientProfiles = data ?? [];
    }

    const defaultOrgId = await resolveWritableOrgId(ctx);
    return NextResponse.json({
      cleaningLocations: locationsRes.data ?? [],
      clientProfiles,
      defaultOrgId,
    });
  } catch (err) {
    console.error("[api/onboarding GET] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin"] });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const body: OnboardingRequest = await req.json();
    const targetOrgId = await resolveWritableOrgId(ctx, (body as any)?.org_id);
    if (!targetOrgId) {
      return NextResponse.json({ error: "Organization context is required" }, { status: 400 });
    }
    const validation = validateOnboardingPayload(body);
    if (!validation.isValid) {
      return NextResponse.json(
        { error: "Validation failed", details: validation.errors },
        { status: 400 }
      );
    }

    // Validate cross-tenant foreign keys if provided
    const locId = (body as any)?.site?.cleaning_location_id || (body as any)?.cleaning_location_id;
    if (locId) {
      if (!isValidUuid(locId)) {
        return NextResponse.json({ error: "Invalid cleaning_location_id" }, { status: 400 });
      }
      const { data: loc } = await ctx.service
        .from("cleaning_locations")
        .select("id, org_id")
        .eq("id", locId)
        .maybeSingle();
      if (!loc || !canAccessOrg(ctx, loc.org_id)) {
        return NextResponse.json(
          { error: "Forbidden: invalid cleaning location for your organization" },
          { status: 403 }
        );
      }
    }

    const result = await executePlantOnboarding(ctx.service, targetOrgId, body);
    if (!result.success) {
      return NextResponse.json({ error: result.error }, { status: 422 });
    }

    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    console.error("[api/onboarding POST] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
