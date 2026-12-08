import { NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const sb = await createClient();
    const {
      data: { user },
    } = await sb.auth.getUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await req.json().catch(() => ({}));
    const service = createServiceClient();
    const nowIso = new Date().toISOString();

    if (body.mark_all) {
      await service
        .from("user_notifications")
        .update({ is_read: true, read_at: nowIso })
        .eq("recipient_id", user.id)
        .eq("is_read", false);
    } else if (body.id) {
      await service
        .from("user_notifications")
        .update({ is_read: true, read_at: nowIso })
        .eq("id", body.id)
        .eq("recipient_id", user.id);
    }

    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to update notifications" }, { status: 500 });
  }
}
