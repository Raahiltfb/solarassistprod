# Solar Assist — Comprehensive Pre-Launch Security Assessment & Hardening Report

**Assessment Date:** December 21, 2026  
**Target Production Domain:** `https://app.solarassist.co.in`  
**Target Supabase Project:** `ylnmjvgnjootrkywbcsj` (Read-Only Non-Destructive Inspection)  
**Repository Baseline Commit:** `28cb264` (`main`)  
**Assessment Methodology:** Full-stack white-box source audit (46 Next.js API routes, Server Components, Server Actions, Middleware, Supabase Edge Functions, Python FastAPI backend, 36 SQL migrations + out-of-band SQL, Storage, OEM integrations, dependencies) combined with strictly read-only live production schema/policy/grant/endpoint verification and automated security regression testing.

> **Confidentiality & Safety Notice:** No secret, API key, JWT, or password value is reproduced anywhere in this report (all credentials are redacted as `[REDACTED]`). All production checks were strictly read-only and non-destructive. No production database schema, RLS policy, credential, or live deployment was altered during this assessment.

---

## A. Executive Summary

### Overall Security Assessment
Solar Assist delivers strong functional breadth across solar O&M operations, fleet diagnostics, and client portals, but prior to this audit the application contained **systemic, production-critical security vulnerabilities** across both the database layer and the application API/frontend layer.

Most critically, read-only live verification against production Supabase confirmed **unauthenticated arbitrary SQL execution as `postgres` (CVSS 10.0)** via three publicly exposed `SECURITY DEFINER` RPCs (`exec_sql`, `exec_sql_query`, `exec_query`), **self-privilege escalation to `super_admin`** on `public.profiles`, **live unauthenticated data exposure** on `monthly_report_records`, `ticket_activity`, `sync_runs`, string telemetry RPCs, and `solar-uploads` bucket listing, plus **hardcoded live `service_role` and OEM credentials** in source files.

At the application layer, **16+ Next.js API routes** and **all `/client/**` server pages** used `createServiceClient()` (bypassing RLS) without verifying target `org_id`, creating a direct privilege-escalation chain from the shared Demo Admin account (`DEMO_ORG_ID`) into full production tenant takeover, data exfiltration, and deletion of `super_admin` accounts.

### Launch Readiness Verdict
**`NOT READY: Critical vulnerabilities remain.`**

While **all safe application-level fixes** (30+ files across Next.js API routes, Server Actions, Server Pages, Middleware, `next.config.mjs`, Edge Function `poll-oem/index.ts`, and Python FastAPI `backend/server.py`) have been implemented locally and verified with `tsc --noEmit` + a **24/24 passing automated security test suite**, **live production remains exposed until**:
1. Migration `0035_pre_launch_security_hardening.sql` is reviewed, tested on staging, and applied to production Supabase.
2. All leaked production credentials (Supabase `service_role` key + 5 OEM credential sets) are rotated and purged from `scripts/` and Git history.
3. The hardened Next.js frontend and Edge Function/backend changes are deployed after validating environment variables (`SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`) and `pg_cron` headers.

### Top Immediate Risks (P0 Launch Blockers)
1. **Unauthenticated Remote SQL Execution as `postgres` (`public.exec_sql`, `exec_sql_query`, `exec_query`)** — Live `anon` POST to `/rest/v1/rpc/exec_sql_query` returned `HTTP 200 [{"current_user":"postgres"}]`.
2. **Self-Privilege Escalation to `super_admin` via `public.profiles` RLS** — Any authenticated user can run `UPDATE public.profiles SET role = 'super_admin' WHERE id = auth.uid()`.
3. **Leaked Live Production Supabase `service_role` JWT in 7 Files & Git History** — Fixed in the 2 Next.js API routes (`login`, `demo/reset`); still present in 5 `scripts/*.py` files and Git history (immediate key rotation required).
4. **Live Unauthenticated Exposure of `sync_runs` (RLS Disabled), `monthly_report_records`, `ticket_activity`, Telemetry RPCs & `solar-uploads` Listing** — Proven live via read-only `anon` queries; remediated in proposed migration `0035`.
5. **16 Live Tables with `WITH CHECK (true)` RLS Policies (Including `oem_integrations`, `strings`, `technician_team_members`)** — Allows `anon` & cross-org `INSERT` and cross-org `UPDATE`; remediated in proposed migration `0035`.
6. **Cross-Tenant Service-Role IDORs & Unauthenticated APIs (Demo Admin → Production Takeover)** — Fixed locally across 23 API routes, 4 `/client/**` pages, 2 Server Actions, and middleware; pending production deployment.
7. **Unverified `atob()` JWT Decode & Public `anon` Key Auth Bypass in `poll-oem` Edge Function** — Fixed locally; pending verification of `pg_cron` auth header and Edge Function redeployment.

---

## B. Architecture Reviewed

| Layer | Scope Inspected | Key Files / Objects |
|---|---|---|
| **Frontend (Next.js 15.5.26)** | App Router Server Components, Client Components, Server Actions, PWA config, Security Headers, Offline Sync | `frontend/next.config.mjs`, `frontend/middleware.ts`, `frontend/lib/supabase/*`, `frontend/app/(dashboard)/**`, `frontend/components/**`, `frontend/lib/photo-evidence.ts`, `frontend/lib/offline-sync.ts` |
| **Next.js API Routes** | All **46 API routes** under `frontend/app/api/**` | Auth, Demo, Users, Technicians, Teams, Sites, Onboarding, Contracts, Invoices, Inventory, Tickets, Work Orders, Service Requests, Cleaning, Diagnostics, Director's View, Reports, Routes, Notifications, Cron, Automation |
| **Database (Supabase Postgres)** | All **36 migration files** (`0001`–`0034`), out-of-band SQL scripts, plus **live read-only catalog inspection** of all **40 public tables**, **94 live `pg_policies`**, **25 live functions & grants**, **0 views**, and **9 live triggers** | `frontend/supabase/migrations/*`, `frontend/supabase/exec_sql.sql`, live `pg_tables`, `pg_policies`, `pg_proc`, `information_schema.routine_privileges` |
| **Authentication & Session** | Supabase Auth public `/auth/v1/settings`, login flow, password change, cookie flags, demo role switching | `frontend/app/api/auth/*`, `frontend/app/api/demo/*`, `frontend/lib/supabase/middleware.ts`, `frontend/app/login/page.tsx` |
| **File Storage & Documents** | Live `storage.buckets` (`solar-uploads`), 4 live `storage.objects` policies, 4 client upload flows, evidence viewers, PDF/HTML report generation | `0021_*.sql`, `tickets/[id]/page.tsx`, `service-requests/[id]/page.tsx`, `cleaning-photo-uploader.tsx`, `client-evidence-viewer.tsx`, `lib/photo-evidence.ts` |
| **Edge Functions & OEM Integrations** | Supabase Deno Edge Function `poll-oem` + all 5 OEM adapters (Solis, Feston/SolarOS, Growatt, Suryalogix, Sungrow) | `frontend/supabase/functions/poll-oem/**`, `frontend/lib/integrations/**`, `backend/adapters/**` |
| **Python Backend** | FastAPI app, CORS, auth, sync service, Dockerfile, `requirements.txt` | `backend/server.py`, `backend/sync_service.py`, `backend/Dockerfile`, `backend/requirements.txt` |
| **Deployment & Dependencies** | Vercel config, live headers on `app.solarassist.co.in`, `npm audit`, Python dependency review, Git committed files scan | `vercel.json`, `frontend/vercel.json`, `frontend/package.json`, `backend/requirements.txt` |

---

## C. Findings (Grouped by Severity)

### CRITICAL Findings

