"use client";

import { useState, useMemo } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ROLE_LABELS } from "@/lib/permissions";
import { toast } from "sonner";
import {
  Users,
  UserPlus,
  Building2,
  Wrench,
  ShieldCheck,
  Search,
  KeyRound,
  Pencil,
  Trash2,
  Copy,
  Check,
  Eye,
  EyeOff,
  Layers,
} from "lucide-react";

interface UserRecord {
  id: string;
  org_id: string | null;
  username: string | null;
  full_name: string | null;
  role: string;
  base_address?: string | null;
  created_at: string;
}

interface SiteLite {
  id: string;
  name: string;
  location?: string | null;
  service_tier?: string | null;
  client_id?: string | null;
  cleaning_location_id?: string | null;
  capacity_kwp?: number | null;
}

interface LocationLite {
  id: string;
  name: string;
  address?: string | null;
}

interface TeamLite {
  id: string;
  name: string;
  color_code?: string | null;
}

interface UsersManagerProps {
  initialUsers: UserRecord[];
  initialSites: SiteLite[];
  initialLocations: LocationLite[];
  initialTeams: TeamLite[];
  initialTeamMembers: Array<{ team_id: string; technician_id: string }>;
  currentUserId: string;
  currentUserRole?: string;
}

function suggestUsername(fullName: string): string {
  const cleaned = fullName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .split(/\s+/)
    .filter(Boolean);
  if (cleaned.length === 0) return "";
  if (cleaned.length === 1) return cleaned[0].slice(0, 18);
  return cleaned[0].slice(0, 14);
}

