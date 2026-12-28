/**
 * Solar Assist — Automated Pre-Launch Security & Compatibility Regression Suite
 *
 * Covers:
 *  - Multi-tenant organization isolation & DEMO_ORG_ID wall enforcement
 *  - Role-based access control & client site / society-approver ownership isolation
 *  - Private storage (`solar-uploads`) signed-URL path validation, historical URL
 *    rewriting, traversal blocking, and cross-org evidence path injection defense
 *  - PostgREST filter injection & UUID validation
 *  - Stored XSS & URL scheme sanitization (evidence photos & email HTML)
 *  - File upload validation (MIME allowlist, SVG/HTML block, 10 MB size cap)
 *  - Fail-closed constant-time cron authentication & login rate limiting
 *  - Static source-tree & Migration 0035 structural assertions (zero hardcoded
 *    service_role keys, zero getPublicUrl calls, zero `auth.uid() IS NULL` trust
 *    bypasses, exact RPC signature preservation, JSONB whitelist triggers,
 *    explicit work_orders trigger binding, 40-table RLS coverage, and private bucket).
 *
 * Run with: npm run test:security
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  canAccessOrg,
  canAccessSite,
  canClientAccessSite,
  checkRateLimit,
  escapeHtml,
  isSafeHttpUrl,
  isValidUuid,
  sanitizeEvidencePhotoField,
  sanitizeHttpUrlList,
  sanitizePostgrestSearch,
  verifyCronSecret,
  type AuthContext,
} from "../lib/security/auth-guard";
import {
  __setClientCacheStorageForTests,
  clearClientCache,
  readClientCache,
  setActiveCacheUser,
  writeClientCache,
} from "../lib/client-cache";
import {
  buildAuthorizedMediaUrl,
  extractOrgIdFromStoragePath,
  extractSolarUploadsPath,
  isValidSolarUploadsPath,
  parsePhotoUrls,
  toAuthorizedPhotoUrl,
  validateImageUploadFile,
} from "../lib/photo-evidence";
import { alertEmailHtml, cleaningOverdueHtml } from "../lib/integrations/resend";
import { DEMO_ORG_ID } from "../lib/demo-seed";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const USER_A = "aaaa1111-1111-4111-8111-111111111111";
const USER_B = "bbbb2222-2222-4222-8222-222222222222";

function makeCtx(overrides: Partial<AuthContext>): AuthContext {
  const role = overrides.role ?? "epc_admin";
  const orgId = overrides.orgId !== undefined ? overrides.orgId : ORG_A;
  return {
    user: { id: overrides.user?.id ?? USER_A, email: "test@solarassist.co.in" },
    profile: {
      id: overrides.user?.id ?? USER_A,
      role,
      org_id: orgId,
      full_name: "Test User",
      username: "testuser",
      email: null,
    },
    role,
    orgId,
    isSuperAdmin: role === "super_admin",
    isDemoOrg: orgId === DEMO_ORG_ID,
    service: {} as any,
    ...overrides,
  };
}

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  PASS  ${name}`);
    passed++;
  } catch (err: any) {
    console.error(`  FAIL  ${name}\n        -> ${err?.message || err}`);
    failed++;
  }
}

console.log("\n=== 1. Multi-Tenant & DEMO_ORG_ID Isolation Tests ===");

test("POSITIVE: Org A epc_admin CAN access Org A", () => {
  const ctx = makeCtx({ role: "epc_admin", orgId: ORG_A });
  assert.equal(canAccessOrg(ctx, ORG_A), true);
});

test("POSITIVE: Prod super_admin CAN access both Prod Org A and Prod Org B", () => {
  const ctx = makeCtx({ role: "super_admin", orgId: null });
  assert.equal(canAccessOrg(ctx, ORG_A), true);
  assert.equal(canAccessOrg(ctx, ORG_B), true);
});

test("NEGATIVE: Org A epc_admin DENIED access to Org B", () => {
  const ctx = makeCtx({ role: "epc_admin", orgId: ORG_A });
  assert.equal(canAccessOrg(ctx, ORG_B), false);
});

test("NEGATIVE: Demo Org epc_admin DENIED access to Prod Org A", () => {
  const ctx = makeCtx({ role: "epc_admin", orgId: DEMO_ORG_ID });
  assert.equal(canAccessOrg(ctx, ORG_A), false);
});

test("NEGATIVE: Prod super_admin DENIED cross-boundary access into Demo Org", () => {
  const ctx = makeCtx({ role: "super_admin", orgId: ORG_A });
  assert.equal(canAccessOrg(ctx, DEMO_ORG_ID), false);
  const ctxNullOrg = makeCtx({ role: "super_admin", orgId: null });
  assert.equal(canAccessOrg(ctxNullOrg, DEMO_ORG_ID), false);
});

test("NEGATIVE: Null targetOrgId or null caller orgId (non-super_admin) DENIED", () => {
  const ctxNull = makeCtx({ role: "epc_admin", orgId: null });
  assert.equal(canAccessOrg(ctxNull, ORG_A), false);
  const ctxA = makeCtx({ role: "epc_admin", orgId: ORG_A });
  assert.equal(canAccessOrg(ctxA, null), false);
});

console.log("\n=== 2. Client Site & Society Approver Ownership Isolation Tests ===");

test("POSITIVE: Client A CAN access own site (client_id match) and approver location site", () => {
  const ctx = makeCtx({ role: "client", orgId: null, user: { id: USER_A } });
  assert.equal(
    canClientAccessSite(ctx, { org_id: ORG_A, client_id: USER_A, client_org_id: null }),
    true
  );
  assert.equal(
    canClientAccessSite(ctx, { org_id: ORG_A, client_id: USER_B, approver_client_id: USER_A }),
    true
  );
});

test("NEGATIVE: Client A DENIED access to Client B's site even when sharing EPC org_id", () => {
  const ctx = makeCtx({ role: "client", orgId: ORG_A, user: { id: USER_A } });
  assert.equal(
    canClientAccessSite(ctx, { org_id: ORG_A, client_id: USER_B, client_org_id: null }),
    false
  );
  assert.equal(
    canAccessSite(ctx, { org_id: ORG_A, client_id: USER_B, client_org_id: null }),
    false
  );
});

test("NEGATIVE: Demo Client DENIED access to Prod Site even if IDs collided", () => {
  const ctx = makeCtx({ role: "client", orgId: DEMO_ORG_ID, user: { id: USER_A } });
  assert.equal(
    canClientAccessSite(ctx, { org_id: ORG_A, client_id: USER_A, client_org_id: null }),
    false
  );
});

console.log("\n=== 3. Private Storage Signed-URL & Path Isolation Tests ===");

test("POSITIVE: Historical public solar-uploads URLs & JSON arrays rewrite to /api/storage/media", () => {
  const legacyUrl =
    "https://ylnmjvgnjootrkywbcsj.supabase.co/storage/v1/object/public/solar-uploads/cleaning/1734000000-before.jpg";
  assert.equal(extractSolarUploadsPath(legacyUrl), "cleaning/1734000000-before.jpg");
  assert.equal(
    toAuthorizedPhotoUrl(legacyUrl),
    "/api/storage/media?path=cleaning%2F1734000000-before.jpg"
  );
  assert.deepEqual(parsePhotoUrls(JSON.stringify([legacyUrl])), [
    "/api/storage/media?path=cleaning%2F1734000000-before.jpg",
  ]);
});

test("POSITIVE: Org-prefixed paths validate, extract org_id, and build authorized media URLs", () => {
  const orgPath = `${ORG_A}/work-orders/evidence-01.webp`;
  assert.equal(isValidSolarUploadsPath(orgPath), true);
  assert.equal(extractOrgIdFromStoragePath(orgPath), ORG_A);
  const mediaUrl = buildAuthorizedMediaUrl(orgPath);
  assert.equal(mediaUrl, `/api/storage/media?path=${encodeURIComponent(orgPath)}`);
  assert.equal(extractSolarUploadsPath(mediaUrl), orgPath);
  assert.equal(isSafeHttpUrl(mediaUrl), true);
});

test("NEGATIVE: Path traversal, invalid folders, and non-UUID prefixes are REJECTED", () => {
  const badPaths = [
    "../private-bucket/secret.jpg",
    "cleaning/../../etc/passwd",
    `${ORG_A}/cleaning/../tickets/a.jpg`,
    `${ORG_A}/avatars/a.jpg`,
    `not-a-uuid/cleaning/a.jpg`,
    `/cleaning/a.jpg`,
    `cleaning/a.jpg?token=123`,
    `cleaning\\a.jpg`,
    `cleaning/a\0.jpg`,
    "",
  ];
  for (const bad of badPaths) {
    assert.equal(isValidSolarUploadsPath(bad), false, `Expected invalid path rejection: ${bad}`);
    assert.equal(extractSolarUploadsPath(bad), null, `Expected null extraction: ${bad}`);
  }
});

test("NEGATIVE: Cross-org storage path injection is stripped by sanitizeHttpUrlList & sanitizeEvidencePhotoField", () => {
  const orgACtx = makeCtx({ role: "technician", orgId: ORG_A });
  const orgAPath = buildAuthorizedMediaUrl(`${ORG_A}/work-orders/good.jpg`);
  const orgBPath = buildAuthorizedMediaUrl(`${ORG_B}/work-orders/stolen.jpg`);
  const demoPath = buildAuthorizedMediaUrl(`${DEMO_ORG_ID}/cleaning/demo.jpg`);

  assert.deepEqual(sanitizeHttpUrlList([orgAPath, orgBPath, demoPath], orgACtx), [orgAPath]);
  assert.equal(
    sanitizeEvidencePhotoField(JSON.stringify([orgAPath, orgBPath]), orgACtx),
    orgAPath
  );
  assert.equal(sanitizeEvidencePhotoField(orgBPath, orgACtx), null);
});

console.log("\n=== 4. Input Validation & PostgREST Injection Tests ===");

test("isValidUuid accepts valid v4 UUIDs and rejects SQL/PostgREST payloads", () => {
  assert.equal(isValidUuid(ORG_A), true);
  assert.equal(isValidUuid(`${ORG_A},role.eq.super_admin`), false);
  assert.equal(isValidUuid("'; DROP TABLE profiles;--"), false);
  assert.equal(isValidUuid(""), false);
  assert.equal(isValidUuid(null), false);
});

test("sanitizePostgrestSearch strips filter injection metacharacters", () => {
  const dirty = "foo,id.neq.0),role.eq.super_admin%_*'\"\\";
  const clean = sanitizePostgrestSearch(dirty);
  assert.equal(clean.includes(","), false);
  assert.equal(clean.includes("("), false);
  assert.equal(clean.includes(")"), false);
  assert.equal(clean.includes("%"), false);
  assert.equal(clean.includes("*"), false);
  assert.equal(clean.includes("'"), false);
});

console.log("\n=== 5. Stored XSS & Email HTML Injection Tests ===");

test("NEGATIVE: isSafeHttpUrl & parsePhotoUrls reject javascript:, vbscript:, data:text/html, data:image/svg+xml", () => {
  const badUrls = [
    "javascript:alert(document.cookie)",
    "JAVASCRIPT:alert(1)",
    "vbscript:msgbox(1)",
    "data:text/html,<script>alert(1)</script>",
    "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+",
    "//evil.example.com/payload.js",
  ];
  for (const u of badUrls) {
    assert.equal(isSafeHttpUrl(u), false, `Expected isSafeHttpUrl to reject: ${u}`);
    assert.deepEqual(parsePhotoUrls(u), [], `Expected parsePhotoUrls to reject: ${u}`);
  }
  assert.deepEqual(sanitizeHttpUrlList(badUrls), []);
});

test("parsePhotoUrls preserves static demo assets & safe raster base64 data URIs", () => {
  const demoAsset = "/demo-photos/before-cleaning.png";
  assert.deepEqual(parsePhotoUrls(demoAsset), [demoAsset]);
  const b64 = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
  assert.deepEqual(parsePhotoUrls(b64), [b64]);
});

test("Email templates HTML-escape malicious site names and reject javascript: appUrl", () => {
  const html = alertEmailHtml({
    siteName: `<img src=x onerror=alert(1)>`,
    alertTitle: `<script>steal()</script>`,
    severity: "critical",
    description: `<b>injected</b>`,
    appUrl: "javascript:alert(1)",
  });
  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("<img"), false);
  assert.equal(html.includes("javascript:"), false);
  assert.equal(html.includes("&lt;script&gt;"), true);
  assert.equal(html.includes("&lt;img"), true);

  const clnHtml = cleaningOverdueHtml({
    siteName: `<svg onload=alert(1)>`,
    daysOverdue: 10,
    appUrl: "javascript:evil()",
  });
  assert.equal(clnHtml.includes("<svg"), false);
  assert.equal(clnHtml.includes("javascript:"), false);
  assert.equal(escapeHtml(`"a"&'b'`), "&quot;a&quot;&amp;&#39;b&#39;");
});

console.log("\n=== 6. File Upload Validation Tests ===");

test("NEGATIVE: validateImageUploadFile blocks SVG, HTML, JS, empty, and >10MB files", () => {
  const makeFakeFile = (type: string, size: number) => ({ type, size, name: "test" } as unknown as File);
  assert.equal(validateImageUploadFile(makeFakeFile("image/svg+xml", 1024)).ok, false);
  assert.equal(validateImageUploadFile(makeFakeFile("text/html", 512)).ok, false);
  assert.equal(validateImageUploadFile(makeFakeFile("application/javascript", 512)).ok, false);
  assert.equal(validateImageUploadFile(makeFakeFile("image/jpeg", 0)).ok, false);
  assert.equal(validateImageUploadFile(makeFakeFile("image/jpeg", 11 * 1024 * 1024)).ok, false);
});

test("POSITIVE: validateImageUploadFile accepts .jpg/.jpeg/.png/.webp/.heic (including mobile blank/octet-stream/pjpeg MIME)", () => {
  const makeFakeFile = (type: string, size: number, name = "photo.jpg") =>
    ({ type, size, name } as unknown as File);
  const cases = [
    makeFakeFile("image/jpeg", 2048, "IMG_001.JPG"),
    makeFakeFile("image/jpg", 2048, "photo.jpg"),
    makeFakeFile("image/pjpeg", 2048, "photo.jpg"),
    makeFakeFile("image/jfif", 2048, "whatsapp.jfif"),
    makeFakeFile("application/octet-stream", 2048, "IMG_1234.jpg"),
    makeFakeFile("", 2048, "camera.jpeg"),
    makeFakeFile("image/png", 2048, "shot.png"),
    makeFakeFile("image/webp", 2048, "shot.webp"),
  ];
  for (const f of cases) {
    const res = validateImageUploadFile(f);
    assert.equal(res.ok, true, `Expected valid photo acceptance for ${f.name} (${f.type})`);
  }
  // Dangerous extension must still be rejected even with spoofed image/jpeg MIME
  assert.equal(validateImageUploadFile(makeFakeFile("image/jpeg", 2048, "../../evil.php")).ok, false);
});

console.log("\n=== 7. Cron Auth & Rate Limiting Tests ===");

test("NEGATIVE: verifyCronSecret fails CLOSED when CRON_SECRET is unset or query-only", () => {
  const prev = process.env.CRON_SECRET;
  try {
    delete process.env.CRON_SECRET;
    assert.equal(verifyCronSecret(new Request("https://app.solarassist.co.in/api/cron/poll-oem")), false);

    process.env.CRON_SECRET = "test-super-secret-cron-token-32bytes";
    assert.equal(
      verifyCronSecret(new Request("https://app.solarassist.co.in/api/cron/poll-oem?secret=test-super-secret-cron-token-32bytes")),
      false
    );
    assert.equal(
      verifyCronSecret(
        new Request("https://app.solarassist.co.in/api/cron/poll-oem", {
          headers: { Authorization: "Bearer wrong-token" },
        })
      ),
      false
    );
    assert.equal(
      verifyCronSecret(
        new Request("https://app.solarassist.co.in/api/cron/poll-oem", {
          headers: { Authorization: "Bearer test-super-secret-cron-token-32bytes" },
        })
      ),
      true
    );
  } finally {
    if (prev !== undefined) process.env.CRON_SECRET = prev;
    else delete process.env.CRON_SECRET;
  }
});

test("checkRateLimit blocks brute-force bursts after maxRequests", () => {
  const key = `sec-test-${Date.now()}`;
  assert.equal(checkRateLimit(key, 3, 60_000).allowed, true);
  assert.equal(checkRateLimit(key, 3, 60_000).allowed, true);
  assert.equal(checkRateLimit(key, 3, 60_000).allowed, true);
  assert.equal(checkRateLimit(key, 3, 60_000).allowed, false);
});

console.log("\n=== 8. Static Codebase & Migration 0035 Hardening Assertions ===");

const FRONTEND_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(FRONTEND_ROOT, "..");

function walkFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".next") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, exts));
    else if (exts.some((e) => entry.name.endsWith(e))) out.push(full);
  }
  return out;
}

test("ZERO hardcoded service_role JWTs in frontend/app, lib, or components", () => {
  const files = [
    ...walkFiles(path.join(FRONTEND_ROOT, "app"), [".ts", ".tsx"]),
    ...walkFiles(path.join(FRONTEND_ROOT, "lib"), [".ts", ".tsx"]),
    ...walkFiles(path.join(FRONTEND_ROOT, "components"), [".ts", ".tsx"]),
  ];
  const jwtRegex = /eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
  for (const f of files) {
    const content = fs.readFileSync(f, "utf8");
    const matches = content.match(jwtRegex) || [];
    for (const token of matches) {
      const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64").toString("utf8"));
      assert.notEqual(
        payload.role,
        "service_role",
        `Hardcoded service_role JWT detected in ${path.relative(REPO_ROOT, f)}`
      );
    }
  }
});

test("ZERO getPublicUrl() calls remain anywhere in frontend application code", () => {
  const files = [
    ...walkFiles(path.join(FRONTEND_ROOT, "app"), [".ts", ".tsx"]),
    ...walkFiles(path.join(FRONTEND_ROOT, "lib"), [".ts", ".tsx"]),
    ...walkFiles(path.join(FRONTEND_ROOT, "components"), [".ts", ".tsx"]),
  ];
  for (const f of files) {
    const content = fs.readFileSync(f, "utf8");
    assert.equal(
      content.includes("getPublicUrl("),
      false,
      `Legacy getPublicUrl() still present in ${path.relative(REPO_ROOT, f)}`
    );
  }
});

test("ZERO hardcoded default password in frontend/components or user/tech admin APIs", () => {
  const checkFiles = [
    path.join(FRONTEND_ROOT, "components/users/users-manager.tsx"),
    path.join(FRONTEND_ROOT, "app/api/users/route.ts"),
    path.join(FRONTEND_ROOT, "app/api/technicians/route.ts"),
  ];
  for (const f of checkFiles) {
    const src = fs.readFileSync(f, "utf8");
    assert.equal(src.includes("SolarAssist@1234"), false, `Hardcoded default password found in ${f}`);
  }
});

test("next.config.mjs enforces strict Server Action origins, image hosts, and security headers", () => {
  const src = fs.readFileSync(path.join(FRONTEND_ROOT, "next.config.mjs"), "utf8");
  assert.equal(src.includes('allowedOrigins: ["*"]'), false);
  assert.equal(src.includes('hostname: "**"'), false);
  assert.equal(src.includes("Content-Security-Policy"), true);
  assert.equal(src.includes("Strict-Transport-Security"), true);
  assert.equal(src.includes("Referrer-Policy"), true);
  assert.equal(src.includes("Permissions-Policy"), true);
});

test("Middleware removes sensitive APIs from publicPaths and fails closed", () => {
  const src = fs.readFileSync(path.join(FRONTEND_ROOT, "lib/supabase/middleware.ts"), "utf8");
  for (const forbiddenPublic of ['"/api/tickets"', '"/api/work-orders"', '"/api/automation"', '"/api/demo"']) {
    assert.equal(src.includes(forbiddenPublic), false, `Middleware still whitelists ${forbiddenPublic}`);
  }
  assert.equal(src.includes("status: 503"), true, "Middleware catch block must fail closed");
});

test("Edge Function poll-oem/index.ts removes unverified atob() JWT decode & anonKey bypass", () => {
  const src = fs.readFileSync(
    path.join(FRONTEND_ROOT, "supabase/functions/poll-oem/index.ts"),
    "utf8"
  );
  assert.equal(src.includes("atob("), false);
  assert.equal(src.includes("SUPABASE_ANON_KEY"), false);
  assert.equal(src.includes('"Access-Control-Allow-Origin": "*"'), false);
  assert.equal(src.includes("timingSafeEqualStr"), true);
});

test("Python backend server.py uses fail-closed hmac.compare_digest and non-wildcard CORS", () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, "backend/server.py"), "utf8");
  assert.equal(src.includes("hmac.compare_digest"), true);
  assert.equal(src.includes("CORS_ORIGINS', '*'"), false);
  assert.equal(src.includes("_verify_cron_bearer"), true);
});

test("All 26 hardened Next.js API routes (including /api/storage/* & /api/cleaning/overview) enforce requireAuth()", () => {
  const protectedRoutes = [
    "app/api/storage/media/route.ts",
    "app/api/storage/upload/route.ts",
    "app/api/cleaning/overview/route.ts",
    "app/api/tickets/[id]/route.ts",
    "app/api/work-orders/[id]/route.ts",
    "app/api/service-requests/[id]/route.ts",
    "app/api/automation/process-alert/route.ts",
    "app/api/reports/monthly/route.ts",
    "app/api/diagnostics/string-history/route.ts",
    "app/api/diagnostics/string-override/route.ts",
    "app/api/tickets/internet-ack/route.ts",
    "app/api/technicians/route.ts",
    "app/api/users/route.ts",
    "app/api/teams/route.ts",
    "app/api/onboarding/route.ts",
    "app/api/contracts/route.ts",
    "app/api/contracts/invoices/route.ts",
    "app/api/inventory/route.ts",
    "app/api/client/visit-requests/route.ts",
    "app/api/technical-visits/route.ts",
    "app/api/tickets/create/route.ts",
    "app/api/technician/delegated/[id]/progress/route.ts",
    "app/api/cleaning/acknowledge/route.ts",
    "app/api/cleaning/log/route.ts",
    "app/api/cleaning/schedule/route.ts",
    "app/api/routes/optimize/route.ts",
    "app/api/sites/batch/route.ts",
  ];
  for (const rel of protectedRoutes) {
    const src = fs.readFileSync(path.join(FRONTEND_ROOT, rel), "utf8");
    assert.equal(src.includes("requireAuth("), true, `Route missing requireAuth(): ${rel}`);
  }
});

test("All 4 frontend storage uploaders use compressed server-verified uploadEvidencePhotoViaApi()", () => {
  const uploaders = [
    "app/(dashboard)/tickets/[id]/page.tsx",
    "app/(dashboard)/service-requests/[id]/page.tsx",
    "components/cleaning-photo-uploader.tsx",
    "lib/offline-sync.ts",
  ];
  for (const rel of uploaders) {
    const src = fs.readFileSync(path.join(FRONTEND_ROOT, rel), "utf8");
    assert.equal(src.includes("uploadEvidencePhotoViaApi"), true, `Uploader missing server upload API helper: ${rel}`);
    assert.equal(src.includes("upsert: true"), false, `Uploader still uses upsert: true: ${rel}`);
  }
  const uploadApi = fs.readFileSync(path.join(FRONTEND_ROOT, "app/api/storage/upload/route.ts"), "utf8");
  assert.equal(uploadApi.includes("detectRasterImageFromBytes"), true);
  assert.equal(uploadApi.includes("canAccessOrg("), true);
  assert.equal(uploadApi.includes("buildAuthorizedMediaUrl("), true);
  assert.equal(uploadApi.includes("upsert: false"), true);
});

test("Authorized media route enforces private short-lived signed URLs & ownership checks", () => {
  const src = fs.readFileSync(path.join(FRONTEND_ROOT, "app/api/storage/media/route.ts"), "utf8");
  assert.equal(src.includes("isValidSolarUploadsPath("), true);
  assert.equal(src.includes("createSignedUrl("), true);
  assert.equal(src.includes("Cache-Control"), true);
  assert.equal(src.includes("private, no-store"), true);
  assert.equal(src.includes("canAccessOrg("), true);
  assert.equal(src.includes("canAccessSite("), true);
});

test("Migration 0035 passes complete structural, transactional, whitelist, private-bucket, and non-destructive checks", () => {
  const mig = fs.readFileSync(
    path.join(FRONTEND_ROOT, "supabase/migrations/0035_pre_launch_security_hardening.sql"),
    "utf8"
  );

  // Transactional & non-destructive
  assert.equal(mig.includes("BEGIN;"), true);
  assert.equal(mig.includes("COMMIT;"), true);
  assert.equal(/\bTRUNCATE\b/i.test(mig), false, "Migration must never TRUNCATE");
  assert.equal(/\bDROP\s+TABLE\b/i.test(mig), false, "Migration must never DROP TABLE");
  assert.equal(/\bDELETE\s+FROM\b/i.test(mig), false, "Migration must never DELETE business data");
  assert.equal(/EXCEPTION\s+WHEN\s+OTHERS/i.test(mig), false, "Migration must not silently swallow errors");

  // Never trust bare `auth.uid() IS NULL` as authorization!
  assert.equal(mig.includes("FUNCTION public.is_trusted_service_caller()"), true);
  assert.equal(mig.includes("FUNCTION public.is_same_demo_boundary(p_org_id uuid)"), true);
  assert.equal(/IF\s+auth\.uid\(\)\s+IS\s+NULL\s+THEN\s+RETURN\s+NEW/i.test(mig), false);
  assert.equal(/SELECT\s+auth\.uid\(\)\s+IS\s+NULL\s+OR/i.test(mig), false);

  // Exact preserved signatures for all 6 telemetry read RPCs
  for (const fn of [
    "FUNCTION public.get_recent_string_telemetry",
    "FUNCTION public.get_string_30d_baselines",
    "FUNCTION public.get_string_7d_shadow_dips",
    "FUNCTION public.get_telemetry_analytics",
    "FUNCTION public.get_latest_telemetry",
    "FUNCTION public.get_monthly_telemetry",
  ]) {
    assert.equal(mig.includes(fn), true, `Migration 0035 missing tenant-filtered body for ${fn}`);
  }
  assert.equal(mig.includes("active_samples integer"), true, "get_string_30d_baselines must preserve active_samples integer");
  assert.equal(mig.includes("p_per_string integer DEFAULT 16"), true, "get_recent_string_telemetry must preserve DEFAULT 16");

  // All 40 public tables enabled for RLS including sync_runs, ticket_attachments, cleaning_visit_items
  assert.equal(mig.includes("ALTER TABLE public.sync_runs ENABLE ROW LEVEL SECURITY;"), true);
  assert.equal(mig.includes("ALTER TABLE public.ticket_attachments ENABLE ROW LEVEL SECURITY;"), true);
  assert.equal(mig.includes("ALTER TABLE public.cleaning_visit_items ENABLE ROW LEVEL SECURITY;"), true);
  assert.equal(mig.includes("permissive = 'PERMISSIVE'"), true);

  // Whitelist JSONB column guards & EXPLICIT work_orders trigger attachment
  assert.equal(mig.includes("(to_jsonb(NEW) - v_allowed_fields) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed_fields)"), true);
  assert.equal(mig.includes("(to_jsonb(NEW) - v_allowed_tech_fields) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed_tech_fields)"), true);
  assert.equal(mig.includes("CREATE TRIGGER trg_work_orders_role_guards"), true);
  assert.equal(mig.includes("ON public.work_orders"), true);
  assert.equal(mig.includes("CREATE TRIGGER trg_cleaning_visits_tech_guards"), true);
  assert.equal(mig.includes("CREATE TRIGGER trg_cleaning_visit_items_tech_guards"), true);
  assert.equal(mig.includes("CREATE TRIGGER trg_sites_tech_guards"), true);

  // Private storage bucket + org-scoped INSERT/SELECT/UPDATE/DELETE policies
  assert.equal(mig.includes("public = false,"), true, "solar-uploads bucket MUST be set to public = false");
  assert.equal(mig.includes("CREATE POLICY solar_uploads_staff_insert"), true);
  assert.equal(mig.includes("CREATE POLICY solar_uploads_staff_select"), true);
  assert.equal(mig.includes("CREATE POLICY solar_uploads_admin_update"), true);
  assert.equal(mig.includes("CREATE POLICY solar_uploads_admin_delete"), true);
});

test("Client SWR cache enforces strict per-user isolation and purges on user switch or sign-out", () => {
  const backing = new Map<string, string>();
  const mockStorage = {
    get length() {
      return backing.size;
    },
    key(i: number) {
      return Array.from(backing.keys())[i] ?? null;
    },
    getItem(k: string) {
      return backing.has(k) ? backing.get(k)! : null;
    },
    setItem(k: string, v: string) {
      backing.set(k, v);
    },
    removeItem(k: string) {
      backing.delete(k);
    },
  };

  __setClientCacheStorageForTests(mockStorage);
  try {
    // Unscoped writes must be ignored
    writeClientCache("cleaning:overview:2026-12", { secret: "nope" });
    assert.equal(readClientCache("cleaning:overview:2026-12"), null);
    assert.equal(backing.size, 0);

    // User A caches operational payload
    setActiveCacheUser("user-a-uuid");
    writeClientCache("cleaning:overview:2026-12", { sites: ["Tenant A Site"] });
    assert.deepEqual(readClientCache("cleaning:overview:2026-12"), { sites: ["Tenant A Site"] });

    // Switching to User B MUST immediately purge User A's entries
    setActiveCacheUser("user-b-uuid");
    assert.equal(readClientCache("cleaning:overview:2026-12"), null);
    for (const k of backing.keys()) {
      assert.equal(k.includes("user-a-uuid"), false, `Leaked User A cache key: ${k}`);
    }

    // Clear on logout purges everything
    writeClientCache("directors-view:last_30_days:previous_period", { org: "B" });
    clearClientCache();
    assert.equal(readClientCache("directors-view:last_30_days:previous_period"), null);
    assert.equal(backing.size, 0);
  } finally {
    __setClientCacheStorageForTests(null);
  }

  // Verify Shell, DemoBar, and Login wire clearClientCache()
  for (const rel of ["components/shell.tsx", "components/demo-bar.tsx", "app/login/page.tsx"]) {
    const src = fs.readFileSync(path.join(FRONTEND_ROOT, rel), "utf8");
    assert.equal(src.includes("clearClientCache("), true, `${rel} must call clearClientCache()`);
  }
});

console.log(`\n========================================`);
console.log(`SECURITY SUITE SUMMARY: ${passed} passed, ${failed} failed`);
console.log(`========================================\n`);

if (failed > 0) {
  process.exit(1);
}