#### CRIT-01: Unauthenticated Arbitrary SQL Execution as `postgres` (`exec_sql`, `exec_sql_query`, `exec_query`)
- **Severity:** CRITICAL (CVSS 10.0)
- **Affected Component:** Supabase PostgreSQL Database / PostgREST RPC
- **Exact Location:** `frontend/supabase/exec_sql.sql:3-7` (plus out-of-band live functions `public.exec_sql(text)`, `public.exec_sql_query(text)`, `public.exec_query(text)` in project `ylnmjvgnjootrkywbcsj`).
- **Description:** Three `SECURITY DEFINER` SQL execution helper functions exist in `public` with `proconfig: null` (no `SET search_path`), zero caller/role validation, and PostgreSQL's default `GRANT EXECUTE ... TO PUBLIC` (explicitly confirmed in live `routine_privileges`: `PUBLIC:EXECUTE`, `anon:EXECUTE`, `authenticated:EXECUTE`).
- **Safe Verification Steps:** Issued a read-only unauthenticated `POST /rest/v1/rpc/exec_sql_query` with the public `anon` key and `{ "sql": "SELECT current_user" }`. Received `HTTP 200` with `[{"current_user":"postgres"}]`. `POST /rest/v1/rpc/exec_sql` with `{ "sql": "SELECT 1" }` returned `HTTP 204`.
- **Potential Business Impact:** Complete unauthenticated compromise of the entire database, auth schema, customer PII, OEM credentials, and multi-tenant integrity using only the public browser `anon` key.
- **Recommended Remediation:** Immediately execute `DROP FUNCTION IF EXISTS public.exec_sql(text); DROP FUNCTION IF EXISTS public.exec_sql_query(text); DROP FUNCTION IF EXISTS public.exec_query(text);` (included in Section 1 of proposed migration `0035_pre_launch_security_hardening.sql`).
- **Fix Status:** **Pending Production Approval** — Drafted in `frontend/supabase/migrations/0035_pre_launch_security_hardening.sql`.
- **Verification:** Confirmed live in production via read-only probe; must re-verify `HTTP 404` after migration `0035` is applied.

#### CRIT-02: Hardcoded Live Production Supabase `service_role` Key in Source Code & Git History
- **Severity:** CRITICAL
- **Affected Component:** Next.js API Routes, Operational Python Scripts, Git History
- **Exact Location:**
  - `frontend/app/api/auth/login/route.ts:8` *(Fixed locally)*
  - `frontend/app/api/demo/reset/route.ts:7` *(Fixed locally)*
  - `scripts/backfill_growatt_history.py:21`, `scripts/backfill_solis_complete_production.py:19`, `scripts/backfill_sungrow_history.py:18`, `scripts/sync_suryalogix_live.py:12`, `scripts/verify_growatt_production.py:13` *(Pending cleanup & rotation)*
- **Description:** The live production Supabase `service_role` JWT (`eyJh...[REDACTED]`) was committed directly in plaintext as a fallback constant.
- **Safe Verification Steps:** Inspected source files and decoded JWT payload role (`service_role`).
- **Potential Business Impact:** Anyone with repository, CI log, or build artifact access obtains full RLS-bypassing database and Supabase Auth Admin control across every customer organization.
- **Recommended Remediation:** (1) Remove all hardcoded `service_role` constants and require `process.env.SUPABASE_SERVICE_ROLE_KEY`. (2) Immediately rotate the Supabase `service_role` key in Supabase Dashboard (and update Vercel/Edge/backend env vars). (3) Purge from `scripts/` and rewrite/rotate Git history.
- **Fix Status:** **Partially Fixed Locally** — Removed from both Next.js API routes (`login/route.ts`, `demo/reset/route.ts`) and hardened `createServiceClient()` to throw if env var is missing. **Rotation & `scripts/` cleanup require explicit approval.**
- **Verification:** Automated test `ZERO hardcoded service_role JWTs in frontend/app or frontend/lib` **PASSED**.

#### CRIT-03: Self-Privilege Escalation to `super_admin` on `public.profiles` RLS
- **Severity:** CRITICAL
- **Affected Component:** Database RLS (`public.profiles`)
- **Exact Location:** `frontend/supabase/migrations/0001_init.sql:265-270` (verified active in live `pg_policies`: `profile_self_update`, `profile_admin_insert`).
- **Description:** `profile_self_update` allows any authenticated user (`id = auth.uid()`) to `UPDATE` their own row in `public.profiles` with no column restriction or trigger blocking changes to `role` or `org_id`. `profile_admin_insert` also permits `epc_admin` to insert arbitrary roles (`super_admin`) or cross-org rows, and permits self-insert with arbitrary `role`/`org_id`. Compounded by Supabase Auth having `disable_signup: false` (open self-registration).
- **Safe Verification Steps:** Verified live `pg_policies` on `public.profiles` (`qual: ((id = auth.uid()) OR is_super_admin())`, `with_check: ((id = auth.uid()) OR is_super_admin())`) and confirmed zero `BEFORE UPDATE` triggers exist on `public.profiles` in live `information_schema.triggers`.
- **Potential Business Impact:** Any client, technician, demo user, or newly self-registered user can escalate their own account to `super_admin` via PostgREST, gaining read/write access to all tenants' sites, telemetry, tickets, contracts, and `oem_integrations` secrets.
- **Recommended Remediation:** Apply `trg_guard_profile_privilege_columns()` BEFORE UPDATE trigger and tightened `profile_admin_insert` policy in migration `0035_pre_launch_security_hardening.sql`.
- **Fix Status:** **Pending Production Approval** — Drafted in `0035_pre_launch_security_hardening.sql` Section 2.
- **Verification:** Must be verified in staging with a negative `UPDATE profiles SET role = 'super_admin'` test after applying `0035`.

#### CRIT-04: 16 Live Database Tables Vulnerable to `anon`/Cross-Org `INSERT` & Cross-Org `UPDATE` via `WITH CHECK (true)`
- **Severity:** CRITICAL
- **Affected Component:** Database RLS across 16 tables
- **Exact Location:** Verified in live `pg_policies` (`0001`, `0002`, `0005`, `0007`, `0009`): `inverters` (`inv_manage`), `strings` (`str_manage` — ALSO missing `org_id` in `USING`!), `maintenance_remarks` (`remark_all`), `uploads` (`uploads_all`), `oem_integrations` (`oem_all`), `daily_routes` (`routes_manage`), `route_stops` (`stops_manage`), `work_order_notifications` (`notif_manage`), `technician_teams` (`teams_manage`), `technician_team_members` (`team_members_manage`), `site_cleaning_rules` (`rules_manage`), `cleaning_plans` (`plans_manage`), `cleaning_plan_assignments` (`plan_assignments_manage`), `cleaning_visits` (`visits_manage`), `meters` (`meters_manage`), `meter_readings` (`meter_readings_manage`).
- **Description:** In PostgreSQL, `FOR ALL USING (X) WITH CHECK (true)` without `TO authenticated` applies to `PUBLIC` (`anon` + `authenticated`) and evaluates ONLY `WITH CHECK` on `INSERT`. Any unauthenticated or cross-tenant caller can insert rogue records (e.g., adding themselves to any team in `technician_team_members` to unlock team `work_orders`, injecting `oem_integrations` configs, or spamming `work_order_notifications`), and `strings` has no `org_id` check even in `USING` (cross-tenant `UPDATE`/`DELETE`).
- **Safe Verification Steps:** Audited all 94 live `pg_policies` rows in production Supabase and confirmed `with_check: "true"` and `roles: ["public"]` on all 16 policies.
- **Potential Business Impact:** Cross-tenant data corruption, privilege escalation into team-assigned work orders, OEM configuration tampering, and unauthenticated database writes.
- **Recommended Remediation:** Replace all 16 policies with explicit `TO authenticated` and matching tenant + role `USING` and `WITH CHECK` expressions (Section 5 of `0035_pre_launch_security_hardening.sql`).
- **Fix Status:** **Pending Production Approval** — Drafted in `0035_pre_launch_security_hardening.sql`.
- **Verification:** Staging negative cross-org `INSERT`/`UPDATE` tests required after applying `0035`.

