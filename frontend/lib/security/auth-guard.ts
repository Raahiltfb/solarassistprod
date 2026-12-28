import crypto from "crypto";
import { NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { DEMO_ORG_ID } from "@/lib/demo-seed";
import {
  buildAuthorizedMediaUrl,
  extractOrgIdFromStoragePath,
  extractSolarUploadsPath,
} from "@/lib/photo-evidence";
import type { Role } from "@/lib/types";

export interface AuthContext {
  user: { id: string; email?: string | null };
  profile: {
    id: string;
    role: Role;
    org_id: string | null;
    full_name: string | null;
    username: string | null;
    email: string | null;
  };
  role: Role;
  orgId: string | null;
  isSuperAdmin: boolean;
  isDemoOrg: boolean;
  service: ReturnType<typeof createServiceClient>;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

/**
 * Authenticates the caller via Supabase Auth + authoritative public.profiles lookup.
 * Never trusts user_metadata or client cookies for role/org decisions.
 */
export async function requireAuth(options?: {
  allowedRoles?: Role[];
  requireOrgForStaff?: boolean;
}): Promise<{ ctx: AuthContext; error?: never } | { ctx?: never; error: NextResponse }> {
  const sb = await createClient();
  const {
    data: { user },
    error: authError,
  } = await sb.auth.getUser();

  if (authError || !user) {
    return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }

  let service: ReturnType<typeof createServiceClient>;
  try {
    service = createServiceClient();
  } catch {
    return {
      error: NextResponse.json({ error: "Server configuration error" }, { status: 500 }),
    };
  }

  const { data: profile, error: profErr } = await service
    .from("profiles")
    .select("id, role, org_id, full_name, username, email")
    .eq("id", user.id)
    .maybeSingle();

  if (profErr || !profile || !profile.role) {
    return {
      error: NextResponse.json({ error: "Forbidden: user profile not found" }, { status: 403 }),
    };
  }

  const role = profile.role as Role;
  if (options?.allowedRoles && !options.allowedRoles.includes(role)) {
    return {
      error: NextResponse.json({ error: "Forbidden: insufficient role" }, { status: 403 }),
    };
  }

  const isSuperAdmin = role === "super_admin";
  const orgId: string | null = profile.org_id || null;
  const isDemoOrg = orgId === DEMO_ORG_ID;

  // Fail closed: non-super_admin staff MUST have an org_id assigned (never fall back to prod org!)
  const requireOrg = options?.requireOrgForStaff !== false;
  if (requireOrg && !isSuperAdmin && role !== "client" && !orgId) {
    return {
      error: NextResponse.json(
        { error: "Forbidden: organization assignment required" },
        { status: 403 }
      ),
    };
  }

  return {
    ctx: {
      user: { id: user.id, email: user.email },
      profile: {
        id: profile.id,
        role,
        org_id: orgId,
        full_name: profile.full_name ?? null,
        username: profile.username ?? null,
        email: profile.email ?? null,
      },
      role,
      orgId,
      isSuperAdmin,
      isDemoOrg,
      service,
    },
  };
}

/**
 * Enforces strict multi-tenant boundary checks, including hard isolation of DEMO_ORG_ID.
 */
export function canAccessOrg(ctx: AuthContext, targetOrgId: string | null | undefined): boolean {
  if (!targetOrgId) return false;
  const targetIsDemo = targetOrgId === DEMO_ORG_ID;
  // Demo org is strictly walled off from non-demo orgs in both directions
  if (ctx.isDemoOrg !== targetIsDemo) return false;
  if (ctx.isSuperAdmin) return true;
  return Boolean(ctx.orgId && ctx.orgId === targetOrgId);
}

/**
 * Resolves the target organization UUID for write operations.
 * - Non-super_admin staff strictly use their assigned `ctx.orgId` (fail-closed if null).
 * - Super admins with `profiles.org_id = null` automatically resolve to the active non-demo
 *   production organization (never DEMO_ORG_ID), or a validated `requestedOrgId`.
 */
export async function resolveWritableOrgId(
  ctx: AuthContext,
  requestedOrgId?: string | null
): Promise<string | null> {
  if (ctx.isSuperAdmin && requestedOrgId && isValidUuid(requestedOrgId) && canAccessOrg(ctx, requestedOrgId)) {
    return requestedOrgId.trim();
  }
  if (ctx.orgId) {
    return ctx.orgId;
  }
  if (!ctx.isSuperAdmin) {
    return null;
  }

  // Super admin with NULL org_id: prefer the active non-demo fleet org owning teams/sites
  const { data: teamOrg } = await ctx.service
    .from("technician_teams")
    .select("org_id")
    .not("org_id", "is", null)
    .neq("org_id", DEMO_ORG_ID)
    .limit(1)
    .maybeSingle();
  if (teamOrg?.org_id) return teamOrg.org_id;

  const { data: siteOrg } = await ctx.service
    .from("sites")
    .select("org_id")
    .not("org_id", "is", null)
    .neq("org_id", DEMO_ORG_ID)
    .limit(1)
    .maybeSingle();
  if (siteOrg?.org_id) return siteOrg.org_id;

  const { data: org } = await ctx.service
    .from("organizations")
    .select("id")
    .neq("id", DEMO_ORG_ID)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  return org?.id ?? null;
}

/**
 * Applies tenant filter to a Supabase query builder that has an `org_id` column.
 */
export function applyOrgScope<T>(
  query: T,
  ctx: AuthContext,
  column = "org_id"
): T {
  const q = query as any;
  if (ctx.isDemoOrg) {
    return q.eq(column, DEMO_ORG_ID) as T;
  }
  if (ctx.isSuperAdmin) {
    return q.neq(column, DEMO_ORG_ID) as T;
  }
  if (ctx.orgId) {
    return q.eq(column, ctx.orgId) as T;
  }
  // Unreachable for staff due to requireAuth fail-closed, defensive deny-all UUID
  return q.eq(column, "00000000-0000-0000-0000-000000000000") as T;
}

/**
 * Verifies that a client user owns a site (strictly by client_id or distinct client_org_id,
 * NEVER by matching the EPC's org_id).
 */
export function canClientAccessSite(
  ctx: AuthContext,
  site: {
    org_id?: string | null;
    client_id?: string | null;
    client_org_id?: string | null;
    approver_client_id?: string | null;
  }
): boolean {
  if (!site) return false;
  const targetIsDemo = site.org_id === DEMO_ORG_ID;
  if (ctx.isDemoOrg !== targetIsDemo) return false;
  if (site.client_id && site.client_id === ctx.user.id) return true;
  if (site.approver_client_id && site.approver_client_id === ctx.user.id) return true;
  if (ctx.orgId && site.client_org_id && site.client_org_id === ctx.orgId) return true;
  return false;
}

/**
 * Checks whether an authenticated user (any role) may access a given site.
 */
export function canAccessSite(
  ctx: AuthContext,
  site: {
    org_id?: string | null;
    client_id?: string | null;
    client_org_id?: string | null;
    approver_client_id?: string | null;
  }
): boolean {
  if (ctx.role === "client") {
    return canClientAccessSite(ctx, site);
  }
  return canAccessOrg(ctx, site.org_id);
}

/**
 * Strips PostgREST filter syntax characters (commas, parens, wildcards, quotes)
 * before embedding user input into `.or(...)` or `.ilike(...)` expressions.
 */
export function sanitizePostgrestSearch(input: string): string {
  return input
    .replace(/[,()\\'"%*]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

/**
 * Sanitizes a single or JSON-array evidence photo string (such as `before_photo_url`),
 * normalizing `solar-uploads` URLs into `/api/storage/media?path=...` and rejecting
 * cross-organization storage paths when `ctx` is supplied.
 */
export function sanitizeEvidencePhotoField(
  raw: unknown,
  ctx?: AuthContext
): string | null {
  if (!raw) return null;
  let items: string[] = [];
  if (Array.isArray(raw)) {
    items = raw.filter((u): u is string => typeof u === "string");
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          items = parsed.filter((u): u is string => typeof u === "string");
        }
      } catch {
        items = [trimmed];
      }
    } else {
      items = [trimmed];
    }
  } else {
    return null;
  }

  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const storagePath = extractSolarUploadsPath(trimmed);
    if (storagePath) {
      const pathOrgId = extractOrgIdFromStoragePath(storagePath);
      if (ctx && pathOrgId && !canAccessOrg(ctx, pathOrgId)) {
        continue;
      }
      out.push(buildAuthorizedMediaUrl(storagePath));
      continue;
    }
    if (
      (trimmed.startsWith("/") && !trimmed.startsWith("//")) ||
      /^data:image\/(jpeg|jpg|png|webp|gif|heic|heif);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed) ||
      isSafeHttpUrl(trimmed)
    ) {
      out.push(trimmed);
    }
  }

  if (out.length === 0) return null;
  if (out.length === 1) return out[0];
  return JSON.stringify(out);
}

