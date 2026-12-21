/**
 * Shared helpers for storing, validating, and rendering single or multiple photographic
 * evidence URLs in text/jsonb columns (`safety_photo_url`, `before_photo_url`,
 * `after_photo_url`, `damage_photo_url`, `evidence_photos`).
 *
 * Private-Bucket Compatibility & Security:
 * - Once `solar-uploads` is private (`public = false`), direct `/storage/v1/object/public/solar-uploads/...`
 *   URLs are disabled by Supabase Storage.
 * - `parsePhotoUrls()` and `toAuthorizedPhotoUrl()` automatically rewrite BOTH historical public URLs
 *   and canonical storage paths (`<org_id>/<category>/<filename>` or legacy `<category>/<filename>`)
 *   to the authenticated, tenant-checked signed-URL endpoint `/api/storage/media?path=...`.
 * - Strictly blocks stored XSS vectors (`javascript:`, `vbscript:`, `data:text/html`, `data:image/svg+xml`)
 *   and path traversal (`..`, backslashes, null bytes).
 */

export const SOLAR_UPLOADS_BUCKET = "solar-uploads";
export const STORAGE_MEDIA_ENDPOINT = "/api/storage/media";

const SAFE_IMAGE_DATA_URI = /^data:image\/(jpeg|jpg|png|webp|gif|heic|heif);base64,[A-Za-z0-9+/=\s]+$/i;
const UUID_SEGMENT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_UPLOAD_CATEGORIES = new Set(["cleaning", "tickets", "work-orders"]);
const SAFE_FILENAME_RE = /^[A-Za-z0-9._-]+$/;

const SUPABASE_STORAGE_PATH_RE =
  /\/storage\/v1\/object\/(?:public|sign|authenticated)\/solar-uploads\/([^?#]+)/i;

/**
 * Validates a relative storage object path inside the private `solar-uploads` bucket.
 * Accepts ONLY:
 *   - Org-prefixed: `<org_uuid>/(cleaning|tickets|work-orders)/<safe-filename>`
 *   - Legacy historical: `(cleaning|tickets|work-orders)/<safe-filename>`
 * Blocks path traversal (`..`), null bytes, backslashes, leading slashes, and arbitrary buckets/folders.
 */
export function isValidSolarUploadsPath(rawPath: string): boolean {
  if (typeof rawPath !== "string") return false;
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (
    trimmed.startsWith("/") ||
    trimmed.endsWith("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("..") ||
    trimmed.includes("\0") ||
    trimmed.includes("?") ||
    trimmed.includes("#")
  ) {
    return false;
  }

  const parts = trimmed.split("/");
  if (parts.length === 2) {
    // Legacy historical path: (cleaning|tickets|work-orders)/<filename>
    const [category, filename] = parts;
    return ALLOWED_UPLOAD_CATEGORIES.has(category) && SAFE_FILENAME_RE.test(filename);
  }
  if (parts.length === 3) {
    // Modern tenant-isolated path: <org_uuid>/(cleaning|tickets|work-orders)/<filename>
    const [orgId, category, filename] = parts;
    return (
      UUID_SEGMENT_RE.test(orgId) &&
      ALLOWED_UPLOAD_CATEGORIES.has(category) &&
      SAFE_FILENAME_RE.test(filename)
    );
  }
  return false;
}

/**
 * Extracts the validated `solar-uploads` relative object path from:
 *   1. `/api/storage/media?path=<encoded>`
 *   2. `https://<project>.supabase.co/storage/v1/object/(public|sign|authenticated)/solar-uploads/<path>`
 *   3. Raw storage path (`<org_id>/<category>/<file>` or `<category>/<file>`)
 * Returns `null` for static public assets (`/demo-photos/...`), data URIs, external URLs, or invalid paths.
 */
export function extractSolarUploadsPath(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. Authorized media proxy URL: /api/storage/media?path=...
  if (trimmed.startsWith(`${STORAGE_MEDIA_ENDPOINT}?`) || trimmed.startsWith(`${STORAGE_MEDIA_ENDPOINT}&`)) {
    try {
      const parsed = new URL(trimmed, "https://app.solarassist.co.in");
      if (parsed.pathname === STORAGE_MEDIA_ENDPOINT) {
        const candidate = parsed.searchParams.get("path") || "";
        return isValidSolarUploadsPath(candidate) ? candidate : null;
      }
    } catch {
      return null;
    }
  }

  // 2. Full Supabase Storage URL (historical public URL or signed URL)
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.pathname === STORAGE_MEDIA_ENDPOINT) {
        const candidate = parsed.searchParams.get("path") || "";
        return isValidSolarUploadsPath(candidate) ? candidate : null;
      }
      const match = parsed.pathname.match(SUPABASE_STORAGE_PATH_RE);
      if (match && match[1]) {
        const decoded = decodeURIComponent(match[1]);
        return isValidSolarUploadsPath(decoded) ? decoded : null;
      }
    } catch {
      return null;
    }
    return null;
  }

  // 3. Raw canonical storage path (no leading slash)
  if (isValidSolarUploadsPath(trimmed)) {
    return trimmed;
  }

  return null;
}