#### CRIT-05: Live Unauthenticated `anon` Read/Write Exposure on `sync_runs`, `monthly_report_records`, and `ticket_activity`
- **Severity:** CRITICAL
- **Affected Component:** Database RLS (Untracked / Out-of-Band Tables)
- **Exact Location:** Live production tables `public.sync_runs` (`rowsecurity = false`), `public.monthly_report_records` (live policies `monthly_report_records_read` `qual: true`, `monthly_report_records_service` `cmd: ALL, qual: true`), `public.ticket_activity` (legacy live policies `"Allow all ticket activity reads"` `qual: true` and `"Allow all ticket activity inserts"` `with_check: true` not dropped by migration `0028`).
- **Safe Verification Steps:** Read-only unauthenticated `GET /rest/v1/<table>?select=*&limit=2` with public `anon` key returned `HTTP 200` with live rows on all three tables (`ticket_activity`: 2 rows, `sync_runs`: 2 rows, `monthly_report_records`: 2 rows).
- **Potential Business Impact:** Unauthenticated disclosure of customer maintenance/ticket histories and monthly reports; unauthenticated tampering/deletion of contractual monthly reports (`monthly_report_records`) and OEM distributed sync locks (`sync_runs`).
- **Recommended Remediation:** Enable RLS on `sync_runs`, drop legacy `USING (true)` policies on `ticket_activity` and `monthly_report_records`, and apply strict tenant-scoped policies (Section 4 of `0035_pre_launch_security_hardening.sql`).
- **Fix Status:** **Pending Production Approval** — Drafted in `0035_pre_launch_security_hardening.sql`.
- **Verification:** Live read-only `anon` probes confirmed exposure; re-verify `0 rows` / `401` after applying `0035`.

#### CRIT-06: Cross-Tenant Service-Role IDOR Chain — Demo Admin (`DEMO_ORG_ID`) to Full Production Takeover & Account Deletion
- **Severity:** CRITICAL
- **Affected Component:** Next.js API Routes (16+ service-role endpoints)
- **Exact Location:**
  - `frontend/app/api/technicians/route.ts` (`GET`/`POST`/`DELETE` — allowed Demo Admin to delete or demote any production `super_admin`!)
  - `frontend/app/api/users/route.ts` (`GET`/`POST`/`PATCH`/`DELETE` — allowed Demo Admin to reset passwords, hijack sites, or delete any prod `senior_technician`/`technician`/`client`)
  - `frontend/app/api/teams/route.ts` (`GET`/`POST`/`PUT`/`DELETE`)
  - `frontend/app/api/contracts/route.ts` (`POST`/`PATCH`/`DELETE`) & `frontend/app/api/contracts/invoices/route.ts` (`GET`/`POST`/`PATCH`)
  - `frontend/app/api/inventory/route.ts` (`GET`/`POST`)
  - `frontend/app/api/cleaning/schedule/route.ts` (`POST`/`PATCH`/`DELETE`) & `frontend/app/api/cleaning/log/route.ts` (`POST`/`DELETE`)
  - `frontend/app/api/client/visit-requests/route.ts` (`POST`/`PATCH`), `frontend/app/api/technical-visits/route.ts` (`GET`/`POST`), `frontend/app/api/tickets/create/route.ts` (`POST`), `frontend/app/api/technician/delegated/[id]/progress/route.ts` (`POST`)
- **Description:** These endpoints used `createServiceClient()` (bypassing RLS) and checked only caller role (`epc_admin` / `super_admin` / `senior_technician`) without verifying that the target entity's `org_id` matched the caller's `org_id` or enforcing isolation of `DEMO_ORG_ID`.
- **Potential Business Impact:** Complete cross-tenant data breach, account takeover of production staff/clients, destruction of `super_admin` logins, forgery of invoices/contracts/cleaning logs, and operational disruption across all organizations.
- **Recommended Remediation:** Centralize authoritative auth + DB profile + strict tenant & `DEMO_ORG_ID` boundary verification (`requireAuth`, `canAccessOrg`, `applyOrgScope`, `canAccessSite`) in `frontend/lib/security/auth-guard.ts` and enforce on every route.
- **Fix Status:** **Fixed Locally** (pending deployment).
- **Verification:** TypeScript `tsc --noEmit` passed; automated security suite verified `canAccessOrg` / `canClientAccessSite` negative tests and static `requireAuth()` enforcement across all 23 hardened routes (`24/24 PASS`).

#### CRIT-07: Unauthenticated Service-Role PII & Operational Data Exposure (`/api/tickets/[id]`, `/api/work-orders/[id]`, `/api/service-requests/[id]`)
- **Severity:** CRITICAL
- **Affected Component:** Next.js API Routes & Middleware
- **Exact Location:** `frontend/app/api/tickets/[id]/route.ts`, `frontend/app/api/work-orders/[id]/route.ts`, `frontend/app/api/service-requests/[id]/route.ts`, `frontend/lib/supabase/middleware.ts:47`.
- **Description:** Zero authentication/authorization inside the handlers, `createServiceClient()` used directly, and `/api/tickets` + `/api/work-orders` were explicitly whitelisted in `publicPaths` in middleware — exposing full ticket, work order, site, alert, and staff `email`/`phone` PII to unauthenticated callers.
- **Potential Business Impact:** Unauthenticated and cross-tenant PII disclosure and operational telemetry/fault leakage.
- **Recommended Remediation:** Remove `/api/tickets`, `/api/work-orders`, `/api/automation`, `/api/demo` from middleware `PUBLIC_PATHS`; enforce `requireAuth()` + object-level org/client/technician ownership checks and redact staff personal contact info for client role.
- **Fix Status:** **Fixed Locally** (pending deployment).
- **Verification:** Verified via automated security suite (`Middleware removes sensitive APIs from publicPaths` and `All 23 hardened Next.js API routes enforce requireAuth()`).

#### CRIT-08: Unauthenticated Server Actions Using `service_role` + Disabled Next.js Server Actions CSRF (`allowedOrigins: ["*"]`)
- **Severity:** CRITICAL
- **Affected Component:** Next.js Server Actions & Config
- **Exact Location:** `frontend/app/(dashboard)/client/page.tsx:384-398`, `frontend/app/(dashboard)/client/sites/[id]/page.tsx:177-187`, `frontend/next.config.mjs:26`.
- **Description:** Both `acknowledgeCleaning` Server Actions skipped authentication and site ownership checks while updating `cleaning_logs` via `createServiceClient()`, and `next.config.mjs` set `experimental.serverActions.allowedOrigins: ["*"]`, disabling CSRF Origin protection.
- **Recommended Remediation:** Authenticate and verify `canAccessSite()` inside both Server Actions; restrict `allowedOrigins` strictly to `["app.solarassist.co.in"]`.
- **Fix Status:** **Fixed Locally** (pending deployment).
- **Verification:** Type-checked cleanly; automated test verified `allowedOrigins: ["*"]` removed from `next.config.mjs`.

#### CRIT-09: Demo-to-Production Tenant Escape & Cross-Client Over-Exposure on All `/client/**` Server Pages & `/api/reports/monthly`
- **Severity:** CRITICAL
- **Affected Component:** Client Portal Server Pages & Monthly Reports API
- **Exact Location:** `frontend/app/(dashboard)/client/page.tsx:82-93`, `client/sites/page.tsx:42-53`, `client/sites/[id]/page.tsx:74-85`, `client/reports/page.tsx:45-55`, `settings/page.tsx:59`, `frontend/app/api/reports/monthly/route.ts:6-164`.
- **Description:** All four `/client/**` pages queried `sites` via `createServiceClient()` and ONLY applied a filter when `profile.role === "client"` — so any Demo non-client user or Tenant A staff visiting `/client` saw all production sites across every organization. Client queries also included `org_id.eq.${profile.org_id}` (exposing sibling clients if sharing an EPC org). `/api/reports/monthly` lacked role/org checks on both `GET` (`?action=list`) and `POST` (allowing any user to forge contractual report records for any site).
- **Fix Status:** **Fixed Locally** (pending deployment).
- **Verification:** Verified via `tsc --noEmit` and automated security suite.

#### CRIT-10: Unverified JWT `atob()` Decode & Public `anon` Key Bypass in `poll-oem` Edge Function
- **Severity:** CRITICAL
- **Affected Component:** Supabase Edge Function (`poll-oem`)
- **Exact Location:** `frontend/supabase/functions/poll-oem/index.ts:24-51`.
- **Description:** Accepted the public `SUPABASE_ANON_KEY`, accepted `?secret=` in query parameters, set `Access-Control-Allow-Origin: *`, and decoded JWT payloads via `JSON.parse(atob(parts[1]))` without cryptographic signature verification (allowing any unsigned forged string `a.<base64({"role":"service_role"})>.c` to trigger full fleet OEM polling).
- **Potential Business Impact:** Unauthenticated DoS against OEM rate limits (SolisCloud lockouts), uncontrolled Edge Function/DB compute exhaustion, and cross-origin triggering.
- **Fix Status:** **Fixed Locally** — Removed `atob()`, `SUPABASE_ANON_KEY`, `?secret=`, and `*` CORS; enforced constant-time comparison against `SUPABASE_SERVICE_ROLE_KEY` or `CRON_SECRET`. **Do NOT redeploy `poll-oem` until confirming `pg_cron` sends `Authorization: Bearer <SERVICE_ROLE_KEY|CRON_SECRET>`.**
- **Verification:** Automated test `Edge Function poll-oem/index.ts removes unverified atob() JWT decode & anonKey bypass` **PASSED**.