/**
 * Validates that a URL is either an authorized private storage media URL
 * (`/api/storage/media?path=<validSolarUploadsPath>`) or a safe `http:`/`https:` URL.
 * Blocks `javascript:`, `vbscript:`, `data:`, protocol-relative `//`, and path traversal.
 */
export function isSafeHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const storagePath = extractSolarUploadsPath(trimmed);
  if (storagePath) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Sanitizes a list of evidence photo URLs, normalizing any `solar-uploads` URLs
 * into `/api/storage/media?path=...` and optionally rejecting org-prefixed paths
 * outside the caller's authorized organization.
 */
export function sanitizeHttpUrlList(urls: unknown, ctx?: AuthContext): string[] {
  if (!Array.isArray(urls)) return [];
  const out: string[] = [];
  for (const item of urls) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;

    const storagePath = extractSolarUploadsPath(trimmed);
    if (storagePath) {
      const pathOrgId = extractOrgIdFromStoragePath(storagePath);
      if (ctx && pathOrgId && !canAccessOrg(ctx, pathOrgId)) {
        continue;
      }
      out.push(buildAuthorizedMediaUrl(storagePath));
      continue;
    }

    if (isSafeHttpUrl(trimmed)) {
      out.push(trimmed);
    }
  }
  return out;
}

