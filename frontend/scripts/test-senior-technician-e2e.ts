import fs from "fs";
import path from "path";
import { createClient } from "@supabase/supabase-js";
import { processAlertAutomation } from "../lib/automation/engine";
import { formatClientServiceRequests } from "../lib/client-sanitizer";

const envPath = path.resolve(__dirname, "../.env.local");
const env = Object.fromEntries(
  fs
    .readFileSync(envPath, "utf8")
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("#"))
    .map((l) => {
      const idx = l.indexOf("=");
      return [l.slice(0, idx).trim(), l.slice(idx + 1).trim()];
    })
);

const SUPABASE_URL = env.NEXT_PUBLIC_SUPABASE_URL;
const ANON_KEY = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE_KEY = env.SUPABASE_SERVICE_ROLE_KEY;
const ORG_ID = "ac763745-aed5-469d-9956-459fb00a337e";
const PASSWORD = "SolarAssist@1234";

const service = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function signInAs(username: string) {
  const client = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data, error } = await client.auth.signInWithPassword({
    email: `${username}@solarassist.co.in`,
    password: PASSWORD,
  });
  if (error || !data.user) {
    throw new Error(`Sign-in failed for @${username}: ${error?.message}`);
  }
  return { client, user: data.user };
}

let passed = 0;
let failed = 0;
function assert(cond: boolean, label: string, detail?: string) {
  if (cond) {
    console.log(`✅ [PASS] ${label}`);
    passed++;
  } else {
    console.error(`❌ [FAIL] ${label}${detail ? ` — ${detail}` : ""}`);
    failed++;
  }
}

