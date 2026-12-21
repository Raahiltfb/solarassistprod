import { NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getInverterStatus, getSiteStatus } from "@/lib/status-utils";
import { analyzeStringAnomalies, isNonDispatchAnomaly, StringAnomaly } from "@/lib/string-anomaly-engine";
import { getTodayIST, diffCalendarDays, computeSiteCleaningOverdue } from "@/lib/cleaning-schedule-sync";
import { DEMO_ORG_ID } from "@/lib/demo-seed";

export const dynamic = "force-dynamic";

const ALLOWED_ROLES = new Set(["senior_technician", "epc_admin", "super_admin"]);
const INTERNET_ALARM_RE = /internet|network|communicat|wi-?fi|datalogger|gprs|lan\b|1D4C2/i;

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
    let allSitesQ = service
      .from("sites")
      .select("id, org_id, name, location, capacity_kwp, service_tier, status, cleaning_cycle_days, last_cleaned_on, next_cleaning_date, cleaning_location_id")
      .order("name");
    let ticketsQ = service
      .from("tickets")
      .select("*, sites(id, name, location, capacity_kwp), alerts!tickets_alert_id_fkey(id, code, alarm_code, oem, severity, title, triggered_at)")
      .order("created_at", { ascending: false })
      .limit(500);
    let alertsQ = service
      .from("alerts")
      .select("id, site_id, inverter_id, oem, code, alarm_code, title, description, severity, status, category, triggered_at, ticket_id, metrics, recommended_action")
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

    if (!isSuper && !orgId) {
      return NextResponse.json({ error: "Forbidden: organization assignment required" }, { status: 403 });
    }

    if (!isSuper && orgId) {
      allSitesQ = allSitesQ.eq("org_id", orgId);
      ticketsQ = ticketsQ.eq("org_id", orgId);
      alertsQ = alertsQ.eq("org_id", orgId);
      wosQ = wosQ.eq("org_id", orgId);
      techsQ = techsQ.eq("org_id", orgId);
    } else if (orgId !== DEMO_ORG_ID) {
      allSitesQ = allSitesQ.neq("org_id", DEMO_ORG_ID);
      ticketsQ = ticketsQ.neq("org_id", DEMO_ORG_ID);
      alertsQ = alertsQ.neq("org_id", DEMO_ORG_ID);
      wosQ = wosQ.neq("org_id", DEMO_ORG_ID);
      techsQ = techsQ.neq("org_id", DEMO_ORG_ID);
    }

    const [allSitesRes, ticketsRes, alertsRes, wosRes, techsRes, teamsRes, membersRes, notifsRes, stringTelRes] =
      await Promise.all([
        allSitesQ,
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
        service
          .from("string_telemetry")
          .select("string_id, timestamp, voltage_v, current_a, power_kw, status")
          .order("timestamp", { ascending: false })
          .limit(3000),
      ]);

    const allSites = allSitesRes.data ?? [];
    const sites = allSites.filter((s: any) => s.service_tier !== "cleaning_only");
    const siteIds = sites.map((s: any) => s.id);
    const siteById = new Map<string, any>(allSites.map((s: any) => [s.id, s]));

    // Fetch inverters and strings in safe chunks
    let inverters: any[] = [];
    for (let i = 0; i < siteIds.length; i += 50) {
      const { data } = await service
        .from("inverters")
        .select("id, site_id, oem, model, serial_number, capacity_kw, status, last_seen_at")
        .in("site_id", siteIds.slice(i, i + 50));
      if (data) inverters.push(...data);
    }

    const invIds = inverters.map((i) => i.id);
    let allStrings: any[] = [];
    for (let i = 0; i < invIds.length; i += 50) {
      const { data } = await service
        .from("strings")
        .select("id, inverter_id, string_index, capacity_kw, status, historical_baseline_current_a, historical_baseline_voltage_v, historical_p90_current_a")
        .in("inverter_id", invIds.slice(i, i + 50));
      if (data) allStrings.push(...data);
    }

    const { data: latestTelData } =
      invIds.length > 0
        ? await service.rpc("get_latest_telemetry", { inverter_ids: invIds })
        : { data: [] };

    const telMap = new Map<string, any>((latestTelData ?? []).map((t: any) => [t.inverter_id, t]));
    const invMap = new Map<string, any>(inverters.map((i) => [i.id, i]));
    const invsBySite = new Map<string, any[]>();
    for (const inv of inverters) {
      const arr = invsBySite.get(inv.site_id) || [];
      arr.push(inv);
      invsBySite.set(inv.site_id, arr);
    }

    // 1. Live String Anomalies (EXACT same Technical Intelligence engine as /diagnostics and Admin /dashboard!)
    const fleetStringTelemetry = stringTelRes.data ?? [];
    const telemetryStringAnomalies: StringAnomaly[] = analyzeStringAnomalies(
      fleetStringTelemetry,
      allStrings,
      inverters,
      sites,
      [],
      [],
      { inverterTelemetryMap: telMap }
    );

    const openAlerts = alertsRes.data ?? [];
    const existingStringKeys = new Set(
      telemetryStringAnomalies.map((a) => `${a.site_id}:${a.inverter_id}:${a.string_index}`)
    );
    const dbStringAnomalies: StringAnomaly[] = [];
    for (const alt of openAlerts) {
      const isStrDev =
        alt.code === "STRING_PERFORMANCE_DEVIATION" ||
        alt.code === "STRING_ANOMALY" ||
        Boolean(alt.metrics?.actual_current && alt.metrics?.string_index);
      if (!isStrDev) continue;
      if (
        !alt.metrics ||
        Number(alt.metrics.actual_current || 0) <= 0 ||
        Number(alt.metrics.expected_current || 0) <= 0 ||
        !alt.metrics.string_index
      ) {
        continue;
      }
      const invObj =
        inverters.find((i) => i.id === alt.inverter_id) ||
        inverters.find((i) => i.site_id === alt.site_id);
      const strIdx = Number(alt.metrics.string_index || 1);
      const matchedString = allStrings.find(
        (s) => s.inverter_id === invObj?.id && s.string_index === strIdx
      );
      if (!matchedString) continue;
      const key = `${alt.site_id}:${invObj?.id || "site"}:${strIdx}`;
      if (existingStringKeys.has(key)) continue;

      const siteObj = siteById.get(alt.site_id);
      dbStringAnomalies.push({
        id: `alert-${alt.id}`,
        string_id: matchedString.id,
        string_index: strIdx,
        inverter_id: invObj?.id || alt.inverter_id || "",
        inverter_name: invObj?.serial_number ? `SN: ${invObj.serial_number}` : "Main Inverter",
        site_id: alt.site_id,
        site_name: siteObj?.name || "Site",
        type: "sustained_underperformance",
        severity: alt.severity === "critical" ? "critical" : alt.severity === "high" ? "high" : "medium",
        action_recommendation: alt.ticket_id ? "NOTIFY" : "CREATE_SERVICE_REQUEST",
        actual_current_a: Number(alt.metrics.actual_current || 0),
        benchmark_current_a: Number(alt.metrics.expected_current || 0),
        historical_current_a: Number(alt.metrics.historical_current || 0),
        expected_current_a: Number(alt.metrics.expected_current || 0),
        actual_voltage_v: Number(alt.metrics.voltage || 0),
        benchmark_voltage_v: Number(alt.metrics.voltage || 0),
        historical_voltage_v: Number(alt.metrics.voltage || 0),
        expected_voltage_v: Number(alt.metrics.voltage || 0),
        deviation_abs_a: Number(alt.metrics.deviation_abs || 0),
        deviation_pct: Number(alt.metrics.deviation_pct || -25),
        historical_deviation_pct: Number(alt.metrics.historical_deviation_pct || 0),
        voltage_deviation_pct: 0,
        duration_mins: 60,
        first_detected_at: alt.triggered_at,
        last_detected_at: alt.triggered_at,
        benchmark_methodology: "Peer String Deviation Baseline",
        peer_strings_included: [1, 2],
        peer_strings_excluded: [],
        estimated_loss_kwh: Number(alt.metrics?.estimated_loss_kwh || 10.5),
        estimated_loss_inr: 0,
        status: "active",
        linked_ticket_id: alt.ticket_id || null,
        explanation_notes: alt.description || alt.title || "String performance deviation detected.",
        recommended_action: alt.recommended_action || "Inspect string connectors, DC isolators, and shading.",
      });
      existingStringKeys.add(key);
    }

    const activeStringAnomalies = [...telemetryStringAnomalies, ...dbStringAnomalies].filter(
      (a) =>
        a.status === "active" &&
        a.type !== "inverter_offline" &&
        !isNonDispatchAnomaly(a.type)
    );

    const tickets = ticketsRes.data ?? [];
    const rawActiveTickets = tickets.filter((t: any) => !["resolved", "closed"].includes(t.status));
    // Deduplicate identical active (site_id + title) legacy tickets so the same issue never shows twice
    const seenActiveKey = new Set<string>();
    const activeTickets: any[] = [];
    for (const t of rawActiveTickets) {
      const k = `${t.site_id}::${String(t.title || "").trim().toLowerCase()}`;
      if (seenActiveKey.has(k)) continue;
      seenActiveKey.add(k);
      activeTickets.push(t);
    }

    // Group active string anomalies by site
    const stringBySite = new Map<string, StringAnomaly[]>();
    for (const anom of activeStringAnomalies) {
      const list = stringBySite.get(anom.site_id) || [];
      list.push(anom);
      stringBySite.set(anom.site_id, list);
    }

    const stringIssues = Array.from(stringBySite.entries())
      .map(([siteId, list]) => {
        const disconnected = list.filter((a) => a.type === "string_disconnected");
        const primary = disconnected[0] || list[0];
        const inv = invMap.get(primary.inverter_id);
        const site = siteById.get(siteId);
        const linkedTicket = activeTickets.find(
          (t: any) =>
            t.site_id === siteId &&
            (String(t.title || "").toUpperCase().includes("STRING") ||
              (primary.linked_ticket_id && t.id === primary.linked_ticket_id))
        );
        return {
          siteId,
          siteName: primary.site_name || site?.name || "Site",
          location: site?.location || "",
          capacityKwp: Number(site?.capacity_kwp || 0),
          oem: inv?.oem || (invsBySite.get(siteId)?.[0]?.oem) || "solis",
          inverterId: primary.inverter_id,
          inverterSerial: inv?.serial_number || primary.inverter_name,
          flaggedStringsCount: list.length,
          disconnectedCount: disconnected.length,
          underperformingCount: list.length - disconnected.length,
          severity: disconnected.length > 0 ? "critical" : "high",
          topSummary:
            primary.type === "string_disconnected"
              ? `String #${primary.string_index} disconnected (${primary.actual_current_a.toFixed(1)}A vs ${primary.benchmark_current_a.toFixed(1)}A peer)`
              : `String #${primary.string_index} at ${primary.deviation_pct.toFixed(0)}% vs peer (${primary.actual_current_a.toFixed(1)}A vs ${primary.benchmark_current_a.toFixed(1)}A)`,
          recommendedAction: primary.recommended_action,
          detectedAt: primary.last_detected_at,
          linkedTicketId: linkedTicket?.id || primary.linked_ticket_id || null,
        };
      })
      .sort((a, b) => b.disconnectedCount - a.disconnectedCount || b.flaggedStringsCount - a.flaggedStringsCount);

    // 2. Fleet Health & Live Offline Sites
    let onlineSites = 0;
    let offlineSitesCount = 0;
    let commIssueInverters = 0;
    let abnormalGenSites = 0;
    const offlineSites: any[] = [];
    const offlineSiteIds = new Set<string>();

    for (const inv of inverters) {
      const st = getInverterStatus(inv, telMap.get(inv.id));
      if (st === "OFFLINE" || st === "NO GRID" || st === "FAULT") {
        commIssueInverters++;
      }
    }

    for (const s of sites) {
      const sInvs = invsBySite.get(s.id) || [];
      const sStatus = getSiteStatus(sInvs, telMap, undefined, s.service_tier);
      const offlineInvsCount = sInvs.filter(
        (i: any) => getInverterStatus(i, telMap.get(i.id)) === "OFFLINE"
      ).length;

      if (sStatus === "OFFLINE") {
        offlineSitesCount++;
      } else {
        onlineSites++;
      }

      if (sStatus === "OFFLINE" || sStatus === "PARTIALLY ONLINE" || offlineInvsCount > 0) {
        offlineSiteIds.add(s.id);
        const isPartial = sStatus === "PARTIALLY ONLINE" || (sStatus !== "OFFLINE" && offlineInvsCount < sInvs.length);
        const linkedTicket = activeTickets.find((t: any) => t.site_id === s.id);
        offlineSites.push({
          siteId: s.id,
          siteName: s.name,
          location: s.location || "",
          capacityKwp: Number(s.capacity_kwp || 0),
          oem: sInvs[0]?.oem || "unknown",
          status: sStatus,
          isPartialOutage: isPartial,
          offlineInvertersCount: offlineInvsCount || (sStatus === "OFFLINE" ? sInvs.length || 1 : 1),
          totalInvertersCount: sInvs.length || 1,
          linkedTicketId: linkedTicket?.id || null,
        });
      }

      if (sStatus === "PARTIALLY ONLINE" || stringBySite.has(s.id)) {
        abnormalGenSites++;
      }
    }

    // 3. Active Non-String, Non-Duplicate OEM Alerts (matches Admin Command Center)
    const activeTicketAlertIds = new Set(activeTickets.map((t: any) => t.alert_id).filter(Boolean));
    const faultSiteIds = new Set<string>();
    const activeOemAlerts: any[] = [];
    const seenAlertSiteCode = new Set<string>();

    for (const a of openAlerts) {
      if (a.site_id) faultSiteIds.add(a.site_id);
      if (activeTicketAlertIds.has(a.id)) continue;
      const isStrDev =
        a.code === "STRING_PERFORMANCE_DEVIATION" ||
        a.code === "STRING_ANOMALY" ||
        Boolean(a.metrics?.actual_current && a.metrics?.string_index);
      if (isStrDev) continue;
      if (
        a.site_id &&
        offlineSiteIds.has(a.site_id) &&
        INTERNET_ALARM_RE.test(`${a.code} ${a.title} ${a.alarm_code || ""}`)
      ) {
        continue;
      }
      const dedupKey = `${a.site_id}:${a.alarm_code || a.code}`;
      if (seenAlertSiteCode.has(dedupKey)) continue;
      seenAlertSiteCode.add(dedupKey);

      const site = siteById.get(a.site_id);
      const inv = a.inverter_id ? invMap.get(a.inverter_id) : null;
      activeOemAlerts.push({
        id: a.id,
        siteId: a.site_id,
        siteName: site?.name || "Site",
        location: site?.location || "",
        inverterId: a.inverter_id || null,
        inverterSerial: inv?.serial_number || null,
        oem: a.oem || inv?.oem || "unknown",
        code: a.alarm_code || a.code,
        title: a.title,
        description: a.description || "",
        severity: a.severity || "medium",
        triggeredAt: a.triggered_at,
        recommendedAction: a.recommended_action || "",
        linkedTicketId: a.ticket_id || null,
      });
    }

    // 4. Missed / Overdue Cleanings (Informational visibility for soiling diagnostics)
    const todayIST = getTodayIST();
    const missedCleanings: any[] = [];
    for (const s of allSites) {
      const metrics = computeSiteCleaningOverdue(s, { todayStr: todayIST });
      if (metrics.daysOverdue > 0 && metrics.dueDate) {
        missedCleanings.push({
          siteId: s.id,
          siteName: s.name,
          location: s.location || "",
          lastCleanedOn: metrics.lastCleanedOn,
          dueDate: metrics.dueDate,
          daysOverdue: metrics.daysOverdue,
          missedCleanings: metrics.missedCleanings,
          cleaningCycleDays: metrics.cycleDays,
        });
      }
    }
    missedCleanings.sort((a, b) => b.daysOverdue - a.daysOverdue);

    // 5. Priority Overview & Workload
    const nowMs = Date.now();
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

    const prioWeight: Record<string, number> = { p1: 1, p2: 2, p3: 3, p4: 4 };
    const priorityIssues = [...activeTickets]
      .sort((a: any, b: any) => {
        const revA = a.troubleshooting_stage === "awaiting_senior_review" ? 0 : 1;
        const revB = b.troubleshooting_stage === "awaiting_senior_review" ? 0 : 1;
        if (revA !== revB) return revA - revB;
        const pa = prioWeight[a.priority] || 4;
        const pb = prioWeight[b.priority] || 4;
        if (pa !== pb) return pa - pb;
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      })
      .slice(0, 20)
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
        offlineSites: offlineSitesCount,
        sitesWithActiveFaults: faultSiteIds.size,
        sitesWithAbnormalGeneration: abnormalGenSites,
        invertersWithCommIssues: commIssueInverters,
        stringMpptAbnormalities: activeStringAnomalies.length,
      },
      workload,
      priorityIssues,
      attentionFeed: {
        stringIssues,
        offlineSites,
        activeOemAlerts,
        missedCleanings: missedCleanings.slice(0, 40),
      },
      notifications: notifsRes.data ?? [],
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to load Senior Technician Command Centre" },
      { status: 500 }
    );
  }
}
