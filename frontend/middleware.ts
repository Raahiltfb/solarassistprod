import { type NextRequest, NextResponse } from "next/server";

import { updateSession } from "@/lib/supabase/middleware";

const technicianBlockedRoutes = [
  "/alerts",
  "/reports",
  "/users",
  "/sites",
  "/settings",
  "/cleaning",
  "/contracts",
  "/inventory",
  "/onboarding",
  "/senior-technician",
  "/diagnostics",
  "/overview",
  "/tickets",
  "/workforce",
  "/operations",
  "/client",
  "/inverters",
];

const seniorTechnicianBlockedRoutes = [
  "/users",
  "/contracts",
  "/inventory",
  "/onboarding",
  "/workforce",
  "/operations",
  "/cleaning",
  "/technician",
  "/client",
];

// Client users are ONLY allowed on /client, /client/*, and /settings
const clientAllowedPagePrefixes = ["/client", "/settings"];

export async function middleware(request: NextRequest) {
  const { response, userId, role, shortCircuited } = await updateSession(request);
  if (shortCircuited) {
    return response;
  }

  const pathname = request.nextUrl.pathname;

  // API routes handle their own fine-grained RBAC/org authorization via requireAuth()
  if (pathname.startsWith("/api/")) {
    return response;
  }

  if (pathname.startsWith("/work-orders") || pathname.startsWith("/workorders")) {
    const newPath = pathname.replace(/^\/(work-orders|workorders)/, "/service-requests");
    return NextResponse.redirect(new URL(newPath + request.nextUrl.search, request.url));
  }

  // Only enforce role-based page redirects for authenticated sessions using DB-verified role
  if (!userId || !role) {
    return response;
  }

  if (role === "client") {
    const isAllowed = clientAllowedPagePrefixes.some(
      (prefix) => pathname === prefix || pathname.startsWith(prefix + "/")
    );
    if (!isAllowed) {
      return NextResponse.redirect(new URL("/client", request.url));
    }
  }

  if (role === "senior_technician") {
    if (pathname === "/dashboard" || pathname === "/") {
      return NextResponse.redirect(new URL("/senior-technician", request.url));
    }

    const isBlocked = seniorTechnicianBlockedRoutes.some(
      (route) => pathname === route || pathname.startsWith(route + "/")
    );
    if (isBlocked) {
      return NextResponse.redirect(new URL("/senior-technician", request.url));
    }
  }

  if (role === "technician") {
    if (pathname === "/dashboard" || pathname === "/" || pathname === "/technician") {
      return NextResponse.redirect(new URL("/technician/route", request.url));
    }

    const isTechnicianRoute = pathname.startsWith("/technician");
    const isBlocked = technicianBlockedRoutes.some(
      (route) => pathname === route || pathname.startsWith(route + "/")
    );

    if (isBlocked && !isTechnicianRoute) {
      return NextResponse.redirect(new URL("/technician/route", request.url));
    }
  }

  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
