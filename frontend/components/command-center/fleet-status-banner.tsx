"use client";

import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AlertTriangle,
  AlertCircle,
  ShieldCheck,
  Wrench,
  SprayCan,
  Layers,
  WifiOff,
  ArrowRight,
} from "lucide-react";

interface FleetStatusBannerProps {
  totalSites: number;
  monitoredSitesCount: number;
  // Pillar 1: Cleanings
  overdueCleanings: number;
  cleaningsDueThisWeek: number;
  monthlyCleaningsCompleted: number;
  monthlyCleaningsTotal: number;
  // Pillar 2: Offline Sites
  offlineSites: number;
  partialOfflineSites: number;
  offlineInverters: number;
  totalInverters: number;
  // Pillar 3: String Issues (from Technical Intelligence)
  stringIssueSitesCount: number;
  flaggedStringsCount: number;
  stringDailyLossInr: number;
  // Pillar 4: Other Issues
  openTicketsCount: number;
  otherAlertsCount: number;
  unassignedJobsCount: number;
}

export function FleetStatusBanner({
  totalSites,
  monitoredSitesCount,
  overdueCleanings,
  cleaningsDueThisWeek,
  monthlyCleaningsCompleted,
  monthlyCleaningsTotal,
  offlineSites,
  partialOfflineSites,
  offlineInverters,
  totalInverters,
  stringIssueSitesCount,
  flaggedStringsCount,
  stringDailyLossInr,
  openTicketsCount,
  otherAlertsCount,
  unassignedJobsCount,
}: FleetStatusBannerProps) {
  const totalOfflineAffected = offlineSites + partialOfflineSites;
  const otherIssuesCount = openTicketsCount + otherAlertsCount + unassignedJobsCount;
  const totalActionItems =
    overdueCleanings + totalOfflineAffected + stringIssueSitesCount + otherIssuesCount;
  const isFleetAllNormal = totalActionItems === 0;

  return (
    <div className="space-y-4" data-testid="fleet-status-banner">
      {/* 1. EXECUTIVE SUMMARY HERO BAR */}
      <Card
        className={`overflow-hidden border shadow-md transition-all ${
          isFleetAllNormal
            ? "bg-gradient-to-r from-emerald-500/10 via-card to-card border-emerald-500/30"
            : "bg-gradient-to-r from-destructive/10 via-amber-500/10 to-card border-amber-500/40"
        }`}
      >
        <CardContent className="p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-4 min-w-0 flex-1">
              <div
                className={`flex items-center justify-center h-12 w-12 sm:h-14 sm:w-14 rounded-2xl shrink-0 ${
                  isFleetAllNormal
                    ? "bg-emerald-500/20 text-emerald-600 dark:text-emerald-400"
                    : "bg-destructive/15 text-destructive"
                }`}
              >
                {isFleetAllNormal ? (
                  <ShieldCheck className="h-7 w-7 sm:h-8 sm:w-8" />
                ) : (
                  <AlertCircle className="h-7 w-7 sm:h-8 sm:w-8" />
                )}
              </div>

              <div className="space-y-1.5 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg sm:text-2xl font-bold tracking-tight text-foreground">
                    {isFleetAllNormal
                      ? `All ${totalSites} Sites Operating Normally`
                      : `${totalActionItems} Action ${totalActionItems === 1 ? "Item" : "Items"} Across Fleet`}
                  </h2>
                  <Badge
                    variant={isFleetAllNormal ? "success" : "destructive"}
                    className="text-[11px] px-2.5 py-0.5 font-bold uppercase tracking-wider"
                  >
                    {isFleetAllNormal ? "All Clear" : "Action Required"}
                  </Badge>
                </div>
                <p className="text-xs sm:text-sm text-muted-foreground max-w-3xl">
                  {isFleetAllNormal
                    ? `All ${monitoredSitesCount} monitored plants are online with zero string anomalies, no open faults, and no overdue cleanings.`
                    : `Organized below into Cleanings, Offline Sites, String Issues, and Other Issues so your team knows immediately what to handle first.`}
                </p>

                {/* Quick Jump Buttons for the 4 Operational Buckets */}
                {!isFleetAllNormal && (
                  <div className="flex flex-wrap items-center gap-2 pt-2">
                    {overdueCleanings > 0 && (
                      <Link href="/cleaning">
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 text-xs font-semibold border-amber-600/50 text-amber-800 dark:text-amber-300 hover:bg-amber-600/10 gap-1.5"
                        >
                          <SprayCan className="h-3.5 w-3.5" />
                          {overdueCleanings} Overdue {overdueCleanings === 1 ? "Cleaning" : "Cleanings"}
                        </Button>
                      </Link>
                    )}
                    {totalOfflineAffected > 0 && (
                      <Link href="/sites?status=offline">
                        <Button size="sm" variant="destructive" className="h-8 text-xs font-semibold gap-1.5">
                          <WifiOff className="h-3.5 w-3.5" />
                          {totalOfflineAffected} Offline {totalOfflineAffected === 1 ? "Site" : "Sites"}
                        </Button>
                      </Link>
                    )}
                    {stringIssueSitesCount > 0 && (
                      <Link href="/diagnostics?tab=fleet">
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 text-xs font-semibold border-orange-500/50 text-orange-700 dark:text-orange-300 hover:bg-orange-500/10 gap-1.5"
                        >
                          <Layers className="h-3.5 w-3.5" />
                          {stringIssueSitesCount} String {stringIssueSitesCount === 1 ? "Issue" : "Issues"} ({flaggedStringsCount} strings)
                        </Button>
                      </Link>
                    )}
                    {otherIssuesCount > 0 && (
                      <Link href="/tickets">
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 text-xs font-semibold border-primary/50 text-primary hover:bg-primary/10 gap-1.5"
                        >
                          <Wrench className="h-3.5 w-3.5" />
                          {otherIssuesCount} Other {otherIssuesCount === 1 ? "Issue" : "Issues"}
                        </Button>
                      </Link>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 2. FOUR CORE OPERATIONAL PILLAR CARDS */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Pillar 1: Cleanings */}
        <Link href="/cleaning" className="block group">
          <Card className="hover:border-amber-500/60 hover:shadow-md transition-all h-full bg-card group-hover:bg-accent/20">
            <CardContent className="p-4 flex flex-col justify-between h-full space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                  <SprayCan className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                  Cleanings
                </span>
                <Badge
                  variant={overdueCleanings > 0 ? "warning" : "secondary"}
                  className="font-mono text-xs"
                >
                  {overdueCleanings > 0 ? `${overdueCleanings} Overdue` : "On Track"}
                </Badge>
              </div>

              <div>
                <div className="text-2xl font-bold font-mono text-foreground">
                  {overdueCleanings}{" "}
                  <span className="text-xs font-sans font-normal text-muted-foreground">
                    Overdue {overdueCleanings === 1 ? "Site" : "Sites"}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  {cleaningsDueThisWeek > 0
                    ? `${cleaningsDueThisWeek} due in next 7 days`
                    : monthlyCleaningsTotal > 0
                    ? `${monthlyCleaningsCompleted}/${monthlyCleaningsTotal} monthly visits done`
                    : `${totalSites} sites configured`}
                </p>
              </div>

              <div className="flex items-center justify-between pt-2 border-t text-xs font-semibold text-amber-700 dark:text-amber-400 group-hover:underline">
                <span>Open Cleaning Hub</span>
                <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
              </div>
            </CardContent>
          </Card>
        </Link>

        {/* Pillar 2: Offline Sites */}
        <Link href="/sites?status=offline" className="block group">
          <Card className="hover:border-destructive/60 hover:shadow-md transition-all h-full bg-card group-hover:bg-accent/20">
            <CardContent className="p-4 flex flex-col justify-between h-full space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                  <WifiOff className="h-4 w-4 text-destructive" />
                  Offline Sites
                </span>
                <Badge
                  variant={totalOfflineAffected > 0 ? "destructive" : "secondary"}
                  className="font-mono text-xs"
                >
                  {totalOfflineAffected}
                </Badge>
              </div>

              <div>
                <div className="text-2xl font-bold font-mono text-foreground">
                  {totalOfflineAffected}{" "}
                  <span className="text-xs font-sans font-normal text-muted-foreground">
                    / {monitoredSitesCount} Monitored
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  {totalOfflineAffected > 0 ? (
                    <span className="text-destructive font-semibold">
                      {offlineSites} full · {partialOfflineSites} partial ({offlineInverters}/{totalInverters} inv)
                    </span>
                  ) : (
                    <span className="text-emerald-600 font-medium">100% Monitored Sites Online</span>
                  )}
                </p>
              </div>

              <div className="flex items-center justify-between pt-2 border-t text-xs font-semibold text-destructive group-hover:underline">
                <span>Inspect Offline Sites</span>
                <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
              </div>
            </CardContent>
          </Card>
        </Link>

        {/* Pillar 3: String Issues (Live from Technical Intelligence) */}
        <Link href="/diagnostics?tab=fleet" className="block group">
          <Card className="hover:border-orange-500/60 hover:shadow-md transition-all h-full bg-card group-hover:bg-accent/20">
            <CardContent className="p-4 flex flex-col justify-between h-full space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                  <Layers className="h-4 w-4 text-orange-600 dark:text-orange-400" />
                  String Issues
                </span>
                <Badge
                  variant={stringIssueSitesCount > 0 ? "warning" : "secondary"}
                  className="font-mono text-xs"
                >
                  {flaggedStringsCount} {flaggedStringsCount === 1 ? "String" : "Strings"}
                </Badge>
              </div>

              <div>
                <div className="text-2xl font-bold font-mono text-foreground">
                  {stringIssueSitesCount}{" "}
                  <span className="text-xs font-sans font-normal text-muted-foreground">
                    {stringIssueSitesCount === 1 ? "Site Flagged" : "Sites Flagged"}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  {stringIssueSitesCount > 0 ? (
                    <span className="text-orange-700 dark:text-orange-300 font-semibold">
                      Est. ₹{Math.round(stringDailyLossInr).toLocaleString("en-IN")}/day loss
                    </span>
                  ) : (
                    <span className="text-emerald-600 font-medium">All strings within peer baseline</span>
                  )}
                </p>
              </div>

              <div className="flex items-center justify-between pt-2 border-t text-xs font-semibold text-orange-700 dark:text-orange-400 group-hover:underline">
                <span>Open Technical Intelligence</span>
                <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
              </div>
            </CardContent>
          </Card>
        </Link>

        {/* Pillar 4: Other Issues (Tickets, OEM Alarms, Unassigned Tasks) */}
        <Link href="/tickets" className="block group">
          <Card className="hover:border-primary/60 hover:shadow-md transition-all h-full bg-card group-hover:bg-accent/20">
            <CardContent className="p-4 flex flex-col justify-between h-full space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4 text-primary" />
                  Other Issues
                </span>
                <Badge
                  variant={otherIssuesCount > 0 ? "secondary" : "outline"}
                  className="font-mono text-xs"
                >
                  {otherIssuesCount}
                </Badge>
              </div>

              <div>
                <div className="text-2xl font-bold font-mono text-foreground">
                  {otherIssuesCount}{" "}
                  <span className="text-xs font-sans font-normal text-muted-foreground">
                    Open {otherIssuesCount === 1 ? "Item" : "Items"}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  {openTicketsCount} tickets · {otherAlertsCount} alarms · {unassignedJobsCount} unassigned
                </p>
              </div>

              <div className="flex items-center justify-between pt-2 border-t text-xs font-semibold text-primary group-hover:underline">
                <span>Manage Tickets & Alarms</span>
                <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
              </div>
            </CardContent>
          </Card>
        </Link>
      </div>
    </div>
  );
}
