import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// Canonical production Supabase instance (anon key is public by design)
const PROD_URL = "https://ylnmjvgnjootrkywbcsj.supabase.co";
const PROD_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inlsbm1qdmduam9vdHJreXdiY3NqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzgwNjk1ODcsImV4cCI6MjA5MzY0NTU4N30.d9VUDRLSsruy7QSXf6GigVaIijkmmSdhP8nObWatB_8";

function getSupabaseUrl(): string {
  const envUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/^["']|["']$/g, "");
  const target = envUrl && envUrl.startsWith("https://") ? envUrl : PROD_URL;
  if (process.env.NODE_ENV === "test" && target.includes("ylnmjvgnjootrkywbcsj")) {
    throw new Error("CRITICAL SAFETY VIOLATION: Test execution against production Supabase (ylnmjvgnjootrkywbcsj) is prohibited.");
  }
  return target;
}

function getSupabaseAnonKey(): string {
  const envKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim().replace(/^["']|["']$/g, "");
  if (envKey && envKey.length > 20) {
    return envKey;
  }
  return PROD_ANON_KEY;
}

export interface SessionUpdateResult {
  response: NextResponse;
  userId: string | null;
  role: string | null;
  shortCircuited: boolean;
}

const PUBLIC_PATHS = [
  "/login",
  "/register",
  "/_next",
  "/api/auth/login",
  "/api/cron",
  "/api/health",
  "/manifest.json",
  "/icons",
  "/icon-",
];

export async function updateSession(request: NextRequest): Promise<SessionUpdateResult> {
  let response = NextResponse.next({ request });
  const { pathname } = request.nextUrl;
  const isPublic = PUBLIC_PATHS.some((p) => pathname.startsWith(p));
  const isApiRoute = pathname.startsWith("/api/");

  try {
    const supabase = createServerClient(
      getSupabaseUrl(),
      getSupabaseAnonKey(),
      {
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
          setAll(toSet: { name: string; value: string; options?: any }[]) {
            toSet.forEach(({ name, value }) => request.cookies.set(name, value));
            response = NextResponse.next({ request });
            toSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
          },
        },
      }
    );

    const {
      data: { user },
      error: authErr,
    } = await supabase.auth.getUser();

    if (authErr || !user) {
      if (!isPublic && pathname !== "/") {
        if (isApiRoute) {
          return {
            response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
            userId: null,
            role: null,
            shortCircuited: true,
          };
        }
        return {
          response: NextResponse.redirect(new URL("/login", request.url)),
          userId: null,
          role: null,
          shortCircuited: true,
        };
      }
      return { response, userId: null, role: null, shortCircuited: false };
    }

    // Resolve authoritative role from database profiles (RLS allows reading own profile via auth.uid())
    // Never trust client-modifiable cookies for RBAC decisions!
    let dbRole: string | null = null;
    if (!isApiRoute) {
      const { data: prof } = await supabase
        .from("profiles")
        .select("role")
        .eq("id", user.id)
        .maybeSingle();
      dbRole = (prof?.role as string) || null;
      if (dbRole) {
        response.cookies.set("user-role", dbRole, {
          path: "/",
          maxAge: 60 * 60 * 24 * 7,
          sameSite: "lax",
          secure: process.env.NODE_ENV === "production",
        });
      }
    }

    if (pathname === "/login" || pathname === "/") {
      const effectiveRole = dbRole || "client";
      if (effectiveRole === "client") {
        return {
          response: NextResponse.redirect(new URL("/client", request.url)),
          userId: user.id,
          role: effectiveRole,
          shortCircuited: true,
        };
      } else if (effectiveRole === "senior_technician") {
        return {
          response: NextResponse.redirect(new URL("/senior-technician", request.url)),
          userId: user.id,
          role: effectiveRole,
          shortCircuited: true,
        };
      } else if (effectiveRole === "technician") {
        return {
          response: NextResponse.redirect(new URL("/technician/route", request.url)),
          userId: user.id,
          role: effectiveRole,
          shortCircuited: true,
        };
      }
      return {
        response: NextResponse.redirect(new URL("/dashboard", request.url)),
        userId: user.id,
        role: effectiveRole,
        shortCircuited: true,
      };
    }

    return { response, userId: user.id, role: dbRole, shortCircuited: false };
  } catch (err) {
    console.error("Middleware auth check failed:", err);
    // Fail CLOSED for protected routes
    if (!isPublic && pathname !== "/") {
      if (isApiRoute) {
        return {
          response: NextResponse.json({ error: "Authentication service unavailable" }, { status: 503 }),
          userId: null,
          role: null,
          shortCircuited: true,
        };
      }
      return {
        response: NextResponse.redirect(new URL("/login", request.url)),
        userId: null,
        role: null,
        shortCircuited: true,
      };
    }
    return { response, userId: null, role: null, shortCircuited: false };
  }
}
