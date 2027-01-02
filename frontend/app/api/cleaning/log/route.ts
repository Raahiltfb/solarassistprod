import { NextRequest, NextResponse } from "next/server";
import { isValidStateTransition } from "@/lib/cleaning-domain";
import { findNextSpilloverBufferDate, getIsoWeekday } from "@/lib/cleaning-scheduler";
import { calibrateWashDurationEma, rankStandbyCandidates, StandbyCandidate } from "@/lib/cleaning-standby";
import {
  applyOrgScope,
  canAccessOrg,
  isValidUuid,
  requireAuth,
  sanitizeEvidencePhotoField,
} from "@/lib/security/auth-guard";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin", "senior_technician", "technician"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;
    const user = ctx.user;
    const profile = ctx.profile;
    const service = ctx.service;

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

    // Enforce mandatory GPS coordinates on all cleaning logs submitted through the software
    const latNum = typeof latitude === "number" ? latitude : Number(latitude);
    const lngNum = typeof longitude === "number" ? longitude : Number(longitude);
    const hasValidGps =
      latitude !== null &&
      longitude !== null &&
      Number.isFinite(latNum) &&
      Number.isFinite(lngNum) &&
      latNum >= -90 &&
      latNum <= 90 &&
      lngNum >= -180 &&
      lngNum <= 180 &&
      !(latNum === 0 && lngNum === 0);

    if (!hasValidGps) {
      return NextResponse.json(
        { error: "GPS location is mandatory to log a cleaning. Please enable location access on your device and try again." },
        { status: 400 }
      );
    }

    const isNotDone = attemptStatus === "attempted_not_completed";
    const effectiveCycleComplete = isNotDone ? false : Boolean(isCycleComplete);
    const completedAtIso = performedAt || new Date().toISOString();
    const todayDate = completedAtIso.slice(0, 10);

    // Fetch & authorize target sites strictly within caller's organization
    const sitesQ = applyOrgScope(
      service
        .from("sites")
        .select(
          "id, org_id, name, latitude, longitude, capacity_kwp, cleaning_cycle_days, cleaning_location_id, has_sprinklers, equipment_staged, estimated_wash_mins, setup_overhead_mins, gate_rejection_count"
        )
        .in("id", targetSiteIds),
      ctx
    );

    const { data: targetSites, error: siteErr } = await sitesQ;
    if (siteErr) {
      return NextResponse.json({ error: "Failed to load target sites" }, { status: 500 });
    }
    if (!targetSites || targetSites.length === 0) {
      return NextResponse.json({ error: "Selected site(s) not found or access denied." }, { status: 403 });
    }

    // Validate selectedGroupId belongs to caller's organization if supplied
    let validatedGroupId: string | null = null;
    if (selectedGroupId && isValidUuid(selectedGroupId)) {
      const { data: grp } = await service
        .from("cleaning_locations")
        .select("id, org_id")
        .eq("id", selectedGroupId)
        .maybeSingle();
      if (!grp || !canAccessOrg(ctx, grp.org_id)) {
        return NextResponse.json({ error: "Forbidden: invalid location group" }, { status: 403 });
      }
      validatedGroupId = grp.id;
    }

    // Validate workOrderId belongs to caller's organization if supplied
    let validatedWorkOrderId: string | null = null;
    if (workOrderId && isValidUuid(workOrderId)) {
      const { data: wo } = await service
        .from("work_orders")
        .select("id, org_id")
        .eq("id", workOrderId)
        .maybeSingle();
      if (!wo || !canAccessOrg(ctx, wo.org_id)) {
        return NextResponse.json({ error: "Forbidden: invalid work order" }, { status: 403 });
      }
      validatedWorkOrderId = wo.id;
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

    const safeSafetyPhotoUrl = sanitizeEvidencePhotoField(safetyPhotoUrl, ctx);
    const safeBeforePhotoUrl = sanitizeEvidencePhotoField(beforePhotoUrl, ctx);
    const safeAfterPhotoUrl = sanitizeEvidencePhotoField(afterPhotoUrl, ctx);
    const safeDamagePhotoUrl = sanitizeEvidencePhotoField(damagePhotoUrl, ctx);

    const logRows = targetSites.map((site) => {
      const cycleDays = site.cleaning_cycle_days || 15;
      const nextDue = new Date(Date.now() + cycleDays * 86400_000).toISOString().slice(0, 10);
      return {
        site_id: site.id,
        work_order_id: validatedWorkOrderId,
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
        safety_photo_url: isNotDone ? null : safeSafetyPhotoUrl,
        before_photo_url: safeBeforePhotoUrl,
        after_photo_url: isNotDone ? null : safeAfterPhotoUrl,
        damage_observed: isNotDone ? false : Boolean(damageObserved),
        damage_type: !isNotDone && damageObserved ? damageType || null : null,
        damage_photo_url: !isNotDone && damageObserved ? safeDamagePhotoUrl : null,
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
        ...(validatedGroupId ? [validatedGroupId] : []),
        ...targetSites.map((s: any) => s.cleaning_location_id).filter(Boolean),
      ])
    );

    // Track matched visits & work order timestamps for Spillover Rescheduling (Upgrade 3) & GPS Duration Learning (Upgrade 5)
    let matchedBlockedVisitId: string | null = null;
    let rescheduledSpilloverDate: string | null = null;
    let standbyOptions: StandbyCandidate[] = [];
    let calibratedDurationResult: { actualDurationMins: number; calibratedWashMins: number } | null = null;
    let earliestVisitStartedAt: string | null = null;

    // Upgrade 3: When attempt_status === 'attempted_not_completed'
    // 1. Increment gate_rejection_count & record last_gate_rejection_weekday
    // 2. Reschedule blocked cleaning_visit into next open Saturday / Spillover Buffer slot (Zero-Domino)
    // 3. Query nearest is_standby_eligible=true uncompleted visit within <= 6 km due within 7 days
    if (isNotDone) {
      const istIsoWeekday = getIsoWeekday(new Date(`${istDateStr}T12:00:00Z`));
      rescheduledSpilloverDate = findNextSpilloverBufferDate(istDateStr, {
        avoidWeekday: istIsoWeekday,
      });

      // Increment friction counters on sites & cleaning_locations
      await Promise.all(
        targetSites.map((s: any) =>
          service
            .from("sites")
            .update({
              gate_rejection_count: (Number(s.gate_rejection_count) || 0) + 1,
              last_gate_rejection_weekday: istIsoWeekday,
            })
            .eq("id", s.id)
        )
      );

      if (targetGroupIds.length > 0) {
        const { data: grpRows } = await service
          .from("cleaning_locations")
          .select("id, gate_rejection_count")
          .in("id", targetGroupIds);
        await Promise.all(
          (grpRows ?? []).map((g: any) =>
            service
              .from("cleaning_locations")
              .update({
                gate_rejection_count: (Number(g.gate_rejection_count) || 0) + 1,
                last_gate_rejection_weekday: istIsoWeekday,
              })
              .eq("id", g.id)
          )
        );
      }

      // Reschedule blocked group visits into spillover buffer (Zero-Domino: never touches other visits)
      if (targetGroupIds.length > 0) {
        const { data: coordVisits } = await service
          .from("cleaning_visits")
          .select("*")
          .in("cleaning_location_id", targetGroupIds)
          .in("status", ["published", "en_route", "in_progress", "planned", "approved"])
          .lte("scheduled_date", todayDate)
          .order("scheduled_date", { ascending: false });

        for (const cv of coordVisits || []) {
          if (!matchedBlockedVisitId) matchedBlockedVisitId = cv.id;
          await service
            .from("cleaning_visits")
            .update({
              status: "planned",
              scheduled_date: rescheduledSpilloverDate,
              execution_log_id: insertedLogs[0].id,
              planner_rationale: `Blocked (${notDoneReason || "Gate/Water"}) -> Auto-moved to Spillover Buffer ${rescheduledSpilloverDate} (Zero-Domino).`,
              updated_at: completedAtIso,
            })
            .eq("id", cv.id);
        }
      }

      const { data: activeVisits } = await service
        .from("cleaning_visits")
        .select("*")
        .in("site_id", authorizedSiteIds)
        .in("status", ["published", "en_route", "in_progress", "planned", "approved"])
        .lte("scheduled_date", todayDate)
        .order("scheduled_date", { ascending: false });

      for (const activeVisit of activeVisits || []) {
        if (!matchedBlockedVisitId) matchedBlockedVisitId = activeVisit.id;
        await service
          .from("cleaning_visits")
          .update({
            status: "planned",
            scheduled_date: rescheduledSpilloverDate,
            execution_log_id: insertedLogs[0].id,
            planner_rationale: `Blocked (${notDoneReason || "Gate/Water"}) -> Auto-moved to Spillover Buffer ${rescheduledSpilloverDate} (Zero-Domino).`,
            updated_at: completedAtIso,
          })
          .eq("id", activeVisit.id);
      }

      // Query nearest standby-eligible uncompleted visits within <= 6 km due within 7 days
      const originLat =
        typeof latitude === "number" && Number.isFinite(latitude)
          ? latitude
          : targetSites[0]?.latitude;
      const originLng =
        typeof longitude === "number" && Number.isFinite(longitude)
          ? longitude
          : targetSites[0]?.longitude;

      if (typeof originLat === "number" && typeof originLng === "number") {
        const orgIdForStandby = targetSites[0]?.org_id;
        const { data: openVisits } = await service
          .from("cleaning_visits")
          .select(
            "id, site_id, cleaning_location_id, target_due_date, scheduled_date, estimated_cleaning_mins, status, sites(id, name, location, latitude, longitude, is_standby_eligible, corridor_tag, gate_contact_name, gate_contact_phone), cleaning_locations(id, name, address, latitude, longitude, is_standby_eligible, corridor_tag, gate_contact_name, gate_contact_phone)"
          )
          .eq("org_id", orgIdForStandby)
          .in("status", ["required", "unscheduled", "planned", "approved", "published"])
          .limit(200);

        // Estimate remaining shift minutes today (assuming 420m shift starting 09:00 IST)
        const istHour = new Date(performedMs + IST_OFFSET_MS).getUTCHours();
        const istMin = new Date(performedMs + IST_OFFSET_MS).getUTCMinutes();
        const minsElapsed = Math.max(0, (istHour - 9) * 60 + istMin);
        const remainingShiftMins = Math.max(120, 420 - minsElapsed);

        const candidateInputs = (openVisits ?? []).map((v: any) => {
          const loc = v.cleaning_locations;
          const st = v.sites;
          return {
            visit_id: v.id,
            site_id: v.site_id,
            cleaning_location_id: v.cleaning_location_id,
            name: loc?.name || st?.name || "Standby Site",
            address: loc?.address || st?.location || null,
            latitude: loc?.latitude ?? st?.latitude ?? null,
            longitude: loc?.longitude ?? st?.longitude ?? null,
            is_standby_eligible: Boolean(loc?.is_standby_eligible || st?.is_standby_eligible),
            target_due_date: v.target_due_date,
            scheduled_date: v.scheduled_date,
            estimated_cleaning_mins: v.estimated_cleaning_mins || 90,
            corridor_tag: loc?.corridor_tag || st?.corridor_tag || null,
            gate_contact_name: loc?.gate_contact_name || st?.gate_contact_name || null,
            gate_contact_phone: loc?.gate_contact_phone || st?.gate_contact_phone || null,
          };
        });

        standbyOptions = rankStandbyCandidates({
          originLat,
          originLng,
          todayDateStr: istDateStr,
          remainingShiftMins,
          candidates: candidateInputs,
          excludeSiteIds: authorizedSiteIds,
          excludeLocationIds: targetGroupIds,
          maxDistanceKm: 6,
          maxDueWindowDays: 7,
          limit: 3,
        });
      }
    } else {
      // Standard completed / multi-day in-progress visit sync
      if (targetGroupIds.length > 0) {
        const { data: coordVisits } = await service
          .from("cleaning_visits")
          .select("*")
          .in("cleaning_location_id", targetGroupIds)
          .in("status", ["published", "en_route", "in_progress", "planned", "approved"])
          .lte("scheduled_date", todayDate)
          .order("scheduled_date", { ascending: false });

        for (const cv of coordVisits || []) {
          if (cv.started_at && !earliestVisitStartedAt) earliestVisitStartedAt = cv.started_at;
          if (effectiveCycleComplete) {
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

      const logBySiteId = new Map(insertedLogs.map((l: any) => [l.site_id, l.id]));
      const { data: activeVisits } = await service
        .from("cleaning_visits")
        .select("*")
        .in("site_id", authorizedSiteIds)
        .in("status", ["published", "en_route", "in_progress", "planned", "approved"])
        .lte("scheduled_date", todayDate)
        .order("scheduled_date", { ascending: false });

      for (const activeVisit of activeVisits || []) {
        if (activeVisit.started_at && !earliestVisitStartedAt) {
          earliestVisitStartedAt = activeVisit.started_at;
        }
        if (effectiveCycleComplete) {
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
    }

    // Sync linked Work Order AND any open cleaning work orders scheduled on or before today for these sites
    if (effectiveCycleComplete) {
      // Check work_orders.check_in_at for GPS duration learning if visit.started_at wasn't set
      if (!earliestVisitStartedAt) {
        const { data: woCheckIn } = await service
          .from("work_orders")
          .select("check_in_at")
          .in("site_id", authorizedSiteIds)
          .eq("type", "cleaning")
          .not("check_in_at", "is", null)
          .lte("scheduled_date", todayDate)
          .order("check_in_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (woCheckIn?.check_in_at) {
          earliestVisitStartedAt = woCheckIn.check_in_at;
        }
      }

      // Upgrade 5: Self-Calibrating Duration Engine (EMA update on sites / cleaning_locations)
      if (earliestVisitStartedAt) {
        const firstSite: any = targetSites[0];
        const totalKwp = targetSites.reduce((sum: number, s: any) => sum + (Number(s.capacity_kwp) || 0), 0);
        const setupMins =
          firstSite?.has_sprinklers || firstSite?.equipment_staged
            ? 10
            : (firstSite?.setup_overhead_mins ?? 35);
        const cal = calibrateWashDurationEma({
          startedAtIso: earliestVisitStartedAt,
          completedAtIso: completedAtIso,
          previousWashEstMins: firstSite?.estimated_wash_mins,
          setupOverheadMins: setupMins,
          fallbackCapacityKwp: totalKwp,
          hasSprinklers: Boolean(firstSite?.has_sprinklers),
        });
        if (cal) {
          calibratedDurationResult = {
            actualDurationMins: cal.actualDurationMins,
            calibratedWashMins: cal.calibratedWashMins,
          };
          if (targetGroupIds.length > 0) {
            await service
              .from("cleaning_locations")
              .update({ estimated_wash_mins: cal.calibratedWashMins })
              .in("id", targetGroupIds);
          } else {
            await service
              .from("sites")
              .update({ estimated_wash_mins: cal.calibratedWashMins })
              .in("id", authorizedSiteIds);
          }
        }
      }

      if (validatedWorkOrderId) {
        await service
          .from("work_orders")
          .update({
            status: "completed",
            completed_at: completedAtIso,
            updated_at: completedAtIso,
          })
          .eq("id", validatedWorkOrderId);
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
      blockedVisitId: matchedBlockedVisitId,
      rescheduledSpilloverDate,
      topStandby: standbyOptions[0] || null,
      standbyOptions,
      calibratedDuration: calibratedDurationResult,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to submit cleaning log." },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireAuth({ allowedRoles: ["super_admin", "epc_admin"] });
    if (auth.error) return auth.error;
    const { ctx } = auth;
    const service = ctx.service;

    const body = await req.json().catch(() => ({}));
    const logIds: string[] = Array.isArray(body.logIds)
      ? body.logIds.filter((id: any) => isValidUuid(id))
      : [];

    if (logIds.length === 0) {
      return NextResponse.json({ error: "At least one valid logId is required." }, { status: 400 });
    }

    // Fetch affected logs + owning org_id BEFORE deletion to enforce strict tenant isolation
    const { data: toDelete } = await service
      .from("cleaning_logs")
      .select("id, site_id, sites(org_id)")
      .in("id", logIds);

    if (!toDelete || toDelete.length === 0) {
      return NextResponse.json({ error: "Cleaning log(s) not found." }, { status: 404 });
    }

    const unauthorized = toDelete.some((r: any) => !canAccessOrg(ctx, r.sites?.org_id));
    if (unauthorized) {
      return NextResponse.json(
        { error: "Forbidden: cannot delete cleaning logs outside your organization." },
        { status: 403 }
      );
    }

    const authorizedLogIds = toDelete.map((r: any) => r.id);
    const affectedSiteIds = Array.from(
      new Set(toDelete.map((r: any) => r.site_id).filter(Boolean))
    ) as string[];

    await service
      .from("cleaning_visits")
      .update({ execution_log_id: null })
      .in("execution_log_id", authorizedLogIds);

    const { error: delErr } = await service
      .from("cleaning_logs")
      .delete()
      .in("id", authorizedLogIds);

    if (delErr) {
      console.error("[api/cleaning/log DELETE] Error:", delErr);
      return NextResponse.json({ error: "Failed to delete cleaning log." }, { status: 500 });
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