/**
 * Extracts the leading organization UUID from an org-prefixed storage path,
 * or `null` for historical legacy paths (`cleaning/...`, `tickets/...`, `work-orders/...`).
 */
export function extractOrgIdFromStoragePath(storagePath: string): string | null {
  if (!isValidSolarUploadsPath(storagePath)) return null;
  const parts = storagePath.split("/");
  if (parts.length === 3 && UUID_SEGMENT_RE.test(parts[0])) {
    return parts[0];
  }
  return null;
}

/**
 * Builds the canonical authenticated media endpoint URL for a validated `solar-uploads` path.
 */
export function buildAuthorizedMediaUrl(storagePath: string): string {
  if (!isValidSolarUploadsPath(storagePath)) {
    throw new Error("Invalid solar-uploads storage path");
  }
  return `${STORAGE_MEDIA_ENDPOINT}?path=${encodeURIComponent(storagePath)}`;
}

/**
 * Rewrites any `solar-uploads` URL (historical public URL, signed URL, or raw path)
 * into `/api/storage/media?path=...` while leaving static assets (`/demo-photos/...`),
 * safe raster `data:image/...` URIs, and other safe `https://` URLs untouched.
 */
export function toAuthorizedPhotoUrl(raw: string): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const storagePath = extractSolarUploadsPath(trimmed);
  if (storagePath) {
    return buildAuthorizedMediaUrl(storagePath);
  }

  return isSafeEvidenceUrl(trimmed) ? trimmed : "";
}

export function isSafeEvidenceUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/")) {
    return !trimmed.startsWith("//");
  }
  if (SAFE_IMAGE_DATA_URI.test(trimmed)) {
    return true;
  }
  if (isValidSolarUploadsPath(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function parsePhotoUrls(val?: string | string[] | null): string[] {
  if (!val) return [];

  const normalizeList = (items: unknown[]): string[] =>
    Array.from(
      new Set(
        items
          .filter((u): u is string => typeof u === "string")
          .map((u) => toAuthorizedPhotoUrl(u))
          .filter((u) => u.length > 0)
      )
    );

  if (Array.isArray(val)) {
    return normalizeList(val);
  }

  if (typeof val !== "string") return [];
  const trimmed = val.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return normalizeList(parsed);
      }
    } catch {
      // Fall through to plain-string handling if malformed JSON
    }
  }

  if (trimmed.startsWith("data:")) {
    return isSafeEvidenceUrl(trimmed) ? [trimmed] : [];
  }

  if (/,\s*(https?:\/\/|\/)/.test(trimmed)) {
    return normalizeList(trimmed.split(/,\s*(?=https?:\/\/|\/)/));
  }

  const normalized = toAuthorizedPhotoUrl(trimmed);
  return normalized ? [normalized] : [];
}

