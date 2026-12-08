"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { Wrench, SprayCan, Navigation, Users, Ticket, Building2, Bell, Settings, ShieldCheck, LayoutDashboard, Calendar, CheckCircle2, Package, PlusCircle } from "lucide-react";

interface SubNavProps {
  hub: "operations" | "cleaning" | "assets" | "configuration";
}

const HUB_TABS = {
  cleaning: [
    { href: "/cleaning", label: "Overview", icon: LayoutDashboard },
    { href: "/cleaning/planner", label: "Monthly Planner", icon: Calendar },
    { href: "/cleaning/visits", label: "Visits & History", icon: CheckCircle2 },
    { href: "/cleaning/locations", label: "Location Groups", icon: Building2 },
    { href: "/cleaning/teams", label: "Teams & Capacity", icon: Users },
    { href: "/cleaning/policies", label: "Site Policies", icon: Settings },
  ],
  operations: [
    { href: "/senior-technician/queue", label: "Troubleshooting Queue", icon: Wrench },
    { href: "/service-requests", label: "Technical Work Orders", icon: Wrench },
    { href: "/tickets", label: "Incidents & Tickets", icon: Ticket },
    { href: "/operations/routes", label: "Routes & Dispatch", icon: Navigation },
    { href: "/workforce", label: "Technician Directory", icon: Users },
  ],
  assets: [
    { href: "/sites", label: "Fleet Sites", icon: Building2 },
    { href: "/onboarding", label: "Onboard Plant", icon: PlusCircle },
    { href: "/alerts", label: "Telemetry & Alarms", icon: Bell },
  ],
  configuration: [
    { href: "/settings", label: "System Settings", icon: Settings },
    { href: "/users", label: "Users & Roles", icon: ShieldCheck },
  ],
};

export function SubNav({ hub }: SubNavProps) {
  const pathname = usePathname();
  const [role, setRole] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const stored = localStorage.getItem("user-role") || 
        document.cookie.split("; ").find((row) => row.startsWith("user-role="))?.split("=")[1];
      if (stored) setRole(stored);
    }
  }, []);

  const allTabs = HUB_TABS[hub] || [];
  const tabs = allTabs.filter((tab) => {
    if (role === "technician") {
      if (tab.href === "/inventory" || tab.href === "/workforce" || tab.href === "/senior-technician/queue") return false;
    }
    if (role === "senior_technician") {
      if (tab.href === "/onboarding") return false;
    }
    return true;
  });

  return (
    <div className="border-b mb-6 bg-card/30 -mx-4 px-4 md:-mx-6 md:px-6 -mt-2 pt-2">
      <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
        {tabs.map((tab) => {
          const isActive = pathname === tab.href || (tab.href !== "/service-requests" && tab.href !== "/cleaning" && tab.href !== "/sites" && tab.href !== "/settings" && pathname.startsWith(tab.href + "/"));
          const Icon = tab.icon;

          return (
            <Link
              key={tab.href}
              href={tab.href}
              prefetch={true}
              className={cn(
                "flex items-center gap-2 px-3.5 py-2.5 text-xs font-semibold rounded-t-lg transition-colors border-b-2 whitespace-nowrap",
                isActive
                  ? "border-primary text-primary bg-primary/5"
                  : "border-transparent text-muted-foreground hover:text-foreground hover:bg-muted/50"
              )}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span>{tab.label}</span>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
