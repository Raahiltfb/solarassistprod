import { NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getInverterStatus } from "@/lib/status-utils";
import { getAlarmIntelligence } from "@/lib/automation/alarm-intelligence";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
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

    if (!profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 403 });
    }

    const { data: ticket, error } = await service
      .from("tickets")
      .select(
        `*,
         sites(*),
         alerts!tickets_alert_id_fkey(*)`
      )
      .eq("id", id)
      .maybeSingle();

    if (error || !ticket) {
      return NextResponse.json({ error: "Issue not found" }, { status: 404 });
    }

    // Strict org & role authorization
    const isSuper = profile.role === "super_admin";
    const isAdminOrSenior = ["epc_admin", "senior_technician"].includes(profile.role);
    const isDelegatedJunior =
      profile.role === "technician" &&
      (ticket.delegated_technician_id === user.id || ticket.assignee_id === user.id);

    if (!isSuper) {
      if (!profile.org_id || !ticket.org_id || profile.org_id !== ticket.org_id) {
        return NextResponse.json({ error: "Forbidden: cross-organisation access denied" }, { status: 403 });
      }
      if (!isAdminOrSenior && !isDelegatedJunior) {
        return NextResponse.json({ error: "Forbidden: access denied to this technical issue" }, { status: 403 });
      }
    }

    // Fetch site inverters, work orders, previous site issues, cleaning history, audit trail, and junior techs
    const [
      invertersRes,
      linkedWOsRes,
      previousIssuesRes,
      previousVisitsRes,
      cleaningLogsRes,
      activitiesRes,
      remarksRes,
      staffRes,
      teamsRes,
      teamMembersRes,
      activeWOsRes,
    ] = await Promise.all([
      service
        .from("inverters")
        .select("*")
        .eq("site_id", ticket.site_id)
        .order("serial_number"),
      service
        .from("work_orders")
        .select("*")
        .eq("ticket_id", ticket.id)
        .order("created_at", { ascending: false }),
      service
        .from("tickets")
        .select("id, title, status, priority, troubleshooting_stage, resolution_mode, created_at, resolved_at")
        .eq("site_id", ticket.site_id)
        .neq("id", ticket.id)
        .order("created_at", { ascending: false })
        .limit(15),
      service
        .from("work_orders")
        .select("id, title, type, status, scheduled_date, completed_at, technician_id, execution_findings, equipment_observations")
        .eq("site_id", ticket.site_id)
        .neq("type", "cleaning")
        .order("created_at", { ascending: false })
        .limit(15),
      service
        .from("cleaning_logs")
        .select("id, performed_at, next_due_on, remarks, safety_photo_url, before_photo_url, after_photo_url, damage_observed, damage_type, damage_photo_url, day_number, total_days, is_cycle_complete")
        .eq("site_id", ticket.site_id)
        .order("performed_at", { ascending: false })
        .limit(15),
      service
        .from("ticket_activity")
        .select("*")
        .eq("ticket_id", ticket.id)
        .order("created_at", { ascending: false })
        .limit(100),
      service
        .from("maintenance_remarks")
        .select("*, profiles:author_id(id, full_name, role)")
        .eq("ticket_id", ticket.id)
        .order("created_at", { ascending: false })
        .limit(50),
      service
        .from("profiles")
        .select("id, full_name, username, role, phone")
        .eq("org_id", ticket.org_id),
      service
        .from("technician_teams")
        .select("id, name, color_code")
        .eq("org_id", ticket.org_id)
        .eq("is_active", true),
      service.from("technician_team_members").select("team_id, technician_id"),
      service
        .from("work_orders")
        .select("id, technician_id, title, type, status, scheduled_date, sites(name)")
        .eq("org_id", ticket.org_id)
        .in("status", ["scheduled", "en_route", "in_progress"]),
    ]);

    const inverters = invertersRes.data ?? [];
    const targetInverter =
      inverters.find((i: any) => i.id === ticket.inverter_id) ||
      inverters.find((i: any) => i.id === ticket.alerts?.inverter_id) ||
      inverters[0] ||
      null;

    const invIds = inverters.map((i: any) => i.id);
    const [latestTelRes, histTelRes, stringsRes] = await Promise.all([
      invIds.length > 0
        ? service.rpc("get_latest_telemetry", { inverter_ids: invIds })
        : Promise.resolve({ data: [] }),
      targetInverter
        ? service
            .from("telemetry")
            .select("timestamp, ac_power_kw, dc_power_kw, daily_generation_kwh, specific_yield, efficiency_pct, temperature_c, online_status")
            .eq("inverter_id", targetInverter.id)
            .order("timestamp", { ascending: false })
            .limit(48)
        : Promise.resolve({ data: [] }),
      targetInverter
        ? service
            .from("strings")
            .select("id, inverter_id, string_index, capacity_kw, status")
            .eq("inverter_id", targetInverter.id)
            .order("string_index")
        : Promise.resolve({ data: [] }),
    ]);

    const strings = stringsRes.data ?? [];
    const stringIds = strings.map((s: any) => s.id);
    let stringTelemetryLatest: any[] = [];
    if (stringIds.length > 0) {
      const { data: stRows } = await service
        .from("string_telemetry")
        .select("string_id, timestamp, voltage_v, current_a, power_kw, status")
        .in("string_id", stringIds)
        .order("timestamp", { ascending: false })
        .limit(Math.max(100, stringIds.length * 10));

      const seen = new Set<string>();
      for (const row of stRows ?? []) {
        if (!seen.has(row.string_id)) {
          seen.add(row.string_id);
          stringTelemetryLatest.push(row);
        }
      }
    }

    const latestTelMap = new Map<string, any>((latestTelRes.data ?? []).map((t: any) => [t.inverter_id, t]));
    const stMap = new Map<string, any>(stringTelemetryLatest.map((st: any) => [st.string_id, st]));

    const enrichedInverters = inverters.map((inv: any) => {
      const tel = latestTelMap.get(inv.id) || null;
      return {
        ...inv,
        canonical_status: getInverterStatus(inv, tel || undefined),
        latest_telemetry: tel,
      };
    });

    const stringReadings = strings.map((s: any) => {
      const st = stMap.get(s.id) || null;
      return {
        ...s,
        voltage_v: st ? Number(st.voltage_v || 0) : null,
        current_a: st ? Number(st.current_a || 0) : null,
        power_kw: st ? Number(st.power_kw || 0) : null,
        last_reading_at: st?.timestamp || null,
      };
    });

    const staffList = staffRes.data ?? [];
    const staffMap = new Map<string, any>(staffList.map((p: any) => [p.id, p]));
    const teamMap = new Map<string, any>((teamsRes.data ?? []).map((t: any) => [t.id, t]));
    const techTeamMap = new Map<string, any>();
    for (const m of teamMembersRes.data ?? []) {
      const team = teamMap.get(m.team_id);
      if (team) techTeamMap.set(m.technician_id, team);
    }

    const activeWOs = activeWOsRes.data ?? [];
    const availableJuniorTechnicians = staffList
      .filter((p: any) => p.role === "technician")
      .map((jt: any) => {
        const jobs = activeWOs.filter((w: any) => w.technician_id === jt.id);
        const techJobs = jobs.filter((w: any) => w.type !== "cleaning");
        const cleaningJobs = jobs.filter((w: any) => w.type === "cleaning");
        const team = techTeamMap.get(jt.id);
        return {
          id: jt.id,
          full_name: jt.full_name,
          username: jt.username,
          phone: jt.phone,
          team_name: team?.name || "Unassigned",
          active_total_jobs: jobs.length,
          active_technical_jobs: techJobs.length,
          active_cleaning_jobs: cleaningJobs.length,
          availability: jobs.length === 0 ? "Available" : jobs.length <= 2 ? "Moderate Load" : "Busy",
          assigned_jobs: jobs.slice(0, 5).map((j: any) => ({
            id: j.id,
            title: j.title,
            type: j.type,
            status: j.status,
            scheduled_date: j.scheduled_date,
            site_name: j.sites?.name || "Site",
          })),
        };
      });

    const oemCode = ticket.alerts?.alarm_code || ticket.alerts?.code || null;
    const oemProvider = ticket.alerts?.oem || targetInverter?.oem || "solis";
    const oemIntelligence = oemCode ? getAlarmIntelligence(oemCode, oemProvider) : null;

    const linkedWorkOrders = (linkedWOsRes.data ?? []).map((wo: any) => ({
      ...wo,
      technician_name: wo.technician_id ? staffMap.get(wo.technician_id)?.full_name || "Site Technician" : null,
      delegated_by_name: wo.delegated_by ? staffMap.get(wo.delegated_by)?.full_name || "Senior Technician" : null,
      reviewed_by_name: wo.senior_reviewed_by ? staffMap.get(wo.senior_reviewed_by)?.full_name || "Senior Technician" : null,
    }));

    return NextResponse.json({
      viewerRole: profile.role,
      ticket: {
        ...ticket,
        senior_owner: ticket.senior_owner_id ? staffMap.get(ticket.senior_owner_id) || null : null,
        delegated_technician: ticket.delegated_technician_id
          ? staffMap.get(ticket.delegated_technician_id) || null
          : null,
        assignee: ticket.assignee_id ? staffMap.get(ticket.assignee_id) || null : null,
        verified_by_profile: ticket.verified_by ? staffMap.get(ticket.verified_by) || null : null,
      },
      targetInverter: targetInverter
        ? enrichedInverters.find((i: any) => i.id === targetInverter.id) || null
        : null,
      siteInverters: enrichedInverters,
      historicalTelemetry: (histTelRes.data ?? []).reverse(),
      stringReadings,
      oemIntelligence,
      linkedWorkOrders,
      previousIssues: previousIssuesRes.data ?? [],
      previousMaintenanceVisits: (previousVisitsRes.data ?? []).map((v: any) => ({
        ...v,
        technician_name: v.technician_id ? staffMap.get(v.technician_id)?.full_name || null : null,
      })),
      cleaningHistory: cleaningLogsRes.data ?? [],
      activities: activitiesRes.data ?? [],
      remarks: remarksRes.data ?? [],
      availableJuniorTechnicians: isAdminOrSenior || isSuper ? availableJuniorTechnicians : [],
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to load issue details" },
      { status: 500 }
    );
  }
}
