import { NextRequest, NextResponse } from "next/server";
import { canAccessOrg, isValidUuid, requireAuth, resolveWritableOrgId } from "@/lib/security/auth-guard";

export const dynamic = "force-dynamic";

const MAX_BATCH_SITES = 100;

export interface BatchSiteInput {
  name: string;
  location: string;
  capacity_kwp: number;
  cleaning_cycle_days?: number;
  service_tier?: "cleaning_only" | "full_om";
  latitude?: number;
  longitude?: number;
  grid_tariff_inr_per_kwh?: number | null;
  cleaning_location_id?: string | null;
  client_id?: string | null;
  client_org_id?: string | null;
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin"] });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const body = await req.json();
    const orgId = await resolveWritableOrgId(ctx, body.org_id);
    if (!orgId) {
      return NextResponse.json({ error: "Organization context is required" }, { status: 400 });
    }

    const sitesToInsert: BatchSiteInput[] = Array.isArray(body.sites) ? body.sites : [];

    if (sitesToInsert.length === 0) {
      return NextResponse.json({ error: "Payload must contain an array of sites in 'sites'" }, { status: 400 });
    }
    if (sitesToInsert.length > MAX_BATCH_SITES) {
      return NextResponse.json(
        { error: `Batch size exceeds limit of ${MAX_BATCH_SITES} sites per request` },
        { status: 400 }
      );
    }

    // Validate optional cleaning_location_id foreign keys belong to caller's org
    const locIds = Array.from(
      new Set(sitesToInsert.map((s) => s.cleaning_location_id).filter(Boolean))
    ) as string[];
    if (locIds.length > 0) {
      if (!locIds.every((id) => isValidUuid(id))) {
        return NextResponse.json({ error: "Invalid cleaning_location_id" }, { status: 400 });
      }
      const { data: locs } = await ctx.service
        .from("cleaning_locations")
        .select("id, org_id")
        .in("id", locIds);
      if (!locs || locs.length !== locIds.length || !locs.every((l: any) => canAccessOrg(ctx, l.org_id))) {
        return NextResponse.json(
          { error: "Forbidden: invalid cleaning_location_id for your organization" },
          { status: 403 }
        );
      }
    }

    const siteRows = sitesToInsert.map((s) => ({
      org_id: orgId,
      name: String(s.name || "").trim(),
      location: String(s.location || "").trim(),
      capacity_kwp: Number(s.capacity_kwp) || 5.0,
      cleaning_cycle_days: Number(s.cleaning_cycle_days) || 30,
      service_tier: s.service_tier || "cleaning_only",
      latitude: typeof s.latitude === "number" ? s.latitude : 19.076,
      longitude: typeof s.longitude === "number" ? s.longitude : 72.8777,
      grid_tariff_inr_per_kwh: s.grid_tariff_inr_per_kwh ?? null,
      cleaning_location_id: s.cleaning_location_id || null,
      client_id: isValidUuid(s.client_id) ? s.client_id : null,
      client_org_id: isValidUuid(s.client_org_id) ? s.client_org_id : null,
      status: "active",
      commissioned_on: new Date().toISOString().slice(0, 10),
      timezone: "UTC+05:30",
    }));

    const { data: createdSites, error: siteInsertErr } = await ctx.service
      .from("sites")
      .insert(siteRows)
      .select("id, name, capacity_kwp, cleaning_cycle_days, service_tier");

    if (siteInsertErr || !createdSites) {
      console.error("[api/sites/batch] Insert error:", siteInsertErr);
      return NextResponse.json({ error: "Failed to insert sites" }, { status: 500 });
    }

    const ruleRows = createdSites.map((site: any) => ({
      site_id: site.id,
      is_configured: true,
      normal_interval_days: site.cleaning_cycle_days || 30,
      monsoon_interval_days: Math.min(60, (site.cleaning_cycle_days || 30) * 2),
      monsoon_start_md: "06-01",
      monsoon_end_md: "09-30",
      allowed_weekdays: [1, 2, 3, 4, 5, 6],
      blackout_dates: [],
      estimated_cleaning_mins: 90,
      required_teams: 1,
    }));

    const { error: rulesErr } = await ctx.service
      .from("site_cleaning_rules")
      .upsert(ruleRows, { onConflict: "site_id" });

    if (rulesErr) {
      console.error("Warning: Failed to provision cleaning rules:", rulesErr);
    }

    return NextResponse.json(
      {
        success: true,
        message: `Successfully onboarded ${createdSites.length} sites with active cleaning rules`,
        count: createdSites.length,
        sites: createdSites,
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("[api/sites/batch] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
