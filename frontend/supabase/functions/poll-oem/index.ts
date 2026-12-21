import { pollAndSyncAll } from "./sync.ts";

const ALLOWED_ORIGIN = Deno.env.get("APP_ORIGIN") || "https://app.solarassist.co.in";

const corsHeaders = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

function timingSafeEqualStr(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("authorization") || "";
    const apiKeyHeader = req.headers.get("apikey") || "";
    const url = new URL(req.url);

    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const cronSecret = Deno.env.get("CRON_SECRET") || "";

    // Strict server-to-server authorization ONLY (constant-time compare against service key or cron secret)
    let isAuthorized = false;

    if (serviceKey && apiKeyHeader && timingSafeEqualStr(apiKeyHeader, serviceKey)) {
      isAuthorized = true;
    }

    if (!isAuthorized && authHeader) {
      const parts = authHeader.trim().split(/\s+/);
      const token = parts.length === 2 && parts[0].toLowerCase() === "bearer" ? parts[1] : "";
      if (token) {
        if (serviceKey && timingSafeEqualStr(token, serviceKey)) {
          isAuthorized = true;
        } else if (cronSecret && cronSecret.length >= 16 && timingSafeEqualStr(token, cronSecret)) {
          isAuthorized = true;
        }
      }
    }

    if (!isAuthorized) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    let triggerSource = "manual";
    let oemFilter: string | null = url.searchParams.get("oem") || url.searchParams.get("oem_filter") || null;

    if (req.method === "POST") {
      try {
        const body = await req.json();
        if (body.trigger_source) triggerSource = String(body.trigger_source).slice(0, 64);
        if (body.oem) oemFilter = String(body.oem).slice(0, 64);
        if (body.oem_filter) oemFilter = String(body.oem_filter).slice(0, 64);
      } catch (_) {
        // Fallback if request body is empty
      }
    } else {
      const sourceParam = url.searchParams.get("trigger_source");
      if (sourceParam) {
        triggerSource = sourceParam.slice(0, 64);
      }
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!supabaseUrl || !supabaseServiceKey) {
      throw new Error("Missing Supabase configuration environment variables.");
    }

    console.log(`Starting sync trigger (Source: ${triggerSource}, OEM Filter: ${oemFilter || "all"})`);

    const syncRes = await pollAndSyncAll(supabaseUrl, supabaseServiceKey, triggerSource, oemFilter);

    return new Response(JSON.stringify({ ok: true, result: syncRes }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err: any) {
    console.error("Edge function trigger error:", err);
    return new Response(JSON.stringify({ error: "Sync execution failed" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