#### CRIT-11: Hardcoded Production OEM Credentials & Customer Plaintext Password in Repository
- **Severity:** CRITICAL
- **Affected Component:** OEM Integrations (Solis, Sungrow, Feston/SolarOS, Growatt, Suryalogix)
- **Exact Location:** 20+ files across `backend/sync_service.py`, `backend/adapters/*.py`, `frontend/supabase/functions/poll-oem/*.ts`, `frontend/lib/integrations/*/index.ts`, `scripts/backfill_*.py`, `solis_strings.py`, `tests/test_feston_*.py` (full list in Section F). Notably `poll-oem/sungrow.ts:31-36` and `scripts/backfill_sungrow_history.py:22-25` contain a real customer's Sungrow email & plaintext password `[REDACTED]`.
- **Potential Business Impact:** Unauthorized third-party access to all 5 OEM cloud platforms, telemetry exfiltration, OEM rate-limit lockouts, or remote inverter control.
- **Recommended Remediation:** Move all credentials strictly into Supabase Edge Function Secrets / backend environment variables (removing hardcoded fallbacks), and rotate all 5 OEM credential sets + the Sungrow customer password with explicit coordination so live polling is uninterrupted.
- **Fix Status:** **Pending Approval & Coordinated Rotation** (not altered unilaterally per Section 6 & 7 rules to avoid interrupting live OEM polling).

---

### HIGH Findings

#### HIGH-01: Six `SECURITY DEFINER` Data & Mutation RPCs Bypass RLS with `PUBLIC`/`anon` `EXECUTE`
- **Severity:** HIGH
- **Affected Component:** Database RPCs
- **Exact Location:** Live in production (`pg_proc` verified): `get_recent_string_telemetry` (`0034`), `get_string_30d_baselines` (`0032`), `get_string_7d_shadow_dips` (`0032`), `refresh_string_30d_baselines` (`0032`), `backfill_inverter_daily_telemetry` (`0033`), `get_telemetry_analytics` (`scripts/fix_analytics_rpc.py`, missing `SET search_path`).
- **Safe Verification Steps:** Read-only unauthenticated `anon` calls to `/rest/v1/rpc/get_recent_string_telemetry` and `/rest/v1/rpc/get_string_30d_baselines` returned `HTTP 200` with live customer string telemetry and baselines. `backfill_inverter_daily_telemetry` and `refresh_string_30d_baselines` also allow `anon` write/corruption mutations via `ON CONFLICT DO UPDATE`.
- **Fix Status:** **Pending Production Approval** — Drafted in `0035_pre_launch_security_hardening.sql` Section 3 (revokes `PUBLIC`/`anon`, locks mutation RPCs strictly to `service_role`, adds internal tenant checks to read RPCs, adds `SET search_path = public`).

#### HIGH-02: Client-Tamperable Cookie RBAC, Incomplete Client Route Blocklist & Fail-Open Middleware
- **Severity:** HIGH
- **Affected Component:** Next.js Middleware & Dashboard Server Pages
- **Exact Location:** `frontend/middleware.ts:45-83`, `frontend/lib/supabase/middleware.ts:47-66`, `frontend/app/(dashboard)/dashboard/page.tsx:50`, `settings/page.tsx:20`, `users/page.tsx:31`, `onboarding/page.tsx:29`, `contracts/page.tsx:34`, `reports/page.tsx:52`.
- **Description:** Middleware relied on the client-writable `user-role` cookie, failed open on catch, and only blocked `client` from `/`, `/dashboard`, `/senior-technician` (leaving `/users`, `/contracts`, `/sites`, `/diagnostics`, etc. exposed). `dashboard/page.tsx` never redirected `client`; `settings/page.tsx` never blocked `technician`; 4 admin pages queried with `createServiceClient()` without per-org `epc_admin` isolation.
- **Fix Status:** **Fixed Locally** — Middleware now queries authoritative `profiles.role` from DB, fails closed (`401`/`503` for APIs, `/login` for pages), strictly restricts `client` to `/client/*` & `/settings`, and all 6 server pages enforce server-side role and per-org isolation.

#### HIGH-03: Public `solar-uploads` Bucket World-Listable by `anon`, Unrestricted MIME/Size, Path Traversal & Stored XSS
- **Severity:** HIGH
- **Affected Component:** Supabase Storage (`solar-uploads`) & Upload/Evidence Components
- **Exact Location:** Live `storage.buckets` (`public: true`, `file_size_limit: null`, `allowed_mime_types: null`), live `storage.objects` policies (`"Public access to solar-uploads"`, `"Authenticated users can view cleaning photos"`), `tickets/[id]/page.tsx:192,473`, `service-requests/[id]/page.tsx:281`, `senior-technician/issues/[id]/page.tsx:474`, `cleaning-photo-uploader.tsx:81`, `lib/photo-evidence.ts:11-66`, `lib/offline-sync.ts:216`.
- **Safe Verification Steps:** Unauthenticated `POST /storage/v1/object/list/solar-uploads` returned `HTTP 200` enumerating top-level folders (`cleaning`, `tickets`, etc.). Evidence viewers rendered raw unvalidated `href={url}` (`javascript:` Stored XSS), and ticket/WO uploaders used raw `file.name` without MIME/size validation.
- **Fix Status:** **Application Layer Fixed Locally; Storage Bucket/Policy Fix Drafted in `0035`** — Added `validateImageUploadFile()` (10 MB max, raster-only MIME allowlist, UUID-only paths, `upsert: false`) and strict `isSafeEvidenceUrl()` scheme filtering across `photo-evidence.ts`, `tickets/[id]`, `service-requests/[id]`, `senior-technician/issues/[id]`, `cleaning-photo-uploader.tsx`, and `offline-sync.ts`. Migration `0035` Section 8 sets bucket limits/MIME allowlist and drops world-listable `SELECT` policies.

#### HIGH-04: Arbitrary Cross-Tenant Ticket Closure, Cleaning Acknowledgment & Telemetry Exfiltration
- **Severity:** HIGH
- **Affected Component:** Next.js API Routes
- **Exact Location:** `frontend/app/api/tickets/internet-ack/route.ts`, `frontend/app/api/cleaning/acknowledge/route.ts`, `frontend/app/api/diagnostics/string-history/route.ts`, `frontend/app/api/onboarding/route.ts`.
- **Description:** Any authenticated user (including client/tech/demo) could close arbitrary tickets via `internet-ack`, forge acknowledgments/society approvals across any org via `cleaning/acknowledge`, or dump 30 days of string telemetry for any inverter via `diagnostics/string-history`. Demo Admin could enumerate all production clients/sites/serials via `onboarding`.
- **Fix Status:** **Fixed Locally** (pending deployment).

#### HIGH-05: Privilege Escalation via User-Modifiable `user_metadata.is_demo` & Role Fallback + Raw Token Exposure
- **Severity:** HIGH
- **Affected Component:** Auth & Demo APIs
- **Exact Location:** `frontend/app/api/auth/login/route.ts:188-193`, `frontend/app/api/demo/switch-role/route.ts:52-61,90-91`, `frontend/app/api/demo/reset/route.ts:19-28`.
- **Description:** Trusted Supabase user-writable `user.user_metadata.is_demo` and `user_metadata.role` (defaulting missing profiles to `epc_admin`). `switch-role` also leaked raw `access_token` and `refresh_token` in JSON.
- **Fix Status:** **Fixed Locally** — Now verifies demo membership exclusively via DB `profiles.org_id === DEMO_ORG_ID`, fails closed (`403`) on missing profiles, and delivers sessions exclusively via hardened cookies.

