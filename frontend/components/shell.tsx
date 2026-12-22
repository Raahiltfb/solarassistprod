"use client";
import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import {
  clearClientCache,
  prefetchClientCache,
  setActiveCacheUser,
} from "@/lib/client-cache";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { LayoutDashboard, Activity, Building2, Bell, Ticket, SprayCan, Wrench, Navigation, BarChart3, Users, Settings, LogOut, User as UserIcon, MoreHorizontal, Package, FileCheck2, PlusCircle } from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";
import { NotificationBell } from "@/components/notification-bell";
import { DemoBar } from "@/components/demo-bar";
import { ROLE_LABELS } from "@/lib/permissions";
import type { Profile } from "@/lib/types";

const NAV = [
  // Client Role
  {
    href: "/client",
    label: "Portfolio",
    mobileLabel: "Portfolio",
    icon: LayoutDashboard,
    roles: ["client"],
    subPaths: [],
  },
  {
    href: "/client/sites",
    label: "My Sites",
    mobileLabel: "Sites",
    icon: Building2,
    roles: ["client"],
    subPaths: [],
  },
  {
    href: "/client/reports",
    label: "Monthly Reports",
    mobileLabel: "Reports",
    icon: BarChart3,
    roles: ["client"],
    subPaths: [],
  },
  {
    href: "/settings",
    label: "Account & Password",
    mobileLabel: "Account",
    icon: Settings,
    roles: ["client"],
    subPaths: [],
  },

  // Admin & EPC Admin Roles (Primary Hub Architecture)
  {
    href: "/dashboard",
    label: "Command Center",
    mobileLabel: "Command",
    icon: LayoutDashboard,
    roles: ["super_admin", "epc_admin"],
    subPaths: [],
  },
  {
    href: "/overview",
    label: "Director's View",
    mobileLabel: "Director",
    icon: Activity,
    roles: ["super_admin"],
    subPaths: [],
  },
  {
    href: "/service-requests",
    label: "Operations",
    mobileLabel: "Operations",
    icon: Wrench,
    roles: ["super_admin", "epc_admin"],
    subPaths: ["/tickets", "/operations/routes", "/workforce", "/senior-technician"],
  },
  {
    href: "/cleaning",
    label: "Cleaning",
    mobileLabel: "Cleaning",
    icon: SprayCan,
    roles: ["super_admin", "epc_admin"],
    subPaths: ["/cleaning/planner", "/cleaning/visits", "/cleaning/locations", "/cleaning/teams", "/cleaning/policies"],
  },
  {
    href: "/sites",
    label: "Assets",
    mobileLabel: "Assets",
    icon: Building2,
    roles: ["super_admin", "epc_admin"],
    subPaths: ["/alerts", "/inverters", "/onboarding"],
  },
  {
    href: "/diagnostics",
    label: "Technical Intelligence",
    mobileLabel: "Tech Intel",
    icon: Activity,
    roles: ["super_admin", "epc_admin"],
    subPaths: [],
  },
  {
    href: "/contracts",
    label: "Contracts & SLA",
    mobileLabel: "Contracts",
    icon: FileCheck2,
    roles: ["super_admin", "epc_admin"],
    subPaths: [],
  },
  {
    href: "/reports",
    label: "Clients & Reports",
    mobileLabel: "Reports",
    icon: BarChart3,
    roles: ["super_admin", "epc_admin"],
    subPaths: [],
  },
  {
    href: "/settings",
    label: "Configuration",
    mobileLabel: "Settings",
    icon: Settings,
    roles: ["super_admin", "epc_admin"],
    subPaths: ["/users"],
  },

  // Senior Technician Role (Technical Troubleshooting Command Centre + Full Assets & Monitoring)
  {
    href: "/senior-technician",
    label: "Command Centre",
    mobileLabel: "Command",
    icon: LayoutDashboard,
    roles: ["senior_technician"],
    subPaths: [],
  },
  {
    href: "/senior-technician/queue",
    label: "Troubleshooting Queue",
    mobileLabel: "Queue",
    icon: Wrench,
    roles: ["senior_technician"],
    subPaths: ["/senior-technician/issues"],
  },
  {
    href: "/overview",
    label: "Fleet Overview",
    mobileLabel: "Fleet",
    icon: Activity,
    roles: ["senior_technician"],
    subPaths: [],
  },
  {
    href: "/sites",
    label: "Assets",
    mobileLabel: "Assets",
    icon: Building2,
    roles: ["senior_technician"],
    subPaths: ["/alerts", "/inverters"],
  },
  {
    href: "/diagnostics",
    label: "Technical Intelligence",
    mobileLabel: "Tech Intel",
    icon: Activity,
    roles: ["senior_technician"],
    subPaths: [],
  },
  {
    href: "/senior-technician/cleaning",
    label: "Cleaning",
    mobileLabel: "Cleaning",
    icon: SprayCan,
    roles: ["senior_technician"],
    subPaths: [],
  },
  {
    href: "/reports",
    label: "Reports",
    mobileLabel: "Reports",
    icon: BarChart3,
    roles: ["senior_technician"],
    subPaths: [],
  },

  // Technician Role
  {
    href: "/dashboard",
    label: "My Work",
    mobileLabel: "Work",
    icon: LayoutDashboard,
    roles: ["technician"],
    subPaths: [],
  },
  {
    href: "/service-requests",
    label: "Assigned Tasks",
    mobileLabel: "Tasks",
    icon: Wrench,
    roles: ["technician"],
    subPaths: [],
  },
  {
    href: "/technician/cleaning",
    label: "Log Cleaning",
    mobileLabel: "Cleaning",
    icon: SprayCan,
    roles: ["technician"],
    subPaths: [],
  },
];

