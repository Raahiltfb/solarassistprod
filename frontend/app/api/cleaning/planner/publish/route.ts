import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { isValidStateTransition } from "@/lib/cleaning-domain";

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

    const body = await req.json();
    const { plan_id, start_date = null, end_date = null, rolling_days = null } = body;

    if (!plan_id) {
      return NextResponse.json({ error: "plan_id is required" }, { status: 400 });
    }

    // Optional Rolling 7-Day (or custom date-range) Publish Mode
    let publishStartDate: string | null =
      typeof start_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(start_date) ? start_date : null;
    let publishEndDate: string | null =
      typeof end_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(end_date) ? end_date : null;

    if (!publishEndDate && Number(rolling_days) > 0) {
      const baseStr =
        publishStartDate ||
        new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
      publishStartDate = baseStr;
      const endD = new Date(`${baseStr}T12:00:00Z`);
      endD.setUTCDate(endD.getUTCDate() + Math.max(1, Number(rolling_days)) - 1);
      publishEndDate = endD.toISOString().slice(0, 10);
    }
    const isRollingRangePublish = Boolean(publishStartDate || publishEndDate);

    // 1. Fetch Plan Header
    const { data: plan } = await sb.from("cleaning_plans").select("*").eq("id", plan_id).single();

    if (!plan) {
      return NextResponse.json({ error: "Cleaning plan not found" }, { status: 404 });
    }

    if (plan.status !== "approved" && plan.status !== "published" && plan.status !== "draft" && plan.status !== "review") {
      return NextResponse.json(
        { error: "Invalid plan state for publishing operational schedule." },
        { status: 400 }
      );
    }

    // 2. Fetch Assignments with Team and Site details (optionally scoped to rolling date range)
    let assignQuery = sb
      .from("cleaning_plan_assignments")
      .select("*, sites(name, org_id), technician_teams(*, technician_team_members(technician_id))")
      .eq("plan_id", plan_id)
      .order("scheduled_date", { ascending: true })
      .order("sequence_order", { ascending: true });

    if (publishStartDate) {
      assignQuery = assignQuery.gte("scheduled_date", publishStartDate);
    }
    if (publishEndDate) {
      assignQuery = assignQuery.lte("scheduled_date", publishEndDate);
    }

    const { data: assignments } = await assignQuery;

    if (!assignments || assignments.length === 0) {
      return NextResponse.json(
        {
          error: isRollingRangePublish
            ? `No assignments found between ${publishStartDate || "start"} and ${publishEndDate || "end"} to publish.`
            : "No assignments found in this monthly plan to publish.",
        },
        { status: 400 }
      );
    }

    let publishedWorkOrdersCount = 0;
    let updatedWorkOrdersCount = 0;

    // 3. Batch Process Assignments into Work Orders & Daily Routes (IDEMPOTENT)
    for (const assign of assignments) {
      const teamMembers = assign.technician_teams?.technician_team_members || [];
      const teamLeadTechId = teamMembers[0]?.technician_id || user.id;

      // Check existing Work Order by site_id and scheduled_date for cleaning type
      const { data: existingWo } = await sb
        .from("work_orders")
        .select("id")
        .eq("site_id", assign.site_id)
        .eq("scheduled_date", assign.scheduled_date)
        .eq("type", "cleaning")
        .maybeSingle();

      let woId: string;

      if (existingWo) {
        // Update existing work order idempotently
        await sb
          .from("work_orders")
          .update({
            scheduled_date: assign.scheduled_date,
            technician_id: teamLeadTechId,
            team_id: assign.team_id,
            plan_assignment_id: assign.id,
            status: "scheduled",
            estimated_duration_mins: assign.estimated_cleaning_mins,
            updated_at: new Date().toISOString(),
          })
          .eq("id", existingWo.id);

        woId = existingWo.id;
        updatedWorkOrdersCount++;
      } else {
        // Insert new work order
        const { data: newWo, error: woErr } = await sb
          .from("work_orders")
          .insert({
            org_id: plan.org_id,
            site_id: assign.site_id,
            team_id: assign.team_id,
            plan_assignment_id: assign.id,
            technician_id: teamLeadTechId,
            created_by: user.id,
            title: `Module Cleaning: ${assign.sites?.name || "Site"}`,
            description: assign.scheduler_rationale || `Monthly planned cleaning visit for ${assign.sites?.name}`,
            type: "cleaning",
            status: "scheduled",
            scheduled_date: assign.scheduled_date,
            estimated_duration_mins: assign.estimated_cleaning_mins,
          })
          .select("id")
          .single();

        if (woErr || !newWo) {
          console.error("Error inserting work order for plan assignment:", woErr);
          continue;
        }

        woId = newWo.id;
        publishedWorkOrdersCount++;
      }

      // Sync site table with published schedule so client portal and notifications stay in sync
      await sb
        .from("sites")
        .update({
          next_cleaning_date: assign.scheduled_date,
          cleaning_schedule_type: "planner",
          cleaning_schedule_acknowledged_at: null,
        })
        .eq("id", assign.site_id);

      // Upsert Daily Route for EVERY Team Member on Scheduled Date
      for (const member of teamMembers) {
        const routePayload = {
          org_id: plan.org_id,
          technician_id: member.technician_id,
          team_id: assign.team_id,
          date: assign.scheduled_date,
          status: "published" as const,
        };

        const { data: routeRow } = await sb
          .from("daily_routes")
          .upsert(routePayload, { onConflict: "technician_id,date" })
          .select("id")
          .single();

        if (routeRow) {
          // Upsert Route Stop
          await sb.from("route_stops").upsert(
            {
              route_id: routeRow.id,
              work_order_id: woId,
              sequence_order: assign.sequence_order,
              travel_time_mins: assign.estimated_travel_mins,
              distance_km: assign.estimated_distance_km,
            },
            { onConflict: "route_id,sequence_order" }
          );

          // Update matching cleaning_visits with route_id and sequence
          await sb
            .from("cleaning_visits")
            .update({
              route_id: routeRow.id,
              route_sequence_order: assign.sequence_order,
              updated_at: new Date().toISOString(),
            })
            .eq("site_id", assign.site_id)
            .eq("scheduled_date", assign.scheduled_date);
        }
      }
    }

    // 4. Update Canonical cleaning_visits Status to Published (scoped to rolling window if provided)
    const cyclePeriod = `${plan.year}-${String(plan.month).padStart(2, "0")}`;
    let visitsQuery = sb
      .from("cleaning_visits")
      .select("*")
      .eq("plan_id", plan_id)
      .eq("cycle_period", cyclePeriod);

    if (publishStartDate) {
      visitsQuery = visitsQuery.gte("scheduled_date", publishStartDate);
    }
    if (publishEndDate) {
      visitsQuery = visitsQuery.lte("scheduled_date", publishEndDate);
    }

    const { data: visitsToPublish } = await visitsQuery;

    if (visitsToPublish && visitsToPublish.length > 0) {
      for (const v of visitsToPublish) {
        if (v.status === "planned" || v.status === "approved" || v.status === "required") {
          if (isValidStateTransition(v.status, "published")) {
            await sb
              .from("cleaning_visits")
              .update({
                status: "published",
                updated_at: new Date().toISOString(),
              })
              .eq("id", v.id);
          }
        }
      }
    }

    // 5. Update Plan Header Status:
    // In Rolling 7-Day Publish Mode, keep the monthly plan in 'draft' so Weeks 2-4 remain flexible!
    if (!isRollingRangePublish) {
      await sb
        .from("cleaning_plans")
        .update({
          status: "published",
          published_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", plan_id);
    } else {
      await sb
        .from("cleaning_plans")
        .update({
          notes: `Rolling horizon published (${publishStartDate || "start"} to ${publishEndDate || "end"}); remaining weeks kept in draft.`,
          updated_at: new Date().toISOString(),
        })
        .eq("id", plan_id);
    }

    return NextResponse.json({
      success: true,
      rollingPublish: isRollingRangePublish,
      publishedRange: isRollingRangePublish
        ? { start_date: publishStartDate, end_date: publishEndDate }
        : null,
      planStatus: isRollingRangePublish ? "draft" : "published",
      publishedWorkOrdersCount,
      updatedWorkOrdersCount,
      message: isRollingRangePublish
        ? `Published ${publishedWorkOrdersCount + updatedWorkOrdersCount} work orders for ${publishStartDate} to ${publishEndDate} (remaining weeks kept in draft).`
        : `Published ${publishedWorkOrdersCount + updatedWorkOrdersCount} work orders and daily routes for ${assignments.length} assignments.`,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Server error publishing cleaning plan" }, { status: 500 });
  }
}