#### HIGH-06: Fail-Open Cron & Backend Sync Auth + Wildcard FastAPI CORS with Credentials
- **Severity:** HIGH
- **Affected Component:** Vercel Cron Routes & Python FastAPI Backend
- **Exact Location:** `frontend/app/api/cron/poll-oem/route.ts:12-19`, `cron/verify-resolutions/route.ts:11-18`, `cron/check-cleaning/route.ts:7-10`, `backend/server.py:97-167`.
- **Description:** Cron routes and FastAPI `POST /api/sync` permitted unauthenticated execution whenever `CRON_SECRET` was unset, accepted `?secret=` in URLs, and used non-constant-time comparison. FastAPI `/api/status` had zero auth and defaulted `CORSMiddleware` to `allow_origins=['*']` with `allow_credentials=True`.
- **Fix Status:** **Fixed Locally** — All 3 cron routes use fail-closed constant-time `verifyCronSecret()`; FastAPI uses fail-closed `hmac.compare_digest` on `/api/sync` & `/api/status` and restricts default CORS origin to `https://app.solarassist.co.in`.

#### HIGH-07: PostgREST Filter Injection & Null `org_id` Fail-Open Pattern
- **Severity:** HIGH
- **Affected Component:** Next.js API Routes
- **Exact Location:** `api/inventory/route.ts:69`, `api/routes/optimize/route.ts:71,87`, `api/auth/login/route.ts:125`; null `org_id` fail-open in `directors-view`, `senior-technician/*`, `cleaning/log`, `contracts`, `client/visit-requests`, `technical-visits`, plus hardcoded prod org UUID fallbacks across 12 routes.
- **Fix Status:** **Fixed Locally** — Added `sanitizePostgrestSearch()`, `isValidUuid()`, fail-closed `requireAuth()` on null staff `org_id`, and removed hardcoded prod org fallbacks from all hardened routes.

#### HIGH-08: Missing Role Checks on Financial/Inventory RLS Tables & Weak `work_orders` Technician Immutability Guard
- **Severity:** HIGH
- **Affected Component:** Database RLS & Triggers
- **Exact Location:** `0020` (`contracts`, `sla_policies`, `billing_invoices`, `inventory_items`, `inventory_transactions`), `0027` (`client_notice_reads` missing `org_id` for `epc_admin`), `0028` (`user_notifications` cross-org `recipient_id` spoofing + `work_orders` review columns unprotected by `0015_tighten` trigger).
- **Fix Status:** **Pending Production Approval** — Drafted in `0035_pre_launch_security_hardening.sql` Sections 6 & 7.

#### HIGH-09: Hardcoded Default User Password Embedded in Client JavaScript Bundle
- **Severity:** HIGH
- **Affected Component:** Frontend Bundle & Admin User Provisioning
- **Exact Location:** `frontend/components/users/users-manager.tsx:134,151,248,294,744,904`, `api/users/route.ts:123,275`, `api/technicians/route.ts:80`.
- **Description:** A single hardcoded default password (`Sola...[REDACTED]`) was pre-filled in client JS for all user creations and password resets, and echoed back in API JSON.
- **Fix Status:** **Fixed Locally** — Replaced with cryptographically random 12-character temporary password generator (`window.crypto.getRandomValues`), minimum 8-char server-side enforcement, and removed plaintext password echo from `/api/users` JSON response.

#### HIGH-10: SSRF & OEM Credential Exfiltration Risk via Unvalidated `oem_integrations.config.api_url`
- **Severity:** HIGH
- **Affected Component:** OEM Sync Engines (`poll-oem/sync.ts` & `backend/sync_service.py`)
- **Exact Location:** `frontend/supabase/functions/poll-oem/sync.ts:668,677,699,711,726`, `backend/sync_service.py:100,105,123,134,149`.
- **Description:** Database-stored `config.api_url` values are fetched directly with OEM secrets attached without validating HTTPS or allowlisting official OEM hostnames.
- **Recommended Remediation:** Allowlist official OEM domains (`api.soliscloud.com`, `solaros.festonsev.com`, `openapi.growatt.com`, `gateway.isolarcloud.com.hk`, `api.suryalogix.com`) before sending OEM auth headers.
- **Fix Status:** **Pending Approval** (deferred to avoid touching live OEM sync code without dedicated OEM staging validation per Section 7).

#### HIGH-11: Critical & High Dependency Vulnerabilities (`npm audit` & Python `requirements.txt`)
- **Severity:** HIGH (2 CRITICAL, 12 HIGH in `npm audit`)
- **Affected Component:** Frontend & Backend Dependencies
- **Exact Location:** `frontend/package.json` (`next` `15.5.26` → CRITICAL SSG/ISR cache poisoning fixed in `15.5.31`, `cross-spawn` CRITICAL Windows cmd injection, `postcss`, `sharp`, `ws`, `zod`, `js-yaml`, `serialize-javascript` via `next-pwa`), `backend/requirements.txt` (`python-jose>=3.3.0` CVEs, `fastapi==0.110.1`, EOL `python:3.9-slim` in `backend/Dockerfile`).
- **Recommended Remediation:** Upgrade `next` from `15.5.26` to `15.5.31+` (non-breaking minor patch) and run `npm audit fix` (without `--force`) in a test build; replace `python-jose` with `pyjwt` (already installed) and upgrade `backend/Dockerfile` to `python:3.12-slim` with a non-root `USER`.
- **Fix Status:** **Pending Approval** (deferred to avoid breaking PWA/Next build without full QA verification per Section 10).

---

### MEDIUM Findings

#### MED-01: Missing Security Headers, Permissive Image Proxy (`hostname: "**"`) & Global CORS Observation
- **Severity:** MEDIUM
- **Location:** `frontend/next.config.mjs:29,35-45`; live `https://app.solarassist.co.in/`.
- **Description:** Live app was missing `Content-Security-Policy`, `Referrer-Policy`, and `Permissions-Policy`; `/_next/image` allowed proxying arbitrary external HTTPS hosts (`hostname: "**"`).
- **Fix Status:** **Fixed Locally** in `frontend/next.config.mjs` (restricted `remotePatterns` to `*.supabase.co` & `app.solarassist.co.in`; added HSTS, CSP, `Referrer-Policy`, `Permissions-Policy`, `X-DNS-Prefetch-Control`).

#### MED-02: Missing Auth Rate Limiting & Missing Current-Password Check / Demo Lockout on `/api/auth/change-password`
- **Severity:** MEDIUM
- **Location:** `frontend/app/api/auth/login/route.ts`, `frontend/app/api/auth/change-password/route.ts`.
- **Fix Status:** **Fixed Locally** — Added rate limiting on both endpoints, blocked demo accounts from overwriting shared demo passwords, raised min length to 8 chars, and added `currentPassword` verification when supplied.

#### MED-03: Unauthenticated Alert Automation Endpoint (`/api/automation/process-alert`) & Missing Role Check on `/api/routes/optimize`
- **Severity:** MEDIUM
- **Location:** `frontend/app/api/automation/process-alert/route.ts`, `frontend/app/api/routes/optimize/route.ts`.
- **Fix Status:** **Fixed Locally** — Both now require `super_admin`/`epc_admin`/`senior_technician` and verify org ownership.

#### MED-04: Email HTML Injection in Resend Alert Templates
- **Severity:** MEDIUM
- **Location:** `frontend/lib/integrations/resend/index.ts:39-60`.
- **Fix Status:** **Fixed Locally** — Escaped all dynamic values via `escapeHtml()` and validated `appUrl` with `isSafeHttpUrl()`; verified by automated test.

#### MED-05: Open Self-Registration Enabled in Supabase Auth (`disable_signup: false`)
- **Severity:** MEDIUM
- **Location:** Live Supabase Auth settings (`GET /auth/v1/settings` returned `"disable_signup": false`).
- **Description:** Solar Assist is an invite/admin-provisioned B2B SaaS platform, yet anyone can self-register an authenticated account directly against Supabase Auth API.
- **Recommended Remediation:** Disable public signups (`disable_signup: true`) in Supabase Dashboard → Authentication → Providers → Email, and verify Site URL / Redirect URLs are restricted strictly to `https://app.solarassist.co.in/**`.
- **Fix Status:** **Pending Production Configuration Approval.**

