import { NextRequest, NextResponse } from "next/server";
import { canAccessSite, isValidUuid, requireAuth } from "@/lib/security/auth-guard";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin", "senior_technician", "client"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const { searchParams } = new URL(req.url);
    const inverterId = searchParams.get("inverter_id");
    const windowMode = (searchParams.get("window") || "focused") as "focused" | "3d" | "all";
    const anchorParam = searchParams.get("anchor");

    if (!isValidUuid(inverterId)) {
      return NextResponse.json({ error: "Valid inverter_id is required" }, { status: 400 });
    }

    // Verify caller is authorized to access the inverter's parent site (tenant + client boundary)
    const { data: inverter, error: invErr } = await ctx.service
      .from("inverters")
      .select("id, site_id, sites(id, org_id, client_id, client_org_id)")
      .eq("id", inverterId)
      .maybeSingle();

    if (invErr || !inverter) {
      return NextResponse.json({ error: "Inverter not found" }, { status: 404 });
    }
    if (!canAccessSite(ctx, (inverter as any).sites)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { data: strRows, error: strErr } = await ctx.service
      .from("strings")
      .select("id, inverter_id, string_index")
      .eq("inverter_id", inverterId);

    if (strErr) {
      console.error("[api/diagnostics/string-history] Strings fetch error:", strErr);
      return NextResponse.json({ error: "Failed to load strings" }, { status: 500 });
    }

    const stringIds = (strRows ?? []).map((s) => s.id);
    if (stringIds.length === 0) {
      return NextResponse.json({ rows: [], totalPoints: 0 });
    }

    const nowMs = Date.now();
    const parsedAnchor = anchorParam ? new Date(anchorParam).getTime() : NaN;
    const anchorEndMs = !isNaN(parsedAnchor) ? Math.min(nowMs, parsedAnchor + 2 * 3600_000) : nowMs;

    let startIso: string;
    let endIso: string;
    let maxPages = 4;

    if (windowMode === "focused") {
      startIso = new Date(anchorEndMs - 24 * 3600_000).toISOString();
      endIso = new Date(anchorEndMs).toISOString();
      maxPages = 3;
    } else if (windowMode === "3d") {
      startIso = new Date(Math.max(nowMs, anchorEndMs) - 3 * 86400_000).toISOString();
      endIso = new Date(Math.max(nowMs, anchorEndMs)).toISOString();
      maxPages = 6;
    } else {
      startIso = new Date(nowMs - 30 * 86400_000).toISOString();
      endIso = new Date(nowMs).toISOString();
      maxPages = 10;
    }

    const PAGE_SIZE = 1000;
    const allRows: any[] = [];
    for (let page = 0; page < maxPages; page++) {
      const from = page * PAGE_SIZE;
      const to = from + PAGE_SIZE - 1;
      const { data, error } = await ctx.service
        .from("string_telemetry")
        .select("string_id, timestamp, voltage_v, current_a, power_kw, status")
        .in("string_id", stringIds)
        .gte("timestamp", startIso)
        .lte("timestamp", endIso)
        .order("timestamp", { ascending: true })
        .range(from, to);

      if (error) {
        console.error("[api/diagnostics/string-history] Telemetry error:", error);
        return NextResponse.json({ error: "Failed to load string telemetry" }, { status: 500 });
      }
      if (!data || data.length === 0) break;
      allRows.push(...data);
      if (data.length < PAGE_SIZE) break;
    }

    return NextResponse.json({
      rows: allRows,
      window: windowMode,
      rangeStart: startIso,
      rangeEnd: endIso,
      totalPoints: allRows.length,
    });
  } catch (err) {
    console.error("[api/diagnostics/string-history] Error:", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
