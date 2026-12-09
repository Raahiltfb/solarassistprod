import { NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { createClient as createAdminClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

const PROD_URL = "https://ylnmjvgnjootrkywbcsj.supabase.co";
const PROD_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inlsbm1qdmduam9vdHJreXdiY3NqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzgwNjk1ODcsImV4cCI6MjA5MzY0NTU4N30.d9VUDRLSsruy7QSXf6GigVaIijkmmSdhP8nObWatB_8";
const PROD_SERVICE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inlsbm1qdmduam9vdHJreXdiY3NqIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc3ODA2OTU4NywiZXhwIjoyMDkzNjQ1NTg3fQ.955II1P09pciz-r3YQE7ZNWfzcEnkfr0W2oAS5hMGfE";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || PROD_URL;
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || PROD_ANON_KEY;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || PROD_SERVICE_KEY;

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

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const rawIdentifier = (body.username || "").trim().toLowerCase();
    const password = (body.password || "").trim();

    if (!rawIdentifier || !password) {
      return NextResponse.json(
        { error: "Username and password are required." },
        { status: 400 }
      );
    }

    const adminClient = createAdminClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // Resolve username -> internal auth identifier (<username>@solarassist.co.in)
    const stripped = rawIdentifier.includes("@") ? rawIdentifier.split("@")[0] : rawIdentifier;
    const canonicalUsername = USERNAME_ALIAS_MAP[stripped] || stripped;

    let targetEmail = `${canonicalUsername}@${INTERNAL_AUTH_DOMAIN}`;

    // Verify if a profile exists by username (supports any newly created technician username dynamically)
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
            if (cookieStore?.set) {
              try {
                cookieStore.set(name, value, options);
              } catch {}
            }
            response.cookies.set(name, value, options);
          });
        },
      },
    });

    const { data: authData, error: authErr } = await supabaseServer.auth.signInWithPassword({
      email: targetEmail,
      password: password,
    });

    if (authErr || !authData?.user) {
      return NextResponse.json(
        { error: "Invalid username or password. Please verify your credentials." },
        { status: 401 }
      );
    }

    let { data: profile } = await adminClient
      .from("profiles")
      .select("*")
      .eq("id", authData.user.id)
      .maybeSingle();

    if (!profile) {
      const { data: profByUsername } = await adminClient
        .from("profiles")
        .select("*")
        .ilike("username", canonicalUsername)
        .maybeSingle();
      profile = profByUsername;
    }

    const role = profile?.role || (authData.user.user_metadata?.role as string) || "epc_admin";
    response.cookies.set("user-role", role, { path: "/", maxAge: 60 * 60 * 24 * 7 });

    const isDemoUser =
      Boolean(authData.user.user_metadata?.is_demo) ||
      (authData.user.email || "").toLowerCase().startsWith("demo.");
    if (isDemoUser) {
      response.cookies.set("demo-mode", "1", { path: "/", maxAge: 60 * 60 * 24 * 7 });
    } else {
      response.cookies.set("demo-mode", "", { path: "/", maxAge: 0 });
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
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Server error during sign in" },
      { status: 500 }
    );
  }
}
