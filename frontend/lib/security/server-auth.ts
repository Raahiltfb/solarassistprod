import { cache } from "react";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { DEMO_ORG_ID } from "@/lib/demo-seed";
import type { AuthContext } from "@/lib/security/auth-guard";
import type { Profile, Role } from "@/lib/types";

export interface ServerSessionContext {
  profile: Profile;
  ctx: AuthContext;
}

/**
 * Request-scoped (React `cache()`) authentication + profile lookup for Server Components.
 * Deduplicates `auth.getUser()` + `profiles` across layout.tsx and page.tsx within a single
 * HTTP request while preserving strict server-side verification and multi-tenant isolation.
 */
export const getServerSessionContext = cache(async (): Promise<ServerSessionContext | null> => {
  const sb = await createClient();
  const {
    data: { user },
    error: authError,
  } = await sb.auth.getUser();

  if (authError || !user) return null;

  const service = createServiceClient();
  const { data: profile, error: profErr } = await service
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .maybeSingle();

  if (profErr || !profile || !profile.role) return null;

  const role = profile.role as Role;
  const isSuperAdmin = role === "super_admin";
  const orgId: string | null = profile.org_id || null;
  const isDemoOrg = orgId === DEMO_ORG_ID;

  // Fail closed: non-super_admin staff MUST have an org_id assigned
  if (!isSuperAdmin && role !== "client" && !orgId) {
    return null;
  }

  return {
    profile: profile as Profile,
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
});