#### MED-06: Offline Queue & Cached Route Persistence Across Sign-Out on Shared Devices
- **Severity:** MEDIUM
- **Location:** `frontend/components/shell.tsx:213-221` vs `frontend/lib/offline-sync.ts`.
- **Fix Status:** **Fixed Locally** — `signOut()` now clears `solarassist_offline_queue_v1` and `solarassist_cached_today_route_v1`.

#### MED-07: Missing `SET search_path = public` on `trg_update_site_cleaning_state()` & Unbounded `sites_tech_update`
- **Severity:** MEDIUM
- **Location:** `0029_cleaning_attempt_status.sql:8-41`, `0021:39-45`.
- **Fix Status:** `search_path` fix drafted in `0035_pre_launch_security_hardening.sql`. Column-level guard for `sites_tech_update` recommended as follow-up if field technicians still write directly to `sites` via client SDK.

#### MED-08: Unbounded Batch Insert in `/api/sites/batch` & Cross-Tenant FK Linking in `/api/sites/batch` & `/api/onboarding`
- **Severity:** MEDIUM
- **Location:** `frontend/app/api/sites/batch/route.ts`, `frontend/app/api/onboarding/route.ts`.
- **Fix Status:** **Fixed Locally** — Capped batch insert at 100 sites and validated `cleaning_location_id` org ownership.

---

### LOW Findings

#### LOW-01: Committed Customer Topology Dumps & Hardcoded Production Username Alias List
- **Severity:** LOW
- **Location:** `audit_output.txt`, `raw_inverter_detail.json`, `frontend/app/api/auth/login/route.ts:17-98`.
- **Recommended Remediation:** Remove `audit_output.txt`, `raw_inverter_detail.json`, and root one-off scripts (`fix_schema.py`, `fix_sites_rls.py`, `fix_cleaning_logs_schema.py`, `solis_strings.py`) from the repository and migrate username aliases to DB.
- **Fix Status:** **Pending Approval.**

#### LOW-02: Raw Database / Backend Error Message Disclosure in API 4xx/5xx Responses
- **Severity:** LOW
- **Location:** Multiple Next.js API routes & `poll-oem/index.ts`.
- **Fix Status:** **Fixed Locally** across all 23 hardened API routes and `poll-oem/index.ts` (detailed errors logged server-side only; generic safe messages returned to clients).

#### LOW-03: Hardcoded Production Supabase URL Fallback in Dev/Staging Helpers & Debug `test_telemetry_analytics` RPC
- **Severity:** LOW
- **Location:** `frontend/lib/supabase/{client,server,middleware}.ts`; live `public.test_telemetry_analytics` function.
- **Fix Status:** `test_telemetry_analytics` dropped in migration `0035`; recommend removing `PROD_URL`/`PROD_ANON_KEY` fallback outside prod once all Vercel environments verify env vars.

#### LOW-04: Plaintext SolarOS Token Cache File & Root Docker Container in Python Backend
- **Severity:** LOW
- **Location:** `backend/adapters/feston.py:108`, `backend/Dockerfile:1,32`.
- **Fix Status:** **Pending Approval.**

---

## D. Multi-Tenant Security Results

### 1. Live Production Read-Only Isolation & Anon Exposure Verification (All 40 Tables + 16 RPCs)

| Verification Target | Method (Strictly Read-Only) | Expected | Actual (Pre-Migration `0035`) | Verdict |
|---|---|---|---|---|
| 35 of 40 public tables (`sites`, `organizations`, `profiles`, `inverters`, `strings`, `alerts`, `tickets`, `cleaning_logs`, `contracts`, `billing_invoices`, `oem_integrations`, `inventory_items`, `work_orders`, etc.) | Unauthenticated `anon` REST `GET ?limit=2` | `0 rows` / Denied | `HTTP 200 -> 0 rows` (note: `telemetry`/`string_telemetry` timed out `57014` scanning RLS) | PASS (read-side for `anon`) |
| `public.sync_runs` | Unauthenticated `anon` REST `GET ?limit=2` | `0 rows` / Denied | `HTTP 200 -> 2 rows EXPOSED` (`rowsecurity = false`) | **FAIL (Fixed in `0035`)** |
| `public.ticket_activity` | Unauthenticated `anon` REST `GET ?limit=2` | `0 rows` / Denied | `HTTP 200 -> 2 rows EXPOSED` (legacy `"Allow all..."` policy) | **FAIL (Fixed in `0035`)** |
| `public.monthly_report_records` | Unauthenticated `anon` REST `GET ?limit=2` | `0 rows` / Denied | `HTTP 200 -> 2 rows EXPOSED` (legacy `qual: true` `ALL` policy) | **FAIL (Fixed in `0035`)** |
| `rpc/exec_sql`, `rpc/exec_sql_query`, `rpc/exec_query` | Unauthenticated `anon` `POST` (`SELECT current_user`) | `401`/`403`/`404` | **`HTTP 200 [{"current_user":"postgres"}]`** | **CRITICAL FAIL (Fixed in `0035`)** |
| `rpc/get_recent_string_telemetry`, `rpc/get_string_30d_baselines` | Unauthenticated `anon` `POST` | `401`/`403` | **`HTTP 200` returning live telemetry/baselines** | **HIGH FAIL (Fixed in `0035`)** |
| `storage/v1/object/list/solar-uploads` | Unauthenticated `anon` `POST` | `401`/`403` / empty | **`HTTP 200` listing bucket folders (`cleaning`, `tickets`, ...)** | **HIGH FAIL (Fixed in `0035`)** |
| 16 tables with `WITH CHECK (true)` (`oem_integrations`, `strings`, `technician_team_members`, etc.) | Live `pg_policies` inspection | Strict tenant+role `WITH CHECK` | `with_check: "true"` on `roles: ["public"]` | **CRITICAL FAIL (Fixed in `0035`)** |

### 2. Application-Level Multi-Tenant Isolation Verification (Post-Hardening Local Tests)
- **Automated Negative Tests (`frontend/scripts/test-security-hardening.ts`):**
  - Org A `epc_admin` accessing Org B → **DENIED (PASS)**
  - Demo Org (`DEMO_ORG_ID`) `epc_admin` accessing Prod Org A → **DENIED (PASS)**
  - Prod `super_admin` crossing into `DEMO_ORG_ID` → **DENIED (PASS)**
  - Null `org_id` staff accessing any org → **DENIED (PASS)**
  - Client A accessing Client B's site sharing EPC `org_id` → **DENIED (PASS)**
  - Demo Client accessing Prod site → **DENIED (PASS)**
- **Required Staging Validation Before Launch:** Once migration `0035` and the hardened frontend are deployed to Staging, execute all 10 live cross-tenant tests from Section 2 of the audit checklist using dedicated Org A and Org B staging test accounts.

---

## E. Authentication and RBAC Results

| Control Area | Finding | Status |
|---|---|---|
| **Login & Credential Resolution** | Hardcoded `service_role` key, `ilike` wildcard injection, missing rate limit, trusted `user_metadata.role` with `"epc_admin"` fallback, trusted `user_metadata.is_demo`. | **Fixed Locally** (`api/auth/login/route.ts`) |
| **Demo Role Switching & Reset** | Trusted client-modifiable `user_metadata.is_demo`, leaked raw `access_token`/`refresh_token` in JSON, hardcoded `service_role` key in `reset`. | **Fixed Locally** (`api/demo/{switch-role,reset}/route.ts`) |
| **Password Change** | No demo account block, 6-char min, no rate limit, no `currentPassword` verification. | **Fixed Locally** (`api/auth/change-password/route.ts`) |
| **Middleware & Page RBAC** | Trusted client-writable `user-role` cookie; failed open on error; `client` only blocked on 3 routes; `dashboard/page.tsx` & `settings/page.tsx` missed role checks; `/client/**` leaked all prod sites to non-client users. | **Fixed Locally** (`middleware.ts`, `lib/supabase/middleware.ts`, dashboard & client pages) |
| **Database Role Integrity** | `profiles` `profile_self_update` allows self-escalation to `super_admin`; `work_orders` technician trigger missed `0028` review columns; financial/inventory tables lacked role checks. | **Drafted in `0035`** (pending approval) |
| **Supabase Auth Config** | Live `/auth/v1/settings`: `disable_signup: false`, `mailer_autoconfirm: false`, `anonymous_users: false`. | **Action Required:** Set `disable_signup: true` & lock Redirect URLs to `https://app.solarassist.co.in/**` |
| **Open Redirects** | Audited all `window.location`, `router.push`, `NextResponse.redirect` calls across `frontend/`. | **PASS** — No user-controlled open redirects found |

