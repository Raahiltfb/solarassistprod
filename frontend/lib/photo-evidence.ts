/**
 * Shared helpers for storing and reading single or multiple photographic evidence URLs
 * in existing text columns (`safety_photo_url`, `before_photo_url`, `after_photo_url`, `damage_photo_url`).
 *
 * Storage format:
 * - 0 photos  -> null
 * - 1 photo   -> "https://..." (100% backward compatible with single-URL readers)
 * - 2+ photos -> JSON array string '["https://...", "https://..."]'
 */

export function parsePhotoUrls(val?: string | string[] | null): string[] {
  if (!val) return [];

  if (Array.isArray(val)) {
    return Array.from(
      new Set(
        val
          .filter((u): u is string => typeof u === "string")
          .map((u) => u.trim())
          .filter((u) => u.length > 0)
      )
    );
  }

  if (typeof val !== "string") return [];
  const trimmed = val.trim();
  if (!trimmed) return [];

  // JSON array format: ["url1", "url2"]
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return Array.from(
          new Set(
            parsed
              .filter((u): u is string => typeof u === "string")
              .map((u) => u.trim())
              .filter((u) => u.length > 0)
          )
        );
      }
    } catch {
      // Fall through to plain-string handling if malformed JSON
    }
  }

  // Base64 data URI contains a comma after ";base64," — never split it!
  if (trimmed.startsWith("data:")) {
    return [trimmed];
  }

  // Legacy comma-separated HTTP/relative URLs (only split when followed by a URL start)
  if (/,\s*(https?:\/\/|\/)/.test(trimmed)) {
    return Array.from(
      new Set(
        trimmed
          .split(/,\s*(?=https?:\/\/|\/)/)
          .map((s) => s.trim())
          .filter((s) => s.length > 0)
      )
    );
  }

  return [trimmed];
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
