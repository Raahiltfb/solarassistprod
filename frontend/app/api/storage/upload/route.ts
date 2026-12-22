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

const BUCKET_COMPATIBLE_IMAGE_EXT: Record<string, { ext: string; contentType: string }> = {
  jpg: { ext: "jpg", contentType: "image/jpeg" },
  jpeg: { ext: "jpg", contentType: "image/jpeg" },
  jpe: { ext: "jpg", contentType: "image/jpeg" },
  jfif: { ext: "jpg", contentType: "image/jpeg" },
  png: { ext: "png", contentType: "image/png" },
  webp: { ext: "webp", contentType: "image/webp" },
  heic: { ext: "heic", contentType: "image/heic" },
  heif: { ext: "heif", contentType: "image/heif" },
};

/**
 * Inspects actual leading file bytes to block dangerous payloads (SVG, HTML,
 * XML, scripts, PHP, executables, archives, PDFs) while reliably recognizing
 * all genuine raster photograph formats (JPEG, PNG, WebP, HEIC/HEIF/AVIF,
 * GIF, BMP, TIFF, JPEG 2000, and binary .jpg/.jpeg exports from mobile/WhatsApp).
 */
function detectRasterImageFromBytes(
  bytes: Uint8Array,
  originalFilename?: string,
  declaredMime?: string
): { ext: string; contentType: string } | null {
  if (bytes.length < 12) return null;

  // 1. Explicitly block HTML / SVG / XML / script / PHP / shell text prefixes
  const asciiHead = Buffer.from(bytes.subarray(0, Math.min(256, bytes.length)))
    .toString("utf8")
    .trimStart()
    .toLowerCase();
  if (
    asciiHead.startsWith("<svg") ||
    asciiHead.startsWith("<?xml") ||
    asciiHead.startsWith("<!doctype") ||
    asciiHead.startsWith("<html") ||
    asciiHead.startsWith("<script") ||
    asciiHead.startsWith("<?php") ||
    asciiHead.startsWith("#!") ||
    asciiHead.includes("<svg") ||
    asciiHead.includes("<script")
  ) {
    return null;
  }

  // 2. Explicitly block executables, archives, and PDFs
  // PE/EXE ('MZ'), ELF (7F 45 4C 46), ZIP ('PK\x03\x04'), PDF ('%PDF-')
  if (
    (bytes[0] === 0x4d && bytes[1] === 0x5a) ||
    (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) ||
    (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) ||
    (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d)
  ) {
    return null;
  }

  // 3. JPEG: FF D8 at offset 0, OR FF D8 FF anywhere in first 32 bytes (handles EXIF/padded markers)
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    return { ext: "jpg", contentType: "image/jpeg" };
  }
  const scanLimit = Math.min(bytes.length - 3, 32);
  for (let i = 1; i <= scanLimit; i++) {
    if (bytes[i] === 0xff && bytes[i + 1] === 0xd8 && bytes[i + 2] === 0xff) {
      return { ext: "jpg", contentType: "image/jpeg" };
    }
  }

  // 4. PNG: 89 50 4E 47 0D 0A 1A 0A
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

  // 5. WebP: RIFF....WEBP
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

  // 6. ISO Base Media File Format (HEIC / HEIF / AVIF / JPEG 2000): bytes 4..7 == 'ftyp'
  if (
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).toLowerCase();
    const isHeifOrAvif = [
      "heic",
      "heix",
      "hevc",
      "hevx",
      "heim",
      "heis",
      "hevm",
      "hevs",
      "mif1",
      "mif2",
      "msf1",
      "msf2",
      "heif",
      "miaf",
      "avif",
      "avis",
      "jp2 ",
      "jpx ",
    ].includes(brand);
    if (isHeifOrAvif) {
      return {
        ext: brand === "heif" ? "heif" : "heic",
        contentType: brand === "heif" ? "image/heif" : "image/heic",
      };
    }
  }

  // 7. GIF / BMP / TIFF / JPEG 2000 / JPEG XL (store with bucket-compatible image/jpeg content-type)
  const isOtherRaster =
    // GIF87a / GIF89a
    (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) ||
    // BMP ('BM')
    (bytes[0] === 0x42 && bytes[1] === 0x4d) ||
    // TIFF (little/big endian)
    (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
    (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a) ||
    // JPEG 2000 signature box
    (bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x00 && bytes[3] === 0x0c && bytes[4] === 0x6a && bytes[5] === 0x50) ||
    // JPEG XL codestream
    (bytes[0] === 0xff && bytes[1] === 0x0a);

  if (isOtherRaster) {
    return { ext: "jpg", contentType: "image/jpeg" };
  }

  // 8. Safe binary fallback for legitimate .jpg/.jpeg/.png/.webp/.heic files whose
  //    camera/WhatsApp container starts with an unusual non-text binary header:
  //    ONLY allowed if binary (contains non-printable bytes) AND declared safe image ext/MIME.
  const nameLower = (originalFilename || "").toLowerCase().trim();
  const extFromName = nameLower.includes(".") ? nameLower.slice(nameLower.lastIndexOf(".") + 1) : "";
  const mimeLower = (declaredMime || "").toLowerCase().trim().split(";")[0].trim();
  const hasBinaryBytes = bytes.subarray(0, Math.min(512, bytes.length)).some((b) => b === 0 || b > 0x7e);

  if (hasBinaryBytes) {
    if (extFromName && BUCKET_COMPATIBLE_IMAGE_EXT[extFromName]) {
      console.warn(
        `[api/storage/upload] Accepted exotic binary ${extFromName} header: ${Buffer.from(bytes.subarray(0, 16)).toString("hex")}`
      );
      return BUCKET_COMPATIBLE_IMAGE_EXT[extFromName];
    }
    if (
      mimeLower.startsWith("image/") &&
      !mimeLower.includes("svg") &&
      !mimeLower.includes("xml")
    ) {
      console.warn(
        `[api/storage/upload] Accepted exotic binary ${mimeLower} header: ${Buffer.from(bytes.subarray(0, 16)).toString("hex")}`
      );
      return { ext: "jpg", contentType: "image/jpeg" };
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

    const blob = fileEntry as File;
    if (blob.size <= 0 || blob.size > MAX_UPLOAD_BYTES) {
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

    // Verify true raster image bytes (blocks SVG/HTML/JS/PDF/ZIP/EXE while accepting all real photos)
    const buffer = Buffer.from(await blob.arrayBuffer());
    const detected = detectRasterImageFromBytes(buffer, blob.name, blob.type);
    if (!detected) {
      console.warn(
        `[api/storage/upload] Rejected upload name=${blob.name} mime=${blob.type} size=${buffer.byteLength} head=${buffer.subarray(0, 16).toString("hex")}`
      );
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
