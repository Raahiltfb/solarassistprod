"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { toast } from "sonner";
import {
  Wrench,
  Clock,
  ArrowRight,
  ShieldAlert,
  CheckCircle2,
  UserX,
  AlertTriangle,
  RefreshCw,
  Globe,
  Plus,
  WifiOff,
  Layers,
  SprayCan,
} from "lucide-react";
import { Ticket, WorkOrder, Site, Alert } from "@/lib/types";
import { parseUtcDate } from "@/lib/status-utils";

export interface ExtendedTicket extends Ticket {
  sites?: { name: string } | null;
  alerts?: { id: string; code: string; title: string } | null;
  ticket_type?: string | null;
}

export interface ExtendedWorkOrder extends WorkOrder {
  sites?: { name: string; last_cleaned_on?: string | null } | null;
  profiles?: { full_name: string } | null;
}

export interface ExtendedSite extends Site {
  offlineInvertersCount?: number;
  totalInvertersCount?: number;
  isPartialOutage?: boolean;
}

export interface ExtendedAlert extends Alert {
  sites?: { name: string } | null;
}

export interface DashboardStringIssue {
  siteId: string;
  siteName: string;
  flaggedStringsCount: number;
  disconnectedCount: number;
  underperformingCount: number;
  dailyLossInr: number;
  dailyLossKwh: number;
  topSummary: string;
  detectedAt: string;
}

export interface DashboardCleaningIssue {
  siteId: string;
  siteName: string;
  daysOverdue: number;
  missedCleanings?: number;
  cycleDays?: number;
  dueDate: string;
  lastCleanedOn: string | null;
  reason: string;
}

type QueueCategory = "cleanings" | "offline" | "strings" | "other";

interface NeedsAttentionQueueProps {
  tickets: ExtendedTicket[];
  workOrders: ExtendedWorkOrder[];
  offlineSites: ExtendedSite[];
  alerts: ExtendedAlert[];
  stringIssues?: DashboardStringIssue[];
  cleaningIssues?: DashboardCleaningIssue[];
  latestSyncRun?: { status?: string; error_message?: string; completed_at?: string } | null;
}

function formatUnresolvedDuration(timestampStr?: string | null): string {
  if (!timestampStr) return "duration unknown";
  const date = parseUtcDate(timestampStr);
  if (!date) return "duration unknown";
  const diffMs = Math.max(0, Date.now() - date.getTime());
  const diffMins = Math.floor(diffMs / 60000);
  if (diffMins < 60) {
    return `${diffMins}m open`;
  }
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) {
    const remMins = diffMins % 60;
    return `${diffHours}h ${remMins}m open`;
  }
  const diffDays = Math.floor(diffHours / 24);
  const remHours = diffHours % 24;
  return `${diffDays}d ${remHours}h open`;
}

const INTERNET_ALARM_RE = /internet|network|communicat|wi-?fi|datalogger|gprs|lan\b|1D4C2/i;

function isConnectivityTicket(t: ExtendedTicket) {
  return (
    t.ticket_type === "connectivity" ||
    !!t.title?.includes("[Internet/WiFi Down]") ||
    !!t.description?.includes("[Root Cause Classification]: INTERNET OUTAGE")
  );
}

function isStringDeviationAlert(a: ExtendedAlert) {
  const codeUpper = String(a.code || "").toUpperCase();
  if (
    codeUpper === "MPPT_CURTAILED" ||
    codeUpper === "RECURRING_STRUCTURAL_SHADOW" ||
    codeUpper === "GRID_OVERVOLTAGE_DERATING"
  ) {
    return false;
  }
  return (
    a.code === "STRING_PERFORMANCE_DEVIATION" ||
    a.code === "STRING_ANOMALY" ||
    Boolean(a.code?.startsWith("STRING_")) ||
    Boolean((a as any).metrics?.actual_current && (a as any).metrics?.string_index)
  );
}

const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
const CATEGORY_LABEL: Record<QueueCategory, string> = {
  cleanings: "Cleaning",
  offline: "Offline Site",
  strings: "String Issue",
  other: "Other Issue",
};

