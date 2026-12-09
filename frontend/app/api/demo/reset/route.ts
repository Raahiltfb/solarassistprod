import { NextResponse } from "next/server";
import { createClient as createAdminClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { ensureAndResetDemoData } from "@/lib/demo-seed";

const PROD_URL = "https://ylnmjvgnjootrkywbcsj.supabase.co";
const PROD_SERVICE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inlsbm1qdmduam9vdHJreXdiY3NqIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc3ODA2OTU4NywiZXhwIjoyMDkzNjQ1NTg3fQ.955II1P09pciz-r3YQE7ZNWfzcEnkfr0W2oAS5hMGfE";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || PROD_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || PROD_SERVICE_KEY;

export async function POST() {
  try {
    const sb = await createClient();
    const {
      data: { user },
    } = await sb.auth.getUser();

    const isDemoSession =
      Boolean(user?.user_metadata?.is_demo) ||
      Boolean(user?.email?.toLowerCase().startsWith("demo."));

    if (!user || !isDemoSession) {
      return NextResponse.json(
        { error: "Demo reset is only available inside a Demo session." },
        { status: 403 }
      );
    }

    const adminClient = createAdminClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    await ensureAndResetDemoData(adminClient);

    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to reset demo data" },
      { status: 500 }
    );
  }
}
