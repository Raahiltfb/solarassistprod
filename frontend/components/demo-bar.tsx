"use client";

import React, { useEffect, useState } from "react";
import { ShieldCheck, Wrench, HardHat, Building2, RotateCcw, Sparkles, ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import type { Role } from "@/lib/types";

const DEMO_ROLES: Array<{
  key: "epc_admin" | "senior_technician" | "technician" | "client";
  label: string;
  shortLabel: string;
  icon: any;
  pitch: string;
}> = [
  {
    key: "epc_admin",
    label: "Admin",
    shortLabel: "Admin",
    icon: ShieldCheck,
    pitch: "Command Center, Automated Cleaning Planner, Verifiable Cleaning Logs (Team + GPS) & Fleet Reports.",
  },
  {
    key: "senior_technician",
    label: "Senior Tech",
    shortLabel: "Sr. Tech",
    icon: Wrench,
    pitch: "Remote string-level diagnostics, fault triage queue, and delegating physical inspections.",
  },
  {
    key: "technician",
    label: "Field Tech",
    shortLabel: "Tech",
    icon: HardHat,
    pitch: "Mobile route, offline-capable cleaning execution, GPS geo-tagging & before/after photo proof.",
  },
  {
    key: "client",
    label: "Client Portal",
    shortLabel: "Client",
    icon: Building2,
    pitch: "Live portfolio transparency, cleaning acknowledgments & downloadable PDF reports (Wing comparison + inverter yield).",
  },
];

export function DemoBar({
  currentRole,
  username,
  email,
}: {
  currentRole: Role;
  username?: string | null;
  email?: string | null;
}) {
  const [isDemo, setIsDemo] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [showPitch, setShowPitch] = useState(true);

  useEffect(() => {
    const cookieMatch =
      typeof document !== "undefined" && document.cookie.includes("demo-mode=1");
    const profileMatch =
      Boolean(username?.toLowerCase().startsWith("demo")) ||
      Boolean(email?.toLowerCase().startsWith("demo."));
    setIsDemo(cookieMatch || profileMatch);
  }, [username, email]);

  if (!isDemo) return null;

  const activeConfig = DEMO_ROLES.find((r) => r.key === currentRole) || DEMO_ROLES[0];

  async function handleSwitch(targetRole: string) {
    if (targetRole === currentRole || switching) return;
    setSwitching(targetRole);
    try {
      const res = await fetch("/api/demo/switch-role", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetRole }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to switch demo role");
      }
      document.cookie = `user-role=${targetRole}; path=/; max-age=${60 * 60 * 24 * 7}`;
      document.cookie = `demo-mode=1; path=/; max-age=${60 * 60 * 24 * 7}`;
      window.location.href = data.redirectUrl || "/dashboard";
    } catch (err: any) {
      toast.error(err?.message || "Failed to switch role");
      setSwitching(null);
    }
  }

  async function handleReset() {
    if (resetting) return;
    setResetting(true);
    try {
      const res = await fetch("/api/demo/reset", { method: "POST" });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to reset demo data");
      }
      toast.success("Demo data reset to clean starting state.");
      window.location.reload();
    } catch (err: any) {
      toast.error(err?.message || "Failed to reset demo data");
      setResetting(false);
    }
  }

  return (
    <div
      className="print:hidden border-b bg-gradient-to-r from-emerald-950 via-slate-900 to-slate-900 text-white px-3 sm:px-5 py-2"
      data-testid="demo-control-bar"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge className="bg-emerald-500/20 text-emerald-300 border border-emerald-400/30 text-[10px] font-bold uppercase tracking-wider gap-1">
            <Sparkles className="h-3 w-3" />
            Demo Mode
          </Badge>

          <div className="inline-flex flex-wrap items-center rounded-lg bg-white/10 p-0.5 gap-0.5">
            {DEMO_ROLES.map((item) => {
              const Icon = item.icon;
              const active = currentRole === item.key;
              const loadingThis = switching === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  disabled={Boolean(switching)}
                  onClick={() => handleSwitch(item.key)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-semibold transition-all",
                    active
                      ? "bg-emerald-500 text-slate-950 shadow-sm"
                      : "text-slate-200 hover:bg-white/10 hover:text-white",
                    switching && !loadingThis && "opacity-60"
                  )}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="hidden sm:inline">
                    {loadingThis ? "Switching..." : item.label}
                  </span>
                  <span className="sm:hidden">
                    {loadingThis ? "..." : item.shortLabel}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setShowPitch((p) => !p)}
            className="h-7 px-2 text-[11px] text-slate-300 hover:text-white hover:bg-white/10 gap-1"
            title="Toggle pitch talking points"
          >
            <span>Pitch Guide</span>
            {showPitch ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={resetting}
            onClick={handleReset}
            className="h-7 px-2.5 text-[11px] bg-white/10 border-white/20 text-white hover:bg-white/20 hover:text-white gap-1"
          >
            <RotateCcw className={cn("h-3 w-3", resetting && "animate-spin")} />
            <span>{resetting ? "Resetting..." : "Reset Demo"}</span>
          </Button>
        </div>
      </div>

      {showPitch && (
        <div className="mt-1.5 text-[11px] text-emerald-200/90 flex items-center gap-1.5">
          <span className="font-semibold text-emerald-300">{activeConfig.label} View:</span>
          <span>{activeConfig.pitch}</span>
        </div>
      )}
    </div>
  );
}