export function NeedsAttentionQueue({
  tickets,
  workOrders,
  offlineSites,
  alerts,
  stringIssues = [],
  cleaningIssues = [],
  latestSyncRun,
}: NeedsAttentionQueueProps) {
  const router = useRouter();
  const [filter, setFilter] = useState<"all" | QueueCategory>("all");
  const [acknowledgedInternetSites, setAcknowledgedInternetSites] = useState<Set<string>>(new Set());
  const [submittingSiteId, setSubmittingSiteId] = useState<string | null>(null);
  const [undoneSites, setUndoneSites] = useState<Set<string>>(new Set());

  const isSyncFailing = latestSyncRun?.status === "failed";
  const istHour =
    (new Date().getUTCHours() + 5 + (new Date().getUTCMinutes() + 30 >= 60 ? 1 : 0)) % 24;
  const isNightIST = istHour < 6 || istHour >= 19;

  async function handleUndoInternet(siteId: string, siteName: string, ticketId: string | null) {
    setSubmittingSiteId(siteId);
    try {
      const res = await fetch("/api/tickets/internet-ack", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ site_id: siteId, ticket_id: ticketId }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to undo");
      } else {
        setAcknowledgedInternetSites((prev) => {
          const n = new Set(prev);
          n.delete(siteId);
          return n;
        });
        setUndoneSites((prev) => new Set([...prev, siteId]));
        toast.success(`${siteName}: internet label removed. Site will be re-evaluated.`);
        router.refresh();
      }
    } catch (err: any) {
      toast.error(err?.message || "Server error");
    } finally {
      setSubmittingSiteId(null);
    }
  }

  // Ticket creation modal states
  const [createTicketOpen, setCreateTicketOpen] = useState(false);
  const [targetSite, setTargetSite] = useState<{ id: string; name: string } | null>(null);
  const [ticketForm, setTicketForm] = useState({
    title: "",
    rootCause: "internet_outage",
    priority: "p4",
    description: "",
    dispatchTechnician: false,
  });
  const [savingTicket, setSavingTicket] = useState(false);

  function openCreateTicketModal(siteId: string, siteName: string, defaultCause = "internet_outage") {
    setTargetSite({ id: siteId, name: siteName });
    setTicketForm({
      title:
        defaultCause === "internet_outage"
          ? `[Internet/WiFi Down] ${siteName} Datalogger Disconnected`
          : `[Inverter Disconnection] ${siteName}`,
      rootCause: defaultCause,
      priority: defaultCause === "internet_outage" ? "p4" : "p1",
      description:
        defaultCause === "internet_outage"
          ? `Local WiFi/router disconnection observed. Inverter operating locally without internet gateway. Customer scope.`
          : `Inverter telemetry heartbeat ceased. Potential hardware trip, DC isolation, or grid disconnect.`,
      dispatchTechnician: defaultCause !== "internet_outage",
    });
    setCreateTicketOpen(true);
  }

  async function handleQuickMarkInternet(siteId: string, siteName: string) {
    setSubmittingSiteId(siteId);
    try {
      const res = await fetch("/api/tickets/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          site_id: siteId,
          title: `[Internet/WiFi Down] ${siteName} Gateway Disconnected`,
          description: `Customer router/datalogger disconnection. Classified as internet issue (Client Scope). Non-emergency inverter operational scope.`,
          priority: "p4",
          root_cause: "internet_outage",
          dispatch_technician: false,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to mark internet issue");
      } else {
        setAcknowledgedInternetSites((prev) => new Set([...prev, siteId]));
        setUndoneSites((prev) => {
          const n = new Set(prev);
          n.delete(siteId);
          return n;
        });
        toast.success(`Marked ${siteName} as Internet Issue (Client Scope). P1 alerts suppressed.`);
        router.refresh();
      }
    } catch (err: any) {
      toast.error(err?.message || "Server error");
    } finally {
      setSubmittingSiteId(null);
    }
  }

  async function handleCreateTicketSubmit() {
    if (!targetSite || !ticketForm.title) {
      return toast.error("Please enter a ticket title");
    }

    setSavingTicket(true);
    try {
      const res = await fetch("/api/tickets/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          site_id: targetSite.id,
          title: ticketForm.title,
          description: ticketForm.description,
          priority: ticketForm.priority,
          root_cause: ticketForm.rootCause,
          dispatch_technician: ticketForm.dispatchTechnician,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to create ticket");
      } else {
        toast.success(data.message || "Ticket successfully created!");
        if (ticketForm.rootCause === "internet_outage") {
          setAcknowledgedInternetSites((prev) => new Set([...prev, targetSite.id]));
          setUndoneSites((prev) => {
            const n = new Set(prev);
            n.delete(targetSite.id);
            return n;
          });
        }
        setCreateTicketOpen(false);
        router.refresh();
      }
    } catch (err: any) {
      toast.error(err?.message || "Server error creating ticket");
    } finally {
      setSavingTicket(false);
    }
  }

  const todayStr = new Date().toISOString().split("T")[0];

  const offlineSiteIds = new Set(offlineSites.map((s) => s.id));
  const stringIssueSiteIds = new Set(stringIssues.map((s) => s.siteId));

  // Unassigned / overdue work orders
  const unassignedWorkOrders = workOrders.filter(
    (wo) => !wo.technician_id && wo.status !== "completed" && wo.status !== "cancelled"
  );

  const overdueWorkOrders = workOrders.filter(
    (wo) =>
      wo.scheduled_date &&
      wo.scheduled_date < todayStr &&
      wo.status !== "completed" &&
      wo.status !== "cancelled"
  );

  // Unresolved alerts not already linked to an open ticket, not duplicated in String Issues, and not internet alarms on already-listed Offline Sites
  const unresolvedAlertsWithoutTicket = alerts.filter((a) => {
    if (a.status !== "open" && a.status !== "acknowledged") return false;
    if (tickets.some((t) => t.alert_id === a.id && t.status !== "resolved" && t.status !== "closed")) {
      return false;
    }
    if (isStringDeviationAlert(a) && a.site_id && stringIssueSiteIds.has(a.site_id)) {
      return false;
    }
    if (
      a.site_id &&
      offlineSiteIds.has(a.site_id) &&
      INTERNET_ALARM_RE.test(`${a.code} ${a.title} ${a.alarm_code || ""}`)
    ) {
      return false;
    }
    return true;
  });

  // Unified, deduplicated operational queue mapped cleanly to the 4 pillars
  const incidents = [
    // =========================================================
    // PILLAR 1: CLEANINGS (Overdue Sites)
    // =========================================================
    ...cleaningIssues.map((ci) => {
      const missed = ci.missedCleanings ?? 0;
      return {
        id: `cleaning-${ci.siteId}`,
        category: "cleanings" as QueueCategory,
        type: "overdue_cleaning" as const,
        siteName: ci.siteName,
        siteId: ci.siteId,
        title: `Cleaning Overdue by ${ci.daysOverdue} ${ci.daysOverdue === 1 ? "day" : "days"}${
          missed > 0 ? ` (${missed} ${missed === 1 ? "cleaning" : "cleanings"} missed)` : ""
        }`,
        subtitle: `Due ${ci.dueDate} · ${ci.lastCleanedOn ? `Last cleaned ${ci.lastCleanedOn}` : ci.reason}${
          ci.cycleDays ? ` · ${ci.cycleDays}d cycle` : ""
        }`,
        actionExplanation: `Schedule a technician visit in Cleaning Planner or log the completed cleaning if already done on site.`,
        severity: ci.daysOverdue >= 7 ? ("high" as const) : ("medium" as const),
        timestamp: ci.dueDate,
        actionUrl: "/cleaning",
        actionLabel: "Open Cleaning",
        badgeText: missed > 0 ? `${ci.daysOverdue}D OVERDUE · ${missed} MISSED` : `${ci.daysOverdue}D OVERDUE`,
        badgeVariant: ci.daysOverdue >= 7 ? ("destructive" as const) : ("warning" as const),
      };
    }),

    // =========================================================
    // PILLAR 2: OFFLINE SITES (Full & Partial Outages)
    // =========================================================
    ...offlineSites.map((site) => {
      const isPartial = Boolean(site.isPartialOutage);
      const offlineCount = site.offlineInvertersCount || 1;
      const totalCount = site.totalInvertersCount || 1;

      const openSiteTickets = tickets.filter(
        (t) => t.site_id === site.id && t.status !== "resolved" && t.status !== "closed"
      );
      const connectivityTicket = openSiteTickets.find(isConnectivityTicket);
      const otherTicket = openSiteTickets.find((t) => !isConnectivityTicket(t));
      const linkedWo = otherTicket ? workOrders.find((wo) => wo.ticket_id === otherTicket.id) : undefined;

      const internetAlarm = alerts.find(
        (a) =>
          a.site_id === site.id &&
          (a.status === "open" || a.status === "acknowledged") &&
          INTERNET_ALARM_RE.test(`${a.code} ${a.title} ${a.alarm_code || ""}`)
      );

      const ticketStatus = otherTicket
        ? `Ticket ${otherTicket.priority.toUpperCase()} open${
            linkedWo
              ? ` · Job ${linkedWo.status}${linkedWo.profiles?.full_name ? ` → ${linkedWo.profiles.full_name}` : " (unassigned)"}`
              : " · no technician dispatched"
          }`
        : "No hardware ticket raised yet";

      const base = {
        id: `site-${site.id}`,
        category: "offline" as QueueCategory,
        type: "site_offline" as const,
        siteName: site.name,
        siteId: site.id,
        timestamp: site.created_at,
        actionUrl: otherTicket ? `/tickets/${otherTicket.id}` : `/sites/${site.id}`,
        actionLabel: otherTicket ? "View Ticket" : "View Site",
        ticketStatus,
        hasTicket: !!otherTicket,
        connectivityTicketId: connectivityTicket?.id || null,
        impactedInvertersCount: offlineCount,
      };

      // 1. Human-confirmed internet outage
      if ((connectivityTicket && !undoneSites.has(site.id)) || acknowledgedInternetSites.has(site.id)) {
        return {
          ...base,
          rootCause: "internet_confirmed" as const,
          title: `Internet / Datalogger Offline (Client Scope)`,
          subtitle: `${offlineCount}/${totalCount} inverters silent · Marked as customer WiFi/router issue`,
          actionExplanation: `Suppressed — no O&M dispatch needed. Auto-clears when router reconnects. Click Undo if this is actually an inverter fault.`,
          severity: "low" as const,
          timestamp: connectivityTicket?.created_at || site.created_at,
          badgeText: "INTERNET CONFIRMED",
          badgeVariant: "secondary" as const,
        };
      }

      // 2. Polling is failing
      if (isSyncFailing) {
        return {
          ...base,
          rootCause: "sync" as const,
          title: `Telemetry Stale (OEM Sync Retrying)`,
          subtitle: `OEM API did not respond on last poll. Plant may still be generating normally.`,
          actionExplanation: `Wait for next automatic 15-minute sync before dispatching anyone.`,
          severity: "low" as const,
          badgeText: "API SYNC",
          badgeVariant: "secondary" as const,
        };
      }

      // 3. Inverter reported communication/internet loss alarm
      if (internetAlarm) {
        return {
          ...base,
          rootCause: "internet_auto" as const,
          title: `Likely WiFi / Datalogger Disconnected`,
          subtitle: `OEM reported "${internetAlarm.title}" (${internetAlarm.code}) · ${offlineCount}/${totalCount} inverters affected`,
          actionExplanation: `Ask client to restart WiFi router/datalogger, or click "Confirm Internet" to suppress alerts until online.`,
          severity: "low" as const,
          badgeText: "INTERNET (AUTO)",
          badgeVariant: "secondary" as const,
        };
      }

      // 4. Night-time standby
      if (isNightIST) {
        return {
          ...base,
          rootCause: "night" as const,
          title: `Offline (Night Standby)`,
          subtitle: `No sunlight — inverters sleep after sunset and will be re-checked after sunrise.`,
          actionExplanation: `No action needed tonight.`,
          severity: "low" as const,
          badgeText: "NIGHT STANDBY",
          badgeVariant: "secondary" as const,
        };
      }

      // 5. Partial outage (high-confidence inverter/breaker fault)
      if (isPartial) {
        return {
          ...base,
          rootCause: "hardware" as const,
          title: `Inverter Fault — ${offlineCount} of ${totalCount} Inverters Offline`,
          subtitle: `Other inverters at this site are online, so internet is working. Likely inverter trip, AC breaker, or DC isolator.`,
          actionExplanation: otherTicket
            ? `Active ticket in progress (${ticketStatus}). Follow up with technician.`
            : `Create a P1 ticket and dispatch a technician to inspect the tripped inverter.`,
          severity: "critical" as const,
          badgeText: "INVERTER FAULT",
          badgeVariant: "destructive" as const,
        };
      }

      // 6. Whole site silent during daytime — unconfirmed
      return {
        ...base,
        rootCause: "unconfirmed" as const,
        title: `All ${totalCount} ${totalCount === 1 ? "Inverter" : "Inverters"} Offline (Cause Unconfirmed)`,
        subtitle: `Stopped reporting with no OEM fault code. Usually router/WiFi down, or a main AC/grid trip.`,
        actionExplanation: `Call site contact to check router & main breaker — then either "Mark Internet Down" or "Create Ticket".`,
        severity: "high" as const,
        badgeText: "NEEDS CHECK",
        badgeVariant: "warning" as const,
      };
    }),

    // =========================================================
    // PILLAR 3: STRING ISSUES (Live from Technical Intelligence)
    // =========================================================
    ...stringIssues.map((si) => {
      const parts: string[] = [];
      if (si.disconnectedCount > 0) {
        parts.push(`${si.disconnectedCount} ${si.disconnectedCount === 1 ? "String" : "Strings"} Disconnected`);
      }
      if (si.underperformingCount > 0) {
        parts.push(`${si.underperformingCount} Underperforming`);
      }
      const title = parts.length > 0 ? parts.join(" · ") : `${si.flaggedStringsCount} Flagged String(s)`;
      const lossText =
        si.dailyLossInr > 0
          ? `Est. loss ₹${Math.round(si.dailyLossInr).toLocaleString("en-IN")}/day (${si.dailyLossKwh.toFixed(1)} kWh)`
          : "Generation deviation detected vs peer strings";

      return {
        id: `string-issue-${si.siteId}`,
        category: "strings" as QueueCategory,
        type: "string_issue" as const,
        siteName: si.siteName,
        siteId: si.siteId,
        title,
        subtitle: `${lossText} · ${si.topSummary}`,
        actionExplanation:
          si.disconnectedCount > 0
            ? `Open Technical Intelligence to verify open-circuit/blown string fuse or loose MC4 connector, then dispatch technician.`
            : `Review string current/voltage curves in Technical Intelligence to check for shading, soiling, or bypass diode fault.`,
        severity: si.disconnectedCount > 0 ? ("high" as const) : ("medium" as const),
        timestamp: si.detectedAt,
        actionUrl: `/diagnostics?site_id=${si.siteId}&tab=site`,
        actionLabel: "Inspect Strings",
        badgeText:
          si.disconnectedCount > 0
            ? `${si.disconnectedCount} DISCONNECTED`
            : `${si.flaggedStringsCount} STRING ${si.flaggedStringsCount === 1 ? "ALERT" : "ALERTS"}`,
        badgeVariant: si.disconnectedCount > 0 ? ("destructive" as const) : ("warning" as const),
        totalAlertsCount: si.flaggedStringsCount,
      };
    }),

    // =========================================================
    // PILLAR 4: OTHER ISSUES (Tickets, OEM Alarms, Unassigned/Overdue Tasks, Sync)
    // =========================================================
    // Verification Failed Tickets
    ...tickets
      .filter(
        (t) =>
          (t as any).verification_status === "verification_failed" || (t as any).reopened_count > 0
      )
      .map((t) => ({
        id: `failed-verification-${t.id}`,
        category: "other" as QueueCategory,
        type: "verification_failed" as const,
        siteName: t.sites?.name || "Site",
        siteId: t.site_id,
        title: `Repair Verification Failed: ${t.title}`,
        subtitle: `Marked repaired, but live telemetry shows fault persists · Reopened ${(t as any).reopened_count || 1}x`,
        actionExplanation: `Escalate to senior technician — revisit site and verify output before closing.`,
        severity: "critical" as const,
        timestamp: (t as any).reopened_at || (t as any).updated_at || t.created_at,
        actionUrl: `/tickets/${t.id}`,
        actionLabel: "Inspect Ticket",
        badgeText: "REOPENED",
        badgeVariant: "destructive" as const,
      })),

    // OEM Polling Failure
    ...(isSyncFailing
      ? [
          {
            id: "sync-failure",
            category: "other" as QueueCategory,
            type: "sync_failure" as const,
            siteName: "OEM Sync Engine",
            siteId: "system",
            title: "OEM Telemetry Sync Failed",
            subtitle: `Last poll error: ${latestSyncRun?.error_message || "API connection timeout"}`,
            actionExplanation: `Automatic retry runs every 15 minutes. Check OEM credentials if error repeats across multiple cycles.`,
            severity: "high" as const,
            timestamp: latestSyncRun?.completed_at || new Date().toISOString(),
            actionUrl: "",
            actionLabel: "",
            badgeText: "SYNC ERROR",
            badgeVariant: "warning" as const,
            hideAction: true,
          },
        ]
      : []),

    // Open Non-Connectivity Tickets (excluding verification-failed duplicates)
    ...tickets
      .filter(
        (t) =>
          t.status !== "resolved" &&
          t.status !== "closed" &&
          !isConnectivityTicket(t) &&
          (t as any).verification_status !== "verification_failed" &&
          !((t as any).reopened_count > 0)
      )
      .map((ticket) => {
        const linkedWo = workOrders.find((wo) => wo.ticket_id === ticket.id);
        const linkedAlert = alerts.find((a) => a.id === ticket.alert_id);

        let subtitle = linkedAlert
          ? `Alarm ${linkedAlert.code}: ${linkedAlert.title}`
          : ticket.description || "Open incident requiring follow-up";
        subtitle += ` · ${formatUnresolvedDuration(ticket.created_at)}`;
        if (linkedWo) {
          subtitle += ` · Job ${linkedWo.status}${linkedWo.profiles?.full_name ? ` (${linkedWo.profiles.full_name})` : " (unassigned)"}`;
        }

        const decisionClass =
          (ticket as any).action_decision_class ||
          (ticket.priority === "p1"
            ? "DISPATCH_IMMEDIATELY"
            : ticket.priority === "p2"
            ? "SCHEDULE"
            : "INVESTIGATE");

        let actionExplanation = "Review ticket details and assign a technician if field visit is needed.";
        if (decisionClass === "DISPATCH_IMMEDIATELY") {
          actionExplanation = linkedWo?.profiles?.full_name
            ? `Urgent P1 dispatched to ${linkedWo.profiles.full_name}. Track arrival and resolution.`
            : "Urgent P1 ticket — assign a technician immediately.";
        } else if (decisionClass === "SCHEDULE") {
          actionExplanation = linkedWo?.profiles?.full_name
            ? `Scheduled with ${linkedWo.profiles.full_name}. Monitor completion.`
            : "Queue this P2 job into the next daily route.";
        } else if (decisionClass === "ESCALATE") {
          actionExplanation = "Repeat fault (3+ times in 7 days) — assign senior engineer for root-cause fix.";
        }

        return {
          id: `ticket-${ticket.id}`,
          category: "other" as QueueCategory,
          type: "ticket" as const,
          siteName: ticket.sites?.name || "Unknown Site",
          siteId: ticket.site_id,
          title: ticket.title,
          subtitle,
          actionExplanation,
          severity:
            ticket.priority === "p1"
              ? ("critical" as const)
              : ticket.priority === "p2"
              ? ("high" as const)
              : ticket.priority === "p3"
              ? ("medium" as const)
              : ("low" as const),
          priority: ticket.priority,
          timestamp: ticket.created_at,
          actionUrl: `/tickets/${ticket.id}`,
          actionLabel: linkedWo ? "View Ticket" : "Assign / Dispatch",
          badgeText: `${ticket.priority.toUpperCase()} TICKET`,
          badgeVariant:
            ticket.priority === "p1"
              ? ("destructive" as const)
              : ticket.priority === "p2"
              ? ("warning" as const)
              : ("secondary" as const),
        };
      }),

    // Unresolved Non-String OEM Alerts grouped per site
    ...(() => {
      const SEVERITY_WEIGHT: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
      const alertsBySite = new Map<string, typeof unresolvedAlertsWithoutTicket>();

      for (const alert of unresolvedAlertsWithoutTicket) {
        const key = alert.site_id || `alert-${alert.id}`;
        const list = alertsBySite.get(key) ?? [];
        list.push(alert);
        alertsBySite.set(key, list);
      }

      return Array.from(alertsBySite.entries()).map(([siteKey, siteAlerts]) => {
        const sorted = [...siteAlerts].sort((a, b) => {
          const wA = SEVERITY_WEIGHT[a.severity] ?? 9;
          const wB = SEVERITY_WEIGHT[b.severity] ?? 9;
          if (wA !== wB) return wA - wB;
          return new Date(b.triggered_at).getTime() - new Date(a.triggered_at).getTime();
        });

        const primaryAlert = sorted[0];
        const impactedInverterIds = new Set(sorted.map((a) => a.inverter_id).filter(Boolean));
        const invCount = impactedInverterIds.size;

        const oldestTriggeredAt = sorted.reduce((oldest, a) => {
          return new Date(a.triggered_at).getTime() < new Date(oldest).getTime()
            ? a.triggered_at
            : oldest;
        }, primaryAlert.triggered_at);

        let subtitle = `Code: ${primaryAlert.code}`;
        if (invCount > 1) subtitle += ` · ${invCount} inverters impacted`;
        else if (sorted.length > 1) subtitle += ` · ${sorted.length} active alarms`;
        subtitle += ` · ${formatUnresolvedDuration(oldestTriggeredAt)}`;

        const severity =
          primaryAlert.severity === "critical"
            ? ("critical" as const)
            : primaryAlert.severity === "high"
            ? ("high" as const)
            : ("medium" as const);

        const isStrDev = isStringDeviationAlert(primaryAlert);
        const actionUrl = isStrDev
          ? primaryAlert.site_id
            ? `/diagnostics?site_id=${primaryAlert.site_id}&tab=site`
            : "/diagnostics"
          : primaryAlert.ticket_id
          ? `/tickets/${primaryAlert.ticket_id}`
          : primaryAlert.site_id
          ? `/sites/${primaryAlert.site_id}`
          : "/alerts";

        const uniqueTitles = Array.from(new Set(sorted.map((a) => a.title).filter(Boolean)));
        const title =
          uniqueTitles.length > 1
            ? `${primaryAlert.title} (+${sorted.length - 1} more)`
            : primaryAlert.title;

        return {
          id: `alert-site-${siteKey}`,
          category: (isStrDev ? "strings" : "other") as QueueCategory,
          type: "alert" as const,
          siteName: primaryAlert.sites?.name || "Unknown Site",
          siteId: primaryAlert.site_id,
          title,
          subtitle,
          actionExplanation:
            severity === "critical"
              ? "Critical OEM fault code active — inspect site immediately and dispatch technician if not auto-clearing."
              : "Review inverter alarm details and confirm whether field service is required.",
          severity,
          timestamp: oldestTriggeredAt,
          actionUrl,
          actionLabel: isStrDev ? "Inspect Strings" : "Inspect Site",
          badgeText: `OEM ${severity.toUpperCase()}`,
          badgeVariant:
            severity === "critical"
              ? ("destructive" as const)
              : severity === "high"
              ? ("warning" as const)
              : ("secondary" as const),
          totalAlertsCount: sorted.length,
          impactedInvertersCount: invCount,
        };
      });
    })(),

    // Unassigned Work Orders not already linked to an open ticket
    ...unassignedWorkOrders
      .filter((wo) => !tickets.some((t) => t.id === wo.ticket_id && t.status !== "resolved"))
      .map((wo) => ({
        id: `wo-unassigned-${wo.id}`,
        category: "other" as QueueCategory,
        type: "unassigned_wo" as const,
        siteName: wo.sites?.name || "Unknown Site",
        siteId: wo.site_id,
        title: `Unassigned Job: ${wo.title}`,
        subtitle: `Scheduled ${wo.scheduled_date || "TBD"} · ~${wo.estimated_duration_mins}m · ${formatUnresolvedDuration(wo.created_at)}`,
        actionExplanation: "Assign a field technician so this job enters their route.",
        severity: "medium" as const,
        timestamp: wo.created_at,
        actionUrl: `/service-requests/${wo.id}`,
        actionLabel: "Assign Tech",
        badgeText: "UNASSIGNED",
        badgeVariant: "secondary" as const,
      })),

    // Overdue Work Orders
    ...overdueWorkOrders
      .filter(
        (wo) =>
          !unassignedWorkOrders.some((u) => u.id === wo.id) &&
          !tickets.some((t) => t.id === wo.ticket_id && t.status !== "resolved") &&
          !(
            wo.type === "cleaning" &&
            wo.scheduled_date &&
            wo.sites?.last_cleaned_on &&
            wo.sites.last_cleaned_on >= wo.scheduled_date
          )
      )
      .map((wo) => ({
        id: `wo-overdue-${wo.id}`,
        category: "other" as QueueCategory,
        type: "overdue_wo" as const,
        siteName: wo.sites?.name || "Unknown Site",
        siteId: wo.site_id,
        title: `Overdue Job: ${wo.title}`,
        subtitle: `Was due ${wo.scheduled_date} · Assigned to ${wo.profiles?.full_name || "Unassigned"}`,
        actionExplanation: "Past scheduled date — follow up with technician or reschedule.",
        severity: "high" as const,
        timestamp: wo.created_at,
        actionUrl: `/service-requests/${wo.id}`,
        actionLabel: "Reschedule",
        badgeText: "OVERDUE JOB",
        badgeVariant: "warning" as const,
      })),
  ];

  // Sort: highest severity first; suppressed/internet-confirmed items sink to bottom
  incidents.sort((a, b) => {
    const rankA = SEVERITY_RANK[a.severity] ?? 9;
    const rankB = SEVERITY_RANK[b.severity] ?? 9;
    if (rankA !== rankB) return rankA - rankB;
    const countA = (a as any).totalAlertsCount || (a as any).impactedInvertersCount || 1;
    const countB = (b as any).totalAlertsCount || (b as any).impactedInvertersCount || 1;
    if (countB !== countA) return countB - countA;
    return new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
  });

  const cleaningsCount = incidents.filter((i) => i.category === "cleanings").length;
  const offlineCount = incidents.filter((i) => i.category === "offline").length;
  const stringsCount = incidents.filter((i) => i.category === "strings").length;
  const otherCount = incidents.filter((i) => i.category === "other").length;

  const filteredIncidents =
    filter === "all" ? incidents : incidents.filter((item) => item.category === filter);

  const emptyStateCopy: Record<"all" | QueueCategory, { title: string; desc: string }> = {
    all: {
      title: "Everything Clear Across the Fleet",
      desc: "No overdue cleanings, offline plants, string anomalies, or open operational faults right now.",
    },
    cleanings: {
      title: "No Overdue Cleanings",
      desc: "All scheduled site cleanings are on track.",
    },
    offline: {
      title: "All Monitored Sites Online",
      desc: "Every monitored inverter is actively reporting telemetry.",
    },
    strings: {
      title: "No Active String Issues",
      desc: "All DC strings are tracking within healthy peer baselines in Technical Intelligence.",
    },
    other: {
      title: "No Other Open Issues",
      desc: "No open fault tickets, unhandled OEM alarms, or unassigned field jobs.",
    },
  };

  return (
    <Card className="border shadow-sm" data-testid="needs-attention-queue">
      <CardHeader className="p-5 sm:p-6 pb-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <ShieldAlert className="h-5 w-5 text-amber-500" />
              <CardTitle className="text-lg font-bold">Needs Attention Queue</CardTitle>
              <Badge
                variant={incidents.length > 0 ? "destructive" : "secondary"}
                className="font-mono"
              >
                {incidents.length} {incidents.length === 1 ? "Item" : "Items"}
              </Badge>
            </div>
            <CardDescription className="text-xs sm:text-sm">
              Prioritized action list organized by Cleanings, Offline Sites, String Issues, and Other Issues.
            </CardDescription>
          </div>

          {/* 4-Pillar Filter Bar */}
          <div className="flex flex-wrap items-center gap-1.5 bg-muted/60 p-1 rounded-lg text-xs font-medium">
            <button
              onClick={() => setFilter("all")}
              className={`px-2.5 py-1.5 rounded-md transition-colors ${
                filter === "all"
                  ? "bg-background text-foreground shadow-sm font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              All ({incidents.length})
            </button>
            <button
              onClick={() => setFilter("cleanings")}
              className={`px-2.5 py-1.5 rounded-md transition-colors flex items-center gap-1.5 ${
                filter === "cleanings"
                  ? "bg-background text-foreground shadow-sm font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <SprayCan className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
              Cleanings ({cleaningsCount})
            </button>
            <button
              onClick={() => setFilter("offline")}
              className={`px-2.5 py-1.5 rounded-md transition-colors flex items-center gap-1.5 ${
                filter === "offline"
                  ? "bg-background text-foreground shadow-sm font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <WifiOff className="h-3.5 w-3.5 text-destructive" />
              Offline ({offlineCount})
            </button>
            <button
              onClick={() => setFilter("strings")}
              className={`px-2.5 py-1.5 rounded-md transition-colors flex items-center gap-1.5 ${
                filter === "strings"
                  ? "bg-background text-foreground shadow-sm font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Layers className="h-3.5 w-3.5 text-orange-600 dark:text-orange-400" />
              Strings ({stringsCount})
            </button>
            <button
              onClick={() => setFilter("other")}
              className={`px-2.5 py-1.5 rounded-md transition-colors flex items-center gap-1.5 ${
                filter === "other"
                  ? "bg-background text-foreground shadow-sm font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <AlertTriangle className="h-3.5 w-3.5 text-primary" />
              Other ({otherCount})
            </button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="p-5 sm:p-6 pt-0">
        {filteredIncidents.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-8 text-center border border-dashed rounded-xl bg-muted/20">
            <div className="h-12 w-12 rounded-full bg-emerald-500/10 text-emerald-600 flex items-center justify-center mb-3">
              <CheckCircle2 className="h-6 w-6" />
            </div>
            <h3 className="font-bold text-foreground">{emptyStateCopy[filter].title}</h3>
            <p className="text-xs text-muted-foreground mt-1 max-w-md">
              {emptyStateCopy[filter].desc}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredIncidents.map((item) => (
              <div
                key={item.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between p-4 rounded-xl border bg-card hover:bg-muted/30 transition-colors gap-4"
              >
                <div className="flex items-start gap-3.5 min-w-0 flex-1">
                  <div
                    className={`mt-0.5 h-9 w-9 rounded-lg flex items-center justify-center shrink-0 ${
                      item.type === "string_issue"
                        ? "bg-orange-500/15 text-orange-600 dark:text-orange-400"
                        : item.type === "overdue_cleaning"
                        ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                        : item.severity === "critical"
                        ? "bg-destructive/15 text-destructive"
                        : item.severity === "high"
                        ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                        : "bg-primary/10 text-primary"
                    }`}
                  >
                    {item.type === "site_offline" ? (
                      <WifiOff className="h-5 w-5" />
                    ) : item.type === "string_issue" ? (
                      <Layers className="h-5 w-5" />
                    ) : item.type === "overdue_cleaning" ? (
                      <SprayCan className="h-5 w-5" />
                    ) : item.type === "sync_failure" ? (
                      <RefreshCw className="h-5 w-5" />
                    ) : item.type === "alert" ? (
                      <AlertTriangle className="h-5 w-5" />
                    ) : item.type === "unassigned_wo" ? (
                      <UserX className="h-5 w-5" />
                    ) : item.type === "overdue_wo" ? (
                      <Clock className="h-5 w-5" />
                    ) : (
                      <Wrench className="h-5 w-5" />
                    )}
                  </div>

                  <div className="space-y-1.5 flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {filter === "all" && (
                        <Badge
                          variant="outline"
                          className="text-[10px] px-1.5 py-0 font-semibold uppercase tracking-wide"
                        >
                          {CATEGORY_LABEL[item.category]}
                        </Badge>
                      )}
                      {item.siteId ? (
                        <Link
                          href={`/sites/${item.siteId}`}
                          className="text-xs font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground hover:underline"
                        >
                          {item.siteName}
                        </Link>
                      ) : (
                        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          {item.siteName}
                        </span>
                      )}
                      <Badge
                        variant={item.badgeVariant}
                        className="text-[10px] px-2 py-0 font-bold uppercase"
                      >
                        {item.badgeText}
                      </Badge>
                    </div>
                    <h4 className="font-semibold text-sm text-foreground leading-tight">
                      {item.actionUrl ? (
                        <Link href={item.actionUrl} className="hover:underline">
                          {item.title}
                        </Link>
                      ) : (
                        item.title
                      )}
                    </h4>
                    <p className="text-xs text-muted-foreground leading-relaxed">{item.subtitle}</p>

                    {item.actionExplanation && (
                      <div className="mt-1.5 text-[11px] bg-muted/40 border rounded-md px-2.5 py-1.5 flex items-start gap-1.5 font-medium text-foreground/90">
                        <span className="text-primary font-bold shrink-0">Next Step:</span>
                        <span className="leading-snug">{item.actionExplanation}</span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
                  <span className="text-[11px] font-mono text-muted-foreground hidden lg:inline mr-1">
                    {parseUtcDate(item.timestamp)?.toLocaleDateString("en-IN", {
                      day: "numeric",
                      month: "short",
                    }) || item.timestamp}
                  </span>

                  {(item as any).hideAction ? null : item.type === "site_offline" &&
                    (item as any).rootCause === "internet_confirmed" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-xs h-8 gap-1.5"
                      onClick={() =>
                        handleUndoInternet(
                          item.siteId,
                          item.siteName,
                          (item as any).connectivityTicketId
                        )
                      }
                      disabled={submittingSiteId === item.siteId}
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>
                        {submittingSiteId === item.siteId ? "Undoing..." : "Undo Internet"}
                      </span>
                    </Button>
                  ) : item.type === "site_offline" &&
                    ((item as any).rootCause === "sync" ||
                      (item as any).rootCause === "night") ? null : item.type === "site_offline" &&
                    !(item as any).hasTicket ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(item as any).rootCause !== "hardware" && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="text-xs h-8 gap-1.5 font-medium"
                          onClick={() => handleQuickMarkInternet(item.siteId, item.siteName)}
                          disabled={submittingSiteId === item.siteId}
                          title="Confirm client internet/router issue — suppresses alerts until datalogger reconnects"
                        >
                          <Globe className="h-3.5 w-3.5" />
                          <span>
                            {submittingSiteId === item.siteId
                              ? "Marking..."
                              : (item as any).rootCause === "internet_auto"
                              ? "Confirm Internet"
                              : "Mark Internet Down"}
                          </span>
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant={item.severity === "critical" ? "destructive" : "default"}
                        className="text-xs h-8 gap-1.5 font-semibold shadow-sm"
                        onClick={() =>
                          openCreateTicketModal(item.siteId, item.siteName, "inverter_fault")
                        }
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>Create Ticket</span>
                      </Button>
                    </div>
                  ) : (
                    <Button
                      asChild
                      size="sm"
                      variant={
                        item.severity === "critical"
                          ? "destructive"
                          : item.severity === "high"
                          ? "default"
                          : "outline"
                      }
                      className="text-xs h-8 gap-1.5 font-semibold shadow-sm"
                    >
                      <Link href={item.actionUrl}>
                        <span>{item.actionLabel}</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>

      {/* Create Ticket & Self-Labeling Dialog */}
      <Dialog open={createTicketOpen} onOpenChange={setCreateTicketOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-bold">
              <Plus className="h-4 w-4 text-primary" /> Create Incident Ticket — {targetSite?.name}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Classify the genuine root cause to avoid false emergency alarms and dispatch field technicians when in scope.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 text-xs py-2">
            <div className="space-y-1.5">
              <Label className="font-semibold text-xs">Root Cause Classification</Label>
              <Select
                value={ticketForm.rootCause}
                onValueChange={(val) => {
                  setTicketForm((prev) => ({
                    ...prev,
                    rootCause: val,
                    priority:
                      val === "internet_outage" || val === "api_sync_error" ? "p4" : "p1",
                    dispatchTechnician:
                      val !== "internet_outage" && val !== "api_sync_error",
                    description:
                      val === "internet_outage"
                        ? "Customer WiFi/datalogger disconnection. Classified as Internet Issue (Client Scope). Non-emergency inverter operational status."
                        : val === "api_sync_error"
                        ? "OEM Cloud API sync timeout. Telemetry delayed. Waiting for API polling retry."
                        : val === "grid_outage"
                        ? "External grid power failure from utility provider. Inverters idle awaiting grid supply."
                        : "Inverter hardware fault or DC trip observed. Field inspection dispatch required.",
                  }));
                }}
              >
                <SelectTrigger className="h-9 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="internet_outage">
                    Internet / WiFi / Datalogger Down (Client Scope - Non-Critical)
                  </SelectItem>
                  <SelectItem value="inverter_fault">
                    Inverter Hardware Fault / DC Trip (Solar Assist Scope - Critical)
                  </SelectItem>
                  <SelectItem value="api_sync_error">
                    OEM Cloud API Polling Delay (Cloud Daemon Retry)
                  </SelectItem>
                  <SelectItem value="grid_outage">
                    External Grid Outage (DISCOM Supply Interruption)
                  </SelectItem>
                  <SelectItem value="other">Other / Under Investigation</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="font-semibold text-xs">Priority</Label>
              <Select
                value={ticketForm.priority}
                onValueChange={(val) => setTicketForm((prev) => ({ ...prev, priority: val }))}
              >
                <SelectTrigger className="h-9 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="p1">P1 — Emergency (Immediate Outage)</SelectItem>
                  <SelectItem value="p2">P2 — High (Significant Generation Loss)</SelectItem>
                  <SelectItem value="p3">P3 — Medium (Standard)</SelectItem>
                  <SelectItem value="p4">P4 — Low / Informational (Out of Scope)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="font-semibold text-xs">Ticket Title</Label>
              <Input
                value={ticketForm.title}
                onChange={(e) => setTicketForm((prev) => ({ ...prev, title: e.target.value }))}
                className="h-9 text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="font-semibold text-xs">Description & Technical Context</Label>
              <textarea
                value={ticketForm.description}
                onChange={(e) =>
                  setTicketForm((prev) => ({ ...prev, description: e.target.value }))
                }
                rows={3}
                className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-xs shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
            </div>

            <label className="flex items-start gap-2.5 p-3 rounded-lg border bg-muted/30 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={ticketForm.dispatchTechnician}
                onChange={(e) =>
                  setTicketForm((prev) => ({ ...prev, dispatchTechnician: e.target.checked }))
                }
                className="rounded text-primary mt-0.5"
              />
              <div className="space-y-0.5">
                <span className="font-semibold text-foreground text-xs">
                  Schedule Field Dispatch (Create Work Order)
                </span>
                <p className="text-[11px] text-muted-foreground leading-snug">
                  If checked, generates an active field job in Operations Queue for today&apos;s daily route dispatch. Uncheck if issue is client-side internet or cloud API delay.
                </p>
              </div>
            </label>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" size="sm" onClick={() => setCreateTicketOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="default"
              onClick={handleCreateTicketSubmit}
              disabled={savingTicket}
              className="gap-1.5 font-semibold"
            >
              {savingTicket ? "Creating..." : "Confirm & Create Ticket"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
