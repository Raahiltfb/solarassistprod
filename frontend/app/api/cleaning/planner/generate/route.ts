import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { generateMonthlyCleaningPlan } from "@/lib/cleaning-scheduler";

export async function POST(req: Request) {
  try {
    const sb = await createClient();

    const {
      data: { user },
    } = await sb.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { data: profile } = await sb
      .from("profiles")
      .select("id, org_id, role")
      .eq("id", user.id)
      .single();

    if (!profile || (profile.role !== "epc_admin" && profile.role !== "super_admin")) {
      return NextResponse.json({ error: "Forbidden: Admin access required" }, { status: 403 });
    }

    const orgId = profile.org_id || "ac763745-aed5-469d-9956-459fb00a337e";
    const body = await req.json();

    const year = Number(body.year) || new Date().getFullYear();
    const month = Number(body.month) || new Date().getMonth() + 1;
    const planningCapacityMins = Number(body.planning_capacity_mins) || 480;
    const schedulingToleranceDays = Number(body.scheduling_tolerance_days) || 2;

    // 1. Check existing plan state (fixed anchors in cleaning_visits are always preserved during re-planning)
    const { data: existingPlan } = await sb
      .from("cleaning_plans")
      .select("*")
      .eq("org_id", orgId)
      .eq("year", year)
      .eq("month", month)
      .maybeSingle();

    const usePrevTemplate = body.use_previous_month_template !== false;
    const prevYear = month === 1 ? year - 1 : year;
    const prevMonth = month === 1 ? 12 : month - 1;
    const cyclePeriod = `${year}-${String(month).padStart(2, "0")}`;

    // 2. Fetch Sites, Rules, Teams, Locations, Existing Month Visits, and Previous Month Data
    const [sitesRes, rulesRes, teamsRes, locationsRes, existingVisitsRes, prevPlanRes, cleaningLogsRes] = await Promise.all([
      sb.from("sites").select("*").eq("org_id", orgId).order("name"),
      sb.from("site_cleaning_rules").select("*"),
      sb.from("technician_teams").select("*, technician_team_members(*, profiles(*))").eq("org_id", orgId).eq("is_active", true),
      sb.from("cleaning_locations").select("*").eq("org_id", orgId),
      sb.from("cleaning_visits").select("*").eq("org_id", orgId).eq("cycle_period", cyclePeriod),
      sb.from("cleaning_plans").select("*, cleaning_plan_assignments(*)").eq("org_id", orgId).eq("year", prevYear).eq("month", prevMonth).maybeSingle(),
      sb
        .from("cleaning_logs")
        .select("*")
        .neq("is_cycle_complete", false)
        .neq("attempt_status", "attempted_not_completed")
        .order("performed_at", { ascending: false }),
    ]);

    const sites = sitesRes.data ?? [];
    const rules = rulesRes.data ?? [];
    const teams = teamsRes.data ?? [];
    const locations = locationsRes.data ?? [];
    const existingVisits = existingVisitsRes.data ?? [];
    const prevPlan = prevPlanRes.data ?? null;
    const cleaningLogs = cleaningLogsRes.data ?? [];

    // Strictly enforce: All active sites must be configured in site_cleaning_rules before auto-planning
    const configuredRules = rules.filter((r) => r.is_configured);
    const configuredRuleMap = new Map<string, any>();
    configuredRules.forEach((r) => configuredRuleMap.set(r.site_id, r));
    const unconfiguredSites = sites.filter((s) => !configuredRuleMap.has(s.id));

    if (unconfiguredSites.length > 0) {
      return NextResponse.json(
        {
          error: `Cannot generate schedule: All ${sites.length} sites must have cleaning rules configured first. Currently ${unconfiguredSites.length} site(s) are unconfigured.`,
          unconfiguredSitesCount: unconfiguredSites.length,
          unconfiguredSites: unconfiguredSites.map((s) => ({ id: s.id, name: s.name })),
        },
        { status: 400 }
      );
    }

    // Map previous team assignments for historical team continuity
    const previousTeamMap = new Map<string, string>();
    if (prevPlan && prevPlan.cleaning_plan_assignments) {
      for (const pa of prevPlan.cleaning_plan_assignments) {
        if (pa.site_id && pa.team_id) {
          previousTeamMap.set(pa.site_id, pa.team_id);
        }
      }
    }
    for (const log of cleaningLogs) {
      if (log.site_id && log.team_id && !previousTeamMap.has(log.site_id)) {
        previousTeamMap.set(log.site_id, log.team_id);
      }
    }

    // Map latest actual cleaning log per site
    const latestCleanedMap = new Map<string, string>();
    for (const log of cleaningLogs) {
      if (log.site_id && !latestCleanedMap.has(log.site_id)) {
        latestCleanedMap.set(log.site_id, log.performed_at.split("T")[0]);
      }
    }

    // Ground each site's last_cleaned_on in actual completed cleaning_logs (prevents artificial 1st-of-month pileups)
    const enhancedSites = sites.map((s) => {
      const fromLog = latestCleanedMap.get(s.id) || null;
      const effectiveLast =
        fromLog && (!s.last_cleaned_on || fromLog > s.last_cleaned_on)
          ? fromLog
          : s.last_cleaned_on || null;
      return {
        ...s,
        last_cleaned_on: effectiveLast,
      };
    });

    // Build 90-day Historical Team-Site & Corridor Affinity Maps from completed cleaning_logs
    const ninetyDaysAgoIso = new Date(Date.now() - 90 * 86400_000).toISOString();
    const siteMetaById = new Map<string, any>();
    sites.forEach((s: any) => siteMetaById.set(s.id, s));
    const locMetaById = new Map<string, any>();
    locations.forEach((l: any) => locMetaById.set(l.id, l));

    const teamAffinityMap: Record<string, Record<string, number>> = {};
    const corridorAffinityMap: Record<string, Record<string, number>> = {};

    const bumpAffinity = (map: Record<string, Record<string, number>>, key: string, teamId: string) => {
      if (!map[key]) map[key] = {};
      map[key][teamId] = (map[key][teamId] || 0) + 1;
    };

    for (const log of cleaningLogs) {
      if (!log.site_id || !log.team_id || !log.performed_at) continue;
      if (log.performed_at < ninetyDaysAgoIso) continue;

      const s = siteMetaById.get(log.site_id);
      if (!s) continue;
      bumpAffinity(teamAffinityMap, `site:${s.id}`, log.team_id);

      const loc = s.cleaning_location_id ? locMetaById.get(s.cleaning_location_id) : null;
      if (loc?.id) {
        bumpAffinity(teamAffinityMap, `loc:${loc.id}`, log.team_id);
      }

      const corrTag = loc?.corridor_tag || s.corridor_tag || null;
      if (corrTag) {
        bumpAffinity(corridorAffinityMap, corrTag, log.team_id);
      }
    }

    // 3. Run Macro Scheduler (preserving committed visits, soft windows, swarm days, Team F lock & historical team familiarity)
    const result = generateMonthlyCleaningPlan({
      year,
      month,
      sites: enhancedSites,
      rules,
      teams,
      locations,
      existingVisits,
      teamAffinityMap,
      corridorAffinityMap,
      planningCapacityMins,
      schedulingToleranceDays,
      previousTeamAssignments: previousTeamMap,
    });

    // 4. Upsert `cleaning_plans` Header
    const planPayload = {
      org_id: orgId,
      year,
      month,
      status: "draft" as const,
      planning_capacity_mins: planningCapacityMins,
      scheduling_tolerance_days: schedulingToleranceDays,
      created_by: user.id,
      notes: `Generated on ${new Date().toISOString().split("T")[0]} via Assistant Macro-Scheduler`,
    };

    const { data: planRow, error: planErr } = await sb
      .from("cleaning_plans")
      .upsert(planPayload, { onConflict: "org_id,year,month" })
      .select()
      .single();

    if (planErr || !planRow) {
      return NextResponse.json({ error: planErr?.message || "Failed to save cleaning plan" }, { status: 500 });
    }

    // 5. Replace `cleaning_plan_assignments`
    await sb.from("cleaning_plan_assignments").delete().eq("plan_id", planRow.id);

    if (result.assignments.length > 0) {
      const dbAssignments = result.assignments.map((a) => ({
        plan_id: planRow.id,
        site_id: a.site_id,
        team_id: a.team_id,
        target_date: a.target_date,
        scheduled_date: a.scheduled_date,
        sequence_order: a.sequence_order,
        estimated_cleaning_mins: a.estimated_cleaning_mins,
        estimated_travel_mins: a.estimated_travel_mins,
        estimated_distance_km: a.estimated_distance_km,
        constraint_state: a.constraint_state,
        constraint_notes: a.constraint_notes,
        scheduler_rationale: a.scheduler_rationale,
      }));

      const CHUNK_SIZE = 250;
      for (let i = 0; i < dbAssignments.length; i += CHUNK_SIZE) {
        const chunk = dbAssignments.slice(i, i + CHUNK_SIZE);
        const { error: assignErr } = await sb.from("cleaning_plan_assignments").insert(chunk);
        if (assignErr) {
          return NextResponse.json({ error: assignErr.message }, { status: 500 });
        }
      }
    }

    // 6. Upsert Canonical `cleaning_visits` in safe batches of 250 (NEVER overwrite Fixed Anchors)
    // Deduplicate by unique key (site_id, cycle_period, visit_sequence_in_month) because multi-team sites
    // (e.g. Omya / Riverview with required_teams >= 2) emit multiple team slots for the same visit sequence,
    // which would otherwise trigger Postgres "ON CONFLICT DO UPDATE command cannot affect row a second time".
    const dedupedVisitsMap = new Map<string, (typeof result.proposedVisits)[number]>();
    for (const pv of result.proposedVisits || []) {
      if (pv.is_fixed_anchor) continue;
      const key = `${pv.site_id}:${pv.cycle_period}:${pv.visit_sequence_in_month}`;
      const existing = dedupedVisitsMap.get(key);
      if (!existing || (existing.status === "unscheduled" && pv.status !== "unscheduled")) {
        dedupedVisitsMap.set(key, pv);
      }
    }
    const visitsToUpsert = Array.from(dedupedVisitsMap.values());
    if (visitsToUpsert.length > 0) {
      // Clear any previous stale unscheduled visits for this cycle_period when generating a fresh complete plan
      await sb
        .from("cleaning_visits")
        .delete()
        .eq("org_id", orgId)
        .eq("cycle_period", cyclePeriod)
        .eq("status", "unscheduled");

      const dbVisits = visitsToUpsert.map((pv) => ({
        org_id: orgId,
        site_id: pv.site_id,
        plan_id: planRow.id,
        cycle_period: pv.cycle_period,
        visit_sequence_in_month: pv.visit_sequence_in_month,
        target_due_date: pv.target_due_date,
        scheduled_date: pv.scheduled_date,
        assigned_team_id: pv.assigned_team_id,
        status: pv.status,
        constraint_state: pv.constraint_state,
        constraint_notes: pv.constraint_notes,
        unscheduled_reason: pv.unscheduled_reason,
        planner_rationale: pv.planner_rationale,
        estimated_cleaning_mins: pv.estimated_cleaning_mins,
        estimated_travel_mins: pv.estimated_travel_mins,
        estimated_distance_km: pv.estimated_distance_km,
        window_start_date: pv.window_start_date ?? null,
        window_end_date: pv.window_end_date ?? null,
        requires_all_region_teams: Boolean(pv.requires_all_region_teams),
        updated_at: new Date().toISOString(),
      }));

      const CHUNK_SIZE = 250;
      for (let i = 0; i < dbVisits.length; i += CHUNK_SIZE) {
        const chunk = dbVisits.slice(i, i + CHUNK_SIZE);
        const { error: visitErr } = await sb
          .from("cleaning_visits")
          .upsert(chunk, { onConflict: "site_id,cycle_period,visit_sequence_in_month" });

        if (visitErr) {
          console.error("Error upserting cleaning_visits chunk:", visitErr);
          return NextResponse.json({ error: visitErr.message }, { status: 500 });
        }
      }
    }

    return NextResponse.json({
      success: true,
      plan: planRow,
      assignmentsCount: result.assignments.length,
      proposedVisitsCount: result.proposedVisits.length,
      unconfiguredSitesCount: result.unconfiguredSites.length,
      unscheduledSitesCount: result.unscheduledSites.length,
      unconfiguredSites: result.unconfiguredSites,
      unscheduledSites: result.unscheduledSites,
      rationaleLog: result.rationaleLog,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Server error during plan generation" }, { status: 500 });
  }
}
