import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { canAccessOrg, isValidUuid, requireAuth } from "@/lib/security/auth-guard";
import { DEMO_ORG_ID } from "@/lib/demo-seed";
import {
  SOLAR_UPLOADS_BUCKET,
  buildAuthorizedMediaUrl,
} from "@/lib/photo-evidence";

export const dynamic = "force-dynamic";

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB post-compression ceiling
const ALLOWED_CATEGORIES = new Set(["cleaning", "tickets", "work-orders"]);
const SAFE_KIND_RE = /^[a-z0-9_-]{1,24}$/i;

/**
 * Inspects actual leading file magic bytes to verify the upload is a genuine
 * raster photograph (blocks spoofed SVG, HTML, JS, PHP, ZIP, and executables).
 */
function detectRasterImageFromBytes(
  bytes: Uint8Array
): { ext: string; contentType: string } | null {
  if (bytes.length < 12) return null;

  // Reject any HTML / SVG / XML / script prefix immediately
  const asciiHead = Buffer.from(bytes.subarray(0, Math.min(64, bytes.length)))
    .toString("utf8")
    .trimStart()
    .toLowerCase();
  if (
    asciiHead.startsWith("<svg") ||
    asciiHead.startsWith("<?xml") ||
    asciiHead.startsWith("<!doctype") ||
    asciiHead.startsWith("<html") ||
    asciiHead.startsWith("<script")
  ) {
    return null;
  }

  // JPEG: FF D8 FF (standard SOI + marker)
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: "jpg", contentType: "image/jpeg" };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { ext: "png", contentType: "image/png" };
  }

  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { ext: "webp", contentType: "image/webp" };
  }

  // HEIC / HEIF (ISO Base Media File Format): bytes 4..7 == 'ftyp'
  if (
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).toLowerCase();
    if (
      [
        "heic",
        "heix",
        "hevc",
        "hevx",
        "heim",
        "heis",
        "hevm",
        "hevs",
        "mif1",
        "msf1",
        "msf2",
        "heif",
        "miaf",
      ].includes(brand)
    ) {
      return {
        ext: brand === "heif" ? "heif" : "heic",
        contentType: brand === "heif" ? "image/heif" : "image/heic",
      };
    }
  }

  return null;
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth({
      allowedRoles: ["super_admin", "epc_admin", "senior_technician", "technician"],
    });
    if (auth.error) return auth.error;
    const { ctx } = auth;

    const formData = await req.formData().catch(() => null);
    if (!formData) {
      return NextResponse.json({ error: "Expected multipart form upload." }, { status: 400 });
    }

    const fileEntry = formData.get("file");
    if (!fileEntry || typeof fileEntry === "string" || typeof (fileEntry as Blob).arrayBuffer !== "function") {
      return NextResponse.json({ error: "Photo file is required." }, { status: 400 });
    }

    if (fileEntry.size <= 0 || fileEntry.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: "Image must be under 10 MB after compression." },
        { status: 413 }
      );
    }

    const rawCategory = String(formData.get("category") || "cleaning").trim().toLowerCase();
    const category = ALLOWED_CATEGORIES.has(rawCategory) ? rawCategory : "cleaning";

    const rawKind = String(formData.get("kind") || "photo").trim().toLowerCase();
    const kind = SAFE_KIND_RE.test(rawKind) ? rawKind : "photo";

    const siteId = String(formData.get("site_id") || "").trim();
    const requestedOrgId = String(formData.get("org_id") || "").trim();

    // Verify true raster image header via magic bytes (defeats MIME/extension spoofing)
    const buffer = Buffer.from(await fileEntry.arrayBuffer());
    const detected = detectRasterImageFromBytes(buffer);
    if (!detected) {
      return NextResponse.json(
        { error: "Only valid JPEG, PNG, WebP, or HEIC photographs are permitted." },
        { status: 400 }
      );
    }

    // Resolve authoritative tenant org UUID
    let targetOrgId: string | null = null;

    if (siteId && isValidUuid(siteId)) {
      const { data: siteRow } = await ctx.service
        .from("sites")
        .select("org_id")
        .eq("id", siteId)
        .maybeSingle();
      if (!siteRow?.org_id || !canAccessOrg(ctx, siteRow.org_id)) {
        return NextResponse.json({ error: "Forbidden: invalid target site." }, { status: 403 });
      }
      targetOrgId = siteRow.org_id;
    } else if (requestedOrgId && isValidUuid(requestedOrgId)) {
      if (!canAccessOrg(ctx, requestedOrgId)) {
        return NextResponse.json({ error: "Forbidden: invalid target organization." }, { status: 403 });
      }
      targetOrgId = requestedOrgId;
    } else if (ctx.orgId && isValidUuid(ctx.orgId)) {
      targetOrgId = ctx.orgId;
    } else if (ctx.isSuperAdmin && !ctx.isDemoOrg) {
      // Super admin with org_id = NULL: prefer the primary active org that owns sites
      const { data: activeSite } = await ctx.service
        .from("sites")
        .select("org_id")
        .neq("org_id", DEMO_ORG_ID)
        .not("org_id", "is", null)
        .limit(1)
        .maybeSingle();
      if (activeSite?.org_id && isValidUuid(activeSite.org_id)) {
        targetOrgId = activeSite.org_id;
      } else {
        const { data: fallbackOrg } = await ctx.service
          .from("organizations")
          .select("id")
          .neq("id", DEMO_ORG_ID)
          .limit(1)
          .maybeSingle();
        targetOrgId = fallbackOrg?.id ?? null;
      }
    }

    if (!targetOrgId || !canAccessOrg(ctx, targetOrgId)) {
      return NextResponse.json(
        { error: "Unable to resolve authorized organization for upload." },
        { status: 403 }
      );
    }

    const storagePath = `${targetOrgId}/${category}/${crypto.randomUUID()}-${kind}.${detected.ext}`;

    const { error: uploadErr } = await ctx.service.storage
      .from(SOLAR_UPLOADS_BUCKET)
      .upload(storagePath, buffer, {
        upsert: false,
        contentType: detected.contentType,
      });

    if (uploadErr) {
      console.error("[api/storage/upload POST] Storage upload error:", uploadErr);
      return NextResponse.json(
        { error: uploadErr.message || "Failed to store photo." },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        path: storagePath,
        url: buildAuthorizedMediaUrl(storagePath),
        bytes: buffer.byteLength,
        contentType: detected.contentType,
      },
      { status: 200 }
    );
  } catch (err) {
    console.error("[api/storage/upload POST] Unexpected error:", err);
    return NextResponse.json({ error: "Photo upload failed." }, { status: 500 });
  }
}