export function serializePhotoUrls(urls?: string[] | string | null): string | null {
  const normalized = parsePhotoUrls(urls);
  if (normalized.length === 0) return null;
  if (normalized.length === 1) return normalized[0];
  return JSON.stringify(normalized);
}

export function getFirstPhotoUrl(val?: string | string[] | null): string | null {
  const urls = parsePhotoUrls(val);
  return urls.length > 0 ? urls[0] : null;
}

export function countPhotoUrls(val?: string | string[] | null): number {
  return parsePhotoUrls(val).length;
}

const ALLOWED_IMAGE_MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
};

const MAX_IMAGE_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

/**
 * Validates an uploaded image file client-side before sending to Supabase Storage.
 * Blocks SVG/HTML/executable uploads, enforces a 10 MB size ceiling, and strips
 * caller filenames (preventing path traversal and extension spoofing).
 */
export function validateImageUploadFile(
  file: File
): { ok: true; ext: string; contentType: string } | { ok: false; error: string } {
  if (!file || typeof file.size !== "number") {
    return { ok: false, error: "Invalid file." };
  }
  if (file.size <= 0 || file.size > MAX_IMAGE_UPLOAD_BYTES) {
    return { ok: false, error: "Image must be under 10 MB." };
  }
  const mime = (file.type || "").toLowerCase().trim();
  const ext = ALLOWED_IMAGE_MIME_TO_EXT[mime];
  if (!ext) {
    return {
      ok: false,
      error: "Only JPEG, PNG, WebP, or HEIC photographs are permitted.",
    };
  }
  return { ok: true, ext, contentType: mime };
}

const DEMO_ORG_UUID = "d0000000-0000-4000-a000-000000000001";
const orgPrefixCache = new Map<string, string>();

/**
 * Resolves the caller's authoritative organization UUID prefix for Supabase Storage
 * uploads (`<org_id>/<category>/<uuid>.<ext>`), enforcing tenant path isolation.
 */
export async function resolveUploadOrgPrefix(
  sb: any,
  preferredOrgId?: string | null
): Promise<string | null> {
  try {
    const {
      data: { user },
    } = await sb.auth.getUser();
    if (!user?.id) return null;

    if (preferredOrgId && UUID_SEGMENT_RE.test(preferredOrgId)) {
      const { data: prof } = await sb
        .from("profiles")
        .select("role, org_id")
        .eq("id", user.id)
        .maybeSingle();
      if (prof?.role === "super_admin") {
        // Super admin may upload under the target site's org UUID (walled off from Demo Org unless in Demo Org)
        const targetIsDemo = preferredOrgId.toLowerCase() === DEMO_ORG_UUID;
        const callerIsDemo = prof.org_id === DEMO_ORG_UUID;
        if (targetIsDemo === callerIsDemo) return preferredOrgId;
      }
      if (prof?.org_id && prof.org_id === preferredOrgId) {
        return prof.org_id;
      }
    }

    const cached = orgPrefixCache.get(user.id);
    if (cached) return cached;

    const { data: profile } = await sb
      .from("profiles")
      .select("role, org_id")
      .eq("id", user.id)
      .maybeSingle();

    if (profile?.org_id && UUID_SEGMENT_RE.test(profile.org_id)) {
      orgPrefixCache.set(user.id, profile.org_id);
      return profile.org_id;
    }

    // Super admin with null org_id: resolve first non-demo organization UUID
    if (profile?.role === "super_admin") {
      const { data: orgRow } = await sb
        .from("organizations")
        .select("id")
        .neq("id", DEMO_ORG_UUID)
        .limit(1)
        .maybeSingle();
      if (orgRow?.id && UUID_SEGMENT_RE.test(orgRow.id)) {
        orgPrefixCache.set(user.id, orgRow.id);
        return orgRow.id;
      }
    }

    return null;
  } catch {
    return null;
  }
}
