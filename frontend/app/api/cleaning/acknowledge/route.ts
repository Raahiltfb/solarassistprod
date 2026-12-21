import { NextResponse } from "next/server";
import {
  canAccessOrg,
  canAccessSite,
  isValidUuid,
  requireAuth,
} from "@/lib/security/auth-guard";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["client", "super_admin", "epc_admin", "senior_technician"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const body = await req.json();
    const { actionId, isSchedule, entityType, noticeMode = "owner_ack" } = body;

    if (!actionId || typeof actionId !== "string") {
      return NextResponse.json({ error: "Missing actionId" }, { status: 400 });
    }

    const serviceClient = ctx.service;
    const nowIso = new Date().toISOString();
    const cleanId = actionId.replace(/^site-clean-/, "");

    if (!isValidUuid(cleanId)) {
      return NextResponse.json({ error: "Invalid actionId" }, { status: 400 });
    }

    // Authorize target entity BEFORE mutating any record
    const [siteLookup, woLookup, cvLookup, logLookup] = await Promise.all([
      serviceClient
        .from("sites")
        .select("id, org_id, client_id, client_org_id, next_cleaning_date, cleaning_location_id")
        .eq("id", cleanId)
        .maybeSingle(),
      serviceClient
        .from("work_orders")
        .select("id, org_id, site_id, scheduled_date, sites(id, org_id, client_id, client_org_id)")
        .eq("id", cleanId)
        .maybeSingle(),
      serviceClient
        .from("cleaning_visits")
        .select("id, org_id, site_id, cleaning_location_id, scheduled_date, sites(id, org_id, client_id, client_org_id)")
        .eq("id", cleanId)
        .maybeSingle(),
      serviceClient
        .from("cleaning_logs")
        .select("id, site_id, work_order_id, cleaning_visit_id, sites(id, org_id, client_id, client_org_id)")
        .eq("id", cleanId)
        .maybeSingle(),
    ]);

    const matchedSite =
      siteLookup.data ||
      (woLookup.data as any)?.sites ||
      (cvLookup.data as any)?.sites ||
      (logLookup.data as any)?.sites ||
      null;

    const matchedOrgId =
      matchedSite?.org_id ||
      woLookup.data?.org_id ||
      cvLookup.data?.org_id ||
      null;

    let isAuthorized = false;
    if (matchedSite) {
      isAuthorized = canAccessSite(ctx, matchedSite);
    } else if (cvLookup.data?.cleaning_location_id) {
      if (ctx.role !== "client") {
        isAuthorized = canAccessOrg(ctx, cvLookup.data.org_id);
      } else {
        // Verify client owns at least one site in this cleaning_location_id
        const { data: locSites } = await serviceClient
          .from("sites")
          .select("id, org_id, client_id, client_org_id")
          .eq("cleaning_location_id", cvLookup.data.cleaning_location_id);
        isAuthorized = (locSites ?? []).some((s: any) => canAccessSite(ctx, s));
      }
    } else if (matchedOrgId && ctx.role !== "client") {
      isAuthorized = canAccessOrg(ctx, matchedOrgId);
    }

    if (!isAuthorized) {
      return NextResponse.json(
        { error: "Forbidden: you are not authorized to acknowledge this item" },
        { status: 403 }
      );
    }

    const receiptEntityType =
      entityType === "cleaning_visit" || entityType === "cleaning_log" || entityType === "work_order"
        ? entityType
        : isSchedule
        ? "site_schedule"
        : "cleaning_log";

    await serviceClient.from("client_notice_reads").upsert(
      {
        user_id: ctx.user.id,
        entity_type: receiptEntityType,
        entity_id: String(actionId),
        read_at: nowIso,
      },
      { onConflict: "user_id,entity_type,entity_id" }
    );

    if (noticeMode === "resident_info") {
      return NextResponse.json({ success: true, mode: "resident_info" });
    }

    if (isSchedule) {
      let siteData: any = null;
      if (noticeMode !== "society_approval" && siteLookup.data) {
        const { data } = await serviceClient
          .from("sites")
          .update({
            cleaning_schedule_acknowledged_at: nowIso,
            cleaning_schedule_notes: "Schedule acknowledged by Client on " + nowIso.slice(0, 10),
          })
          .eq("id", cleanId)
          .select("id, next_cleaning_date, cleaning_location_id")
          .maybeSingle();
        siteData = data;
      }

      let woData: any = null;
      if (woLookup.data) {
        const { data } = await serviceClient
          .from("work_orders")
          .update({ client_acknowledged_at: nowIso })
          .eq("id", cleanId)
          .select("site_id, scheduled_date")
          .maybeSingle();
        woData = data;
      }

      const visitUpdatePayload: Record<string, any> = {
        acknowledged_at: nowIso,
        acknowledged_by: ctx.user.id,
      };
      if (noticeMode === "society_approval") {
        visitUpdatePayload.society_approved_at = nowIso;
        visitUpdatePayload.society_approved_by = ctx.user.id;
      }

      let cvData: any = null;
      if (cvLookup.data) {
        const { data } = await serviceClient
          .from("cleaning_visits")
          .update(visitUpdatePayload)
          .eq("id", cleanId)
          .select("site_id, cleaning_location_id, scheduled_date")
          .maybeSingle();
        cvData = data;
      }

      const siteId = siteData?.id || woData?.site_id || cvData?.site_id;
      let locationId = siteData?.cleaning_location_id || cvData?.cleaning_location_id || null;
      const scheduledDate =
        siteData?.next_cleaning_date || woData?.scheduled_date || cvData?.scheduled_date;

      if (!locationId && siteId) {
        const { data: sLookup } = await serviceClient
          .from("sites")
          .select("cleaning_location_id")
          .eq("id", siteId)
          .maybeSingle();
        locationId = sLookup?.cleaning_location_id || null;
      }

      const affectedSiteIds = new Set<string>();
      if (siteId) affectedSiteIds.add(siteId);
      if (locationId) {
        let locSitesQuery = serviceClient
          .from("sites")
          .select("id, org_id, client_id, client_org_id")
          .eq("cleaning_location_id", locationId);
        if (ctx.role === "client" && noticeMode !== "society_approval") {
          locSitesQuery = locSitesQuery.eq("client_id", ctx.profile.id);
        }
        const { data: locSites } = await locSitesQuery;
        for (const ls of locSites || []) {
          if (ctx.role !== "client" ? canAccessOrg(ctx, ls.org_id) : noticeMode === "society_approval" || canAccessSite(ctx, ls)) {
            affectedSiteIds.add(ls.id);
          }
        }
      }

      const siteIdList = Array.from(affectedSiteIds);
      if (siteIdList.length > 0) {
        if (noticeMode !== "society_approval") {
          await serviceClient
            .from("sites")
            .update({ cleaning_schedule_acknowledged_at: nowIso })
            .in("id", siteIdList);
        }

        if (scheduledDate) {
          await Promise.all([
            serviceClient
              .from("work_orders")
              .update({ client_acknowledged_at: nowIso })
              .in("site_id", siteIdList)
              .eq("scheduled_date", scheduledDate)
              .eq("type", "cleaning"),
            serviceClient
              .from("cleaning_visits")
              .update(visitUpdatePayload)
              .in("site_id", siteIdList)
              .eq("scheduled_date", scheduledDate),
          ]);
        }
      }

      if (locationId && scheduledDate) {
        await serviceClient
          .from("cleaning_visits")
          .update(visitUpdatePayload)
          .eq("cleaning_location_id", locationId)
          .eq("scheduled_date", scheduledDate);
      }
    } else {
      let logData: any = null;
      if (logLookup.data) {
        const { data } = await serviceClient
          .from("cleaning_logs")
          .update({
            client_acknowledged: true,
            client_acknowledged_at: nowIso,
          })
          .eq("id", cleanId)
          .select("site_id, work_order_id, cleaning_visit_id")
          .maybeSingle();
        logData = data;
      }

      if (woLookup.data) {
        await serviceClient
          .from("work_orders")
          .update({ client_acknowledged_at: nowIso })
          .eq("id", cleanId);
      }

      if (cvLookup.data) {
        await serviceClient
          .from("cleaning_visits")
          .update({ acknowledged_at: nowIso, acknowledged_by: ctx.user.id })
          .eq("id", cleanId);
      }

      if (logData?.work_order_id) {
        await serviceClient
          .from("work_orders")
          .update({ client_acknowledged_at: nowIso })
          .eq("id", logData.work_order_id);
      }
      if (logData?.cleaning_visit_id) {
        await serviceClient
          .from("cleaning_visits")
          .update({ acknowledged_at: nowIso, acknowledged_by: ctx.user.id })
          .eq("id", logData.cleaning_visit_id);
      }
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("Acknowledge API error:", err);
    return NextResponse.json({ error: "Failed to acknowledge" }, { status: 500 });
  }
}