/**
 * Fail-closed, constant-time cron secret verification.
 * Accepts `Authorization: Bearer <secret>` (standard Vercel Cron) and rejects if CRON_SECRET is unset.
 */
export function verifyCronSecret(req: Request): boolean {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!cronSecret || cronSecret.length < 16) {
    return false;
  }

  const authHeader = req.headers.get("authorization") || "";
  const bearerToken = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : "";

  if (!bearerToken) {
    return false;
  }

  const expectedHash = crypto.createHash("sha256").update(cronSecret).digest();
  const actualHash = crypto.createHash("sha256").update(bearerToken).digest();
  return crypto.timingSafeEqual(expectedHash, actualHash);
}

export function escapeHtml(input: string): string {
  return String(input)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Simple bounded in-memory rate limiter for serverless auth endpoints
const rateLimitStore = new Map<string, { count: number; resetAt: number }>();

export function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  // Prevent unbounded memory growth
  if (rateLimitStore.size > 5000) {
    for (const [k, v] of rateLimitStore.entries()) {
      if (v.resetAt <= now) rateLimitStore.delete(k);
    }
  }

  const entry = rateLimitStore.get(key);
  if (!entry || entry.resetAt <= now) {
    rateLimitStore.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }

  if (entry.count >= maxRequests) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }

  entry.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

export function getClientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}