---

## F. Secrets and Credentials Exposure Summary (All Values Redacted)

| Secret / Credential Type | Exposure Scope (Exact Files) | Action Required |
|---|---|---|
| **Supabase Production `service_role` JWT** (`ylnmjvgnjootrkywbcsj`) | **Fixed locally in:** `frontend/app/api/auth/login/route.ts`, `frontend/app/api/demo/reset/route.ts`. **Still in repo/history:** `scripts/backfill_growatt_history.py:21`, `scripts/backfill_solis_complete_production.py:19`, `scripts/backfill_sungrow_history.py:18`, `scripts/sync_suryalogix_live.py:12`, `scripts/verify_growatt_production.py:13` + Git history. | **IMMEDIATE ROTATION** in Supabase Dashboard + update Vercel/Edge env vars + clean `scripts/` + scrub Git history. |
| **SolisCloud API Key & Secret** | `solis_strings.py:13-14`, `backend/sync_service.py:98-99`, `scripts/backfill_solis_complete_production.py:21-22`, `frontend/scripts/seed.ts:314-315` | Rotate SolisCloud API credentials & move strictly to env secrets. |
| **Sungrow iSolarCloud Keys + Customer Plaintext Password** | `frontend/supabase/functions/poll-oem/sungrow.ts:31-36`, `scripts/backfill_sungrow_history.py:22-25`, `backend/sync_service.py:131-133`, `backend/adapters/sungrow.py:18-20`, `poll-oem/sync.ts:708-710`, `frontend/lib/integrations/sungrow/index.ts:4-5` | **IMMEDIATE:** Rotate Sungrow customer password & App/Secret keys; move to Edge/backend secrets. |
| **Feston / SolarOS App ID & Secret** | `backend/sync_service.py:103-104`, `backend/adapters/feston.py:89-90`, `poll-oem/feston.ts:66-67`, `poll-oem/sync.ts:675-676`, `tests/test_feston_*.py` | Rotate SolarOS credentials & move strictly to env secrets. |
| **Growatt OpenAPI Token** | `backend/sync_service.py:148`, `backend/adapters/growatt.py:57`, `poll-oem/growatt.ts:236`, `poll-oem/sync.ts:727`, `frontend/lib/integrations/growatt/index.ts:8`, `scripts/backfill_growatt_history.py:25` | Rotate Growatt token & move strictly to env secrets. |
| **Suryalogix Secret & 3 Plant Tokens** | `backend/sync_service.py:122`, `backend/adapters/suryalogix.py:18-38`, `poll-oem/suryalogix.ts:18-49`, `poll-oem/sync.ts:698,747`, `frontend/lib/integrations/suryalogix/index.ts:4`, `scripts/backfill_suryalogix_daily_history.py`, `scripts/sync_suryalogix_live.py` | Rotate Suryalogix tokens/secret & move strictly to env secrets. |
| **Hardcoded Default Password** | **Fixed locally in:** `users-manager.tsx`, `api/users/route.ts`, `api/technicians/route.ts`. **Remaining:** `frontend/lib/demo-seed.ts:4` (move to `process.env.DEMO_PASSWORD`), test/seed scripts. | Set `DEMO_PASSWORD` env var; force password resets for any production accounts still using the old default password. |
| **Public `NEXT_PUBLIC_` Check** | Verified only `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` exist in frontend client bundles. | **PASS** — No `NEXT_PUBLIC_` secrets detected. |

---

## G. Infrastructure and Deployment Security

- **Live Production HTTP Headers (`https://app.solarassist.co.in/`):**
  - Present: `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`.
  - Weaknesses: `Access-Control-Allow-Origin: *` observed on response; missing `Content-Security-Policy`, `Referrer-Policy`, `Permissions-Policy`. *(Headers hardened locally in `frontend/next.config.mjs`.)*
