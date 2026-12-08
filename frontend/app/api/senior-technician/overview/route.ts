import { NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getInverterStatus, getSiteStatus } from "@/lib/status-utils";

export const dynamic = "force-dynamic";

const ALLOWED_ROLES = new Set(["senior_technician", "epc_admin", "super_admin"]);

export async function GET() {
  try {
    const sb = await createClient();
    const {
      data: { user },
    } = await sb.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const service = createServiceClient();
    const { data: profile } = await service
      .from("profiles")
      .select("id, role, org_id, full_name, username")
      .eq("id", user.id)
      .single();

    if (!profile || !ALLOWED_ROLES.has(profile.role)) {
      return NextResponse.json(
        { error: "Forbidden: Senior Technician or Admin access required." },
        { status: 403 }
      );
    }

    const orgId = profile.org_id;
    const isSuper = profile.role === "super_admin";

    // Build org-scoped queries
    let sitesQ = service
      .from("sites")
      .select("id, org_id, name, location, capacity_kwp, service_tier, status")
      .neq("service_tier", "cleaning_only")
      .order("name");
    let ticketsQ = service
      .from("tickets")
      .select("*, sites(id, name, location, capacity_kwp), alerts!tickets_alert_id_fkey(id, code, alarm_code, oem, severity, title, triggered_at)")
      .order("created_at", { ascending: false })
      .limit(500);
    let alertsQ = service
      .from("alerts")
      .select("id, site_id, inverter_id, oem, code, alarm_code, title, severity, status, category, triggered_at, ticket_id")
      .in("status", ["open", "acknowledged"])
      .order("triggered_at", { ascending: false })
      .limit(300);
    let wosQ = service
      .from("work_orders")
      .select("id, site_id, ticket_id, technician_id, delegated_by, type, status, title, scheduled_date, completed_at, submitted_for_review_at, senior_review_outcome, created_at, sites(name)")
      .neq("type", "cleaning")
      .order("created_at", { ascending: false })
      .limit(300);
    let techsQ = service
      .from("profiles")
      .select("id, full_name, username, role, org_id")
      .in("role", ["technician", "senior_technician"])
      .order("full_name");

    if (!isSuper && orgId) {
      sitesQ = sitesQ.eq("org_id", orgId);
      ticketsQ = ticketsQ.eq("org_id", orgId);
      alertsQ = alertsQ.eq("org_id", orgId);
      wosQ = wosQ.eq("org_id", orgId);
      techsQ = techsQ.eq("org_id", orgId);
    }

    const [sitesRes, ticketsRes, alertsRes, wosRes, techsRes, teamsRes, membersRes, notifsRes] =
      await Promise.all([
        sitesQ,
        ticketsQ,
        alertsQ,
        wosQ,
        techsQ,
        service.from("technician_teams").select("id, name, color_code").eq("is_active", true),
        service.from("technician_team_members").select("team_id, technician_id"),
        service
          .from("user_notifications")
          .select("*")
          .eq("recipient_id", user.id)
          .order("created_at", { ascending: false })
          .limit(30),
      ]);

    const sites = sitesRes.data ?? [];
    const siteIds = sites.map((s: any) => s.id);

    // Fetch inverters and latest telemetry for org's monitored sites
    let inverters: any[] = [];
    if (siteIds.length > 0) {
      const CHUNK = 50;
      for (let i = 0; i < siteIds.length; i += CHUNK) {
        const { data } = await service
          .from("inverters")
          .select("id, site_id, oem, model, serial_number, capacity_kw, status, last_seen_at")
          .in("site_id", siteIds.slice(i, i + CHUNK));
        if (data) inverters.push(...data);
      }
    }

    const invIds = inverters.map((i) => i.id);
    const { data: latestTelData } =
      invIds.length > 0
        ? await service.rpc("get_latest_telemetry", { inverter_ids: invIds })
        : { data: [] };

    const telMap = new Map<string, any>();
    for (const t of latestTelData ?? []) {
      telMap.set(t.inverter_id, t);
    }

    // Fleet health computations (no commercial/financial KPIs)
    const invsBySite = new Map<string, any[]>();
    for (const inv of inverters) {
      const arr = invsBySite.get(inv.site_id) || [];
      arr.push(inv);
      invsBySite.set(inv.site_id, arr);
    }

    let onlineSites = 0;
    let offlineSites = 0;
    let commIssueInverters = 0;
    let abnormalGenSites = 0;

    for (const inv of inverters) {
      const st = getInverterStatus(inv, telMap.get(inv.id));
      if (st === "OFFLINE" || st === "NO GRID" || st === "FAULT") {
        commIssueInverters++;
      }
    }

    const openAlerts = alertsRes.data ?? [];
    const faultSiteIds = new Set<string>();
    const stringAlertSiteIds = new Set<string>();
    let stringAbnormalitiesCount = 0;

    for (const a of openAlerts) {
      if (a.site_id) faultSiteIds.add(a.site_id);
      const codeUp = String(a.code || a.alarm_code || "").toUpperCase();
      const titleUp = String(a.title || "").toUpperCase();
      if (codeUp.includes("STRING") || codeUp.includes("MPPT") || titleUp.includes("STRING") || titleUp.includes("MPPT")) {
        stringAbnormalitiesCount++;
        if (a.site_id) stringAlertSiteIds.add(a.site_id);
      }
    }

    for (const s of sites) {
      const sInvs = invsBySite.get(s.id) || [];
      const sStatus = getSiteStatus(sInvs, telMap, undefined, s.service_tier);
      if (sStatus === "OFFLINE") {
        offlineSites++;
      } else {
        onlineSites++;
      }
      // Abnormal generation: online site with partial offline inverters or active string/underperformance alert
      if (sStatus === "PARTIALLY ONLINE" || stringAlertSiteIds.has(s.id)) {
        abnormalGenSites++;
      }
    }

    // Tickets & Priority Overview
    const tickets = ticketsRes.data ?? [];
    const nowMs = Date.now();
    const activeTickets = tickets.filter((t: any) => !["resolved", "closed"].includes(t.status));
    const resolvedAwaitingClosure = tickets.filter((t: any) => t.status === "resolved");

    const priorityOverview = {
      critical: activeTickets.filter((t: any) => t.priority === "p1").length,
      high: activeTickets.filter((t: any) => t.priority === "p2").length,
      medium: activeTickets.filter((t: any) => t.priority === "p3").length,
      low: activeTickets.filter((t: any) => t.priority === "p4").length,
      newOrUnassigned: activeTickets.filter(
        (t: any) => !t.senior_owner_id || t.troubleshooting_stage === "new"
      ).length,
      awaitingDiagnosis: activeTickets.filter((t: any) =>
        ["new", "acknowledged"].includes(t.troubleshooting_stage || "new")
      ).length,
      requiringPhysicalInspection: activeTickets.filter(
        (t: any) =>
          Boolean(t.requires_physical_inspection) ||
          t.troubleshooting_stage === "physical_inspection_required"
      ).length,
      delegatedToJunior: activeTickets.filter(
        (t: any) =>
          Boolean(t.delegated_technician_id) &&
          ["delegated", "visit_in_progress", "awaiting_senior_review"].includes(
            t.troubleshooting_stage || ""
          )
      ).length,
      overdue: activeTickets.filter(
        (t: any) => t.sla_due_at && new Date(t.sla_due_at).getTime() < nowMs
      ).length,
      awaitingReviewOrClosure:
        activeTickets.filter((t: any) => t.troubleshooting_stage === "awaiting_senior_review")
          .length + resolvedAwaitingClosure.length,
    };

    // Workload breakdown
    const allStaff = techsRes.data ?? [];
    const staffMap = new Map<string, any>(allStaff.map((p: any) => [p.id, p]));
    const juniorTechs = allStaff.filter((p: any) => p.role === "technician");
    const teamMap = new Map<string, any>((teamsRes.data ?? []).map((t: any) => [t.id, t]));
    const teamByTech = new Map<string, any>();
    for (const m of membersRes.data ?? []) {
      const team = teamMap.get(m.team_id);
      if (team) teamByTech.set(m.technician_id, team);
    }

    const techWOs = wosRes.data ?? [];
    const activeWOs = techWOs.filter((w: any) =>
      ["draft", "scheduled", "en_route", "in_progress"].includes(w.status)
    );

    const juniorWorkload = juniorTechs.map((jt: any) => {
      const assignedWOs = activeWOs.filter((w: any) => w.technician_id === jt.id);
      const assignedTickets = activeTickets.filter((t: any) => t.delegated_technician_id === jt.id);
      const awaitingReview = assignedTickets.filter(
        (t: any) => t.troubleshooting_stage === "awaiting_senior_review"
      ).length;
      const team = teamByTech.get(jt.id);
      return {
        id: jt.id,
        full_name: jt.full_name,
        username: jt.username,
        team_name: team?.name || null,
        active_jobs: Math.max(assignedWOs.length, assignedTickets.length),
        in_progress_visits: assignedWOs.filter((w: any) => w.status === "in_progress").length,
        awaiting_review: awaitingReview,
        jobs: assignedWOs.slice(0, 5).map((w: any) => ({
          id: w.id,
          ticket_id: w.ticket_id,
          title: w.title,
          site_name: w.sites?.name || "Site",
          status: w.status,
          scheduled_date: w.scheduled_date,
        })),
      };
    });

    const awaitingReviewIssues = activeTickets.filter(
      (t: any) => t.troubleshooting_stage === "awaiting_senior_review"
    );
    const pendingSiteVisits = activeWOs.filter((w: any) =>
      ["scheduled", "en_route", "in_progress"].includes(w.status)
    ).length;
    const awaitingEvidence = activeTickets.filter((t: any) =>
      ["delegated", "visit_in_progress"].includes(t.troubleshooting_stage || "")
    ).length;

    const workload = {
      assignedToSenior: activeTickets.filter(
        (t: any) =>
          (profile.role === "senior_technician"
            ? t.senior_owner_id === profile.id || t.assignee_id === profile.id
            : Boolean(t.senior_owner_id)) && !t.delegated_technician_id
      ).length,
      delegatedToJuniors: priorityOverview.delegatedToJunior,
      pendingSiteVisits,
      awaitingCompletionEvidence: awaitingEvidence,
      requiringSeniorReview: awaitingReviewIssues.length,
      juniorTechnicians: juniorWorkload,
    };

    // Priority-sorted top unresolved issues
    const prioWeight: Record<string, number> = { p1: 1, p2: 2, p3: 3, p4: 4 };
    const invMap = new Map<string, any>(inverters.map((i) => [i.id, i]));
    const priorityIssues = [...activeTickets]
      .sort((a: any, b: any) => {
        // Put awaiting_senior_review and p1 at the very top
        const revA = a.troubleshooting_stage === "awaiting_senior_review" ? 0 : 1;
        const revB = b.troubleshooting_stage === "awaiting_senior_review" ? 0 : 1;
        if (revA !== revB) return revA - revB;
        const pa = prioWeight[a.priority] || 4;
        const pb = prioWeight[b.priority] || 4;
        if (pa !== pb) return pa - pb;
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      })
      .slice(0, 15)
      .map((t: any) => {
        const inv = t.inverter_id ? invMap.get(t.inverter_id) : null;
        const siteInvs = invsBySite.get(t.site_id) || [];
        const oem = t.alerts?.oem || inv?.oem || siteInvs[0]?.oem || "unknown";
        return {
          id: t.id,
          title: t.title,
          priority: t.priority,
          status: t.status,
          troubleshooting_stage: t.troubleshooting_stage || "new",
          requires_physical_inspection: Boolean(t.requires_physical_inspection),
          site_id: t.site_id,
          site_name: t.sites?.name || "Unknown Site",
          site_capacity_kwp: t.sites?.capacity_kwp || 0,
          site_location: t.sites?.location || "",
          oem,
          inverter_serial: inv?.serial_number || null,
          fault_code: t.alerts?.alarm_code || t.alerts?.code || null,
          senior_owner_name: t.senior_owner_id
            ? staffMap.get(t.senior_owner_id)?.full_name || "Senior Technician"
            : null,
          delegated_tech_name: t.delegated_technician_id
            ? staffMap.get(t.delegated_technician_id)?.full_name || "Site Technician"
            : null,
          created_at: t.created_at,
          sla_due_at: t.sla_due_at,
          is_overdue: Boolean(t.sla_due_at && new Date(t.sla_due_at).getTime() < nowMs),
        };
      });

    return NextResponse.json({
      profile,
      priorityOverview,
      fleetHealth: {
        totalMonitoredSites: sites.length,
        onlineSites,
        offlineSites,
        sitesWithActiveFaults: faultSiteIds.size,
        sitesWithAbnormalGeneration: abnormalGenSites,
        invertersWithCommIssues: commIssueInverters,
        stringMpptAbnormalities: stringAbnormalitiesCount,
      },
      workload,
      priorityIssues,
      notifications: notifsRes.data ?? [],
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to load Senior Technician Command Centre" },
      { status: 500 }
    );
  }
}
