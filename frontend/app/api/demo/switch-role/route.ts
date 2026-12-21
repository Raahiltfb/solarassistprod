import { NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { createClient as createSbClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { DEMO_ORG_ID, DEMO_PASSWORD, DEMO_USERS, ensureFreshDemoTelemetry } from "@/lib/demo-seed";
import { createServiceClient } from "@/lib/supabase/server";

const PROD_URL = "https://ylnmjvgnjootrkywbcsj.supabase.co";
const PROD_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inlsbm1qdmduam9vdHJreXdiY3NqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzgwNjk1ODcsImV4cCI6MjA5MzY0NTU4N30.d9VUDRLSsruy7QSXf6GigVaIijkmmSdhP8nObWatB_8";

const SUPABASE_URL =
  process.env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/^["']|["']$/g, "") || PROD_URL;
const SUPABASE_ANON_KEY =
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim().replace(/^["']|["']$/g, "") || PROD_ANON_KEY;

type DemoRoleKey = keyof typeof DEMO_USERS;

const REDIRECT_BY_ROLE: Record<DemoRoleKey, string> = {
  epc_admin: "/dashboard",
  senior_technician: "/senior-technician",
  technician: "/technician/route",
  technician_2: "/technician/route",
  client: "/client",
};

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const targetRole = body.targetRole as DemoRoleKey;

    if (!targetRole || !(targetRole in DEMO_USERS)) {
      return NextResponse.json({ error: "Invalid demo role" }, { status: 400 });
    }

    const cookieStore = await cookies();
    const cookiesToWrite: Array<{ name: string; value: string; options?: any }> = [];

    const supabaseServer = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(list: Array<{ name: string; value: string; options?: any }>) {
          list.forEach((c) => cookiesToWrite.push(c));
        },
      },
    });

    const {
      data: { user },
    } = await supabaseServer.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Authoritative DB check: verify caller's profile belongs to DEMO_ORG_ID (never trust user_metadata!)
    const service = createServiceClient();
    const { data: profile } = await service
      .from("profiles")
      .select("org_id")
      .eq("id", user.id)
      .maybeSingle();

    if (!profile || profile.org_id !== DEMO_ORG_ID) {
      return NextResponse.json(
        { error: "Demo role switching is only available inside a Demo session." },
        { status: 403 }
      );
    }

    await ensureFreshDemoTelemetry(service).catch(() => {});

    // Use a fresh stateless client to obtain a clean session for the target demo user
    const targetCfg = DEMO_USERS[targetRole];
    const freshClient = createSbClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: signData, error: signErr } = await freshClient.auth.signInWithPassword({
      email: targetCfg.email,
      password: DEMO_PASSWORD,
    });

    if (signErr || !signData.session) {
      return NextResponse.json(
        { error: "Failed to authenticate target demo role" },
        { status: 500 }
      );
    }

    await supabaseServer.auth.setSession({
      access_token: signData.session.access_token,
      refresh_token: signData.session.refresh_token,
    });

    // Never return raw access_token/refresh_token in JSON body — session is delivered via cookies
    const res = NextResponse.json({
      success: true,
      role: targetCfg.role,
      redirectUrl: REDIRECT_BY_ROLE[targetRole],
    });

    const isProd = process.env.NODE_ENV === "production";
    for (const c of cookiesToWrite) {
      const hardenedOptions = {
        ...c.options,
        sameSite: c.options?.sameSite ?? "lax",
        secure: isProd,
      };
      try {
        cookieStore.set(c.name, c.value, hardenedOptions);
      } catch {}
      res.cookies.set(c.name, c.value, hardenedOptions);
    }

    res.cookies.set("user-role", targetCfg.role, {
      path: "/",
      maxAge: 60 * 60 * 24 * 7,
      sameSite: "lax",
      secure: isProd,
    });
    res.cookies.set("demo-mode", "1", {
      path: "/",
      maxAge: 60 * 60 * 24 * 7,
      sameSite: "lax",
      secure: isProd,
    });

    return res;
  } catch (err) {
    console.error("[demo/switch-role] Error:", err);
    return NextResponse.json(
      { error: "Failed to switch demo role" },
      { status: 500 }
    );
  }
}
