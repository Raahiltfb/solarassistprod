import { NextRequest, NextResponse } from "next/server";
import {
  type AuthContext,
  canAccessOrg,
  canAccessSite,
  requireAuth,
} from "@/lib/security/auth-guard";
import {
  SOLAR_UPLOADS_BUCKET,
  extractOrgIdFromStoragePath,
  extractSolarUploadsPath,
  isValidSolarUploadsPath,
} from "@/lib/photo-evidence";

export const dynamic = "force-dynamic";

const SIGNED_URL_TTL_SECONDS = 300; // 5 minutes

type SiteOwnershipRow = {
  id: string;
  org_id: string | null;
  client_id: string | null;
  client_org_id: string | null;
  cleaning_location_id?: string | null;
};

function extractCandidatePaths(value: unknown): string[] {
  if (!value) return [];
  const rawList: string[] = [];

  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry === "string") rawList.push(entry);
    }
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          for (const entry of parsed) {
            if (typeof entry === "string") rawList.push(entry);
          }
        }
      } catch {
        rawList.push(trimmed);
      }
    } else {
      rawList.push(trimmed);
    }
  }

  const paths: string[] = [];
  for (const item of rawList) {
    const extracted = extractSolarUploadsPath(item);
    if (extracted) paths.push(extracted);
  }
  return paths;
}

async function resolveApproverClientId(
  ctx: AuthContext,
  cleaningLocationId: string | null | undefined
): Promise<string | null> {
  if (!cleaningLocationId) return null;
  const { data } = await ctx.service
    .from("cleaning_locations")
    .select("approver_client_id")
    .eq("id", cleaningLocationId)
    .maybeSingle();
  return data?.approver_client_id ?? null;
}

async function isAuthorizedForSite(
  ctx: AuthContext,
  site: SiteOwnershipRow | null | undefined
): Promise<boolean> {
  if (!site) return false;
  if (ctx.role !== "client") {
    return canAccessOrg(ctx, site.org_id);
  }
  if (canAccessSite(ctx, site)) return true;
  if (site.cleaning_location_id) {
    const approverClientId = await resolveApproverClientId(ctx, site.cleaning_location_id);
    if (approverClientId && canAccessSite(ctx, { ...site, approver_client_id: approverClientId })) {
      return true;
    }
  }
  return false;
}

/**
 * Verifies that an authenticated caller owns or is authorized to view a specific
 * `solar-uploads` object by matching it against authoritative operational records.
 *
 * - For operational staff (`super_admin`, `epc_admin`, `senior_technician`, `technician`)
 *   accessing an org-prefixed object (`<org_id>/<category>/<file>`), org membership
 *   (`canAccessOrg`) is authoritative (fast path, zero extra DB scan).
 * - For `client` users (even on org-prefixed paths!) AND for ALL historical legacy
 *   unprefixed paths (`cleaning/...`, `tickets/...`, `work-orders/...`), ownership
 *   is verified against the owning DB record's `site_id` / `org_id` so one client
 *   can NEVER fetch another client's photos within the same EPC organization, and
 *   no cross-tenant access to legacy unprefixed files is possible.
 */
