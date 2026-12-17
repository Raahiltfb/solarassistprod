import { NextRequest, NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";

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

    const { searchParams } = new URL(req.url);
    const inverterId = searchParams.get("inverter_id");
    const windowMode = (searchParams.get("window") || "focused") as "focused" | "3d" | "all";
    const anchorParam = searchParams.get("anchor");

    if (!inverterId) {
      return NextResponse.json({ error: "inverter_id is required" }, { status: 400 });
    }

    const serviceClient = createServiceClient();

    const { data: strRows, error: strErr } = await serviceClient
      .from("strings")
      .select("id, inverter_id, string_index")
      .eq("inverter_id", inverterId);

    if (strErr) {
      return NextResponse.json({ error: strErr.message }, { status: 500 });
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
      // Strict 24-hour window around incident
      startIso = new Date(anchorEndMs - 24 * 3600_000).toISOString();
      endIso = new Date(anchorEndMs).toISOString();
      maxPages = 3;
    } else if (windowMode === "3d") {
      // Strict 72-hour (3-day) window
      startIso = new Date(Math.max(nowMs, anchorEndMs) - 3 * 86400_000).toISOString();
      endIso = new Date(Math.max(nowMs, anchorEndMs)).toISOString();
      maxPages = 6;
    } else {
      // All History (up to 30 days)
      startIso = new Date(nowMs - 30 * 86400_000).toISOString();
      endIso = new Date(nowMs).toISOString();
      maxPages = 10;
    }

    // Paginate past PostgREST's 1,000-row cap cleanly
    const PAGE_SIZE = 1000;
    const allRows: any[] = [];
    for (let page = 0; page < maxPages; page++) {
      const from = page * PAGE_SIZE;
      const to = from + PAGE_SIZE - 1;
      const { data, error } = await serviceClient
        .from("string_telemetry")
        .select("string_id, timestamp, voltage_v, current_a, power_kw, status")
        .in("string_id", stringIds)
        .gte("timestamp", startIso)
        .lte("timestamp", endIso)
        .order("timestamp", { ascending: true })
        .range(from, to);

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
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
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Server error" }, { status: 500 });
  }
}
