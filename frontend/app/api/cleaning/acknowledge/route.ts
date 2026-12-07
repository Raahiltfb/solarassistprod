import { NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const sb = await createClient();
    const {
      data: { user },
    } = await sb.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const { actionId, isSchedule, entityType } = body;

    if (!actionId) {
      return NextResponse.json({ error: "Missing actionId" }, { status: 400 });
    }

    const serviceClient = createServiceClient();
    const nowIso = new Date().toISOString();

    // Verify user profile & access rights
    const { data: profile } = await serviceClient
      .from("profiles")
      .select("*")
      .eq("id", user.id)
      .single();

    if (!profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    }

    if (isSchedule) {
      const cleanSiteId = typeof actionId === "string" ? actionId.replace(/^site-clean-/, "") : actionId;

      // 1. Try updating sites table
      const { data: siteData } = await serviceClient
        .from("sites")
        .update({
          cleaning_schedule_acknowledged_at: nowIso,
          cleaning_schedule_notes: "Schedule acknowledged by Client on " + nowIso.slice(0, 10),
        })
        .eq("id", cleanSiteId)
        .select("id, next_cleaning_date, cleaning_location_id")
        .maybeSingle();

      // 2. Try updating work_orders
      const { data: woData } = await serviceClient
        .from("work_orders")
        .update({ client_acknowledged_at: nowIso })
        .eq("id", actionId)
        .select("site_id, scheduled_date")
        .maybeSingle();

      // 3. Try updating cleaning_visits (both site-level and coordinated location-level!)
      const { data: cvData } = await serviceClient
        .from("cleaning_visits")
        .update({ acknowledged_at: nowIso, acknowledged_by: user.id })
        .eq("id", actionId)
        .select("site_id, cleaning_location_id, scheduled_date")
        .maybeSingle();

      // Cross-synchronize matching visit/work_order/site on site, location group, and date
      const siteId = siteData?.id || woData?.site_id || cvData?.site_id;
      let locationId = siteData?.cleaning_location_id || cvData?.cleaning_location_id || null;
      const scheduledDate = siteData?.next_cleaning_date || woData?.scheduled_date || cvData?.scheduled_date;

      if (!locationId && siteId) {
        const { data: sLookup } = await serviceClient
          .from("sites")
          .select("cleaning_location_id")
          .eq("id", siteId)
          .maybeSingle();
        locationId = sLookup?.cleaning_location_id || null;
      }

      // Collect all site IDs owned by this client that are covered by this schedule (handles consolidated groups like Omya cleanly!)
      const affectedSiteIds = new Set<string>();
      if (siteId) affectedSiteIds.add(siteId);
      if (locationId) {
        let locSitesQuery = serviceClient
          .from("sites")
          .select("id")
          .eq("cleaning_location_id", locationId);
        if (profile.role === "client") {
          locSitesQuery = locSitesQuery.eq("client_id", profile.id);
        }
        const { data: locSites } = await locSitesQuery;
        for (const ls of locSites || []) {
          affectedSiteIds.add(ls.id);
        }
      }

      const siteIdList = Array.from(affectedSiteIds);
      if (siteIdList.length > 0) {
        await serviceClient
          .from("sites")
          .update({
            cleaning_schedule_acknowledged_at: nowIso,
          })
          .in("id", siteIdList);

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
              .update({ acknowledged_at: nowIso, acknowledged_by: user.id })
              .in("site_id", siteIdList)
              .eq("scheduled_date", scheduledDate),
          ]);
        }
      }

      if (locationId && scheduledDate) {
        await serviceClient
          .from("cleaning_visits")
          .update({ acknowledged_at: nowIso, acknowledged_by: user.id })
          .eq("cleaning_location_id", locationId)
          .eq("scheduled_date", scheduledDate);
      }
    } else {
      // Completed Cleaning Acknowledgment
      // 1. Try updating cleaning_logs
      const { data: logData } = await serviceClient
        .from("cleaning_logs")
        .update({
          client_acknowledged: true,
          client_acknowledged_at: nowIso,
        })
        .eq("id", actionId)
        .select("site_id, work_order_id, cleaning_visit_id")
        .maybeSingle();

      // 2. Try updating work_orders
      const { data: woData } = await serviceClient
        .from("work_orders")
        .update({ client_acknowledged_at: nowIso })
        .eq("id", actionId)
        .select("site_id")
        .maybeSingle();

      // 3. Try updating cleaning_visits
      await serviceClient
        .from("cleaning_visits")
        .update({ acknowledged_at: nowIso, acknowledged_by: user.id })
        .eq("id", actionId);

      // If log has linked work_order_id or cleaning_visit_id, acknowledge them too
      if (logData?.work_order_id) {
        await serviceClient
          .from("work_orders")
          .update({ client_acknowledged_at: nowIso })
          .eq("id", logData.work_order_id);
      }
      if (logData?.cleaning_visit_id) {
        await serviceClient
          .from("cleaning_visits")
          .update({ acknowledged_at: nowIso, acknowledged_by: user.id })
          .eq("id", logData.cleaning_visit_id);
      }
    }

    return NextResponse.json({ success: true });
  } catch (err: any) {
    console.error("Acknowledge API error:", err);
    return NextResponse.json(
      { error: err.message || "Failed to acknowledge" },
      { status: 500 }
    );
  }
}
