import { NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { DEMO_ORG_ID } from "@/lib/demo-seed";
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
      .select("id, role, org_id, full_name")
      .eq("id", user.id)
      .single();

    if (!profile || !ALLOWED_ROLES.has(profile.role)) {
      return NextResponse.json(
        { error: "Forbidden: Troubleshooting queue is restricted to Senior Technicians and Admins." },
        { status: 403 }
      );
    }

    const isSuper = profile.role === "super_admin";
    const orgId = profile.org_id;

    let ticketsQ = service
      .from("tickets")
      .select(
        `*,
         sites(id, name, location, capacity_kwp, service_tier),
         alerts!tickets_alert_id_fkey(id, code, alarm_code, oem, severity, title, description, triggered_at, status)`
      )
      .order("created_at", { ascending: false })
      .limit(500);
    let sitesQ = service
      .from("sites")
      .select("id, name, location, capacity_kwp, service_tier")
      .neq("service_tier", "cleaning_only")
      .order("name");
    let staffQ = service
      .from("profiles")
      .select("id, full_name, username, role")
      .in("role", ["senior_technician", "technician", "epc_admin", "super_admin"]);

    if (!isSuper && !orgId) {
      return NextResponse.json({ error: "Forbidden: organization assignment required" }, { status: 403 });
    }

    if (!isSuper && orgId) {
      ticketsQ = ticketsQ.eq("org_id", orgId);
      sitesQ = sitesQ.eq("org_id", orgId);
      staffQ = staffQ.eq("org_id", orgId);
    } else if (orgId !== DEMO_ORG_ID) {
      ticketsQ = ticketsQ.neq("org_id", DEMO_ORG_ID);
      sitesQ = sitesQ.neq("org_id", DEMO_ORG_ID);
      staffQ = staffQ.neq("org_id", DEMO_ORG_ID);
    }

    const [ticketsRes, sitesRes, staffRes] = await Promise.all([ticketsQ, sitesQ, staffQ]);
    const tickets = ticketsRes.data ?? [];
    const sites = sitesRes.data ?? [];
    const staffMap = new Map<string, any>((staffRes.data ?? []).map((p: any) => [p.id, p]));

    const siteIds = Array.from(new Set(tickets.map((t: any) => t.site_id).filter(Boolean)));
    const inverters: any[] = [];
    for (let i = 0; i < siteIds.length; i += 50) {
      const { data } = await service
        .from("inverters")
        .select("id, site_id, oem, model, serial_number, capacity_kw, status, last_seen_at")
        .in("site_id", siteIds.slice(i, i + 50));
      if (data) inverters.push(...data);
    }

    const invIds = inverters.map((i) => i.id);
    const { data: latestTel } =
      invIds.length > 0
        ? await service.rpc("get_latest_telemetry", { inverter_ids: invIds })
        : { data: [] };

    const telMap = new Map<string, any>((latestTel ?? []).map((t: any) => [t.inverter_id, t]));
    const invMap = new Map<string, any>(inverters.map((i) => [i.id, i]));
    const invsBySite = new Map<string, any[]>();
    for (const inv of inverters) {
      const arr = invsBySite.get(inv.site_id) || [];
      arr.push(inv);
      invsBySite.set(inv.site_id, arr);
    }

    const nowMs = Date.now();
    const seenOpenKey = new Set<string>();
    const dedupedTickets = tickets.filter((t: any) => {
      if (["resolved", "closed"].includes(t.status)) return true;
      const key = `${t.site_id}::${String(t.title || "").trim().toLowerCase()}`;
      if (seenOpenKey.has(key)) return false;
      seenOpenKey.add(key);
      return true;
    });

    const queue = dedupedTickets.map((t: any) => {
      const inv = t.inverter_id ? invMap.get(t.inverter_id) : null;
      const siteInvs = invsBySite.get(t.site_id) || [];
      const oem = String(t.alerts?.oem || inv?.oem || siteInvs[0]?.oem || "unknown").toLowerCase();
      const equipStatus = inv
        ? getInverterStatus(inv, telMap.get(inv.id))
        : getSiteStatus(siteInvs, telMap, undefined, t.sites?.service_tier);

      const titleUp = String(t.title || "").toUpperCase();
      const codeUp = String(t.alerts?.alarm_code || t.alerts?.code || "").toUpperCase();
      let issueType = t.ticket_type || "inverter_fault";
      if (titleUp.includes("STRING") || titleUp.includes("MPPT") || codeUp.includes("STRING")) {
        issueType = "string_mppt";
      } else if (titleUp.includes("OFFLINE") || titleUp.includes("INTERNET") || titleUp.includes("COMM") || issueType === "connectivity") {
        issueType = "communication_offline";
      } else if (titleUp.includes("GENERATION") || titleUp.includes("UNDERPERFORM")) {
        issueType = "abnormal_generation";
      } else if (t.alerts?.alarm_code || t.alerts?.code) {
        issueType = "oem_alarm";
      }

      const lastObserved =
        inv?.last_seen_at ||
        telMap.get(inv?.id)?.timestamp ||
        t.alerts?.triggered_at ||
        t.created_at;

      return {
        id: t.id,
        title: t.title,
        description: t.description,
        priority: t.priority,
        status: t.status,
        troubleshooting_stage: t.troubleshooting_stage || (t.status === "resolved" ? "resolved" : t.status === "closed" ? "closed" : "new"),
        resolution_mode: t.resolution_mode || null,
        requires_physical_inspection: Boolean(t.requires_physical_inspection),
        issue_type: issueType,
        site_id: t.site_id,
        site_name: t.sites?.name || "Unknown Site",
        site_capacity_kwp: Number(t.sites?.capacity_kwp || 0),
        site_location: t.sites?.location || "",
        oem,
        inverter_id: inv?.id || null,
        inverter_serial: inv?.serial_number || null,
        inverter_model: inv?.model || null,
        fault_code: t.alerts?.alarm_code || t.alerts?.code || null,
        equipment_status: equipStatus,
        first_detected_at: t.alerts?.triggered_at || t.created_at,
        last_observed_at: lastObserved,
        created_at: t.created_at,
        sla_due_at: t.sla_due_at,
        is_overdue: Boolean(
          !["resolved", "closed"].includes(t.status) &&
            t.sla_due_at &&
            new Date(t.sla_due_at).getTime() < nowMs
        ),
        senior_owner_id: t.senior_owner_id,
        senior_owner_name: t.senior_owner_id
          ? staffMap.get(t.senior_owner_id)?.full_name || "Senior Technician"
          : null,
        delegated_technician_id: t.delegated_technician_id,
        delegated_technician_name: t.delegated_technician_id
          ? staffMap.get(t.delegated_technician_id)?.full_name || "Site Technician"
          : null,
        assignee_id: t.assignee_id,
        assignee_name: t.assignee_id ? staffMap.get(t.assignee_id)?.full_name || null : null,
        expected_visit_date: t.expected_visit_date || null,
      };
    });

    return NextResponse.json({
      queue,
      sites: sites.map((s: any) => ({ id: s.id, name: s.name })),
      oems: ["solis", "feston", "growatt", "suryalogix", "sungrow"],
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to load troubleshooting queue" },
      { status: 500 }
    );
  }
}
