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
];

const seniorTechnicianBlockedRoutes = [
  "/users",
  "/contracts",
  "/inventory",
  "/onboarding",
  "/reports",
  "/workforce",
  "/operations",
  "/cleaning",
  "/technician",
  "/client",
];

export async function middleware(request: NextRequest) {
  const response = await updateSession(request);

  const pathname = request.nextUrl.pathname;

  if (pathname.startsWith("/work-orders") || pathname.startsWith("/workorders")) {
    const newPath = pathname.replace(/^\/(work-orders|workorders)/, "/service-requests");
    return NextResponse.redirect(new URL(newPath + request.nextUrl.search, request.url));
  }

  const role =
    request.cookies.get("user-role")?.value;

  if (role === "client") {
    if (pathname === "/dashboard" || pathname === "/" || pathname.startsWith("/senior-technician")) {
      return NextResponse.redirect(
        new URL("/client", request.url)
      );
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