import { NextRequest, NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const sb = await createClient();
    const {
      data: { user },
    } = await sb.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const service = createServiceClient();
    const { data: profile } = await service
      .from("profiles")
      .select("id, role")
      .eq("id", user.id)
      .single();

    if (!profile || profile.role !== "super_admin") {
      return NextResponse.json(
        { error: "Only Super Admins can swap Before and After cleaning photos." },
        { status: 403 }
      );
    }

    const body = await req.json();
    const ids: string[] = Array.isArray(body.logIds) && body.logIds.length > 0
      ? body.logIds.filter((x: any) => typeof x === "string" && x.trim().length > 0)
      : typeof body.logId === "string" && body.logId.trim()
      ? [body.logId.trim()]
      : [];

    if (ids.length === 0) {
      return NextResponse.json({ error: "logId or logIds is required." }, { status: 400 });
    }

    const { data: existingLogs, error: fetchErr } = await service
      .from("cleaning_logs")
      .select("id, before_photo_url, after_photo_url")
      .in("id", ids);

    if (fetchErr || !existingLogs || existingLogs.length === 0) {
      return NextResponse.json(
        { error: fetchErr?.message || "Cleaning log not found." },
        { status: 404 }
      );
    }

    await Promise.all(
      existingLogs.map((log) =>
        service
          .from("cleaning_logs")
          .update({
            before_photo_url: log.after_photo_url ?? null,
            after_photo_url: log.before_photo_url ?? null,
          })
          .eq("id", log.id)
      )
    );

    return NextResponse.json({
      success: true,
      swappedCount: existingLogs.length,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to swap cleaning photos." },
      { status: 500 }
    );
  }
}