- **Vercel Deployment & Cron (`vercel.json`, `frontend/vercel.json`):**
  - Confirm `CRON_SECRET` (≥32 random chars) and `SUPABASE_SERVICE_ROLE_KEY` are configured in Vercel Production environment variables ONLY (never expose production secrets to Preview deployments).
  - Confirm `vercel.json` cron invocations automatically pass `Authorization: Bearer <CRON_SECRET>` (Vercel's native behavior when `CRON_SECRET` is set).
- **Dependency Audit (`npm audit` on `frontend/`):**
  - **33 vulnerabilities:** `2 critical` (`next` <=15.5.31, `cross-spawn`), `12 high` (`postcss`, `sharp`, `ws`, `zod`, `js-yaml`, `fast-uri`, `browserslist`, `brace-expansion`, `source-map-js`, `serialize-javascript` / `workbox-build` via `next-pwa`), `17 moderate`, `2 low`.
  - **Recommended minimal safe patch before launch:** Upgrade `next` to `15.5.31+` and run non-breaking `npm audit fix`.
- **Python Backend (`backend/`):**
  - `backend/Dockerfile` uses EOL `python:3.9-slim` and runs as `root`. Upgrade to `python:3.12-slim` with a non-root user and remove unmaintained `python-jose` from `backend/requirements.txt`.

---

## H. Remediation Performed (Local Working Tree — Not Yet Deployed)

All changes below are strictly application-level, preserve existing functionality, pass `npx tsc --noEmit`, and pass all 24 automated security tests. **Nothing has been pushed or deployed to production.**

1. **New Security Core:** Created `frontend/lib/security/auth-guard.ts` (`requireAuth`, `canAccessOrg`, `applyOrgScope`, `canClientAccessSite`, `canAccessSite`, `isValidUuid`, `sanitizePostgrestSearch`, `isSafeHttpUrl`, `sanitizeHttpUrlList`, `verifyCronSecret`, `escapeHtml`, `checkRateLimit`, `getClientIp`).
2. **Auth, Session & Middleware Hardening:**
   - `frontend/lib/supabase/server.ts` (fail-fast if `SUPABASE_SERVICE_ROLE_KEY` unset)
   - `frontend/lib/supabase/middleware.ts` & `frontend/middleware.ts` (removed `/api/tickets`, `/api/work-orders`, `/api/automation`, `/api/demo` from `PUBLIC_PATHS`; DB-backed `profiles.role` check; fail-closed on errors; strict `client` route allowlist `/client/*` + `/settings`)
   - `frontend/app/api/auth/login/route.ts` (removed hardcoded `service_role` key; added rate limiting; fixed wildcard lookup; removed `user_metadata` trust & `epc_admin` fallback; hardened cookie flags)
   - `frontend/app/api/auth/change-password/route.ts` (blocked demo accounts; added rate limiting, 8-char min, optional `currentPassword` check)
   - `frontend/app/api/demo/reset/route.ts` & `frontend/app/api/demo/switch-role/route.ts` (removed hardcoded `service_role` key; DB-backed `DEMO_ORG_ID` check; removed raw tokens from JSON)
3. **Hardened 23 Next.js API Routes + 6 Null-`org_id` Fixes:**
   - `api/tickets/[id]`, `api/work-orders/[id]`, `api/service-requests/[id]`, `api/automation/process-alert`, `api/reports/monthly`, `api/diagnostics/string-history`, `api/tickets/internet-ack`, `api/technicians`, `api/users`, `api/teams`, `api/onboarding`, `api/contracts`, `api/contracts/invoices`, `api/inventory`, `api/client/visit-requests`, `api/technical-visits`, `api/tickets/create`, `api/technician/delegated/[id]/progress`, `api/cleaning/acknowledge`, `api/cleaning/log`, `api/cleaning/schedule`, `api/routes/optimize`, `api/sites/batch`
   - Closed null-`org_id` fail-open in `api/directors-view` and all 5 `api/senior-technician/*` routes
   - Hardened all 3 cron routes (`api/cron/poll-oem`, `api/cron/verify-resolutions`, `api/cron/check-cleaning`)
4. **Hardened Frontend Pages, Server Actions, XSS Sinks, Uploads & Sign-Out:**
   - `frontend/next.config.mjs` (strict Server Action `allowedOrigins`, restricted `images.remotePatterns`, full CSP/HSTS/Referrer/Permissions security headers)
   - `app/(dashboard)/client/{page,sites/page,sites/[id]/page,reports/page}.tsx` (strict tenant isolation + authenticated/authorized `acknowledgeCleaning` Server Actions)
   - `app/(dashboard)/{dashboard,settings,users,onboarding,contracts,reports}/page.tsx` (role redirects + strict per-org scoping)
   - `lib/photo-evidence.ts`, `lib/offline-sync.ts`, `components/cleaning-photo-uploader.tsx`, `tickets/[id]/page.tsx`, `service-requests/[id]/page.tsx`, `senior-technician/issues/[id]/page.tsx` (strict URL scheme validation blocking `javascript:`/`data:text/html`/`image/svg+xml`, 10 MB upload cap, UUID-only upload paths, `upsert: false`)
   - `components/users/users-manager.tsx` (removed all hardcoded default passwords; uses `crypto.getRandomValues`)
   - `components/shell.tsx` (clears offline `localStorage` caches on sign-out)
   - `lib/integrations/resend/index.ts` (HTML-escaped email templates + URL validation)
5. **Edge Function & Python Backend Hardening (Local Only):**
   - `frontend/supabase/functions/poll-oem/index.ts` (removed unverified `atob()`, `anonKey` bypass, `?secret=`, `*` CORS)
   - `backend/server.py` (fail-closed `hmac.compare_digest` on `/api/sync` and `/api/status`; non-wildcard CORS default)
6. **Additive Database Hardening Migration Proposal (Not Applied):**
   - `frontend/supabase/migrations/0035_pre_launch_security_hardening.sql`
7. **Automated Security Test Suite:**
   - `frontend/scripts/test-security-hardening.ts` (wired as `npm run test:security` in `frontend/package.json`)

---

## I. Outstanding Risks Requiring Explicit Approval Before Launch

| Priority | Action Item | Deployment Implication |
|---|---|---|
| **P0 — Immediate** | Apply `frontend/supabase/migrations/0035_pre_launch_security_hardening.sql` to **Staging**, run cross-tenant tests, then apply to **Production** | Drops `exec_sql`/`exec_sql_query`/`exec_query`, blocks `profiles` self-escalation, locks down 16 `WITH CHECK (true)` tables, `sync_runs`, `ticket_activity`, `monthly_report_records`, `SECURITY DEFINER` RPCs, and `solar-uploads` bucket listing/MIME/size. Direct public image URLs continue working seamlessly. |
| **P0 — Immediate** | Rotate Supabase `service_role` key & all 5 OEM credentials (plus Sungrow customer password); remove hardcoded keys from `scripts/` and scrub Git history | Must update Vercel (`SUPABASE_SERVICE_ROLE_KEY`) and Supabase Edge Function Secrets atomically so OEM polling does not drop a cycle. |
| **P0 — Pre-Launch** | Verify Vercel Production has `SUPABASE_SERVICE_ROLE_KEY` & strong `CRON_SECRET` (≥16 chars), then deploy hardened Next.js app | `createServiceClient()` and cron routes now fail closed if these env vars are missing. |
| **P0 — Pre-Launch** | Verify Supabase `pg_cron` job for `poll-oem` sends `Authorization: Bearer <SERVICE_ROLE_KEY or CRON_SECRET>` before redeploying `poll-oem/index.ts` | Prevents interrupting live 15-minute OEM polling when `anonKey` auth is removed. |
| **P1 — Pre-Launch** | Set `disable_signup: true` in Supabase Auth and lock Auth Site URL / Redirect URLs strictly to `https://app.solarassist.co.in/**` | Prevents arbitrary internet users from self-registering accounts. |
| **P1 — Pre-Launch** | Upgrade `next` (`15.5.26` → `15.5.31+`), run non-breaking `npm audit fix`, and remove `audit_output.txt`, `raw_inverter_detail.json`, and root one-off scripts | Closes CRITICAL Next.js cache poisoning CVE and removes committed customer serial/email dumps. |
| **P2 — Post-Launch** | Add OEM domain allowlist to `poll-oem/sync.ts` & `backend/sync_service.py`; migrate `solar-uploads` from public URLs to private bucket + short-lived signed URLs; upgrade `backend/Dockerfile` to `python:3.12-slim` non-root & replace `python-jose` | Eliminates residual SSRF risk, prevents public URL photo sharing, and modernizes backend container runtime. |

---

## J. Security Test Results

| Test / Verification | Expected Outcome | Actual Outcome | Evidence |
|---|---|---|---|
| `npx tsc --noEmit` (post-hardening) | 0 TypeScript errors | **0 errors (PASS)** | Local CLI run (`exit 0`) |
| Multi-tenant `canAccessOrg` (5 tests: same-org, cross-org, demo→prod, prod→demo, null org) | Same-org allowed; all 4 cross-tenant/null cases denied | **5/5 PASS** | `npm run test:security` |
| Client site isolation `canClientAccessSite` / `canAccessSite` (3 tests) | Own site allowed; sibling client sharing EPC org & demo→prod denied | **3/3 PASS** | `npm run test:security` |
| UUID & PostgREST injection sanitization (2 tests) | Injection payloads rejected / metacharacters stripped | **2/2 PASS** | `npm run test:security` |
| Stored XSS & Email HTML escaping (3 tests) | `javascript:`, `vbscript:`, `data:text/html`, `data:image/svg+xml`, `<script>`, `<img onerror>` blocked/escaped | **3/3 PASS** | `npm run test:security` |
| File upload validation (2 tests) | SVG, HTML, JS, 0-byte, >10MB blocked; valid JPEG/PNG/WebP/HEIC accepted with stripped filename | **2/2 PASS** | `npm run test:security` |
| Cron fail-closed auth & rate limiter (2 tests) | Unset secret, query-only `?secret=`, wrong token rejected; brute-force burst throttled | **2/2 PASS** | `npm run test:security` |
| Static regression guards (7 tests: zero `service_role` JWTs in app/lib, zero hardcoded passwords in client/admin APIs, `next.config.mjs` headers/CSRF, middleware `publicPaths`/fail-closed, `poll-oem` auth, FastAPI auth/CORS, 23 API routes `requireAuth()`) | All 7 invariants hold | **7/7 PASS** | `npm run test:security` (`24 passed, 0 failed`) |
| Live read-only prod DB `anon` probes (40 tables, 16 RPCs, Storage `list()`, Auth settings) | Document exact live production exposure without mutation | Confirmed `exec_sql*`, `sync_runs`, `ticket_activity`, `monthly_report_records`, 2 telemetry RPCs, and `solar-uploads` list exposed prior to `0035` | Read-only catalog & REST audit logs |

---

## K. Launch Recommendation

### **`NOT READY: Critical vulnerabilities remain.`**

**Why:** Although all application-layer Critical and High vulnerabilities have been remediated locally in the codebase and verified (`tsc --noEmit` + `24/24` automated security regression tests passing), **the live production environment is still exposed to Critical vulnerabilities** until the following four gates are completed in sequence:

1. **Apply Migration `0035` (Staging → Verify → Production):** Eliminates unauthenticated `postgres` SQL execution (`exec_sql*`), `profiles` self-escalation to `super_admin`, 16 `WITH CHECK (true)` policies, unauthenticated `sync_runs`/`ticket_activity`/`monthly_report_records`/RPC exposure, and public bucket listing.
2. **Rotate Leaked Credentials:** Rotate the live Supabase `service_role` key and all 5 OEM credentials (including the Sungrow customer password), updating Vercel and Supabase Edge Function secrets cleanly without interrupting polling.
3. **Deploy Hardened Application & Edge Function:** Confirm `SUPABASE_SERVICE_ROLE_KEY` and `CRON_SECRET` are set in Vercel, deploy the hardened Next.js app, verify `pg_cron`'s auth header, and redeploy `poll-oem`.
4. **Lock Auth & Patch `next`:** Set `disable_signup: true` in Supabase Auth, restrict Auth redirect URLs to `https://app.solarassist.co.in/**`, and patch `next` to `15.5.31+`.

Once those 4 gates are executed and verified against Staging/Production, Solar Assist's security posture will move directly to **READY** for multi-tenant customer launch.
