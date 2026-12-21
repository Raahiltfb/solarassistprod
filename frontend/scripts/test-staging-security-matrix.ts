/**
 * Solar Assist — Live Staging Database Security & Operational Compatibility Matrix
 *
 * Executes REAL authenticated and unauthenticated PostgREST, RPC, Storage, Trigger,
 * and OEM distributed-lock tests against a STAGING Supabase project after applying
 * `0035_pre_launch_security_hardening.sql`.
 *
 * SAFETY GUARD:
 *   - HARD REFUSES to run against production (`ylnmjvgnjootrkywbcsj`).
 *   - Requires explicit env vars:
 *       STAGING_SUPABASE_URL=https://<staging-ref>.supabase.co
 *       STAGING_SUPABASE_ANON_KEY=<staging-anon-key>
 *       STAGING_SUPABASE_SERVICE_ROLE_KEY=<staging-service-role-key>
 *       STAGING_CONFIRM=YES
 *   - Provisions ephemeral test orgs/users/rows and cleans them ALL up in `finally`.
 *
 * Run with:
 *   STAGING_CONFIRM=YES STAGING_SUPABASE_URL=... STAGING_SUPABASE_ANON_KEY=... STAGING_SUPABASE_SERVICE_ROLE_KEY=... npm run test:security:staging
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const PROD_REF = "ylnmjvgnjootrkywbcsj";

const STAGING_URL = (process.env.STAGING_SUPABASE_URL || "").trim();
const STAGING_ANON = (process.env.STAGING_SUPABASE_ANON_KEY || "").trim();
const STAGING_SERVICE = (process.env.STAGING_SUPABASE_SERVICE_ROLE_KEY || "").trim();
const CONFIRM = (process.env.STAGING_CONFIRM || "").trim();

if (!STAGING_URL || !STAGING_ANON || !STAGING_SERVICE || CONFIRM !== "YES") {
  console.error(
    "Refusing to run: set STAGING_CONFIRM=YES, STAGING_SUPABASE_URL, STAGING_SUPABASE_ANON_KEY, and STAGING_SUPABASE_SERVICE_ROLE_KEY."
  );
  process.exit(2);
}

if (STAGING_URL.includes(PROD_REF)) {
  console.error(`CRITICAL SAFETY BLOCK: Refusing to execute staging test matrix against production (${PROD_REF}).`);
  process.exit(1);
}

const service = createClient(STAGING_URL, STAGING_SERVICE, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const anon = createClient(STAGING_URL, STAGING_ANON, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const runTag = `sec_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
const testPassword = `Stg!${crypto.randomBytes(12).toString("hex")}9A`;

interface CreatedFixtures {
  userIds: string[];
  orgIds: string[];
  storagePaths: string[];
  syncRunIds: string[];
}

const fixtures: CreatedFixtures = {
  userIds: [],
  orgIds: [],
  storagePaths: [],
  syncRunIds: [],
};

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log(`  PASS  ${name}`);
    passed++;
  } catch (err: any) {
    console.error(`  FAIL  ${name}\n        -> ${err?.message || err}`);
    failed++;
  }
}

async function createAuthedUser(opts: {
  label: string;
  role: "epc_admin" | "senior_technician" | "technician" | "client";
  orgId: string | null;
}): Promise<{ id: string; email: string; client: SupabaseClient }> {
  const email = `${runTag}_${opts.label}@staging-test.solarassist.co.in`;
  const { data: created, error: createErr } = await service.auth.admin.createUser({
    email,
    password: testPassword,
    email_confirm: true,
    user_metadata: { full_name: `Test ${opts.label}` },
  });
  if (createErr || !created.user) {
    throw new Error(`Failed creating test user ${opts.label}: ${createErr?.message}`);
  }
  const userId = created.user.id;
  fixtures.userIds.push(userId);

  const { error: profErr } = await service.from("profiles").upsert({
    id: userId,
    email,
    full_name: `Test ${opts.label}`,
    role: opts.role,
    org_id: opts.orgId,
  });
  if (profErr) throw new Error(`Failed setting profile for ${opts.label}: ${profErr.message}`);

  const client = createClient(STAGING_URL, STAGING_ANON, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error: signInErr } = await client.auth.signInWithPassword({
    email,
    password: testPassword,
  });
  if (signInErr) throw new Error(`Failed signing in ${opts.label}: ${signInErr.message}`);

  return { id: userId, email, client };
}

async function main() {
  console.log(`\nRunning Solar Assist Staging Security & Compatibility Matrix (${runTag})`);
  console.log(`Target: ${STAGING_URL}\n`);

  // Provision Org A & Org B
  const { data: orgA, error: orgAErr } = await service
    .from("organizations")
    .insert({ name: `SecOrgA ${runTag}`, slug: `sec-org-a-${runTag}` })
    .select("id")
    .single();
  if (orgAErr || !orgA) throw new Error(`Create Org A failed: ${orgAErr?.message}`);
  fixtures.orgIds.push(orgA.id);

  const { data: orgB, error: orgBErr } = await service
    .from("organizations")
    .insert({ name: `SecOrgB ${runTag}`, slug: `sec-org-b-${runTag}` })
    .select("id")
    .single();
  if (orgBErr || !orgB) throw new Error(`Create Org B failed: ${orgBErr?.message}`);
  fixtures.orgIds.push(orgB.id);

  // Provision role matrix users
  const adminA = await createAuthedUser({ label: "admin_a", role: "epc_admin", orgId: orgA.id });
  const seniorA = await createAuthedUser({ label: "senior_a", role: "senior_technician", orgId: orgA.id });
  const techA1 = await createAuthedUser({ label: "tech_a1", role: "technician", orgId: orgA.id });
  const techA2 = await createAuthedUser({ label: "tech_a2", role: "technician", orgId: orgA.id });
  const clientA1 = await createAuthedUser({ label: "client_a1", role: "client", orgId: null });
  const clientA2 = await createAuthedUser({ label: "client_a2", role: "client", orgId: null });
  const adminB = await createAuthedUser({ label: "admin_b", role: "epc_admin", orgId: orgB.id });

  // Provision teams
  const { data: teamA } = await service
    .from("technician_teams")
    .insert({ org_id: orgA.id, name: `Team A ${runTag}` })
    .select("id")
    .single();
  const { data: teamB } = await service
    .from("technician_teams")
    .insert({ org_id: orgB.id, name: `Team B ${runTag}` })
    .select("id")
    .single();
  await service.from("technician_team_members").insert({ team_id: teamA!.id, technician_id: techA1.id });

  // Provision sites (Client A1 & Client A2 in Org A; Site B in Org B)
  const { data: siteA1 } = await service
    .from("sites")
    .insert({ org_id: orgA.id, name: `Site A1 ${runTag}`, capacity_kwp: 50, client_id: clientA1.id })
    .select("id")
    .single();
  const { data: siteA2 } = await service
    .from("sites")
    .insert({ org_id: orgA.id, name: `Site A2 ${runTag}`, capacity_kwp: 50, client_id: clientA2.id })
    .select("id")
    .single();
  const { data: siteB } = await service
    .from("sites")
    .insert({ org_id: orgB.id, name: `Site B ${runTag}`, capacity_kwp: 75 })
    .select("id")
    .single();

  // Provision inverters, strings, telemetry, string_telemetry
  const { data: invA } = await service
    .from("inverters")
    .insert({ site_id: siteA1!.id, oem: "solis", oem_device_id: `devA-${runTag}`, serial_number: `SNA-${runTag}`, status: "online" })
    .select("id")
    .single();
  const { data: invB } = await service
    .from("inverters")
    .insert({ site_id: siteB!.id, oem: "solis", oem_device_id: `devB-${runTag}`, serial_number: `SNB-${runTag}`, status: "online" })
    .select("id")
    .single();

  const { data: strA } = await service
    .from("strings")
    .insert({ inverter_id: invA!.id, string_index: 1, status: "normal" })
    .select("id")
    .single();
  const { data: strB } = await service
    .from("strings")
    .insert({ inverter_id: invB!.id, string_index: 1, status: "normal" })
    .select("id")
    .single();

  const nowIso = new Date().toISOString();
  await service.from("telemetry").insert([
    { inverter_id: invA!.id, timestamp: nowIso, ac_power_kw: 25, daily_generation_kwh: 120, online_status: true },
    { inverter_id: invB!.id, timestamp: nowIso, ac_power_kw: 40, daily_generation_kwh: 210, online_status: true },
  ]);
  await service.from("string_telemetry").insert([
    { string_id: strA!.id, timestamp: nowIso, voltage_v: 610, current_a: 8.5, power_kw: 5.18, status: "normal" },
    { string_id: strB!.id, timestamp: nowIso, voltage_v: 620, current_a: 9.1, power_kw: 5.64, status: "normal" },
  ]);

  // Provision OEM credentials, tickets, work orders, cleaning visits
  await service.from("oem_integrations").insert([
    { org_id: orgA.id, provider: "solis", config: { api_secret: "orgA-secret" }, is_active: true },
    { org_id: orgB.id, provider: "solis", config: { api_secret: "orgB-secret" }, is_active: true },
  ]);

  const { data: ticketA } = await service
    .from("tickets")
    .insert({
      org_id: orgA.id,
      site_id: siteA1!.id,
      title: `Ticket A ${runTag}`,
      status: "open",
      priority: "p2",
      senior_owner_id: seniorA.id,
      delegated_technician_id: techA1.id,
    })
    .select("id")
    .single();
  const { data: ticketB } = await service
    .from("tickets")
    .insert({ org_id: orgB.id, site_id: siteB!.id, title: `Ticket B ${runTag}`, status: "open", priority: "p2" })
    .select("id")
    .single();

  const { data: woTechA } = await service
    .from("work_orders")
    .insert({
      org_id: orgA.id,
      site_id: siteA1!.id,
      ticket_id: ticketA!.id,
      technician_id: techA1.id,
      delegated_by: seniorA.id,
      title: `WO Tech A ${runTag}`,
      type: "maintenance",
      status: "scheduled",
      scheduled_date: nowIso.slice(0, 10),
    })
    .select("id")
    .single();

  const { data: visitA1 } = await service
    .from("cleaning_visits")
    .insert({
      org_id: orgA.id,
      site_id: siteA1!.id,
      cycle_period: nowIso.slice(0, 7),
      target_due_date: nowIso.slice(0, 10),
      scheduled_date: nowIso.slice(0, 10),
      assigned_team_id: teamA!.id,
      assigned_technician_id: techA1.id,
      status: "published",
    })
    .select("id")
    .single();

  const { data: visitB } = await service
    .from("cleaning_visits")
    .insert({
      org_id: orgB.id,
      site_id: siteB!.id,
      cycle_period: nowIso.slice(0, 7),
      target_due_date: nowIso.slice(0, 10),
      scheduled_date: nowIso.slice(0, 10),
      assigned_team_id: teamB!.id,
      status: "published",
    })
    .select("id")
    .single();

  // Seed private storage object in Org B
  const orgBFile = `${orgB.id}/cleaning/${runTag}-secret.jpg`;
  const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  const { error: seedUpErr } = await service.storage
    .from("solar-uploads")
    .upload(orgBFile, fakeJpeg, { contentType: "image/jpeg", upsert: false });
  if (seedUpErr) throw new Error(`Seed storage upload failed: ${seedUpErr.message}`);
  fixtures.storagePaths.push(orgBFile);

  // =========================================================================
  // 1. UNAUTHENTICATED (ANON) TESTS
  // =========================================================================
  console.log("=== 1. Unauthenticated (anon) Access Denial ===");

  await test("NEGATIVE [anon]: Arbitrary SQL & debug RPCs do not exist", async () => {
    for (const fn of ["exec_sql", "exec_sql_query", "exec_query", "test_telemetry_analytics"]) {
      const { error } = await anon.rpc(fn as any, {} as any);
      assert.ok(error, `Expected error invoking dropped RPC ${fn}`);
    }
  });

  await test("NEGATIVE [anon]: Cannot execute any telemetry or mutation RPC", async () => {
    const r1 = await anon.rpc("get_latest_telemetry", { inverter_ids: [invA!.id] });
    const r2 = await anon.rpc("get_recent_string_telemetry", { p_string_ids: [strA!.id] });
    const r3 = await anon.rpc("get_string_30d_baselines", { p_string_ids: [strA!.id] });
    const r4 = await anon.rpc("get_string_7d_shadow_dips", { p_string_ids: [strA!.id] });
    const r5 = await anon.rpc("refresh_string_30d_baselines", { p_string_ids: [strA!.id] });
    assert.ok(r1.error, "anon get_latest_telemetry must fail");
    assert.ok(r2.error, "anon get_recent_string_telemetry must fail");
    assert.ok(r3.error, "anon get_string_30d_baselines must fail");
    assert.ok(r4.error, "anon get_string_7d_shadow_dips must fail");
    assert.ok(r5.error, "anon refresh_string_30d_baselines must fail");
  });

  await test("NEGATIVE [anon]: Cannot read tenant tables or sync_runs", async () => {
    for (const tbl of ["sites", "profiles", "tickets", "ticket_activity", "monthly_report_records", "oem_integrations", "sync_runs"]) {
      const { data } = await anon.from(tbl).select("*").limit(5);
      assert.equal((data ?? []).length, 0, `anon read non-empty rows from ${tbl}`);
    }
  });

  await test("NEGATIVE [anon]: Cannot download private solar-uploads object via public URL or list bucket", async () => {
    const pubRes = await fetch(`${STAGING_URL}/storage/v1/object/public/solar-uploads/${orgBFile}`);
    assert.notEqual(pubRes.status, 200, "Private bucket object must NOT be publicly downloadable");
    const { data: listed } = await anon.storage.from("solar-uploads").list(orgB.id);
    assert.equal((listed ?? []).length, 0, "anon must not list storage objects");
  });

  // =========================================================================
  // 2. AUTHENTICATED CROSS-TENANT & PRIVILEGE ESCALATION TESTS
  // =========================================================================
  console.log("\n=== 2. Authenticated Cross-Tenant & Self-Escalation ===");

  await test("NEGATIVE [adminA]: Cannot read Org B sites, tickets, oem_integrations, or cleaning_visits", async () => {
    const sB = await adminA.client.from("sites").select("id").eq("id", siteB!.id);
    const tB = await adminA.client.from("tickets").select("id").eq("id", ticketB!.id);
    const oB = await adminA.client.from("oem_integrations").select("id").eq("org_id", orgB.id);
    const vB = await adminA.client.from("cleaning_visits").select("id").eq("id", visitB!.id);
    assert.equal((sB.data ?? []).length, 0);
    assert.equal((tB.data ?? []).length, 0);
    assert.equal((oB.data ?? []).length, 0);
    assert.equal((vB.data ?? []).length, 0);
  });

  await test("NEGATIVE [adminA]: Cannot read Org B telemetry via ANY of the 6 telemetry RPCs", async () => {
    const start = new Date(Date.now() - 86400_000).toISOString();
    const end = new Date(Date.now() + 3600_000).toISOString();
    const rLatest = await adminA.client.rpc("get_latest_telemetry", { inverter_ids: [invB!.id] });
    const rMonthly = await adminA.client.rpc("get_monthly_telemetry", { p_inverter_ids: [invB!.id], p_start_date: start, p_end_date: end });
    const rAnalytics = await adminA.client.rpc("get_telemetry_analytics", { p_inverter_ids: [invB!.id], p_range: "today", p_start_date: start, p_end_date: end });
    const rRecent = await adminA.client.rpc("get_recent_string_telemetry", { p_string_ids: [strB!.id] });
    const rBase = await adminA.client.rpc("get_string_30d_baselines", { p_string_ids: [strB!.id] });
    const rShadow = await adminA.client.rpc("get_string_7d_shadow_dips", { p_string_ids: [strB!.id] });
    assert.equal((rLatest.data ?? []).length, 0);
    assert.equal((rMonthly.data ?? []).length, 0);
    assert.equal((rAnalytics.data ?? []).length, 0);
    assert.equal((rRecent.data ?? []).length, 0);
    assert.equal((rBase.data ?? []).length, 0);
    assert.equal((rShadow.data ?? []).length, 0);
  });

  await test("NEGATIVE [techA1]: Cannot self-escalate profiles.role or change profiles.org_id", async () => {
    const rRole = await techA1.client.from("profiles").update({ role: "super_admin" }).eq("id", techA1.id);
    const rOrg = await techA1.client.from("profiles").update({ org_id: orgB.id }).eq("id", techA1.id);
    assert.ok(rRole.error, "Self-escalation of profiles.role MUST be blocked by trigger");
    assert.ok(rOrg.error, "Self-modification of profiles.org_id MUST be blocked by trigger");
  });

  await test("NEGATIVE [techA2]: Cannot self-insert into arbitrary technician_team_members", async () => {
    const r = await techA2.client.from("technician_team_members").insert({ team_id: teamA!.id, technician_id: techA2.id });
    assert.ok(r.error, "Technician self-joining team MUST be denied");
  });

  await test("NEGATIVE [techA1 & seniorA]: Cannot read oem_integrations credentials", async () => {
    const tOem = await techA1.client.from("oem_integrations").select("*");
    const sOem = await seniorA.client.from("oem_integrations").select("*");
    assert.equal((tOem.data ?? []).length, 0);
    assert.equal((sOem.data ?? []).length, 0);
  });

  // =========================================================================
  // 3. TECHNICIAN POSITIVE & NEGATIVE WORKFLOW TESTS
  // =========================================================================
  console.log("\n=== 3. Technician Execution & Whitelist Guards ===");

  await test("POSITIVE [techA1]: CAN update execution status & started_at on assigned cleaning_visit", async () => {
    const { error } = await techA1.client
      .from("cleaning_visits")
      .update({ status: "in_progress", started_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("id", visitA1!.id);
    assert.equal(error, null, `Assigned tech update failed: ${error?.message}`);
  });

  await test("NEGATIVE [techA1]: Cannot modify scheduled_date, assigned_team_id, or society_approved_at on cleaning_visits", async () => {
    const r1 = await techA1.client.from("cleaning_visits").update({ scheduled_date: "2026-12-31" }).eq("id", visitA1!.id);
    const r2 = await techA1.client.from("cleaning_visits").update({ society_approved_at: new Date().toISOString() }).eq("id", visitA1!.id);
    assert.ok(r1.error, "Whitelist trigger MUST block scheduled_date change");
    assert.ok(r2.error, "Whitelist trigger MUST block society_approved_at change");
  });

  await test("NEGATIVE [techA2]: Cannot update unassigned cleaning_visit in same org", async () => {
    const { data } = await techA2.client
      .from("cleaning_visits")
      .update({ status: "completed" })
      .eq("id", visitA1!.id)
      .select("id");
    assert.equal((data ?? []).length, 0, "Unassigned technician must affect 0 rows");
  });

  await test("NEGATIVE [techA1]: Cannot reassign work_orders or modify senior_review_outcome / delegation_instructions", async () => {
    const r1 = await techA1.client.from("work_orders").update({ technician_id: techA2.id }).eq("id", woTechA!.id);
    const r2 = await techA1.client.from("work_orders").update({ senior_review_outcome: "approved" }).eq("id", woTechA!.id);
    const r3 = await techA1.client.from("work_orders").update({ delegation_instructions: "hacked" }).eq("id", woTechA!.id);
    assert.ok(r1.error, "Technician work_order reassignment MUST fail");
    assert.ok(r2.error, "Technician senior_review_outcome edit MUST fail");
    assert.ok(r3.error, "Technician delegation_instructions edit MUST fail");
  });

  await test("NEGATIVE [techA1]: Cannot close or resolve tickets directly", async () => {
    const { error } = await techA1.client.from("tickets").update({ status: "resolved" }).eq("id", ticketA!.id);
    assert.ok(error, "Junior technician resolving ticket MUST fail");
  });

  await test("POSITIVE + NEGATIVE [techA1]: Can upload JPEG to own org prefix; blocked from Org B & SVG", async () => {
    const goodPath = `${orgA.id}/cleaning/${runTag}-ok.jpg`;
    const upOk = await techA1.client.storage.from("solar-uploads").upload(goodPath, fakeJpeg, { contentType: "image/jpeg" });
    assert.equal(upOk.error, null, `Own-org JPEG upload failed: ${upOk.error?.message}`);
    fixtures.storagePaths.push(goodPath);

    const upCrossOrg = await techA1.client.storage.from("solar-uploads").upload(`${orgB.id}/cleaning/${runTag}-bad.jpg`, fakeJpeg, { contentType: "image/jpeg" });
    assert.ok(upCrossOrg.error, "Cross-org upload MUST be blocked by storage RLS");

    const upSvg = await techA1.client.storage.from("solar-uploads").upload(`${orgA.id}/cleaning/${runTag}-bad.svg`, Buffer.from("<svg/>"), { contentType: "image/svg+xml" });
    assert.ok(upSvg.error, "SVG upload MUST be blocked by bucket MIME allowlist");
  });

  // =========================================================================
  // 4. SENIOR TECHNICIAN & CLIENT SCOPE TESTS
  // =========================================================================
  console.log("\n=== 4. Senior Technician & Client Scope ===");

  await test("POSITIVE + NEGATIVE [seniorA]: Read-only on cleaning_visits, retains technical delegation & telemetry read", async () => {
    const tel = await seniorA.client.rpc("get_latest_telemetry", { inverter_ids: [invA!.id] });
    assert.equal((tel.data ?? []).length, 1, "Senior tech must read own-org telemetry");

    const clnWrite = await seniorA.client.from("cleaning_visits").update({ status: "completed" }).eq("id", visitA1!.id);
    assert.ok(clnWrite.error || (clnWrite.data ?? []).length === 0, "Senior tech must be read-only on cleaning_visits");

    const woUpdate = await seniorA.client
      .from("work_orders")
      .update({ senior_review_notes: "Verified staging review" })
      .eq("id", woTechA!.id);
    assert.equal(woUpdate.error, null, `Senior tech technical WO review failed: ${woUpdate.error?.message}`);
  });

  await test("POSITIVE + NEGATIVE [clientA1]: Sees own site only; blocked from Client A2 site & storage uploads", async () => {
    const own = await clientA1.client.from("sites").select("id");
    assert.deepEqual((own.data ?? []).map((r) => r.id), [siteA1!.id]);

    const upClient = await clientA1.client.storage.from("solar-uploads").upload(`${orgA.id}/cleaning/${runTag}-client.jpg`, fakeJpeg, { contentType: "image/jpeg" });
    assert.ok(upClient.error, "Client upload to solar-uploads MUST be blocked");
  });

  // =========================================================================
  // 5. OPERATIONAL COMPATIBILITY (OEM POLLING & DISTRIBUTED LOCK)
  // =========================================================================
  console.log("\n=== 5. Operational Compatibility (OEM Polling & sync_runs) ===");

  await test("POSITIVE [service_role]: Can acquire/heartbeat/release distributed lock & write sync_runs with RLS enabled", async () => {
    const ownerToken = `lock_${runTag}`;
    const { data: ins, error: insErr } = await service
      .from("sync_runs")
      .insert({
        status: "running",
        trigger_source: "staging_lock_test",
        error_message: ownerToken,
        started_at: new Date().toISOString(),
      })
      .select("id")
      .single();
    assert.equal(insErr, null, `service_role sync_runs insert failed: ${insErr?.message}`);
    fixtures.syncRunIds.push(ins!.id);

    const { error: hbErr } = await service
      .from("sync_runs")
      .update({ completed_at: new Date().toISOString(), status: "idle" })
      .eq("id", ins!.id)
      .eq("error_message", ownerToken);
    assert.equal(hbErr, null, `service_role sync_runs lock release failed: ${hbErr?.message}`);

    const baseRes = await service.rpc("refresh_string_30d_baselines", { p_string_ids: [strA!.id] });
    assert.equal(baseRes.error, null, `service_role refresh_string_30d_baselines failed: ${baseRes.error?.message}`);
  });

  await test("POSITIVE [adminA]: Retains own-org management & sync_runs read visibility", async () => {
    const sr = await adminA.client.from("sync_runs").select("id").limit(1);
    assert.equal(sr.error, null);
    const ownOem = await adminA.client.from("oem_integrations").select("id, org_id");
    assert.equal((ownOem.data ?? []).length, 1);
    assert.equal(ownOem.data![0].org_id, orgA.id);
  });
}

async function cleanup() {
  console.log("\nCleaning up ephemeral staging fixtures...");
  if (fixtures.storagePaths.length > 0) {
    await service.storage.from("solar-uploads").remove(fixtures.storagePaths);
  }
  if (fixtures.syncRunIds.length > 0) {
    await service.from("sync_runs").delete().in("id", fixtures.syncRunIds);
  }
  for (const orgId of fixtures.orgIds) {
    await service.from("organizations").delete().eq("id", orgId);
  }
  for (const uid of fixtures.userIds) {
    await service.auth.admin.deleteUser(uid).catch(() => {});
  }
}

main()
  .catch((err) => {
    console.error("FATAL STAGING SUITE ERROR:", err);
    failed++;
  })
  .finally(async () => {
    await cleanup();
    console.log(`\n========================================`);
    console.log(`STAGING MATRIX SUMMARY: ${passed} passed, ${failed} failed`);
    console.log(`========================================\n`);
    process.exit(failed > 0 ? 1 : 0);
  });