async function authorizeStoragePathRead(
  ctx: AuthContext,
  storagePath: string
): Promise<boolean> {
  const pathOrgId = extractOrgIdFromStoragePath(storagePath);
  const parts = storagePath.split("/");
  const category = parts.length === 3 ? parts[1] : parts[0];
  const filename = parts[parts.length - 1];

  // Fast path: operational staff accessing an org-prefixed object inside their own org
  if (pathOrgId && ctx.role !== "client") {
    return canAccessOrg(ctx, pathOrgId);
  }

  // Match by filename suffix (safe `[A-Za-z0-9._-]+`), then perform an exact
  // `extractSolarUploadsPath(...) === storagePath` verification in TypeScript.
  const filenamePattern = `%${filename}%`;

  if (category === "cleaning") {
    const { data: logs } = await ctx.service
      .from("cleaning_logs")
      .select(
        "id, site_id, safety_photo_url, before_photo_url, after_photo_url, damage_photo_url, sites(id, org_id, client_id, client_org_id, cleaning_location_id)"
      )
      .or(
        [
          `safety_photo_url.ilike.${filenamePattern}`,
          `before_photo_url.ilike.${filenamePattern}`,
          `after_photo_url.ilike.${filenamePattern}`,
          `damage_photo_url.ilike.${filenamePattern}`,
        ].join(",")
      )
      .limit(25);

    for (const row of logs ?? []) {
      const candidatePaths = [
        ...extractCandidatePaths(row.safety_photo_url),
        ...extractCandidatePaths(row.before_photo_url),
        ...extractCandidatePaths(row.after_photo_url),
        ...extractCandidatePaths(row.damage_photo_url),
      ];
      if (!candidatePaths.includes(storagePath)) continue;
      const site = Array.isArray(row.sites) ? row.sites[0] : row.sites;
      if (await isAuthorizedForSite(ctx, site as SiteOwnershipRow)) {
        return true;
      }
    }

    const { data: visitItems } = await ctx.service
      .from("cleaning_visit_items")
      .select(
        "id, site_id, before_photo_url, after_photo_url, sites(id, org_id, client_id, client_org_id, cleaning_location_id)"
      )
      .or(
        [
          `before_photo_url.ilike.${filenamePattern}`,
          `after_photo_url.ilike.${filenamePattern}`,
        ].join(",")
      )
      .limit(25);

    for (const row of visitItems ?? []) {
      const candidatePaths = [
        ...extractCandidatePaths(row.before_photo_url),
        ...extractCandidatePaths(row.after_photo_url),
      ];
      if (!candidatePaths.includes(storagePath)) continue;
      const site = Array.isArray(row.sites) ? row.sites[0] : row.sites;
      if (await isAuthorizedForSite(ctx, site as SiteOwnershipRow)) {
        return true;
      }
    }
  }

  if (category === "tickets") {
    const { data: tickets } = await ctx.service
      .from("tickets")
      .select(
        "id, org_id, site_id, before_photo_url, after_photo_url, sites(id, org_id, client_id, client_org_id, cleaning_location_id)"
      )
      .or(
        [
          `before_photo_url.ilike.${filenamePattern}`,
          `after_photo_url.ilike.${filenamePattern}`,
        ].join(",")
      )
      .limit(25);

    for (const row of tickets ?? []) {
      const candidatePaths = [
        ...extractCandidatePaths(row.before_photo_url),
        ...extractCandidatePaths(row.after_photo_url),
      ];
      if (!candidatePaths.includes(storagePath)) continue;
      const site = Array.isArray(row.sites) ? row.sites[0] : row.sites;
      if (site) {
        if (await isAuthorizedForSite(ctx, site as SiteOwnershipRow)) return true;
      } else if (ctx.role !== "client" && canAccessOrg(ctx, row.org_id)) {
        return true;
      }
    }

    const { data: attachments } = await ctx.service
      .from("ticket_attachments")
      .select(
        "id, file_url, tickets(id, org_id, site_id, sites(id, org_id, client_id, client_org_id, cleaning_location_id))"
      )
      .ilike("file_url", filenamePattern)
      .limit(25);

    for (const row of attachments ?? []) {
      const candidatePaths = extractCandidatePaths(row.file_url);
      if (!candidatePaths.includes(storagePath)) continue;
      const ticket = Array.isArray(row.tickets) ? row.tickets[0] : row.tickets;
      const site = ticket ? (Array.isArray(ticket.sites) ? ticket.sites[0] : ticket.sites) : null;
      if (site) {
        if (await isAuthorizedForSite(ctx, site as SiteOwnershipRow)) return true;
      } else if (ticket && ctx.role !== "client" && canAccessOrg(ctx, ticket.org_id)) {
        return true;
      }
    }
  }

  if (category === "work-orders" || category === "cleaning") {
    // Technical visits & delegated work orders store evidence in `evidence_photos` and `measurements_json`
    const { data: wos } = await ctx.service
      .from("work_orders")
      .select(
        "id, org_id, site_id, evidence_photos, measurements_json, sites(id, org_id, client_id, client_org_id, cleaning_location_id)"
      )
      .not("evidence_photos", "is", null)
      .limit(200);

    for (const row of wos ?? []) {
      const m = (row.measurements_json || {}) as Record<string, unknown>;
      const candidatePaths = [
        ...extractCandidatePaths(row.evidence_photos),
        ...extractCandidatePaths(m.before_photos),
        ...extractCandidatePaths(m.after_photos),
      ];
      if (!candidatePaths.includes(storagePath)) continue;
      if (ctx.role === "client" && m.visible_to_client === false) continue;
      const site = Array.isArray(row.sites) ? row.sites[0] : row.sites;
      if (site) {
        if (await isAuthorizedForSite(ctx, site as SiteOwnershipRow)) return true;
      } else if (ctx.role !== "client" && canAccessOrg(ctx, row.org_id)) {
        return true;
      }
    }
  }

  // Fallback for operational staff: check `uploads` metadata table
  if (ctx.role !== "client") {
    const { data: uploadRows } = await ctx.service
      .from("uploads")
      .select("id, org_id, path")
      .eq("bucket", SOLAR_UPLOADS_BUCKET)
      .eq("path", storagePath)
      .limit(5);

    for (const row of uploadRows ?? []) {
      if (canAccessOrg(ctx, row.org_id)) return true;
    }
  }

  return false;
}

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth();
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const rawPath = req.nextUrl.searchParams.get("path") || "";
    const mode = req.nextUrl.searchParams.get("mode") || "redirect";

    if (!isValidSolarUploadsPath(rawPath)) {
      return NextResponse.json({ error: "Invalid storage path" }, { status: 400 });
    }

    const authorized = await authorizeStoragePathRead(ctx, rawPath);
    if (!authorized) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { data: signed, error: signErr } = await ctx.service.storage
      .from(SOLAR_UPLOADS_BUCKET)
      .createSignedUrl(rawPath, SIGNED_URL_TTL_SECONDS);

    if (signErr || !signed?.signedUrl) {
      return NextResponse.json({ error: "Object not found" }, { status: 404 });
    }

    if (mode === "json") {
      return NextResponse.json(
        { signedUrl: signed.signedUrl, expiresIn: SIGNED_URL_TTL_SECONDS },
        {
          status: 200,
          headers: {
            "Cache-Control": "private, no-store, max-age=0",
            "X-Content-Type-Options": "nosniff",
          },
        }
      );
    }

    return NextResponse.redirect(signed.signedUrl, {
      status: 302,
      headers: {
        "Cache-Control": "private, no-store, max-age=0",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    console.error("[api/storage/media GET] Error:", err);
    return NextResponse.json({ error: "Unable to serve media" }, { status: 500 });
  }
}