export function UsersManager({
  initialUsers,
  initialSites,
  initialLocations,
  initialTeams,
  initialTeamMembers,
  currentUserId,
  currentUserRole = "epc_admin",
}: UsersManagerProps) {
  const isSuperAdmin = currentUserRole === "super_admin";
  const [users, setUsers] = useState<UserRecord[]>(initialUsers);
  const [sites, setSites] = useState<SiteLite[]>(initialSites);
  const [locations] = useState<LocationLite[]>(initialLocations);
  const [teams] = useState<TeamLite[]>(initialTeams);
  const [teamMembers, setTeamMembers] = useState(initialTeamMembers);

  const [roleFilter, setRoleFilter] = useState<"all" | "senior_technician" | "technician" | "client" | "admin">("all");
  const [search, setSearch] = useState("");

  // Create User Dialog
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [showCreatePwd, setShowCreatePwd] = useState(false);
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [siteSearch, setSiteSearch] = useState("");
  function generateTempPassword(): string {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
    const bytes = new Uint8Array(12);
    if (typeof window !== "undefined" && window.crypto?.getRandomValues) {
      window.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  }

  const [createForm, setCreateForm] = useState({
    role: "technician" as "senior_technician" | "technician" | "client" | "epc_admin" | "super_admin",
    full_name: "",
    username: "",
    password: "",
    team_id: "",
    site_ids: [] as string[],
  });

  // Share Credentials Dialog
  const [credentialsModal, setCredentialsModal] = useState<{
    full_name: string;
    username: string;
    password: string;
    role: string;
    siteNames: string[];
  } | null>(null);
  const [copiedCreds, setCopiedCreds] = useState(false);

  // Reset Password Dialog
  const [resetTarget, setResetTarget] = useState<UserRecord | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState("");
  const [savingReset, setSavingReset] = useState(false);

  // Edit User / Username Dialog
  const [editTarget, setEditTarget] = useState<UserRecord | null>(null);
  const [editFullName, setEditFullName] = useState("");
  const [editUsername, setEditUsername] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  // Manage Client Sites Dialog
  const [manageSitesTarget, setManageSitesTarget] = useState<UserRecord | null>(null);
  const [manageSiteIds, setManageSiteIds] = useState<string[]>([]);
  const [manageSiteSearch, setManageSiteSearch] = useState("");
  const [savingSites, setSavingSites] = useState(false);

  const [deletingId, setDeletingId] = useState<string | null>(null);

  async function refreshUsers() {
    try {
      const res = await fetch("/api/users", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      setUsers(data.users ?? []);
      setSites(data.sites ?? []);
      setTeamMembers(data.teamMembers ?? []);
    } catch {
      // ignore transient refresh failure
    }
  }

  // Maps for quick lookup
  const sitesByClientId = useMemo(() => {
    const map = new Map<string, SiteLite[]>();
    for (const s of sites) {
      if (s.client_id) {
        const list = map.get(s.client_id) ?? [];
        list.push(s);
        map.set(s.client_id, list);
      }
    }
    return map;
  }, [sites]);

  const teamByTechId = useMemo(() => {
    const teamMap = new Map(teams.map((t) => [t.id, t]));
    const map = new Map<string, TeamLite>();
    for (const tm of teamMembers) {
      const t = teamMap.get(tm.team_id);
      if (t) map.set(tm.technician_id, t);
    }
    return map;
  }, [teams, teamMembers]);

  const groupMemberIdsMap = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const s of sites) {
      if (s.cleaning_location_id) {
        const list = map.get(s.cleaning_location_id) ?? [];
        list.push(s.id);
        map.set(s.cleaning_location_id, list);
      }
    }
    return map;
  }, [sites]);

  // Counts
  const seniorTechCount = users.filter((u) => u.role === "senior_technician").length;
  const techCount = users.filter((u) => u.role === "technician").length;
  const clientCount = users.filter((u) => u.role === "client").length;
  const adminCount = users.filter((u) => u.role === "epc_admin" || u.role === "super_admin").length;

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter === "senior_technician" && u.role !== "senior_technician") return false;
      if (roleFilter === "technician" && u.role !== "technician") return false;
      if (roleFilter === "client" && u.role !== "client") return false;
      if (roleFilter === "admin" && u.role !== "epc_admin" && u.role !== "super_admin") return false;

      if (!q) return true;
      const assignedSites = sitesByClientId.get(u.id) ?? [];
      return (
        (u.full_name || "").toLowerCase().includes(q) ||
        (u.username || "").toLowerCase().includes(q) ||
        assignedSites.some((s) => s.name.toLowerCase().includes(q))
      );
    });
  }, [users, roleFilter, search, sitesByClientId]);

  function openCreateDialog(defaultRole: "senior_technician" | "technician" | "client" | "epc_admin" | "super_admin") {
    setUsernameTouched(false);
    setSiteSearch("");
    setShowCreatePwd(false);
    setCreateForm({
      role: defaultRole,
      full_name: "",
      username: "",
      password: generateTempPassword(),
      team_id: "",
      site_ids: [],
    });
    setCreateOpen(true);
  }

  function toggleGroupSites(locId: string, selected: string[], setter: (ids: string[]) => void) {
    const memberIds = groupMemberIdsMap.get(locId) ?? [];
    if (memberIds.length === 0) return;
    const allSelected = memberIds.every((id) => selected.includes(id));
    if (allSelected) {
      setter(selected.filter((id) => !memberIds.includes(id)));
    } else {
      setter(Array.from(new Set([...selected, ...memberIds])));
    }
  }

  async function handleCreateUser() {
    if (!createForm.full_name.trim() || !createForm.username.trim()) {
      return toast.error("Please enter full name and username.");
    }
    if (createForm.role === "client" && createForm.site_ids.length === 0) {
      return toast.error("Select at least one site or location group for this client.");
    }

    setCreating(true);
    try {
      const res = await fetch("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: createForm.role,
          full_name: createForm.full_name.trim(),
          username: createForm.username.trim(),
          password: createForm.password.trim(),
          team_id: createForm.team_id || null,
          site_ids: createForm.site_ids,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        return toast.error(data.error || "Failed to create login");
      }

      const assignedNames = sites
        .filter((s) => createForm.site_ids.includes(s.id))
        .map((s) => s.name);

      toast.success(data.message || "Login created!");
      setCreateOpen(false);
      setCopiedCreds(false);
      setCredentialsModal({
        full_name: data.credentials.full_name,
        username: data.credentials.username,
        password: createForm.password.trim(),
        role: data.credentials.role,
        siteNames: assignedNames,
      });
      await refreshUsers();
    } catch (err: any) {
      toast.error(err?.message || "Server error creating user");
    } finally {
      setCreating(false);
    }
  }

  async function handleResetPassword() {
    if (!resetTarget || resetPasswordVal.trim().length < 8) {
      return toast.error("Password must be at least 8 characters.");
    }
    setSavingReset(true);
    try {
      const res = await fetch("/api/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reset_password",
          user_id: resetTarget.id,
          new_password: resetPasswordVal.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) return toast.error(data.error || "Failed to reset password");

      toast.success(`Password updated for ${resetTarget.username || resetTarget.full_name}`);
      const assignedNames = (sitesByClientId.get(resetTarget.id) ?? []).map((s) => s.name);
      const target = resetTarget;
      const newPwd = resetPasswordVal.trim();
      setResetTarget(null);
      setCopiedCreds(false);
      setCredentialsModal({
        full_name: target.full_name || target.username || "User",
        username: target.username || "",
        password: newPwd,
        role: target.role,
        siteNames: assignedNames,
      });
    } catch (err: any) {
      toast.error(err?.message || "Server error");
    } finally {
      setSavingReset(false);
    }
  }

  function openEditUser(user: UserRecord) {
    setEditTarget(user);
    setEditFullName(user.full_name || "");
    setEditUsername(user.username || "");
  }

  async function handleSaveEditUser() {
    if (!editTarget) return;
    const cleanedUsername = editUsername
      .trim()
      .toLowerCase()
      .replace(/@.*$/, "")
      .replace(/[^a-z0-9._-]/g, "");

    if (!cleanedUsername || cleanedUsername.length < 2) {
      return toast.error("Username must be at least 2 characters (letters, numbers, ., _, -).");
    }
    if (editFullName.trim().length < 2) {
      return toast.error("Full name must be at least 2 characters.");
    }

    setSavingEdit(true);
    try {
      const res = await fetch("/api/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_profile",
          user_id: editTarget.id,
          full_name: editFullName.trim(),
          username: cleanedUsername,
        }),
      });
      const data = await res.json();
      if (!res.ok) return toast.error(data.error || "Failed to update user");

      toast.success(data.message || `Updated user "${cleanedUsername}"`);
      setEditTarget(null);
      await refreshUsers();
    } catch (err: any) {
      toast.error(err?.message || "Server error");
    } finally {
      setSavingEdit(false);
    }
  }

  function openManageSites(user: UserRecord) {
    setManageSitesTarget(user);
    setManageSiteIds((sitesByClientId.get(user.id) ?? []).map((s) => s.id));
    setManageSiteSearch("");
  }

  async function handleSaveClientSites() {
    if (!manageSitesTarget) return;
    setSavingSites(true);
    try {
      const res = await fetch("/api/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "assign_sites",
          user_id: manageSitesTarget.id,
          site_ids: manageSiteIds,
        }),
      });
      const data = await res.json();
      if (!res.ok) return toast.error(data.error || "Failed to assign sites");

      toast.success(data.message || "Client sites updated.");
      setManageSitesTarget(null);
      await refreshUsers();
    } catch (err: any) {
      toast.error(err?.message || "Server error");
    } finally {
      setSavingSites(false);
    }
  }

  async function handleDeleteUser(u: UserRecord) {
    if (!confirm(`Remove login for "${u.full_name || u.username}" (${u.username})? They will no longer be able to sign in.`)) {
      return;
    }
    setDeletingId(u.id);
    try {
      const res = await fetch(`/api/users?id=${encodeURIComponent(u.id)}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) return toast.error(data.error || "Failed to remove user");
      toast.success(`Removed ${u.full_name || u.username}`);
      await refreshUsers();
    } catch (err: any) {
      toast.error(err?.message || "Server error");
    } finally {
      setDeletingId(null);
    }
  }

  function copyCredentials() {
    if (!credentialsModal) return;
    const portalUrl =
      typeof window !== "undefined" ? `${window.location.origin}/login` : "https://solarassist.co.in/login";
    const lines = [
      `Solar Assist Login — ${credentialsModal.full_name}`,
      `Portal: ${portalUrl}`,
      `Username: ${credentialsModal.username}`,
      `Password: ${credentialsModal.password}`,
    ];
    if (credentialsModal.siteNames.length > 0) {
      lines.push(`Sites: ${credentialsModal.siteNames.slice(0, 5).join(", ")}${credentialsModal.siteNames.length > 5 ? ` (+${credentialsModal.siteNames.length - 5} more)` : ""}`);
    }
    navigator.clipboard.writeText(lines.join("\n"));
    setCopiedCreds(true);
    toast.success("Login details copied — ready to paste into WhatsApp!");
  }

  const filteredCreateSites = useMemo(() => {
    const q = siteSearch.trim().toLowerCase();
    if (!q) return sites;
    return sites.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.location || "").toLowerCase().includes(q)
    );
  }, [sites, siteSearch]);

  const filteredManageSites = useMemo(() => {
    const q = manageSiteSearch.trim().toLowerCase();
    if (!q) return sites;
    return sites.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.location || "").toLowerCase().includes(q)
    );
  }, [sites, manageSiteSearch]);

  return (
    <div className="space-y-6">
      {/* Header & Quick Create Actions */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-display font-semibold">Users &amp; Logins</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Create and manage technician and client portal logins, site access, and passwords.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isSuperAdmin && (
            <Button
              onClick={() => openCreateDialog("epc_admin")}
              variant="outline"
              className="gap-2 text-xs border-amber-500/40 text-amber-700 dark:text-amber-400 hover:bg-amber-500/10"
            >
              <ShieldCheck className="h-4 w-4" /> Add Admin
            </Button>
          )}
          <Button
            onClick={() => openCreateDialog("senior_technician")}
            variant="outline"
            className="gap-2 text-xs border-indigo-500/40 text-indigo-700 dark:text-indigo-400 hover:bg-indigo-500/10"
          >
            <UserPlus className="h-4 w-4" /> Add Senior Technician
          </Button>
          <Button onClick={() => openCreateDialog("technician")} className="gap-2 text-xs">
            <Wrench className="h-4 w-4" /> Add Technician
          </Button>
          <Button
            onClick={() => openCreateDialog("client")}
            variant="outline"
            className="gap-2 text-xs border-primary/40 text-primary hover:bg-primary/5"
          >
            <Building2 className="h-4 w-4" /> Add Client
          </Button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="border shadow-sm">
          <CardContent className="p-4 flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <Users className="h-5 w-5" />
            </div>
            <div>
              <div className="text-2xl font-bold font-mono">{users.length}</div>
              <div className="text-xs text-muted-foreground">Total Logins</div>
            </div>
          </CardContent>
        </Card>
        <Card className="border shadow-sm">
          <CardContent className="p-4 flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <Wrench className="h-5 w-5" />
            </div>
            <div>
              <div className="text-2xl font-bold font-mono">{techCount}</div>
              <div className="text-xs text-muted-foreground">Field Technicians</div>
            </div>
          </CardContent>
        </Card>
        <Card className="border shadow-sm">
          <CardContent className="p-4 flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
              <Building2 className="h-5 w-5" />
            </div>
            <div>
              <div className="text-2xl font-bold font-mono">{clientCount}</div>
              <div className="text-xs text-muted-foreground">Client Portals</div>
            </div>
          </CardContent>
        </Card>
        <Card className="border shadow-sm">
          <CardContent className="p-4 flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <div className="text-2xl font-bold font-mono">{adminCount}</div>
              <div className="text-xs text-muted-foreground">Admins</div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Filter Tabs + Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5 bg-muted/60 p-1 rounded-lg text-xs font-medium">
          {(
            [
              ["all", `All (${users.length})`],
              ["senior_technician", `Senior Techs (${seniorTechCount})`],
              ["technician", `Technicians (${techCount})`],
              ["client", `Clients (${clientCount})`],
              ["admin", `Admins (${adminCount})`],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              onClick={() => setRoleFilter(val)}
              className={`px-3 py-1.5 rounded-md transition-colors ${
                roleFilter === val
                  ? "bg-background text-foreground shadow-sm font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search name, username, or site..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9 h-9 text-xs"
          />
        </div>
      </div>

      {/* Users Table */}
      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Username</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Assigned Access</TableHead>
                <TableHead>Joined</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredUsers.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center py-8 text-xs text-muted-foreground">
                    No matching users found.
                  </TableCell>
                </TableRow>
              ) : (
                filteredUsers.map((u) => {
                  const clientSites = sitesByClientId.get(u.id) ?? [];
                  const techTeam = teamByTechId.get(u.id);
                  const isSelf = u.id === currentUserId;

                  return (
                    <TableRow key={u.id}>
                      <TableCell className="font-medium text-sm">{u.full_name || "—"}</TableCell>
                      <TableCell className="text-xs font-mono text-muted-foreground">
                        {u.username || "—"}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            u.role === "technician"
                              ? "default"
                              : u.role === "client"
                              ? "outline"
                              : "secondary"
                          }
                          className="text-[11px]"
                        >
                          {ROLE_LABELS[u.role as keyof typeof ROLE_LABELS] ?? u.role}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground max-w-xs">
                        {u.role === "client" ? (
                          clientSites.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {clientSites.slice(0, 2).map((s) => (
                                <Badge key={s.id} variant="secondary" className="text-[10px] font-normal">
                                  {s.name}
                                </Badge>
                              ))}
                              {clientSites.length > 2 && (
                                <Badge variant="outline" className="text-[10px]">
                                  +{clientSites.length - 2} more
                                </Badge>
                              )}
                            </div>
                          ) : (
                            <span className="text-amber-600 dark:text-amber-400">No sites linked</span>
                          )
                        ) : u.role === "senior_technician" ? (
                          <span>Fleet Troubleshooting Owner</span>
                        ) : u.role === "technician" ? (
                          <span>
                            {techTeam ? `Team: ${techTeam.name}` : "All Assigned Sites"}
                          </span>
                        ) : (
                          <span>Full Organisation Access</span>
                        )}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {new Date(u.created_at).toLocaleDateString("en-IN", {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        })}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {u.role === "client" && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => openManageSites(u)}
                              className="h-7 px-2 text-xs gap-1"
                            >
                              <Building2 className="h-3.5 w-3.5" />
                              Sites ({clientSites.length})
                            </Button>
                          )}
                          {(() => {
                            const canManageTarget =
                              isSuperAdmin ||
                              (u.role !== "super_admin" && u.role !== "epc_admin");
                            return (
                              <>
                                {canManageTarget && (
                                  <>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      onClick={() => openEditUser(u)}
                                      className="h-7 px-2 text-xs gap-1"
                                      title="Edit Name / Username"
                                    >
                                      <Pencil className="h-3.5 w-3.5" />
                                      Edit
                                    </Button>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      onClick={() => {
                                        setResetTarget(u);
                                        setResetPasswordVal(generateTempPassword());
                                      }}
                                      className="h-7 px-2 text-xs gap-1"
                                      title="Reset Password"
                                    >
                                      <KeyRound className="h-3.5 w-3.5" />
                                      Reset
                                    </Button>
                                  </>
                                )}
                                {!isSelf && canManageTarget && (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => handleDeleteUser(u)}
                                    disabled={deletingId === u.id}
                                    className="h-7 px-2 text-destructive hover:bg-destructive/10"
                                    title="Remove Login"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </Button>
                                )}
                              </>
                            );
                          })()}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* DIALOG 1: Create Technician / Client / Admin Login */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <UserPlus className="h-4 w-4 text-primary" />
              Create{" "}
              {createForm.role === "client"
                ? "Client Portal"
                : createForm.role === "senior_technician"
                ? "Senior Technician"
                : createForm.role === "technician"
                ? "Technician"
                : createForm.role === "super_admin"
                ? "Super Admin"
                : "Admin"}{" "}
              Login
            </DialogTitle>
            <DialogDescription className="text-xs">
              Username-only login — works immediately on mobile and desktop with no email verification required.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2 text-xs">
            {/* Role Selector */}
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Account Type *</Label>
              <div className={`grid gap-2 ${isSuperAdmin ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-3"}`}>
                {(isSuperAdmin
                  ? ([
                      ["senior_technician", "Senior Tech", UserPlus],
                      ["technician", "Technician", Wrench],
                      ["client", "Client Portal", Building2],
                      ["epc_admin", "Admin", ShieldCheck],
                      ["super_admin", "Super Admin", ShieldCheck],
                    ] as const)
                  : ([
                      ["senior_technician", "Senior Tech", UserPlus],
                      ["technician", "Technician", Wrench],
                      ["client", "Client Portal", Building2],
                    ] as const)
                ).map(([roleVal, label, Icon]) => (
                  <button
                    key={roleVal}
                    type="button"
                    onClick={() => setCreateForm((prev) => ({ ...prev, role: roleVal }))}
                    className={`p-2.5 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
                      createForm.role === roleVal
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-background text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {label}
                  </button>
                ))}
              </div>
              {!isSuperAdmin && (
                <p className="text-[11px] text-muted-foreground">
                  Admin accounts can create roles below Admin (Senior Technician, Site Technician, and Client).
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">
                  {createForm.role === "client" ? "Client / Representative Name *" : "Full Name *"}
                </Label>
                <Input
                  placeholder={
                    createForm.role === "client"
                      ? "e.g. Omya Plant Manager"
                      : "e.g. Ramesh Patil"
                  }
                  value={createForm.full_name}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCreateForm((prev) => ({
                      ...prev,
                      full_name: val,
                      username: usernameTouched ? prev.username : suggestUsername(val),
                    }));
                  }}
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Login Username *</Label>
                <Input
                  placeholder={createForm.role === "client" ? "e.g. omya" : "e.g. ramesh"}
                  value={createForm.username}
                  onChange={(e) => {
                    setUsernameTouched(true);
                    setCreateForm((prev) => ({
                      ...prev,
                      username: e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, ""),
                    }));
                  }}
                  className="font-mono"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Initial Password *</Label>
              <div className="relative">
                <Input
                  type={showCreatePwd ? "text" : "password"}
                  value={createForm.password}
                  onChange={(e) =>
                    setCreateForm((prev) => ({ ...prev, password: e.target.value }))
                  }
                  className="pr-10 font-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowCreatePwd((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  {showCreatePwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <p className="text-[11px] text-muted-foreground">
                A unique temporary password is automatically generated (min 8 characters). You can customize it here.
              </p>
            </div>

            {/* Technician-specific fields */}
            {createForm.role === "technician" && (
              <div className="p-3 rounded-lg border bg-muted/20">
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Assign Cleaning Team (Optional)</Label>
                  <Select
                    value={createForm.team_id || "__none__"}
                    onValueChange={(val) =>
                      setCreateForm((prev) => ({
                        ...prev,
                        team_id: val === "__none__" ? "" : val,
                      }))
                    }
                  >
                    <SelectTrigger className="h-9 text-xs">
                      <SelectValue placeholder="Unassigned" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">No team yet</SelectItem>
                      {teams.map((t) => (
                        <SelectItem key={t.id} value={t.id}>
                          {t.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}

            {/* Client-specific Site & Location Group Assignment */}
            {createForm.role === "client" && (
              <div className="space-y-3 p-3 rounded-lg border bg-muted/20">
                <div className="flex items-center justify-between">
                  <Label className="text-xs font-semibold">
                    Assign Sites for Client Portal ({createForm.site_ids.length} selected) *
                  </Label>
                  {createForm.site_ids.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setCreateForm((prev) => ({ ...prev, site_ids: [] }))}
                      className="text-[11px] text-muted-foreground hover:underline"
                    >
                      Clear selection
                    </button>
                  )}
                </div>

                {/* Quick 1-click Location Group toggles */}
                {locations.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                      <Layers className="h-3 w-3" /> Quick-select an entire Location Group:
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {locations.map((loc) => {
                        const memberIds = groupMemberIdsMap.get(loc.id) ?? [];
                        if (memberIds.length === 0) return null;
                        const allSelected = memberIds.every((id) =>
                          createForm.site_ids.includes(id)
                        );
                        return (
                          <button
                            key={loc.id}
                            type="button"
                            onClick={() =>
                              toggleGroupSites(loc.id, createForm.site_ids, (ids) =>
                                setCreateForm((prev) => ({ ...prev, site_ids: ids }))
                              )
                            }
                            className={`px-2 py-1 rounded-md text-[11px] font-medium border transition-colors ${
                              allSelected
                                ? "bg-primary text-primary-foreground border-primary"
                                : "bg-background text-foreground hover:bg-muted"
                            }`}
                          >
                            {loc.name} ({memberIds.length})
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Searchable individual site checklist */}
                <Input
                  placeholder="Search sites..."
                  value={siteSearch}
                  onChange={(e) => setSiteSearch(e.target.value)}
                  className="h-8 text-xs bg-background"
                />
                <div className="max-h-44 overflow-y-auto border rounded-md bg-background divide-y">
                  {filteredCreateSites.map((s) => {
                    const checked = createForm.site_ids.includes(s.id);
                    return (
                      <label
                        key={s.id}
                        className="flex items-center gap-2.5 px-2.5 py-2 hover:bg-muted/40 cursor-pointer text-xs"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            setCreateForm((prev) => ({
                              ...prev,
                              site_ids: e.target.checked
                                ? [...prev.site_ids, s.id]
                                : prev.site_ids.filter((id) => id !== s.id),
                            }));
                          }}
                          className="rounded"
                        />
                        <span className="font-medium text-foreground truncate">{s.name}</span>
                        <span className="ml-auto text-[10px] text-muted-foreground shrink-0">
                          {s.service_tier === "cleaning_only" ? "Cleaning Only" : "Full O&M"}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button onClick={handleCreateUser} disabled={creating}>
              {creating ? "Creating..." : "Create Login"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* DIALOG 2: Shareable Credentials Modal */}
      <Dialog open={Boolean(credentialsModal)} onOpenChange={() => setCredentialsModal(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
              <Check className="h-5 w-5" /> Login Ready to Share
            </DialogTitle>
            <DialogDescription className="text-xs">
              Copy and send these credentials directly to {credentialsModal?.full_name}.
            </DialogDescription>
          </DialogHeader>

          {credentialsModal && (
            <div className="space-y-3 py-2 text-xs">
              <div className="p-3.5 rounded-lg border bg-muted/30 space-y-2 font-mono">
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground font-sans">Name:</span>
                  <span className="font-semibold font-sans">{credentialsModal.full_name}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground font-sans">Username:</span>
                  <span className="font-bold text-foreground">{credentialsModal.username}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground font-sans">Password:</span>
                  <span className="font-bold text-foreground">{credentialsModal.password}</span>
                </div>
                {credentialsModal.siteNames.length > 0 && (
                  <div className="pt-2 border-t font-sans">
                    <span className="text-muted-foreground block mb-1">
                      Assigned Sites ({credentialsModal.siteNames.length}):
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {credentialsModal.siteNames.slice(0, 6).map((nm) => (
                        <Badge key={nm} variant="secondary" className="text-[10px]">
                          {nm}
                        </Badge>
                      ))}
                      {credentialsModal.siteNames.length > 6 && (
                        <Badge variant="outline" className="text-[10px]">
                          +{credentialsModal.siteNames.length - 6} more
                        </Badge>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setCredentialsModal(null)}>
              Done
            </Button>
            <Button onClick={copyCredentials} className="gap-1.5">
              {copiedCreds ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              {copiedCreds ? "Copied!" : "Copy Login Details"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* DIALOG 3: Reset Password */}
      <Dialog open={Boolean(resetTarget)} onOpenChange={() => setResetTarget(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <KeyRound className="h-4 w-4 text-primary" /> Reset Password
            </DialogTitle>
            <DialogDescription className="text-xs">
              Set a new password for <strong>{resetTarget?.full_name}</strong> ({resetTarget?.username}).
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label className="text-xs font-semibold">New Password</Label>
            <Input
              value={resetPasswordVal}
              onChange={(e) => setResetPasswordVal(e.target.value)}
              className="font-mono text-xs"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResetTarget(null)}>
              Cancel
            </Button>
            <Button onClick={handleResetPassword} disabled={savingReset}>
              {savingReset ? "Saving..." : "Update Password"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* DIALOG 3B: Edit Name / Username */}
      <Dialog open={Boolean(editTarget)} onOpenChange={() => setEditTarget(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Pencil className="h-4 w-4 text-primary" /> Edit User Details
            </DialogTitle>
            <DialogDescription className="text-xs">
              Modify the display name or login username for{" "}
              <strong>{editTarget?.full_name || editTarget?.username}</strong>.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Full Name</Label>
              <Input
                value={editFullName}
                onChange={(e) => setEditFullName(e.target.value)}
                placeholder="Full name"
                className="text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Username</Label>
              <Input
                value={editUsername}
                onChange={(e) => setEditUsername(e.target.value)}
                placeholder="e.g. alcove"
                className="font-mono text-xs"
              />
              <p className="text-[11px] text-muted-foreground">
                Lowercase letters, numbers, dots, underscores, or hyphens. The user will sign in with this username immediately.
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditTarget(null)}>
              Cancel
            </Button>
            <Button onClick={handleSaveEditUser} disabled={savingEdit}>
              {savingEdit ? "Saving..." : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* DIALOG 4: Manage Client Assigned Sites */}
      <Dialog open={Boolean(manageSitesTarget)} onOpenChange={() => setManageSitesTarget(null)}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Building2 className="h-4 w-4 text-primary" />
              Manage Client Sites — {manageSitesTarget?.full_name}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Choose which solar sites or Location Groups this client can see in their portal ({manageSiteIds.length} selected).
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2 text-xs">
            {locations.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {locations.map((loc) => {
                  const memberIds = groupMemberIdsMap.get(loc.id) ?? [];
                  if (memberIds.length === 0) return null;
                  const allSelected = memberIds.every((id) => manageSiteIds.includes(id));
                  return (
                    <button
                      key={loc.id}
                      type="button"
                      onClick={() =>
                        toggleGroupSites(loc.id, manageSiteIds, setManageSiteIds)
                      }
                      className={`px-2 py-1 rounded-md text-[11px] font-medium border transition-colors ${
                        allSelected
                          ? "bg-primary text-primary-foreground border-primary"
                          : "bg-background text-foreground hover:bg-muted"
                      }`}
                    >
                      {loc.name} ({memberIds.length})
                    </button>
                  );
                })}
              </div>
            )}

            <Input
              placeholder="Search sites..."
              value={manageSiteSearch}
              onChange={(e) => setManageSiteSearch(e.target.value)}
              className="h-8 text-xs"
            />

            <div className="max-h-60 overflow-y-auto border rounded-md divide-y">
              {filteredManageSites.map((s) => {
                const checked = manageSiteIds.includes(s.id);
                return (
                  <label
                    key={s.id}
                    className="flex items-center gap-2.5 px-2.5 py-2 hover:bg-muted/40 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        setManageSiteIds((prev) =>
                          e.target.checked ? [...prev, s.id] : prev.filter((id) => id !== s.id)
                        );
                      }}
                      className="rounded"
                    />
                    <span className="font-medium text-foreground truncate">{s.name}</span>
                    <span className="ml-auto text-[10px] text-muted-foreground shrink-0">
                      {s.service_tier === "cleaning_only" ? "Cleaning Only" : "Full O&M"}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setManageSitesTarget(null)}>
              Cancel
            </Button>
            <Button onClick={handleSaveClientSites} disabled={savingSites}>
              {savingSites ? "Saving..." : `Save (${manageSiteIds.length} Sites)`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