async function main() {
  const createdAlertIds: string[] = [];
  const createdTicketIds: string[] = [];
  const createdWoIds: string[] = [];

  try {
    // Resolve accounts & one test site
    const [umeshProf, faisalProf, sandeshProf, siteRes] = await Promise.all([
      service.from("profiles").select("*").eq("username", "umesh").single(),
      service.from("profiles").select("*").eq("username", "faisal").single(),
      service.from("profiles").select("*").eq("username", "sandesh").single(),
      service.from("sites").select("id, name, org_id").eq("org_id", ORG_ID).neq("service_tier", "cleaning_only").limit(1).single(),
    ]);

    const umesh = umeshProf.data;
    const faisal = faisalProf.data;
    const sandesh = sandeshProf.data;
    const testSite = siteRes.data;

    if (!umesh || !faisal || !sandesh || !testSite) {
      throw new Error("Missing required test fixtures (umesh, faisal, sandesh, or site)");
    }

    // Scenarios 1–6: Test ALL 5 OEMs auto-route to Senior Technician and NEVER to junior technicians
    const oems = [
      { oem: "solis", code: "TEST_SOLIS_ISO", title: "[TEST] Solis Inverter Isolation Fault", sev: "critical" },
      { oem: "feston", code: "TEST_FESTON_OFF", title: "[TEST] Feston Inverter Communication Loss", sev: "high" },
      { oem: "growatt", code: "TEST_GROWATT_STR", title: "[TEST] Growatt String Underperformance", sev: "high" },
      { oem: "suryalogix", code: "TEST_SURYA_FLT", title: "[TEST] Suryalogix AC Fault Shutdown", sev: "critical" },
      { oem: "sungrow", code: "TEST_SUNGROW_MPPT", title: "[TEST] Sungrow MPPT Abnormality", sev: "medium" },
    ];

    const ticketsByOem: Record<string, string> = {};

    for (const item of oems) {
      const { data: alertRow, error: aErr } = await service
        .from("alerts")
        .insert({
          org_id: ORG_ID,
          site_id: testSite.id,
          code: item.code,
          alarm_code: item.code,
          title: item.title,
          description: `Automated verification alert for ${item.oem}`,
          severity: item.sev,
          status: "open",
          oem: item.oem,
          requires_technician: true,
          triggered_at: new Date().toISOString(),
        })
        .select("*")
        .single();

      if (aErr || !alertRow) throw new Error(`Alert insert failed for ${item.oem}: ${aErr?.message}`);
      createdAlertIds.push(alertRow.id);

      const res = await processAlertAutomation(alertRow.id, service);
      if (res.ticket_id) {
        createdTicketIds.push(res.ticket_id);
        ticketsByOem[item.oem] = res.ticket_id;
      }

      const { data: ticketRow } = await service
        .from("tickets")
        .select("*")
        .eq("id", res.ticket_id)
        .single();

      assert(
        Boolean(
          res.ticket_id &&
            res.work_order_id === null &&
            ticketRow?.senior_owner_id === umesh.id &&
            ticketRow?.assignee_id === umesh.id &&
            ticketRow?.delegated_technician_id === null
        ),
        `OEM Routing (${item.oem.toUpperCase()}): Auto-assigned to Senior Tech Umesh, NO junior tech auto-assigned`,
        `ticket=${res.ticket_id}, wo=${res.work_order_id}, senior=${ticketRow?.senior_owner_id}, delegated=${ticketRow?.delegated_technician_id}`
      );
    }

    // Verify zero work orders were auto-created for any of the 5 test tickets
    const { data: autoWos } = await service
      .from("work_orders")
      .select("id")
      .in("ticket_id", createdTicketIds);
    assert(
      (autoWos || []).length === 0,
      "Scenario 6: Zero site technicians auto-dispatched across all 5 OEM alerts"
    );

    // Scenario 7: Senior Technician fleet monitoring & string data read access (RLS-enforced as @umesh)
    const { client: umeshSb } = await signInAs("umesh");
    const [uSites, uInvs, uStrings, uAlerts, uTickets] = await Promise.all([
      umeshSb.from("sites").select("id").limit(5),
      umeshSb.from("inverters").select("id").limit(5),
      umeshSb.from("strings").select("id").limit(5),
      umeshSb.from("alerts").select("id").limit(5),
      umeshSb.from("tickets").select("id").in("id", createdTicketIds),
    ]);
    assert(
      (uSites.data?.length || 0) > 0 &&
        (uInvs.data?.length || 0) > 0 &&
        (uStrings.data?.length || 0) > 0 &&
        (uAlerts.data?.length || 0) > 0 &&
        (uTickets.data?.length || 0) === 5,
      "Scenario 7: Senior Technician (@umesh) can read org sites, inverters, strings, alerts, and full troubleshooting queue"
    );

    // Scenario 8: Senior Technician cleaning read-only enforcement at DB RLS/Trigger level
    const [uCleanRead, uCleanLogIns, uCleanLocIns, uCleanWoIns] = await Promise.all([
      umeshSb.from("cleaning_logs").select("id").limit(3),
      umeshSb.from("cleaning_logs").insert({ site_id: testSite.id, remarks: "Should be blocked" }),
      umeshSb.from("cleaning_locations").insert({ org_id: ORG_ID, name: "Blocked Test Loc", address: "N/A" }),
      umeshSb.from("work_orders").insert({
        org_id: ORG_ID,
        site_id: testSite.id,
        title: "Blocked Cleaning WO",
        type: "cleaning",
        status: "scheduled",
      }),
    ]);
    assert(
      !uCleanRead.error && Boolean(uCleanLogIns.error) && Boolean(uCleanLocIns.error) && Boolean(uCleanWoIns.error),
      "Scenario 8: Senior Technician can READ cleaning logs but is BLOCKED by DB RLS from creating cleaning logs, locations, or cleaning work orders",
      `readErr=${uCleanRead.error?.message}, logErr=${uCleanLogIns.error?.message}, locErr=${uCleanLocIns.error?.message}, woErr=${uCleanWoIns.error?.message}`
    );

    // Scenario 9: Senior Technician manually delegates Solis ticket to junior tech Faisal while retaining ownership
    const solisTicketId = ticketsByOem["solis"];
    const festonTicketId = ticketsByOem["feston"];

    const { error: delTickErr } = await umeshSb
      .from("tickets")
      .update({
        delegated_technician_id: faisal.id,
        delegated_by: umesh.id,
        delegated_at: new Date().toISOString(),
        delegation_instructions: "Inspect DC isolator and measure string Voc.",
        delegation_reason: "Site requires physical inspection",
        expected_visit_date: new Date().toISOString().slice(0, 10),
        requires_physical_inspection: true,
        status: "in_progress",
        troubleshooting_stage: "delegated",
      })
      .eq("id", solisTicketId);

    const { data: delWo, error: delWoErr } = await umeshSb
      .from("work_orders")
      .insert({
        org_id: ORG_ID,
        site_id: testSite.id,
        ticket_id: solisTicketId,
        technician_id: faisal.id,
        delegated_by: umesh.id,
        delegation_instructions: "Inspect DC isolator and measure string Voc.",
        created_by: umesh.id,
        title: "[Delegated] Inspect DC isolator",
        type: "inspection",
        status: "scheduled",
        scheduled_date: new Date().toISOString().slice(0, 10),
      })
      .select("*")
      .single();

    if (delWo?.id) createdWoIds.push(delWo.id);

    const { data: postDelTicket } = await service.from("tickets").select("*").eq("id", solisTicketId).single();
    assert(
      !delTickErr &&
        !delWoErr &&
        Boolean(delWo?.id) &&
        postDelTicket?.senior_owner_id === umesh.id &&
        postDelTicket?.delegated_technician_id === faisal.id,
      "Scenario 9: Senior Tech delegates Solis ticket to Faisal while preserving Senior Tech as issue owner",
      `tickErr=${delTickErr?.message}, woErr=${delWoErr?.message}`
    );

    // Scenarios 10, 11, 12: Junior Technician (@faisal) visibility, evidence submission, and close/reassign blocks
    const { client: faisalSb } = await signInAs("faisal");
    const [fOwnTicket, fOtherTicket, fOwnWo] = await Promise.all([
      faisalSb.from("tickets").select("id, delegation_instructions").eq("id", solisTicketId),
      faisalSb.from("tickets").select("id").eq("id", festonTicketId),
      faisalSb.from("work_orders").select("id, status").eq("id", delWo.id),
    ]);
    assert(
      (fOwnTicket.data?.length || 0) === 1 &&
        (fOtherTicket.data?.length || 0) === 0 &&
        (fOwnWo.data?.length || 0) === 1,
      "Scenario 10: Junior Tech (@faisal) sees ONLY his delegated issue and CANNOT see global troubleshooting queue",
      `ownT=${fOwnTicket.data?.length}, otherT=${fOtherTicket.data?.length}, ownWo=${fOwnWo.data?.length}`
    );

    // Scenario 12: Junior tech CANNOT close/resolve underlying technical ticket OR reassign work order
    const [fTryClose, fTryReassign] = await Promise.all([
      faisalSb.from("tickets").update({ status: "resolved" }).eq("id", solisTicketId),
      faisalSb.from("work_orders").update({ technician_id: sandesh.id }).eq("id", delWo.id),
    ]);
    assert(
      Boolean(fTryClose.error) && Boolean(fTryReassign.error),
      "Scenario 12: DB guards BLOCK junior tech from closing technical ticket or reassigning work order",
      `closeErr=${fTryClose.error?.message}, reassignErr=${fTryReassign.error?.message}`
    );

    // Scenario 11: Junior tech submits findings, photos, measurements -> ticket stays in_progress (awaiting_senior_review)
    const { error: fSubWoErr } = await faisalSb
      .from("work_orders")
      .update({
        status: "completed",
        completed_at: new Date().toISOString(),
        submitted_for_review_at: new Date().toISOString(),
        execution_findings: "DC isolator found tripped; reset and verified Voc 620V.",
        measurements_json: { "DC Voltage (V)": "620V", "String Current (A)": "8.2A" },
        equipment_observations: "Inverter green LED steady.",
        evidence_photos: ["https://ylnmjvgnjootrkywbcsj.supabase.co/storage/v1/object/public/solar-uploads/test-proof.jpg"],
      })
      .eq("id", delWo.id);

    const { error: fSubTickErr } = await faisalSb
      .from("tickets")
      .update({
        status: "in_progress",
        troubleshooting_stage: "awaiting_senior_review",
        after_photo_url: "https://ylnmjvgnjootrkywbcsj.supabase.co/storage/v1/object/public/solar-uploads/test-proof.jpg",
      })
      .eq("id", solisTicketId);

    const { data: reviewTicket } = await service.from("tickets").select("status, troubleshooting_stage").eq("id", solisTicketId).single();
    assert(
      !fSubWoErr && !fSubTickErr && reviewTicket?.status === "in_progress" && reviewTicket?.troubleshooting_stage === "awaiting_senior_review",
      "Scenario 11 & 13: Junior tech submits findings & photo; ticket stays IN_PROGRESS and transitions to AWAITING_SENIOR_REVIEW",
      `woErr=${fSubWoErr?.message}, tickErr=${fSubTickErr?.message}, stage=${reviewTicket?.troubleshooting_stage}`
    );

    // Scenario 14 + Safeguard: False physical resolution blocked on ticket without physical visit, allowed on verified ticket
    const { error: falsePhysErr } = await umeshSb
      .from("tickets")
      .update({ status: "resolved", resolution_mode: "physically_resolved" })
      .eq("id", festonTicketId);

    const { error: validPhysErr } = await umeshSb
      .from("tickets")
      .update({
        status: "resolved",
        troubleshooting_stage: "resolved",
        resolution_mode: "physically_resolved",
        verified_by: umesh.id,
        verified_at: new Date().toISOString(),
        resolved_at: new Date().toISOString(),
      })
      .eq("id", solisTicketId);

    assert(
      Boolean(falsePhysErr) && !validPhysErr,
      "Scenario 14: False physical resolution BLOCKED without site visit; Senior Tech verification succeeds with completed visit evidence",
      `falseErr=${falsePhysErr?.message}, validErr=${validPhysErr?.message}`
    );

    // Scenario 15 & 16: Existing cleaning teams, Admin & Super Admin logins intact
    const [teamsRes, raahilSignIn, prajwalSignIn, siddharthSignIn] = await Promise.all([
      service.from("technician_teams").select("id, name").eq("is_active", true),
      signInAs("raahil"),
      signInAs("prajwal"),
      signInAs("siddharth"),
    ]);
    assert(
      (teamsRes.data?.length || 0) >= 4 &&
        Boolean(raahilSignIn.user.id) &&
        Boolean(prajwalSignIn.user.id) &&
        Boolean(siddharthSignIn.user.id),
      "Scenario 15 & 16: Cleaning teams intact and @raahil (Super Admin), @prajwal (Admin), @siddharth (Admin) logins verified"
    );

    // Scenario 17: Existing OEM integrations intact
    const { data: oemsActive } = await service.from("oem_integrations").select("provider, is_active").eq("is_active", true);
    assert(
      (oemsActive?.length || 0) >= 1,
      `Scenario 17: Production OEM integrations untouched (${(oemsActive || []).map((o) => o.provider).join(", ")})`
    );

    // Scenario 18: Tenant boundary check — Client cannot see org troubleshooting tickets from other sites
    const { client: clientSb } = await signInAs("anoopam");
    const { data: clientTickets } = await clientSb
      .from("tickets")
      .select("id, site_id")
      .in("id", createdTicketIds);
    const { data: anoopamSites } = await service.from("sites").select("id").eq("client_id", (await clientSb.auth.getUser()).data.user?.id);
    const anoopamSiteIds = new Set((anoopamSites || []).map((s) => s.id));
    const clientLeaked = (clientTickets || []).some((t) => !anoopamSiteIds.has(t.site_id));
    assert(
      !clientLeaked,
      "Scenario 18: Tenant/client isolation strictly enforced — client cannot read other sites' technical tickets"
    );

    // Scenario 19: Legacy auto-dispatched non-cleaning WO guard (DB trigger strips junior technician when delegated_by & created_by are null)
    const { data: legacyWo } = await service
      .from("work_orders")
      .insert({
        org_id: ORG_ID,
        site_id: testSite.id,
        ticket_id: festonTicketId,
        technician_id: faisal.id,
        title: "[TEST] Legacy Auto-Dispatched WO",
        type: "alarm_investigation",
        status: "scheduled",
      })
      .select("*")
      .single();
    if (legacyWo?.id) createdWoIds.push(legacyWo.id);
    assert(
      Boolean(legacyWo?.id && legacyWo.technician_id === null && legacyWo.status === "draft"),
      "Scenario 19: DB trigger blocks legacy automated non-cleaning WO from assigning junior technician",
      `tech=${legacyWo?.technician_id}, status=${legacyWo?.status}`
    );

    // Scenario 20: Client Portal sanitizer reflects Senior Tech diagnosis, review, remote vs physical resolution accurately
    const sitesMap = new Map([[testSite.id, testSite]]);
    const clientReqs = formatClientServiceRequests(
      [
        {
          id: "t-diag",
          site_id: testSite.id,
          title: "Inverter Fault",
          status: "in_progress",
          assignee_id: umesh.id,
          senior_owner_id: umesh.id,
          troubleshooting_stage: "diagnosing",
          created_at: new Date().toISOString(),
        },
        {
          id: "t-rev",
          site_id: testSite.id,
          title: "String Disconnect",
          status: "in_progress",
          senior_owner_id: umesh.id,
          delegated_technician_id: faisal.id,
          troubleshooting_stage: "awaiting_senior_review",
          created_at: new Date().toISOString(),
        },
        {
          id: "t-rem",
          site_id: testSite.id,
          title: "Comm Glitch",
          status: "resolved",
          resolution_mode: "remote_resolved",
          verification_notes: "Remote inverter communication restored and verified.",
          created_at: new Date().toISOString(),
          resolved_at: new Date().toISOString(),
        },
        {
          id: "t-phys",
          site_id: testSite.id,
          title: "DC Switch Trip",
          status: "resolved",
          resolution_mode: "physically_resolved",
          verification_notes: "DC isolator reset on site and output verified.",
          created_at: new Date().toISOString(),
          resolved_at: new Date().toISOString(),
        },
      ],
      [
        {
          id: "wo-phys",
          ticket_id: "t-phys",
          status: "completed",
          evidence_photos: ["https://example.com/proof.jpg"],
        },
      ],
      sitesMap
    );
    const byId = new Map(clientReqs.map((r) => [r.id, r]));
    assert(
      byId.get("t-diag")?.statusLabel === "Under Engineering Diagnosis" &&
        byId.get("t-rev")?.statusLabel === "Work Completed · Engineering Review" &&
        byId.get("t-rem")?.statusLabel === "Resolved Remotely & Verified" &&
        byId.get("t-phys")?.statusLabel === "Physically Resolved & Verified" &&
        byId.get("t-phys")?.afterPhotoUrl === "https://example.com/proof.jpg",
      "Scenario 20: Client Portal accurately displays Senior Tech diagnosis, review, remote resolution, and verified physical resolution with photos",
      `labels=${JSON.stringify({
        diag: byId.get("t-diag")?.statusLabel,
        rev: byId.get("t-rev")?.statusLabel,
        rem: byId.get("t-rem")?.statusLabel,
        phys: byId.get("t-phys")?.statusLabel,
      })}`
    );

    await Promise.all([
      umeshSb.auth.signOut(),
      faisalSb.auth.signOut(),
      raahilSignIn.client.auth.signOut(),
      prajwalSignIn.client.auth.signOut(),
      siddharthSignIn.client.auth.signOut(),
      clientSb.auth.signOut(),
    ]);
  } finally {
    // Clean up all synthetic test records so production stays 100% spotless
    if (createdWoIds.length > 0) {
      await service.from("work_orders").delete().in("id", createdWoIds);
    }
    if (createdTicketIds.length > 0) {
      await service.from("user_notifications").delete().in("ticket_id", createdTicketIds);
      await service.from("ticket_activity").delete().in("ticket_id", createdTicketIds);
      await service.from("tickets").delete().in("id", createdTicketIds);
    }
    if (createdAlertIds.length > 0) {
      await service.from("alerts").delete().in("id", createdAlertIds);
    }
    console.log(`\nCleaned up ${createdAlertIds.length} test alerts, ${createdTicketIds.length} test tickets, ${createdWoIds.length} test WOs.`);
  }

  console.log(`\n==================================================`);
  console.log(`SENIOR TECHNICIAN E2E SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log(`==================================================`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("Test runner fatal error:", err);
  process.exit(1);
});
