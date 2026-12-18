import { NextRequest, NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { isValidStateTransition } from "@/lib/cleaning-domain";
import { DEMO_ORG_ID } from "@/lib/demo-seed";

export const dynamic = "force-dynamic";

const ALLOWED_ROLES = new Set([
  "super_admin",
  "epc_admin",
  "senior_technician",
  "technician",
]);

export async function POST(req: NextRequest) {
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
      .select("id, role, org_id")
      .eq("id", user.id)
      .single();

    if (!profile || !ALLOWED_ROLES.has(profile.role)) {
      return NextResponse.json(
        { error: "Only technicians, senior technicians, and admins can log cleanings." },
        { status: 403 }
      );
    }

    const body = await req.json();
    const {
      targetSiteIds,
      selectedGroupId = null,
      workOrderId = null,
      attemptStatus = "completed",
      notDoneReason = null,
      remarks = "",
      dayNumber = null,
      totalDays = null,
      isCycleComplete = true,
      safetyPhotoUrl = null,
      beforePhotoUrl = null,
      afterPhotoUrl = null,
      damageObserved = false,
      damageType = null,
      damagePhotoUrl = null,
      latitude = null,
      longitude = null,
      gpsAccuracy = null,
      geoTaggedAt = null,
      performedAt = null,
    } = body;

    if (!Array.isArray(targetSiteIds) || targetSiteIds.length === 0) {
      return NextResponse.json({ error: "At least one site must be selected." }, { status: 400 });
    }

    const isNotDone = attemptStatus === "attempted_not_completed";
    const effectiveCycleComplete = isNotDone ? false : Boolean(isCycleComplete);
    const completedAtIso = performedAt || new Date().toISOString();
    const todayDate = completedAtIso.slice(0, 10);

    // Fetch & authorize target sites
    let sitesQ = service
      .from("sites")
      .select("id, org_id, name, cleaning_cycle_days, cleaning_location_id")
      .in("id", targetSiteIds);

    if (profile.org_id === DEMO_ORG_ID) {
      sitesQ = sitesQ.eq("org_id", DEMO_ORG_ID);
    } else if (profile.role !== "super_admin" && profile.org_id) {
      sitesQ = sitesQ.eq("org_id", profile.org_id);
    } else {
      sitesQ = sitesQ.neq("org_id", DEMO_ORG_ID);
    }

    const { data: targetSites, error: siteErr } = await sitesQ;
    if (siteErr) {
      return NextResponse.json({ error: siteErr.message }, { status: 500 });
    }
    if (!targetSites || targetSites.length === 0) {
      return NextResponse.json({ error: "Selected site(s) not found or access denied." }, { status: 403 });
    }

    const authorizedSiteIds = targetSites.map((s) => s.id);

    // Prevent duplicate same-day cleaning logs for the same site (IST calendar day)
    const performedMs = new Date(completedAtIso).getTime();
    const IST_OFFSET_MS = 5.5 * 3600_000;
    const istDateStr = new Date(performedMs + IST_OFFSET_MS).toISOString().slice(0, 10);
    const istDayStartIso = new Date(`${istDateStr}T00:00:00+05:30`).toISOString();
    const istDayEndIso = new Date(`${istDateStr}T23:59:59.999+05:30`).toISOString();

    const { data: existingTodayLogs } = await service
      .from("cleaning_logs")
      .select("id, site_id, performed_by, performed_at")
      .in("site_id", authorizedSiteIds)
      .gte("performed_at", istDayStartIso)
      .lte("performed_at", istDayEndIso)
      .limit(1);

    if (existingTodayLogs && existingTodayLogs.length > 0) {
      const existing = existingTodayLogs[0];
      let loggedByLabel = "another technician";
      if (existing.performed_by) {
        const { data: loggerProf } = await service
          .from("profiles")
          .select("username, full_name")
          .eq("id", existing.performed_by)
          .maybeSingle();
        if (loggerProf?.username) {
          loggedByLabel = loggerProf.username;
        } else if (loggerProf?.full_name) {
          loggedByLabel = loggerProf.full_name;
        }
      }
      return NextResponse.json(
        { error: `Cleaning already logged by ${loggedByLabel}` },
        { status: 409 }
      );
    }

    // Resolve immutable team_id snapshot for historical auditability
    let resolvedTeamId: string | null = null;
    const { data: matchingVisitForTeam } = await service
      .from("cleaning_visits")
      .select("assigned_team_id")
      .in("site_id", authorizedSiteIds)
      .lte("scheduled_date", todayDate)
      .not("assigned_team_id", "is", null)
      .order("scheduled_date", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (matchingVisitForTeam?.assigned_team_id) {
      resolvedTeamId = matchingVisitForTeam.assigned_team_id;
    } else {
      const { data: memberTeam } = await service
        .from("technician_team_members")
        .select("team_id")
        .eq("technician_id", user.id)
        .limit(1)
        .maybeSingle();
      if (memberTeam?.team_id) {
        resolvedTeamId = memberTeam.team_id;
      }
    }

    const logRows = targetSites.map((site) => {
      const cycleDays = site.cleaning_cycle_days || 15;
      const nextDue = new Date(Date.now() + cycleDays * 86400_000).toISOString().slice(0, 10);
      return {
        site_id: site.id,
        work_order_id: workOrderId || null,
        team_id: resolvedTeamId,
        performed_by: user.id,
        performed_at: completedAtIso,
        next_due_on: isNotDone ? null : nextDue,
        remarks,
        attempt_status: isNotDone ? "attempted_not_completed" : "completed",
        not_done_reason: isNotDone ? notDoneReason : null,
        day_number: dayNumber,
        total_days: totalDays,
        is_cycle_complete: effectiveCycleComplete,
        safety_photo_url: isNotDone ? null : safetyPhotoUrl,
        before_photo_url: beforePhotoUrl,
        after_photo_url: isNotDone ? null : afterPhotoUrl,
        damage_observed: isNotDone ? false : Boolean(damageObserved),
        damage_type: !isNotDone && damageObserved ? damageType || null : null,
        damage_photo_url: !isNotDone && damageObserved ? damagePhotoUrl || null : null,
        latitude: latitude ?? null,
        longitude: longitude ?? null,
        gps_accuracy: gpsAccuracy ?? null,
        geo_tagged_at: geoTaggedAt ?? null,
      };
    });

    const { data: insertedLogs, error: insertErr } = await service
      .from("cleaning_logs")
      .insert(logRows)
      .select("id, site_id");

    if (insertErr || !insertedLogs || insertedLogs.length === 0) {
      return NextResponse.json(
        { error: insertErr?.message || "Failed to insert cleaning logs." },
        { status: 500 }
      );
    }

    // Advance last_cleaned_on & next_cleaning_date only when the full cycle is completed
    if (effectiveCycleComplete) {
      const sitesByNextDue = new Map<string, string[]>();
      for (const site of targetSites) {
        const nextDue = new Date(Date.now() + (site.cleaning_cycle_days || 15) * 86400_000)
          .toISOString()
          .slice(0, 10);
        const list = sitesByNextDue.get(nextDue) || [];
        list.push(site.id);
        sitesByNextDue.set(nextDue, list);
      }

      await Promise.all(
        Array.from(sitesByNextDue.entries()).map(([nextDue, ids]) =>
          service
            .from("sites")
            .update({
              last_cleaned_on: todayDate,
              next_cleaning_date: nextDue,
              cleaning_schedule_type: "suggested",
            })
            .in("id", ids)
        )
      );
    }

    // Sync coordinated cleaning_visits (for explicit group logs OR sites belonging to a cleaning_location_id)
    const targetGroupIds = Array.from(
      new Set([
        ...(selectedGroupId ? [selectedGroupId] : []),
        ...targetSites.map((s: any) => s.cleaning_location_id).filter(Boolean),
      ])
    );

    if (targetGroupIds.length > 0) {
      const { data: coordVisits } = await service
        .from("cleaning_visits")
        .select("*")
        .in("cleaning_location_id", targetGroupIds)
        .in("status", ["published", "en_route", "in_progress", "planned", "approved"])
        .lte("scheduled_date", todayDate)
        .order("scheduled_date", { ascending: false });

      for (const cv of coordVisits || []) {
        if (isNotDone) {
          if (isValidStateTransition(cv.status, "missed")) {
            await service
              .from("cleaning_visits")
              .update({
                status: "missed",
                execution_log_id: insertedLogs[0].id,
                planner_rationale: `Attempted — Not Completed: ${notDoneReason}`,
                updated_at: completedAtIso,
              })
              .eq("id", cv.id);
          }
        } else if (effectiveCycleComplete) {
          await service
            .from("cleaning_visit_items")
            .update({
              status: "completed",
              completed_at: completedAtIso,
            })
            .eq("cleaning_visit_id", cv.id);

          if (isValidStateTransition(cv.status, "completed")) {
            await service
              .from("cleaning_visits")
              .update({
                status: "completed",
                execution_log_id: insertedLogs[0].id,
                completed_at: completedAtIso,
                updated_at: completedAtIso,
              })
              .eq("id", cv.id);
          }
        } else if (cv.status !== "in_progress" && isValidStateTransition(cv.status, "in_progress")) {
          await service
            .from("cleaning_visits")
            .update({
              status: "in_progress",
              updated_at: completedAtIso,
            })
            .eq("id", cv.id);
        }
      }
    }

    // Sync canonical per-site cleaning_visits records (only visits scheduled on/before today so future cycle visits remain published)
    const logBySiteId = new Map(insertedLogs.map((l: any) => [l.site_id, l.id]));
    const { data: activeVisits } = await service
      .from("cleaning_visits")
      .select("*")
      .in("site_id", authorizedSiteIds)
      .in("status", ["published", "en_route", "in_progress", "planned", "approved"])
      .lte("scheduled_date", todayDate)
      .order("scheduled_date", { ascending: false });

    for (const activeVisit of activeVisits || []) {
      if (isNotDone) {
        if (isValidStateTransition(activeVisit.status, "missed")) {
          await service
            .from("cleaning_visits")
            .update({
              status: "missed",
              execution_log_id: logBySiteId.get(activeVisit.site_id) || insertedLogs[0].id,
              planner_rationale: `Attempted — Not Completed: ${notDoneReason}`,
              updated_at: completedAtIso,
            })
            .eq("id", activeVisit.id);
        }
      } else if (effectiveCycleComplete) {
        if (isValidStateTransition(activeVisit.status, "completed")) {
          await service
            .from("cleaning_visits")
            .update({
              status: "completed",
              execution_log_id: logBySiteId.get(activeVisit.site_id) || insertedLogs[0].id,
              completed_at: completedAtIso,
              updated_at: completedAtIso,
            })
            .eq("id", activeVisit.id);
        }
      } else if (activeVisit.status !== "in_progress" && isValidStateTransition(activeVisit.status, "in_progress")) {
        await service
          .from("cleaning_visits")
          .update({
            status: "in_progress",
            updated_at: completedAtIso,
          })
          .eq("id", activeVisit.id);
      }
    }

    // Sync linked Work Order AND any open cleaning work orders scheduled on or before today for these sites
    if (effectiveCycleComplete) {
      if (workOrderId) {
        await service
          .from("work_orders")
          .update({
            status: "completed",
            completed_at: completedAtIso,
            updated_at: completedAtIso,
          })
          .eq("id", workOrderId);
      }

      await service
        .from("work_orders")
        .update({
          status: "completed",
          completed_at: completedAtIso,
          updated_at: completedAtIso,
        })
        .in("site_id", authorizedSiteIds)
        .eq("type", "cleaning")
        .lte("scheduled_date", todayDate)
        .in("status", ["draft", "scheduled", "en_route", "in_progress"]);
    }

    return NextResponse.json({
      success: true,
      insertedLogs,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to submit cleaning log." },
      { status: 500 }
    );
  }
}

const DELETE_ALLOWED_ROLES = new Set(["super_admin", "epc_admin"]);

export async function DELETE(req: NextRequest) {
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
      .select("id, role, org_id")
      .eq("id", user.id)
      .single();

    if (!profile || !DELETE_ALLOWED_ROLES.has(profile.role)) {
      return NextResponse.json(
        { error: "Only Admins and Super Admins can delete cleaning logs." },
        { status: 403 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const logIds: string[] = Array.isArray(body.logIds)
      ? body.logIds.filter((id: any) => typeof id === "string" && id.trim().length > 0)
      : [];

    if (logIds.length === 0) {
      return NextResponse.json({ error: "At least one logId is required." }, { status: 400 });
    }

    // Fetch affected site_ids before deletion so we can keep last_cleaned_on accurate
    const { data: toDelete } = await service
      .from("cleaning_logs")
      .select("id, site_id")
      .in("id", logIds);

    const affectedSiteIds = Array.from(
      new Set((toDelete || []).map((r: any) => r.site_id).filter(Boolean))
    ) as string[];

    // Clear any execution_log_id FK references on cleaning_visits before deleting logs
    await service
      .from("cleaning_visits")
      .update({ execution_log_id: null })
      .in("execution_log_id", logIds);

    const { error: delErr } = await service
      .from("cleaning_logs")
      .delete()
      .in("id", logIds);

    if (delErr) {
      return NextResponse.json({ error: delErr.message }, { status: 500 });
    }

    // Recalculate last_cleaned_on for affected sites from their remaining latest completed log
    for (const sId of affectedSiteIds) {
      const { data: latestRemaining } = await service
        .from("cleaning_logs")
        .select("performed_at")
        .eq("site_id", sId)
        .eq("attempt_status", "completed")
        .neq("is_cycle_complete", false)
        .order("performed_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      const nextLastCleaned = latestRemaining?.performed_at
        ? new Date(new Date(latestRemaining.performed_at).getTime() + 5.5 * 3600_000)
            .toISOString()
            .slice(0, 10)
        : null;

      await service
        .from("sites")
        .update({ last_cleaned_on: nextLastCleaned })
        .eq("id", sId);
    }

    return NextResponse.json({ ok: true, deletedCount: logIds.length });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to delete cleaning log." },
      { status: 500 }
    );
  }
}