export function Shell({ profile, children }: { profile: Profile; children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const boundCacheUidRef = useRef<string | null>(null);

  // Bind client SWR cache synchronously on the client BEFORE child page effects run
  // so cached views hydrate instantly on mount and user switches purge stale data immediately.
  if (typeof window !== "undefined" && boundCacheUidRef.current !== profile.id) {
    setActiveCacheUser(profile.id);
    boundCacheUidRef.current = profile.id;
  }

  useEffect(() => {
    setActiveCacheUser(profile.id);
    // Warm high-traffic operational endpoints silently in the background so switching tabs is instant.
    const timer = window.setTimeout(() => {
      const now = new Date();
      const cyclePeriod = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
      if (
        profile.role === "super_admin" ||
        profile.role === "epc_admin" ||
        profile.role === "senior_technician"
      ) {
        prefetchClientCache(
          `cleaning:overview:${cyclePeriod}`,
          `/api/cleaning/overview?cycle_period=${encodeURIComponent(cyclePeriod)}`,
          45_000
        );
      }
      if (profile.role === "super_admin") {
        prefetchClientCache(
          "directors-view:last_30_days:previous_period",
          "/api/directors-view?preset=last_30_days&compare=previous_period",
          60_000
        );
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [profile.id, profile.role]);

  async function signOut() {
    clearClientCache();
    document.cookie = "user-role=; path=/; max-age=0; expires=Thu, 01 Jan 1970 00:00:00 GMT";
    document.cookie = "demo-mode=; path=/; max-age=0; expires=Thu, 01 Jan 1970 00:00:00 GMT";
    try {
      localStorage.removeItem("user-role");
      localStorage.removeItem("solarassist_offline_queue_v1");
      localStorage.removeItem("solarassist_cached_today_route_v1");
    } catch (e) {}
    await createClient().auth.signOut();
    window.location.href = "/login";
  }

  const items = NAV.filter((n) => n.roles.includes(profile.role));
  const homeHref =
    profile.role === "senior_technician"
      ? "/senior-technician"
      : profile.role === "client"
      ? "/client"
      : profile.role === "technician"
      ? "/technician/route"
      : "/dashboard";
  const displayName = profile.full_name || profile.username || "User";
  const initials = displayName.split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase();

  return (
    <div className="min-h-screen flex bg-background">
      <aside className="hidden md:flex w-60 shrink-0 border-r bg-card flex-col" data-testid="sidebar">
        <div className="flex items-center justify-center px-4 h-20 border-b">
          <Link href={homeHref} className="flex items-center justify-center transition-opacity hover:opacity-90">
            <img src="/logo-full.png" alt="Solar Assist Logo" className="dark:hidden h-[74px] w-[74px] object-contain" />
            <img src="/logo-full-dark-trans.png" alt="Solar Assist Logo" className="hidden dark:block h-[74px] w-[74px] object-contain" />
          </Link>
        </div>
        <nav className="flex-1 p-3 space-y-1">
          {items.map((it) => {
            const Active =
              pathname === it.href ||
              (it.href !== "/dashboard" && pathname.startsWith(it.href + "/")) ||
              it.subPaths?.some((sp) => pathname === sp || pathname.startsWith(sp + "/"));
            return (
              <Link
                key={it.href}
                href={it.href}
                prefetch={true}
                data-testid={`nav-${it.href.slice(1)}`}
                className={cn(
                  "flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium transition-colors",
                  Active ? "bg-primary/10 text-primary" : "text-muted-foreground hover:text-foreground hover:bg-accent",
                )}
              >
                <it.icon className="h-4 w-4" /> {it.label}
              </Link>
            );
          })}
        </nav>
        <div className="p-3 border-t text-xs text-muted-foreground">
          v0.1 · PWA ready
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        <DemoBar currentRole={profile.role} username={profile.username} email={profile.email} />
        {/* Mobile Header */}
        <header className="h-16 md:h-20 border-b bg-card/80 backdrop-blur flex items-center px-4 md:px-6 sticky top-0 z-30">
          <Link href={homeHref} className="md:hidden flex items-center gap-2 transition-opacity hover:opacity-90">
            <img src="/logo-icon.png" alt="Solar Assist Logo" className="dark:hidden h-10 w-10 object-contain" />
            <img src="/logo-icon-dark-trans.png" alt="Solar Assist Logo" className="hidden dark:block h-10 w-10 object-contain" />
          </Link>

          <div className="ml-auto flex items-center gap-2 sm:gap-3">
            <span className="text-[11px] sm:text-xs px-2.5 py-0.5 sm:py-1 rounded-full bg-primary/10 text-primary font-semibold">
              {ROLE_LABELS[profile.role]}
            </span>
            {profile.role !== "client" && <NotificationBell role={profile.role} />}
            <ThemeToggle />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" className="h-10 w-10 p-0 sm:w-auto sm:px-2 gap-2" data-testid="user-menu">
                  <div className="h-8 w-8 rounded-full bg-primary/10 text-primary flex items-center justify-center text-xs font-bold shrink-0">
                    {initials}
                  </div>
                  <span className="hidden sm:inline text-sm font-medium">{displayName}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuLabel>
                  <div className="font-medium break-words leading-tight">{displayName}</div>
                  {profile.username && (
                    <div className="text-xs text-muted-foreground font-mono mt-0.5">@{profile.username}</div>
                  )}
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link href="/settings">
                    <UserIcon className="h-4 w-4 mr-2" /> Account Settings
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={signOut} data-testid="sign-out">
                  <LogOut className="h-4 w-4 mr-2" /> Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        {/* Main Content Area */}
        <main className="flex-1 p-4 md:p-6 lg:p-8 max-w-[1400px] w-full mx-auto animate-fade-in pb-20 md:pb-8 min-w-0 overflow-x-hidden">
          {children}
        </main>

        {/* Fixed Mobile Bottom Navigation Bar (Native Mobile PWA feel) */}
        {(() => {
          const isOverflow = items.length > 5;
          const primaryHrefs =
            profile.role === "senior_technician"
              ? ["/senior-technician", "/senior-technician/queue", "/sites", "/diagnostics"]
              : ["/dashboard", "/service-requests", "/cleaning", "/sites"];
          const primaryItems = isOverflow 
            ? items.filter((it) => primaryHrefs.includes(it.href)) 
            : items;
          const moreItems = isOverflow 
            ? items.filter((it) => !primaryHrefs.includes(it.href)) 
            : [];
          const isMoreActive = moreItems.some((it) => 
            pathname === it.href || 
            (it.href !== "/dashboard" && pathname.startsWith(it.href + "/")) ||
            it.subPaths?.some((sp) => pathname === sp || pathname.startsWith(sp + "/"))
          );

          const totalNavItems = primaryItems.length + (isOverflow ? 1 : 0);
          const gridColsClass = 
            totalNavItems === 1 ? "grid-cols-1" :
            totalNavItems === 2 ? "grid-cols-2" :
            totalNavItems === 3 ? "grid-cols-3" :
            totalNavItems === 4 ? "grid-cols-4" : "grid-cols-5";

          return (
            <nav
              className={cn(
                "md:hidden fixed bottom-0 left-0 right-0 z-40 bg-card/95 backdrop-blur border-t h-16 safe-area-pb shadow-lg grid items-center px-1",
                gridColsClass
              )}
              data-testid="mobile-nav"
            >
              {primaryItems.map((it) => {
                const Active =
                  pathname === it.href ||
                  (it.href !== "/dashboard" && pathname.startsWith(it.href + "/")) ||
                  it.subPaths?.some((sp) => pathname === sp || pathname.startsWith(sp + "/"));
                return (
                  <Link
                    key={it.href}
                    href={it.href}
                    prefetch={true}
                    className={cn(
                      "flex flex-col items-center justify-center h-full py-1 text-[11px] font-medium transition-colors gap-0.5 min-w-0 px-0.5 overflow-hidden",
                      Active ? "text-primary font-bold" : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    <it.icon className={cn("h-5 w-5 shrink-0", Active ? "text-primary stroke-[2.5]" : "text-muted-foreground")} />
                    <span className="w-full text-center text-[10px] leading-tight truncate px-0.5 block max-w-full">
                      {(it as any).mobileLabel || it.label}
                    </span>
                  </Link>
                );
              })}

              {isOverflow && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      className={cn(
                        "flex flex-col items-center justify-center h-full py-1 text-[11px] font-medium transition-colors gap-0.5 min-w-0 px-0.5 overflow-hidden focus:outline-none",
                        isMoreActive ? "text-primary font-bold" : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <MoreHorizontal className={cn("h-5 w-5 shrink-0", isMoreActive ? "text-primary stroke-[2.5]" : "text-muted-foreground")} />
                      <span className="w-full text-center text-[10px] leading-tight truncate px-0.5 block max-w-full">
                        More
                      </span>
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" side="top" sideOffset={12} className="w-56 mb-2">
                    <DropdownMenuLabel className="text-xs text-muted-foreground font-normal">More Features</DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    {moreItems.map((it) => {
                      const itemActive =
                        pathname === it.href ||
                        (it.href !== "/dashboard" && pathname.startsWith(it.href + "/")) ||
                        it.subPaths?.some((sp) => pathname === sp || pathname.startsWith(sp + "/"));
                      return (
                        <DropdownMenuItem key={it.href} asChild className={cn(itemActive && "bg-primary/10 text-primary font-semibold")}>
                          <Link href={it.href} className="flex items-center gap-2.5 py-2 cursor-pointer">
                            <it.icon className={cn("h-4 w-4", itemActive ? "text-primary" : "text-muted-foreground")} />
                            <span>{it.label}</span>
                          </Link>
                        </DropdownMenuItem>
                      );
                    })}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </nav>
          );
        })()}
      </div>
    </div>
  );
}
