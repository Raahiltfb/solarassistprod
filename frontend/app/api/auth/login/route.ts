import { NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { createServiceClient } from "@/lib/supabase/server";
import { DEMO_ORG_ID, ensureFreshDemoTelemetry } from "@/lib/demo-seed";
import { checkRateLimit, getClientIp } from "@/lib/security/auth-guard";

const PROD_URL = "https://ylnmjvgnjootrkywbcsj.supabase.co";
const PROD_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inlsbm1qdmduam9vdHJreXdiY3NqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzgwNjk1ODcsImV4cCI6MjA5MzY0NTU4N30.d9VUDRLSsruy7QSXf6GigVaIijkmmSdhP8nObWatB_8";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || PROD_URL;
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() || PROD_ANON_KEY;

const INTERNAL_AUTH_DOMAIN = "solarassist.co.in";

// Canonical username aliases -> canonical username
const USERNAME_ALIAS_MAP: Record<string, string> = {
  // Administration
  "raahil": "raahil",
  "raahil.mehta": "raahil",
  "raahilmehta": "raahil",
  "prajwal": "prajwal",
  "prajwal.tabib": "prajwal",
  "prajwaltabib": "prajwal",
  "siddharth": "siddharth",
  "siddharth.deshmukh": "siddharth",
  "siddharthdeshmukh": "siddharth",

  // Senior Technician
  "umesh": "umesh",
  "umesh.khambe": "umesh",
  "umeshkhambe": "umesh",

  // Field Technicians
  "faisal": "faisal",
  "faisal.sorathiya": "faisal",
  "faisalsorathiya": "faisal",
  "tech1": "faisal",

  "sandesh": "sandesh",
  "sandesh.tambe": "sandesh",
  "sandeshtambe": "sandesh",
  "tech2": "sandesh",

  "faiz": "faiz",
  "faiz.adani": "faiz",
  "faizadani": "faiz",
  "tech3": "faiz",

  "imran": "imran",
  "imran.qureshi": "imran",
  "imranqureshi": "imran",
  "tech4": "imran",

  "aphjal": "aphjal",
  "aphjal.khan": "aphjal",
  "aphjalkhan": "aphjal",
  "tech5": "aphjal",

  "amir": "amir",
  "amir.khan": "amir",
  "amirkhan": "amir",
  "tech6": "amir",

  "raj": "raj",
  "raj.hatole": "raj",
  "rajhatole": "raj",

  "viki": "viki",
  "viki.hivrale": "viki",
  "vikihivrale": "viki",

  // Client Portals
  "anoopam": "anoopam",
  "anoopammission": "anoopam",
  "cilantro": "cilantro",
  "manavsthal": "manavsthal",
  "alcove": "alcove",
  "belmac": "belmac",
  "bwssb": "bwssb",
  "casaflorea": "casaflorea",
  "crestia": "crestia",
  "dostijade": "dostijade",
  "garcinia": "garcinia",
  "ivy": "ivy",
  "madhukosh": "madhukosh",
  "maitrianand": "maitrianand",
  "maxima": "maxima",
  "mkthakur": "mkthakur",
  "patwardhan": "patwardhan",
  "regalia": "regalia",
  "sophistica": "sophistica",
  "stp": "stp",
  "suvarnapushpa": "suvarnapushpa",
  "suyash": "suyash",
  "venecia": "venecia",
  "vijayvatika": "vijayvatika",
};

function sanitizeUsernameLookup(raw: string): string {
  // Strip PostgREST/SQL wildcard characters so ilike behaves as exact case-insensitive match
  return raw.replace(/[%_\\*]/g, "");
}

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req);
    const ipLimit = checkRateLimit(`login:ip:${ip}`, 25, 15 * 60 * 1000);
    if (!ipLimit.allowed) {
      return NextResponse.json(
        { error: "Too many login attempts. Please wait and try again." },
        { status: 429, headers: { "Retry-After": String(ipLimit.retryAfterSec) } }
      );
    }

    const body = await req.json();
    const rawIdentifier = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password.trim() : "";

    if (!rawIdentifier || !password || rawIdentifier.length > 120 || password.length > 200) {
      return NextResponse.json(
        { error: "Username and password are required." },
        { status: 400 }
      );
    }

    const userLimit = checkRateLimit(`login:id:${rawIdentifier}`, 12, 15 * 60 * 1000);
    if (!userLimit.allowed) {
      return NextResponse.json(
        { error: "Too many login attempts for this account. Please try again later." },
        { status: 429, headers: { "Retry-After": String(userLimit.retryAfterSec) } }
      );
    }

    const adminClient = createServiceClient();

    // Resolve username -> internal auth identifier (<username>@solarassist.co.in)
    const isFullEmail = rawIdentifier.includes("@");
    const stripped = isFullEmail ? rawIdentifier.split("@")[0] : rawIdentifier;
    const canonicalUsername = sanitizeUsernameLookup(USERNAME_ALIAS_MAP[stripped] || stripped);

    let targetEmail = isFullEmail
      ? rawIdentifier
      : `${canonicalUsername}@${INTERNAL_AUTH_DOMAIN}`;

    // Verify if a profile exists by exact email or sanitized username
    if (isFullEmail) {
      const { data: byEmail } = await adminClient
        .from("profiles")
        .select("id, username, email")
        .eq("email", rawIdentifier)
        .maybeSingle();
      if (byEmail?.email) {
        targetEmail = byEmail.email.toLowerCase();
      }
    } else if (canonicalUsername) {
      const { data: matchedProfile } = await adminClient
        .from("profiles")
        .select("id, username, email")
        .ilike("username", canonicalUsername)
        .maybeSingle();

      if (matchedProfile?.email) {
        targetEmail = matchedProfile.email.toLowerCase();
      } else if (matchedProfile?.username) {
        targetEmail = `${matchedProfile.username.toLowerCase()}@${INTERNAL_AUTH_DOMAIN}`;
      }
    }

    let cookieStore: any = null;
    try {
      cookieStore = await cookies();
    } catch {
      // In standalone test or build environment
    }

    const response = NextResponse.json({ success: true });

    const supabaseServer = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      cookies: {
        getAll() {
          return cookieStore ? cookieStore.getAll() : [];
        },
        setAll(cookiesToSet: Array<{ name: string; value: string; options?: any }>) {
          cookiesToSet.forEach(({ name, value, options }) => {
            const hardenedOptions = {
              ...options,
              sameSite: options?.sameSite ?? "lax",
              secure: process.env.NODE_ENV === "production",
            };
            if (cookieStore?.set) {
              try {
                cookieStore.set(name, value, hardenedOptions);
              } catch {}
            }
            response.cookies.set(name, value, hardenedOptions);
          });
        },
      },
    });

    const { data: authData, error: authErr } = await supabaseServer.auth.signInWithPassword({
      email: targetEmail,
      password,
    });

    if (authErr || !authData?.user) {
      return NextResponse.json(
        { error: "Invalid username or password. Please verify your credentials." },
        { status: 401 }
      );
    }

    // Authoritative profile lookup strictly by authenticated user ID — never fall back to user_metadata or epc_admin!
    const { data: profile } = await adminClient
      .from("profiles")
      .select("id, role, org_id, full_name, username, email")
      .eq("id", authData.user.id)
      .maybeSingle();

    if (!profile || !profile.role) {
      await supabaseServer.auth.signOut().catch(() => {});
      return NextResponse.json(
        { error: "Account profile is not configured. Please contact your administrator." },
        { status: 403 }
      );
    }

    const role = profile.role;
    const isProd = process.env.NODE_ENV === "production";
    response.cookies.set("user-role", role, {
      path: "/",
      maxAge: 60 * 60 * 24 * 7,
      sameSite: "lax",
      secure: isProd,
    });

    // Determine demo mode strictly from authoritative database org_id (never user_metadata!)
    const isDemoUser = profile.org_id === DEMO_ORG_ID;
    if (isDemoUser) {
      await ensureFreshDemoTelemetry(adminClient).catch(() => {});
      response.cookies.set("demo-mode", "1", {
        path: "/",
        maxAge: 60 * 60 * 24 * 7,
        sameSite: "lax",
        secure: isProd,
      });
    } else {
      response.cookies.set("demo-mode", "", { path: "/", maxAge: 0, sameSite: "lax", secure: isProd });
    }

    let redirectUrl = "/dashboard";
    if (role === "client") {
      redirectUrl = "/client";
    } else if (role === "senior_technician") {
      redirectUrl = "/senior-technician";
    } else if (role === "technician") {
      redirectUrl = "/technician/route";
    }

    return NextResponse.json(
      {
        success: true,
        role,
        profile,
        redirectUrl,
      },
      { headers: response.headers }
    );
  } catch (err) {
    console.error("[auth/login] Unexpected error:", err);
    return NextResponse.json(
      { error: "Server error during sign in" },
      { status: 500 }
    );
  }
}
