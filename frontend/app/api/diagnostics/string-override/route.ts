import { NextRequest, NextResponse } from "next/server";
import { canAccessOrg, isValidUuid, requireAuth } from "@/lib/security/auth-guard";

export const dynamic = "force-dynamic";

const ALLOWED_ROLES = ["super_admin", "epc_admin", "senior_technician", "technician"] as const;

function sanitizeRatio(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0.05 || num > 5.0) return null;
  return Math.round(num * 1000) / 1000;
}

/**
 * POST /api/diagnostics/string-override
 * Marks a string as a normal physical design configuration (locking its current & voltage
 * peer ratios on public.strings) so static asymmetry never re-triggers false fault alerts.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth({ allowedRoles: [...ALLOWED_ROLES] });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const body = await req.json();
    const stringId = body.string_id;
    if (!isValidUuid(stringId)) {
      return NextResponse.json({ error: "Valid string_id is required" }, { status: 400 });
    }

    const expectedCurrentRatio = sanitizeRatio(body.expected_current_ratio);
    const expectedVoltageRatio = sanitizeRatio(body.expected_voltage_ratio);

    // Resolve string -> inverter -> site to enforce strict multi-tenant org isolation
    const { data: strRow, error: strErr } = await ctx.service
      .from("strings")
      .select("id, inverter_id, string_index, inverters!inner(id, site_id, sites!inner(id, org_id))")
      .eq("id", stringId)
      .maybeSingle();

    if (strErr || !strRow) {
      return NextResponse.json({ error: "String not found" }, { status: 404 });
    }

    const invRel = Array.isArray((strRow as any).inverters)
      ? (strRow as any).inverters[0]
      : (strRow as any).inverters;
    const siteRel = invRel
      ? Array.isArray(invRel.sites)
        ? invRel.sites[0]
        : invRel.sites
      : null;

    if (!siteRel || !canAccessOrg(ctx, siteRel.org_id)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const updatePayload: Record<string, any> = {
      design_baseline_override: true,
      design_override_by: ctx.user.id,
      design_override_at: new Date().toISOString(),
    };
    if (expectedCurrentRatio !== null) {
      updatePayload.expected_current_ratio = expectedCurrentRatio;
    }
    if (expectedVoltageRatio !== null) {
      updatePayload.expected_voltage_ratio = expectedVoltageRatio;
    }

    const { data: updated, error: updErr } = await ctx.service
      .from("strings")
      .update(updatePayload)
      .eq("id", stringId)
      .select("*")
      .single();

    if (updErr) {
      const msg = String(updErr.message || "");
      if (updErr.code === "42703" || msg.includes("design_baseline_override")) {
        return NextResponse.json(
          {
            error:
              "Database migration 0037_string_design_override.sql must be applied in Supabase SQL Editor before saving string design overrides.",
          },
          { status: 503 }
        );
      }
      console.error("[api/diagnostics/string-override POST] Update error:", updErr);
      return NextResponse.json({ error: "Failed to save string calibration" }, { status: 500 });
    }

    // Auto-resolve any open synthetic string deviation alerts for this inverter + string_index
    try {
      const { data: openAlerts } = await ctx.service
        .from("alerts")
        .select("id, metrics")
        .eq("inverter_id", strRow.inverter_id)
        .in("code", ["STRING_PERFORMANCE_DEVIATION", "STRING_ANOMALY"])
        .in("status", ["open", "acknowledged"]);

      const matchingIds = (openAlerts || [])
        .filter((a: any) => Number(a.metrics?.string_index) === Number(strRow.string_index))
        .map((a: any) => a.id);

      if (matchingIds.length > 0) {
        await ctx.service
          .from("alerts")
          .update({ status: "resolved", resolved_at: new Date().toISOString() })
          .in("id", matchingIds);
      }
    } catch {
      // Non-fatal: calibration already persisted on strings table
    }

    return NextResponse.json({
      success: true,
      message: `String #${strRow.string_index} marked as normal physical configuration.`,
      string: updated,
    });
  } catch (err) {
    console.error("[api/diagnostics/string-override POST] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * DELETE /api/diagnostics/string-override?string_id=<uuid>
 * Clears a manual string design override so standard peer benchmarking resumes.
 */
export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin", "senior_technician"] });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const stringId = req.nextUrl.searchParams.get("string_id");
    if (!isValidUuid(stringId)) {
      return NextResponse.json({ error: "Valid string_id is required" }, { status: 400 });
    }

    const { data: strRow } = await ctx.service
      .from("strings")
      .select("id, string_index, inverters!inner(id, site_id, sites!inner(id, org_id))")
      .eq("id", stringId)
      .maybeSingle();

    if (!strRow) {
      return NextResponse.json({ error: "String not found" }, { status: 404 });
    }

    const invRel = Array.isArray((strRow as any).inverters)
      ? (strRow as any).inverters[0]
      : (strRow as any).inverters;
    const siteRel = invRel
      ? Array.isArray(invRel.sites)
        ? invRel.sites[0]
        : invRel.sites
      : null;

    if (!siteRel || !canAccessOrg(ctx, siteRel.org_id)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { error: updErr } = await ctx.service
      .from("strings")
      .update({
        design_baseline_override: false,
        expected_current_ratio: null,
        expected_voltage_ratio: null,
        design_override_by: null,
        design_override_at: null,
      })
      .eq("id", stringId);

    if (updErr) {
      console.error("[api/diagnostics/string-override DELETE] Error:", updErr);
      return NextResponse.json({ error: "Failed to reset string calibration" }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      message: `Cleared normal design override for String #${strRow.string_index}.`,
    });
  } catch (err) {
    console.error("[api/diagnostics/string-override DELETE] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
