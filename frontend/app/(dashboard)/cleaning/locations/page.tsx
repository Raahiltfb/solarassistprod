"use client";

import { useEffect, useState, useMemo } from "react";
import { createClient } from "@/lib/supabase/client";
import { readClientCache, writeClientCache } from "@/lib/client-cache";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Select, SelectTrigger, SelectContent, SelectItem, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import {
  Building2,
  Plus,
  Calendar,
  CheckCircle2,
  AlertCircle,
  Wrench,
  Clock,
  ShieldCheck,
  MapPin,
  Users,
  Layers,
  ChevronDown,
  ChevronUp,
  Search,
  Check,
  X,
  Camera,
  Trash2,
  AlertTriangle,
  ArrowRight,
  Settings,
  Droplets,
  Pencil,
} from "lucide-react";
import { getTodayIST } from "@/lib/cleaning-schedule-sync";

const WEEKDAY_OPTIONS = [
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
  { value: 6, label: "Sat" },
  { value: 7, label: "Sun" },
];

function formatDurationDays(days?: number | null): string {
  const n = Number(days ?? 1);
  if (!Number.isFinite(n) || n <= 0) return "1 Day";
  const clean = Number.isInteger(n) ? String(n) : n.toFixed(1);
  return `${clean} ${n === 1 ? "Day" : "Days"}`;
}

function formatWeekdaysSummary(days?: number[] | null): string {
  const sorted = [...(days && days.length > 0 ? days : [1, 2, 3, 4, 5, 6])].sort((a, b) => a - b);
  if (sorted.length === 7) return "All Days";
  if (sorted.join(",") === "1,2,3,4,5,6") return "Mon–Sat";
  if (sorted.join(",") === "1,2,3,4,5") return "Mon–Fri";
  return sorted
    .map((d) => WEEKDAY_OPTIONS.find((w) => w.value === d)?.label || "")
    .filter(Boolean)
    .join(", ");
}
import { SubNav } from "@/components/sub-nav";
import { formatDate } from "@/lib/utils";
import { CORRIDOR_TAG_OPTIONS, type Site, type TechnicianTeam, type CleaningLocation, type CleaningVisit, type CleaningVisitItem } from "@/lib/types";

export default function CleaningLocationsPage() {
  const sb = createClient();

  const [locations, setLocations] = useState<any[]>([]);
  const [allSites, setAllSites] = useState<Site[]>([]);
  const [teams, setTeams] = useState<TechnicianTeam[]>([]);
  const [clientProfiles, setClientProfiles] = useState<Array<{ id: string; username: string | null; full_name: string | null }>>([]);
  const [coordinatedVisits, setCoordinatedVisits] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  // Search & Filter
  const [search, setSearch] = useState("");
  const [expandedLocId, setExpandedLocId] = useState<string | null>(null);

  // Dialogs
  const [openNewLocDialog, setOpenNewLocDialog] = useState(false);
  const [openNewSiteDialog, setOpenNewSiteDialog] = useState(false);
  const [openAddMemberDialog, setOpenAddMemberDialog] = useState(false);
  const [openScheduleDialog, setOpenScheduleDialog] = useState(false);
  const [openExecutionDialog, setOpenExecutionDialog] = useState(false);
  const [openConfigDialog, setOpenConfigDialog] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [openEditVisitDialog, setOpenEditVisitDialog] = useState(false);
  const [editingVisit, setEditingVisit] = useState<any | null>(null);
  const [editVisitForm, setEditVisitForm] = useState({
    scheduled_date: "",
    team_id: "",
    notes: "",
  });
  const [savingEditVisit, setSavingEditVisit] = useState(false);

  // Active Context Targets
  const [activeLocation, setActiveLocation] = useState<any | null>(null);
  const [activeVisit, setActiveVisit] = useState<any | null>(null);
  const [visitItems, setVisitItems] = useState<any[]>([]);

  // New Location Form
  const [locForm, setLocForm] = useState({
    name: "",
    address: "",
    notes: "",
    required_technicians: "2",
    estimated_duration_days: "1",
    cleaning_cycle_days: "15",
  });

  // Edit / Configure Location Group Form
  const [configForm, setConfigForm] = useState({
    name: "",
    address: "",
    required_technicians: "2",
    estimated_duration_days: "1",
    cleaning_cycle_days: "15",
    allowed_weekdays: [1, 2, 3, 4, 5, 6] as number[],
    preferred_time_window: "",
    water_source_notes: "",
    equipment_requirements: "",
    notes: "",
    governance_mode: "consolidated_owner" as "consolidated_owner" | "society_multi_resident",
    approver_client_id: "",
    has_sprinklers: false,
    dry_clean_approved: false,
    equipment_staged: false,
    is_standby_eligible: false,
    corridor_tag: "",
    estimated_wash_mins: "",
    gate_contact_name: "",
    gate_contact_phone: "",
    syncToMemberSites: true,
  });

  // New Site / Installation Form
  const [siteForm, setSiteForm] = useState({
    name: "",
    location: "",
    capacity_kwp: "5.0",
    cleaning_cycle_days: "30",
    service_tier: "cleaning_only" as "full_om" | "cleaning_only",
    cleaning_location_id: "",
  });

  // Add Member Form
  const [selectedSiteIdToAdd, setSelectedSiteIdToAdd] = useState("");

  // Schedule Coordinated Visit Form
  const [scheduleForm, setScheduleForm] = useState({
    team_id: "",
    scheduled_date: "",
    notes: "",
    selectedSiteIds: [] as string[],
  });

  // Shared Evidence Form in Execution Modal
  const [evidenceForm, setEvidenceForm] = useState({
    safety_photo_url: "",
    before_photo_url: "",
    after_photo_url: "",
    remarks: "",
  });

  async function loadData(opts?: { silent?: boolean }) {
    if (!opts?.silent) setLoading(true);
    try {
      const [locRes, sitesRes, teamsRes, visitsRes, clientsRes] = await Promise.all([
        sb.from("cleaning_locations").select("*, sites(*)").order("name"),
        sb.from("sites").select("*").order("name"),
        sb.from("technician_teams").select("*").eq("is_active", true).order("name"),
        sb
          .from("cleaning_visits")
          .select("*, cleaning_locations(id, name, address), technician_teams(id, name, color_code), cleaning_visit_items(*, sites(id, name, capacity_kwp, service_tier))")
          .not("cleaning_location_id", "is", null)
          .order("target_due_date", { ascending: false }),
        sb.from("profiles").select("id, username, full_name").eq("role", "client").order("username"),
      ]);

      const nextLocations = locRes.data ?? [];
      const nextSites = (sitesRes.data as Site[]) ?? [];
      const nextTeams = (teamsRes.data as TechnicianTeam[]) ?? [];
      const nextVisits = visitsRes.data ?? [];
      const nextClients = clientsRes.data ?? [];
      setLocations(nextLocations);
      setAllSites(nextSites);
      setTeams(nextTeams);
      setCoordinatedVisits(nextVisits);
      setClientProfiles(nextClients);
      writeClientCache("cleaning:locations:v1", {
        locations: nextLocations,
        allSites: nextSites,
        teams: nextTeams,
        coordinatedVisits: nextVisits,
        clientProfiles: nextClients,
      });
    } catch (e: any) {
      console.error("Failed to load cleaning locations:", e);
      if (!opts?.silent) toast.error("Failed to load cleaning locations");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const cached = readClientCache<any>("cleaning:locations:v1");
    if (cached) {
      setLocations(cached.locations ?? []);
      setAllSites(cached.allSites ?? []);
      setTeams(cached.teams ?? []);
      setCoordinatedVisits(cached.coordinatedVisits ?? []);
      setClientProfiles(cached.clientProfiles ?? []);
      setLoading(false);
      loadData({ silent: true });
    } else {
      loadData();
    }
  }, []);

  // Compute aggregated stats
  const totalLocations = locations.length;
  const totalGroupedInstallations = locations.reduce((sum, loc) => sum + (loc.sites?.length || 0), 0);
  const totalGroupedCapacityKwp = locations.reduce((sum, loc) => {
    const locCap = (loc.sites || []).reduce((s: number, site: any) => s + Number(site.capacity_kwp || 0), 0);
    return sum + locCap;
  }, 0);
  const activeCoordinatedVisits = coordinatedVisits.filter((v) => ["published", "scheduled", "in_progress", "en_route"].includes(v.status)).length;

  // Filtered locations
  const filteredLocations = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return locations;
    return locations.filter((loc) => {
      const matchLoc = loc.name.toLowerCase().includes(q) || (loc.address && loc.address.toLowerCase().includes(q));
      const matchSite = (loc.sites || []).some((s: any) => s.name.toLowerCase().includes(q));
      return matchLoc || matchSite;
    });
  }, [locations, search]);

  // Handle Create Location
  async function handleCreateLocation() {
    if (!locForm.name.trim() || !locForm.address.trim()) {
      return toast.error("Please enter a location name and physical address.");
    }

    try {
      const { data: userProfile } = await sb.from("profiles").select("org_id").single();
      const orgId = userProfile?.org_id || "ac763745-aed5-469d-9956-459fb00a337e";

      const { data, error } = await sb
        .from("cleaning_locations")
        .insert({
          org_id: orgId,
          name: locForm.name.trim(),
          address: locForm.address.trim(),
          notes: locForm.notes.trim() || null,
          required_technicians: Math.max(1, Number(locForm.required_technicians) || 2),
          estimated_duration_days: Math.max(0.5, Number(locForm.estimated_duration_days) || 1),
          cleaning_cycle_days: Math.max(1, Number(locForm.cleaning_cycle_days) || 15),
          allowed_weekdays: [1, 2, 3, 4, 5, 6],
        })
        .select()
        .single();

      if (error) throw error;

      toast.success(`Cleaning Location "${data.name}" created successfully.`);
      setOpenNewLocDialog(false);
      setLocForm({
        name: "",
        address: "",
        notes: "",
        required_technicians: "2",
        estimated_duration_days: "1",
        cleaning_cycle_days: "15",
      });
      loadData();
    } catch (e: any) {
      console.error(e);
      toast.error(e.message || "Failed to create cleaning location");
    }
  }

  // Open Configure Dialog for Location Group
  function handleOpenConfig(loc: any) {
    setActiveLocation(loc);
    setConfigForm({
      name: loc.name || "",
      address: loc.address || "",
      required_technicians: String(loc.required_technicians ?? 2),
      estimated_duration_days: String(loc.estimated_duration_days ?? 1),
      cleaning_cycle_days: String(loc.cleaning_cycle_days ?? 15),
      allowed_weekdays:
        Array.isArray(loc.allowed_weekdays) && loc.allowed_weekdays.length > 0
          ? loc.allowed_weekdays
          : [1, 2, 3, 4, 5, 6],
      preferred_time_window: loc.preferred_time_window || "",
      water_source_notes: loc.water_source_notes || "",
      equipment_requirements: loc.equipment_requirements || "",
      notes: loc.notes || "",
      governance_mode: (loc.governance_mode === "society_multi_resident" ? "society_multi_resident" : "consolidated_owner"),
      approver_client_id: loc.approver_client_id || "",
      has_sprinklers: Boolean(loc.has_sprinklers),
      dry_clean_approved: Boolean(loc.dry_clean_approved),
      equipment_staged: Boolean(loc.equipment_staged),
      is_standby_eligible: Boolean(loc.is_standby_eligible),
      corridor_tag: loc.corridor_tag || "",
      estimated_wash_mins: loc.estimated_wash_mins ? String(loc.estimated_wash_mins) : "",
      gate_contact_name: loc.gate_contact_name || "",
      gate_contact_phone: loc.gate_contact_phone || "",
      syncToMemberSites: true,
    });
    setOpenConfigDialog(true);
  }

  function toggleConfigWeekday(day: number) {
    setConfigForm((prev) => {
      const exists = prev.allowed_weekdays.includes(day);
      if (exists && prev.allowed_weekdays.length === 1) {
        toast.warning("At least one allowed cleaning weekday is required.");
        return prev;
      }
      return {
        ...prev,
        allowed_weekdays: exists
          ? prev.allowed_weekdays.filter((d) => d !== day)
          : [...prev.allowed_weekdays, day].sort((a, b) => a - b),
      };
    });
  }

  async function handleSaveConfig() {
    if (!activeLocation) return;
    if (!configForm.name.trim() || !configForm.address.trim()) {
      return toast.error("Location name and address are required.");
    }

    const reqTechs = Math.max(1, Math.round(Number(configForm.required_technicians) || 2));
    const durDays = Math.max(0.5, Math.round((Number(configForm.estimated_duration_days) || 1) * 2) / 2);
    const cycleDays = Math.max(1, Math.round(Number(configForm.cleaning_cycle_days) || 15));
    const weekdays = configForm.allowed_weekdays.length > 0 ? configForm.allowed_weekdays : [1, 2, 3, 4, 5, 6];

    setSavingConfig(true);
    try {
      const { error } = await sb
        .from("cleaning_locations")
        .update({
          name: configForm.name.trim(),
          address: configForm.address.trim(),
          required_technicians: reqTechs,
          estimated_duration_days: durDays,
          cleaning_cycle_days: cycleDays,
          allowed_weekdays: weekdays,
          preferred_time_window: configForm.preferred_time_window.trim() || null,
          water_source_notes: configForm.water_source_notes.trim() || null,
          equipment_requirements: configForm.equipment_requirements.trim() || null,
          notes: configForm.notes.trim() || null,
          governance_mode: configForm.governance_mode,
          approver_client_id: configForm.approver_client_id && configForm.approver_client_id !== "none" ? configForm.approver_client_id : null,
          has_sprinklers: configForm.has_sprinklers,
          dry_clean_approved: configForm.dry_clean_approved,
          equipment_staged: configForm.equipment_staged,
          is_standby_eligible: configForm.is_standby_eligible,
          corridor_tag: configForm.corridor_tag && configForm.corridor_tag !== "none" ? configForm.corridor_tag : null,
          estimated_wash_mins: configForm.estimated_wash_mins ? Math.max(15, Number(configForm.estimated_wash_mins)) : null,
          setup_overhead_mins: configForm.has_sprinklers || configForm.equipment_staged ? 10 : 35,
          gate_contact_name: configForm.gate_contact_name.trim() || null,
          gate_contact_phone: configForm.gate_contact_phone.trim() || null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", activeLocation.id);

      if (error) throw error;

      // Optionally sync cycle interval, allowed weekdays & structured DNA flags to all member sites
      const memberSiteIds = (activeLocation.sites || []).map((s: any) => s.id);
      if (configForm.syncToMemberSites && memberSiteIds.length > 0) {
        const perSiteEstMins = Math.max(
          30,
          Math.round((durDays * 480) / memberSiteIds.length)
        );
        await sb
          .from("sites")
          .update({
            cleaning_cycle_days: cycleDays,
            has_sprinklers: configForm.has_sprinklers,
            dry_clean_approved: configForm.dry_clean_approved,
            equipment_staged: configForm.equipment_staged,
            is_standby_eligible: configForm.is_standby_eligible,
            corridor_tag: configForm.corridor_tag && configForm.corridor_tag !== "none" ? configForm.corridor_tag : null,
            setup_overhead_mins: configForm.has_sprinklers || configForm.equipment_staged ? 10 : 35,
            gate_contact_name: configForm.gate_contact_name.trim() || null,
            gate_contact_phone: configForm.gate_contact_phone.trim() || null,
          })
          .in("id", memberSiteIds);

        await sb
          .from("site_cleaning_rules")
          .update({
            normal_interval_days: cycleDays,
            allowed_weekdays: weekdays,
            estimated_cleaning_mins: perSiteEstMins,
            required_teams: Math.max(1, Math.ceil(reqTechs / 2)),
          })
          .in("site_id", memberSiteIds);
      }

      toast.success(
        `Saved configuration for ${configForm.name.trim()} (${reqTechs} ${reqTechs === 1 ? "person" : "people"} · ${formatDurationDays(durDays)} · every ${cycleDays}d).`
      );
      setOpenConfigDialog(false);
      loadData();
    } catch (e: any) {
      console.error(e);
      toast.error(e.message || "Failed to save location group configuration");
    } finally {
      setSavingConfig(false);
    }
  }

  // Handle Create Installation (e.g. Cleaning-Only site without inverters)
  async function handleCreateInstallation() {
    if (!siteForm.name.trim() || !siteForm.location.trim()) {
      return toast.error("Please enter installation name and address.");
    }

    try {
      const { data: userProfile } = await sb.from("profiles").select("org_id").single();
      const orgId = userProfile?.org_id || "ac763745-aed5-469d-9956-459fb00a337e";

      const capKwp = Number(siteForm.capacity_kwp) || 5.0;
      const cycleDays = Number(siteForm.cleaning_cycle_days) || 30;

      const { data, error } = await sb
        .from("sites")
        .insert({
          org_id: orgId,
          name: siteForm.name.trim(),
          location: siteForm.location.trim(),
          latitude: 19.076,
          longitude: 72.8777,
          capacity_kwp: capKwp,
          cleaning_cycle_days: cycleDays,
          service_tier: siteForm.service_tier,
          cleaning_location_id: siteForm.cleaning_location_id || null,
          status: "active",
        })
        .select()
        .single();

      if (error) throw error;

      toast.success(
        `Created ${siteForm.service_tier === "cleaning_only" ? "Cleaning-Only" : "Monitored"} site "${data.name}" successfully.`
      );
      setOpenNewSiteDialog(false);
      setSiteForm({
        name: "",
        location: "",
        capacity_kwp: "5.0",
        cleaning_cycle_days: "30",
        service_tier: "cleaning_only",
        cleaning_location_id: "",
      });
      loadData();
    } catch (e: any) {
      console.error(e);
      toast.error(e.message || "Failed to create installation");
    }
  }

  // Handle Add Member Site to Location
  async function handleAddMemberSite() {
    if (!activeLocation || !selectedSiteIdToAdd) {
      return toast.error("Please select an installation to add.");
    }

    const targetSite = allSites.find((s) => s.id === selectedSiteIdToAdd);
    if (targetSite?.cleaning_location_id) {
      return toast.error("This site is already assigned to another cleaning group.");
    }

    try {
      const { data: updated, error } = await sb
        .from("sites")
        .update({ cleaning_location_id: activeLocation.id })
        .eq("id", selectedSiteIdToAdd)
        .is("cleaning_location_id", null)
        .select("id");

      if (error) throw error;
      if (!updated || updated.length === 0) {
        toast.error("This site is already assigned to another cleaning group.");
        loadData();
        return;
      }

      toast.success("Installation added to cleaning location group.");
      setOpenAddMemberDialog(false);
      setSelectedSiteIdToAdd("");
      loadData();
    } catch (e: any) {
      console.error(e);
      toast.error(e.message || "Failed to add member installation");
    }
  }

  // Handle Remove Member Site from Location
  async function handleRemoveMemberSite(siteId: string, siteName: string) {
    if (!confirm(`Remove "${siteName}" from this cleaning location group? (Installation will not be deleted)`)) {
      return;
    }

    try {
      const { error } = await sb
        .from("sites")
        .update({ cleaning_location_id: null })
        .eq("id", siteId);

      if (error) throw error;

      toast.success(`"${siteName}" removed from group.`);
      loadData();
    } catch (e: any) {
      console.error(e);
      toast.error(e.message || "Failed to remove installation");
    }
  }

  // Open Schedule Dialog for Location
  function handleOpenSchedule(loc: any) {
    setActiveLocation(loc);
    const memberSiteIds = (loc.sites || []).map((s: any) => s.id);
    const today = getTodayIST();
    const reqTechs = Number(loc.required_technicians ?? 2);
    const durDays = Number(loc.estimated_duration_days ?? 1);
    setScheduleForm({
      team_id: teams[0]?.id || "",
      scheduled_date: today,
      notes: `Coordinated cleaning for ${loc.name} (${memberSiteIds.length} installations · ${reqTechs} ${reqTechs === 1 ? "person" : "people"} · ${formatDurationDays(durDays)})`,
      selectedSiteIds: memberSiteIds,
    });
    setOpenScheduleDialog(true);
  }

  // Handle Schedule Coordinated Cleaning Visit — via unified /api/cleaning/schedule
  async function handleScheduleCoordinatedVisit() {
    if (!activeLocation) return;
    if (!scheduleForm.scheduled_date) {
      return toast.error("Please pick a scheduled date.");
    }
    if (!scheduleForm.team_id) {
      return toast.error("Please assign a cleaning team.");
    }
    if (scheduleForm.selectedSiteIds.length === 0) {
      return toast.error("Please select at least one installation for this coordinated visit.");
    }

    try {
      const durDays = Number(activeLocation.estimated_duration_days ?? 1);
      const estimatedMins = Math.max(60, Math.round(durDays * 480));

      const res = await fetch("/api/cleaning/schedule", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cleaningLocationId: activeLocation.id,
          siteIds: scheduleForm.selectedSiteIds,
          scheduledDate: scheduleForm.scheduled_date,
          teamId: scheduleForm.team_id,
          notes: scheduleForm.notes || `Coordinated visit for ${activeLocation.name}`,
          scheduleType: "manual",
          estimatedCleaningMins: estimatedMins,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || "Failed to schedule coordinated visit");
      }

      toast.success(
        `Scheduled ${activeLocation.name} (${scheduleForm.selectedSiteIds.length} installations) — synced to Monthly Planner, Technician Route & Client Portal!`
      );
      setOpenScheduleDialog(false);
      loadData();
    } catch (e: any) {
      console.error(e);
      toast.error(e.message || "Failed to schedule coordinated visit");
    }
  }

  function handleOpenEditVisit(v: any) {
    setEditingVisit(v);
    setEditVisitForm({
      scheduled_date: (v.scheduled_date || v.target_due_date || "").slice(0, 10),
      team_id: v.assigned_team_id || teams[0]?.id || "",
      notes: v.planner_rationale || "",
    });
    setOpenEditVisitDialog(true);
  }

  async function handleSaveEditVisit() {
    if (!editingVisit || !editVisitForm.scheduled_date) {
      return toast.error("Scheduled date is required.");
    }
    setSavingEditVisit(true);
    try {
      const res = await fetch("/api/cleaning/schedule", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          visitId: editingVisit.id,
          scheduledDate: editVisitForm.scheduled_date,
          teamId: editVisitForm.team_id || null,
          notes: editVisitForm.notes,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || "Failed to update scheduled visit");
      }
      toast.success("Scheduled cleaning updated across Monthly Planner, Technician Route & Client Portal.");
      setOpenEditVisitDialog(false);
      setEditingVisit(null);
      loadData();
    } catch (e: any) {
      toast.error(e.message || "Failed to update scheduled visit");
    } finally {
      setSavingEditVisit(false);
    }
  }

  async function handleDeleteVisit(v: any) {
    const label = v.cleaning_locations?.name || "this visit";
    if (!confirm(`Delete scheduled cleaning for "${label}" on ${v.scheduled_date || v.target_due_date}? This removes it from the Monthly Planner, Technician Routes, and Client Portal.`)) {
      return;
    }
    try {
      const res = await fetch("/api/cleaning/schedule", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visitId: v.id }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || "Failed to delete scheduled visit");
      }
      toast.success(`Deleted scheduled cleaning for ${label}.`);
      loadData();
    } catch (e: any) {
      toast.error(e.message || "Failed to delete scheduled visit");
    }
  }

  // Open Execution Modal for Coordinated Visit
  function handleOpenExecution(visit: any) {
    setActiveVisit(visit);
    setVisitItems(visit.cleaning_visit_items || []);
    setEvidenceForm({
      safety_photo_url: "",
      before_photo_url: "",
      after_photo_url: "",
      remarks: "",
    });
    setOpenExecutionDialog(true);
  }

  // Toggle item status in execution modal
  function handleUpdateItemStatus(siteId: string, newStatus: string, notes?: string) {
    setVisitItems((prev) =>
      prev.map((it) => {
        if (it.site_id === siteId) {
          return {
            ...it,
            status: newStatus,
            notes: notes !== undefined ? notes : it.notes,
            completed_at: newStatus === "completed" ? new Date().toISOString() : null,
          };
        }
        return it;
      })
    );
  }

  // Mark all items completed
  function handleMarkAllItemsCompleted() {
    setVisitItems((prev) =>
      prev.map((it) => ({
        ...it,
        status: "completed",
        completed_at: new Date().toISOString(),
      }))
    );
    toast.info("All installations marked completed. Click 'Save Execution Checklist' to apply.");
  }

  // Save Execution & Completion Status
  async function handleSaveExecution() {
    if (!activeVisit) return;

    try {
      const today = new Date().toISOString().slice(0, 10);
      const completedCount = visitItems.filter((i) => i.status === "completed").length;
      const totalCount = visitItems.length;
      const isAllComplete = completedCount === totalCount && totalCount > 0;

      // 1. Update individual cleaning_visit_items in database
      for (const item of visitItems) {
        await sb
          .from("cleaning_visit_items")
          .update({
            status: item.status,
            notes: item.notes || null,
            completed_at: item.status === "completed" ? (item.completed_at || new Date().toISOString()) : null,
          })
          .eq("id", item.id);

        // If completed, also update installation's last_cleaned_on!
        if (item.status === "completed") {
          await sb
            .from("sites")
            .update({ last_cleaned_on: today })
            .eq("id", item.site_id);
        }
      }

      // 2. Derive overall visit status
      let overallVisitStatus = activeVisit.status;
      if (isAllComplete) {
        overallVisitStatus = "completed";
      } else if (completedCount > 0) {
        overallVisitStatus = "in_progress";
      }

      await sb
        .from("cleaning_visits")
        .update({
          status: overallVisitStatus,
          completed_at: isAllComplete ? new Date().toISOString() : null,
          planner_rationale: `Execution: ${completedCount}/${totalCount} completed. ${evidenceForm.remarks || ""}`.trim(),
        })
        .eq("id", activeVisit.id);

      toast.success(
        isAllComplete
          ? `Visit completed! All ${totalCount} installations verified.`
          : `Saved: ${completedCount}/${totalCount} completed. Exceptions tracked.`
      );
      setOpenExecutionDialog(false);
      loadData();
    } catch (e: any) {
      console.error(e);
      toast.error(e.message || "Failed to update visit execution");
    }
  }

  // Available unassigned sites for adding to location (exclude any site already in a group)
  const availableSitesToAdd = useMemo(() => {
    if (!activeLocation) return [];
    return allSites.filter((s) => !s.cleaning_location_id);
  }, [allSites, activeLocation]);

  return (
    <div className="space-y-6 pb-12" data-testid="cleaning-locations-page">
      <SubNav hub="cleaning" />

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-xs uppercase tracking-wider font-semibold text-primary bg-primary/10 px-2.5 py-0.5 rounded-full">
              Multi-Installation Groups
            </span>
            <span className="text-xs text-muted-foreground">• Residential Societies &amp; Clusters</span>
          </div>
          <h1 className="text-3xl font-display font-bold tracking-tight text-foreground mt-1">
            Cleaning Location Groups &amp; Contracts
          </h1>
          <p className="text-sm text-muted-foreground mt-1 max-w-3xl">
            Coordinate physical multi-installation societies under one unified cleaning destination while preserving individual customer records, telemetry, and completion statuses.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Button onClick={() => setOpenNewLocDialog(true)} className="gap-2 text-xs">
            <Building2 className="h-4 w-4" /> New Cleaning Location
          </Button>
          <Button onClick={() => setOpenNewSiteDialog(true)} variant="outline" className="gap-2 text-xs">
            <Plus className="h-4 w-4" /> New Installation
          </Button>
        </div>
      </div>

      {/* Aggregated KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="border shadow-sm">
          <CardContent className="p-4 flex items-center gap-4">
            <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <Building2 className="h-5 w-5" />
            </div>
            <div>
              <div className="text-2xl font-bold font-mono">{totalLocations}</div>
              <div className="text-xs text-muted-foreground">Cleaning Locations (Societies)</div>
            </div>
          </CardContent>
        </Card>

        <Card className="border shadow-sm">
          <CardContent className="p-4 flex items-center gap-4">
            <div className="h-10 w-10 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
              <Layers className="h-5 w-5" />
            </div>
            <div>
              <div className="text-2xl font-bold font-mono">{totalGroupedInstallations}</div>
              <div className="text-xs text-muted-foreground">Grouped Solar Installations</div>
            </div>
          </CardContent>
        </Card>

        <Card className="border shadow-sm">
          <CardContent className="p-4 flex items-center gap-4">
            <div className="h-10 w-10 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <Wrench className="h-5 w-5" />
            </div>
            <div>
              <div className="text-2xl font-bold font-mono">
                {totalGroupedCapacityKwp > 1000
                  ? `${(totalGroupedCapacityKwp / 1000).toFixed(2)} MWp`
                  : `${totalGroupedCapacityKwp.toFixed(1)} kWp`}
              </div>
              <div className="text-xs text-muted-foreground">Combined Grouped Capacity</div>
            </div>
          </CardContent>
        </Card>

        <Card className="border shadow-sm">
          <CardContent className="p-4 flex items-center gap-4">
            <div className="h-10 w-10 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <Calendar className="h-5 w-5" />
            </div>
            <div>
              <div className="text-2xl font-bold font-mono">{activeCoordinatedVisits}</div>
              <div className="text-xs text-muted-foreground">Active Coordinated Visits</div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Tabs: Location Directory vs Coordinated Visits Execution */}
      <Tabs defaultValue="locations" className="space-y-4">
        <TabsList className="grid w-full max-w-md grid-cols-2">
          <TabsTrigger value="locations" className="gap-2 text-xs">
            <Building2 className="h-3.5 w-3.5" /> Locations &amp; Member Sites ({locations.length})
          </TabsTrigger>
          <TabsTrigger value="visits" className="gap-2 text-xs">
            <CheckCircle2 className="h-3.5 w-3.5" /> Coordinated Visits ({coordinatedVisits.length})
          </TabsTrigger>
        </TabsList>

        {/* TAB 1: Locations Directory */}
        <TabsContent value="locations" className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="relative flex-1 max-w-md">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search locations, address, or member installations..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9 text-xs h-9"
              />
            </div>
            <div className="text-xs text-muted-foreground">
              Showing {filteredLocations.length} locations
            </div>
          </div>

          {filteredLocations.length === 0 ? (
            <Card className="border-dashed p-8 text-center space-y-3">
              <Building2 className="h-10 w-10 text-muted-foreground mx-auto" />
              <h3 className="font-semibold text-foreground">No Cleaning Locations Found</h3>
              <p className="text-xs text-muted-foreground max-w-md mx-auto">
                Create your first cleaning location (e.g. "Majestica Society" or "Keshav Kunj") to group multiple monitored or cleaning-only customer installations under one destination.
              </p>
              <Button onClick={() => setOpenNewLocDialog(true)} size="sm" className="gap-1.5 text-xs">
                <Plus className="h-3.5 w-3.5" /> Create Cleaning Location
              </Button>
            </Card>
          ) : (
            <div className="space-y-4">
              {filteredLocations.map((loc) => {
                const memberSites = loc.sites || [];
                const isExpanded = expandedLocId === loc.id;
                const locCapKwp = memberSites.reduce((s: number, site: any) => s + Number(site.capacity_kwp || 0), 0);
                const fullOmCount = memberSites.filter((s: any) => s.service_tier !== "cleaning_only").length;
                const cleaningOnlyCount = memberSites.filter((s: any) => s.service_tier === "cleaning_only").length;

                return (
                  <Card key={loc.id} className="border shadow-sm overflow-hidden">
                    <CardHeader className="bg-muted/20 pb-3 border-b">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <CardTitle className="text-lg font-bold flex items-center gap-2">
                              <Building2 className="h-4 w-4 text-primary" /> {loc.name}
                            </CardTitle>
                            <Badge variant="outline" className="font-mono text-xs">
                              {memberSites.length} Installations
                            </Badge>
                            <Badge variant="secondary" className="font-mono text-xs">
                              {locCapKwp.toFixed(1)} kWp Total
                            </Badge>
                            {loc.governance_mode === "society_multi_resident" ? (
                              <Badge variant="outline" className="text-[10px] bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/30">
                                Society + Multi-Resident
                              </Badge>
                            ) : (
                              <Badge variant="outline" className="text-[10px] bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/30">
                                Consolidated Owner
                              </Badge>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            <MapPin className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                            <span>{loc.address}</span>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            onClick={() => handleOpenConfig(loc)}
                            variant="outline"
                            size="sm"
                            className="gap-1.5 text-xs"
                          >
                            <Settings className="h-3.5 w-3.5" /> Configure
                          </Button>
                          <Button
                            onClick={() => handleOpenSchedule(loc)}
                            size="sm"
                            className="gap-1.5 text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
                          >
                            <Calendar className="h-3.5 w-3.5" /> Schedule Coordinated Visit
                          </Button>
                          <Button
                            onClick={() => {
                              setActiveLocation(loc);
                              setOpenAddMemberDialog(true);
                            }}
                            variant="outline"
                            size="sm"
                            className="gap-1.5 text-xs"
                          >
                            <Plus className="h-3.5 w-3.5" /> Add Member Site
                          </Button>
                          <Button
                            onClick={() => setExpandedLocId(isExpanded ? null : loc.id)}
                            variant="ghost"
                            size="sm"
                            className="h-8 w-8 p-0"
                          >
                            {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                          </Button>
                        </div>
                      </div>

                      {/* Operational Configuration & Contract Mix Badges */}
                      <div className="flex flex-wrap items-center gap-2 pt-2.5 text-xs">
                        <Badge variant="outline" className="text-[11px] font-semibold gap-1 bg-primary/5 text-primary border-primary/25">
                          <Users className="h-3 w-3" />
                          {Number(loc.required_technicians ?? 2)} {Number(loc.required_technicians ?? 2) === 1 ? "Person" : "People"}
                        </Badge>
                        <Badge variant="outline" className="text-[11px] font-semibold gap-1 bg-orange-500/5 text-orange-700 dark:text-orange-300 border-orange-500/25">
                          <Clock className="h-3 w-3" />
                          {formatDurationDays(loc.estimated_duration_days)}
                        </Badge>
                        <Badge variant="outline" className="text-[11px] gap-1">
                          <Calendar className="h-3 w-3" />
                          Every {loc.cleaning_cycle_days ?? 15}d · {formatWeekdaysSummary(loc.allowed_weekdays)}
                        </Badge>
                        {loc.preferred_time_window && (
                          <Badge variant="secondary" className="text-[11px]">
                            Window: {loc.preferred_time_window}
                          </Badge>
                        )}
                        <span className="text-muted-foreground ml-1">·</span>
                        <Badge variant="outline" className="text-[11px] bg-blue-500/5 text-blue-700 dark:text-blue-400 border-blue-500/20">
                          {fullOmCount} Full O&amp;M
                        </Badge>
                        <Badge variant="outline" className="text-[11px] bg-amber-500/5 text-amber-700 dark:text-amber-400 border-amber-500/20">
                          {cleaningOnlyCount} Cleaning Only
                        </Badge>
                        {loc.corridor_tag && (
                          <Badge variant="secondary" className="text-[11px]">
                            Corridor: {loc.corridor_tag}
                          </Badge>
                        )}
                        {loc.has_sprinklers && (
                          <Badge variant="outline" className="text-[11px] bg-sky-500/10 text-sky-700 border-sky-500/25">
                            Sprinklers
                          </Badge>
                        )}
                        {loc.equipment_staged && (
                          <Badge variant="outline" className="text-[11px] bg-emerald-500/10 text-emerald-700 border-emerald-500/25">
                            Equip. Staged
                          </Badge>
                        )}
                        {loc.dry_clean_approved && (
                          <Badge variant="outline" className="text-[11px] bg-yellow-500/10 text-yellow-700 border-yellow-500/25">
                            Dry-Clean OK
                          </Badge>
                        )}
                        {loc.is_standby_eligible && (
                          <Badge variant="outline" className="text-[11px] bg-purple-500/10 text-purple-700 border-purple-500/25">
                            Standby-Eligible
                          </Badge>
                        )}
                      </div>

                      {(loc.water_source_notes || loc.equipment_requirements || loc.notes) && (
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-2 text-[11px] text-muted-foreground">
                          {loc.water_source_notes && (
                            <span className="flex items-center gap-1">
                              <Droplets className="h-3 w-3 text-sky-600 shrink-0" />
                              <strong className="text-foreground/80">Water:</strong> {loc.water_source_notes}
                            </span>
                          )}
                          {loc.equipment_requirements && (
                            <span className="flex items-center gap-1">
                              <Wrench className="h-3 w-3 text-amber-600 shrink-0" />
                              <strong className="text-foreground/80">Equipment:</strong> {loc.equipment_requirements}
                            </span>
                          )}
                          {loc.notes && (
                            <span className="italic">
                              <strong className="not-italic text-foreground/80">Notes:</strong> {loc.notes}
                            </span>
                          )}
                        </div>
                      )}
                    </CardHeader>

                    {/* Member Installations Table (always visible or expandable) */}
                    <CardContent className="p-0">
                      {memberSites.length === 0 ? (
                        <div className="p-6 text-center text-xs text-muted-foreground">
                          No installations linked to {loc.name} yet. Click "Add Member Site" or "New Installation" to attach units.
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <Table>
                            <TableHeader>
                              <TableRow className="bg-muted/10 text-xs">
                                <TableHead className="w-12">#</TableHead>
                                <TableHead>Installation / Customer Name</TableHead>
                                <TableHead>Contract Service Tier</TableHead>
                                <TableHead className="text-right">Capacity</TableHead>
                                <TableHead>Cleaning Cycle</TableHead>
                                <TableHead>Last Cleaned</TableHead>
                                <TableHead className="text-right">Actions</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {memberSites.map((site: any, idx: number) => {
                                const isCleaningOnly = site.service_tier === "cleaning_only";
                                return (
                                  <TableRow key={site.id} className="text-xs hover:bg-muted/20">
                                    <TableCell className="font-mono text-muted-foreground">{idx + 1}</TableCell>
                                    <TableCell className="font-medium text-foreground">
                                      <Link href={`/sites/${site.id}`} className="hover:underline flex items-center gap-1.5">
                                        {site.name}
                                        <ArrowRight className="h-3 w-3 text-muted-foreground" />
                                      </Link>
                                    </TableCell>
                                    <TableCell>
                                      {isCleaningOnly ? (
                                        <Badge variant="outline" className="bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/20 text-[10px]">
                                          Cleaning Only
                                        </Badge>
                                      ) : (
                                        <Badge variant="outline" className="bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20 text-[10px]">
                                          Full O&amp;M / Monitored
                                        </Badge>
                                      )}
                                    </TableCell>
                                    <TableCell className="text-right font-mono font-semibold">
                                      {Number(site.capacity_kwp || 0).toFixed(1)} kWp
                                    </TableCell>
                                    <TableCell className="text-muted-foreground">
                                      Every {site.cleaning_cycle_days || 30} days
                                    </TableCell>
                                    <TableCell className="text-muted-foreground">
                                      {site.last_cleaned_on ? formatDate(site.last_cleaned_on) : "Not yet cleaned"}
                                    </TableCell>
                                    <TableCell className="text-right">
                                      <Button
                                        onClick={() => handleRemoveMemberSite(site.id, site.name)}
                                        variant="ghost"
                                        size="sm"
                                        className="h-7 px-2 text-destructive hover:bg-destructive/10 text-xs"
                                        title="Remove from group"
                                      >
                                        <Trash2 className="h-3.5 w-3.5" />
                                      </Button>
                                    </TableCell>
                                  </TableRow>
                                );
                              })}
                            </TableBody>
                          </Table>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* TAB 2: Coordinated Visits Execution */}
        <TabsContent value="visits" className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold">Scheduled &amp; Historical Coordinated Visits</h2>
            <div className="text-xs text-muted-foreground">
              Total {coordinatedVisits.length} visits
            </div>
          </div>

          {coordinatedVisits.length === 0 ? (
            <Card className="border-dashed p-8 text-center text-xs text-muted-foreground">
              No coordinated visits scheduled yet. Use "Schedule Coordinated Visit" on any Cleaning Location.
            </Card>
          ) : (
            <div className="space-y-3">
              {coordinatedVisits.map((v) => {
                const items = v.cleaning_visit_items || [];
                const completedCount = items.filter((i: any) => i.status === "completed").length;
                const totalItems = items.length;
                const incompleteCount = items.filter((i: any) => ["incomplete", "skipped", "issue"].includes(i.status)).length;

                return (
                  <Card key={v.id} className="border shadow-sm">
                    <CardContent className="p-4 flex flex-wrap items-center justify-between gap-4">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-sm text-foreground">
                            {v.cleaning_locations?.name || "Cleaning Location"}
                          </span>
                          <Badge
                            variant={v.status === "completed" ? "default" : "outline"}
                            className={
                              v.status === "completed"
                                ? "bg-emerald-600 text-white text-[11px]"
                                : v.status === "in_progress"
                                  ? "bg-blue-500/10 text-blue-700 border-blue-500/20 text-[11px]"
                                  : "text-[11px]"
                            }
                          >
                            {v.status === "completed" ? "Completed" : v.status}
                          </Badge>
                          <Badge variant="secondary" className="font-mono text-xs">
                            {completedCount} / {totalItems} Finished
                          </Badge>
                          {incompleteCount > 0 && (
                            <Badge variant="destructive" className="text-[10px]">
                              {incompleteCount} Exceptions
                            </Badge>
                          )}
                        </div>
                        <div className="flex items-center gap-3 text-xs text-muted-foreground">
                          <span className="flex items-center gap-1">
                            <Calendar className="h-3.5 w-3.5" /> {formatDate(v.scheduled_date || v.target_due_date)}
                          </span>
                          <span>•</span>
                          <span className="flex items-center gap-1">
                            <Users className="h-3.5 w-3.5" /> Assigned: {v.technician_teams?.name || "Cleaning Team"}
                          </span>
                          <span>•</span>
                          <span>
                            Est.{" "}
                            {(v.estimated_cleaning_mins || 90) >= 480
                              ? formatDurationDays((v.estimated_cleaning_mins || 480) / 480)
                              : `${v.estimated_cleaning_mins || 90} mins`}
                          </span>
                        </div>
                        {v.planner_rationale && (
                          <div className="text-xs text-muted-foreground italic">
                            {v.planner_rationale}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {v.status !== "completed" && (
                          <>
                            <Button
                              onClick={() => handleOpenEditVisit(v)}
                              size="sm"
                              variant="outline"
                              className="gap-1.5 text-xs"
                            >
                              <Pencil className="h-3.5 w-3.5" /> Edit
                            </Button>
                            <Button
                              onClick={() => handleDeleteVisit(v)}
                              size="sm"
                              variant="outline"
                              className="gap-1.5 text-xs text-destructive hover:bg-destructive/10 border-destructive/30"
                            >
                              <Trash2 className="h-3.5 w-3.5" /> Delete
                            </Button>
                          </>
                        )}
                        <Button
                          onClick={() => handleOpenExecution(v)}
                          size="sm"
                          variant="outline"
                          className="gap-1.5 text-xs"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5 text-primary" /> View &amp; Update Checklist
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* ───────────────────────────────────────────────────────── */}
      {/* DIALOG 1: Create Cleaning Location */}
      {/* ───────────────────────────────────────────────────────── */}
      <Dialog open={openNewLocDialog} onOpenChange={setOpenNewLocDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Create Cleaning Location Group</DialogTitle>
            <DialogDescription>
              Group multiple rooftop solar installations (e.g. within a residential society or commercial complex) under one coordinated cleaning destination.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label>Location / Society Name *</Label>
              <Input
                placeholder="e.g. Majestica Society or Keshav Kunj"
                value={locForm.name}
                onChange={(e) => setLocForm({ ...locForm, name: e.target.value })}
              />
            </div>

            <div className="space-y-1.5">
              <Label>Physical Address *</Label>
              <Textarea
                placeholder="e.g. Ghodbunder Road, Kasarvadavali, Thane West, Maharashtra"
                value={locForm.address}
                onChange={(e) => setLocForm({ ...locForm, address: e.target.value })}
                rows={2}
              />
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs">People Required</Label>
                <Input
                  type="number"
                  min={1}
                  max={50}
                  value={locForm.required_technicians}
                  onChange={(e) => setLocForm({ ...locForm, required_technicians: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Duration (Days)</Label>
                <Input
                  type="number"
                  min={0.5}
                  max={30}
                  step={0.5}
                  value={locForm.estimated_duration_days}
                  onChange={(e) => setLocForm({ ...locForm, estimated_duration_days: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Cycle (Days)</Label>
                <Input
                  type="number"
                  min={1}
                  max={90}
                  value={locForm.cleaning_cycle_days}
                  onChange={(e) => setLocForm({ ...locForm, cleaning_cycle_days: e.target.value })}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Access / Gate Notes (Optional)</Label>
              <Input
                placeholder="e.g. Gate 2 security clearance required, keys with supervisor"
                value={locForm.notes}
                onChange={(e) => setLocForm({ ...locForm, notes: e.target.value })}
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpenNewLocDialog(false)}>Cancel</Button>
            <Button onClick={handleCreateLocation}>Create Location</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ───────────────────────────────────────────────────────── */}
      {/* DIALOG 1B: Configure Location Group (Crew, Days, Cycle, Logistics) */}
      {/* ───────────────────────────────────────────────────────── */}
      <Dialog open={openConfigDialog} onOpenChange={setOpenConfigDialog}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Settings className="h-4 w-4 text-primary" />
              Configure Location Group — {activeLocation?.name}
            </DialogTitle>
            <DialogDescription>
              Set custom manpower, multi-day duration, cleaning cycle, allowed days, and site logistics for this group.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs">Location Group Name *</Label>
                <Input
                  value={configForm.name}
                  onChange={(e) => setConfigForm({ ...configForm, name: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Preferred Time Window</Label>
                <Input
                  placeholder="e.g. 07:00 – 13:00 or Morning only"
                  value={configForm.preferred_time_window}
                  onChange={(e) => setConfigForm({ ...configForm, preferred_time_window: e.target.value })}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">Physical Address *</Label>
              <Input
                value={configForm.address}
                onChange={(e) => setConfigForm({ ...configForm, address: e.target.value })}
              />
            </div>

            {/* Crew Size, Duration, Cleaning Cycle */}
            <div className="grid grid-cols-3 gap-3 p-3 rounded-lg border bg-muted/20">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold flex items-center gap-1">
                  <Users className="h-3.5 w-3.5 text-primary" /> People Required
                </Label>
                <Input
                  type="number"
                  min={1}
                  max={50}
                  value={configForm.required_technicians}
                  onChange={(e) => setConfigForm({ ...configForm, required_technicians: e.target.value })}
                />
                <p className="text-[10px] text-muted-foreground">Crew headcount</p>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5 text-orange-600" /> Duration (Days)
                </Label>
                <Input
                  type="number"
                  min={0.5}
                  max={30}
                  step={0.5}
                  value={configForm.estimated_duration_days}
                  onChange={(e) => setConfigForm({ ...configForm, estimated_duration_days: e.target.value })}
                />
                <p className="text-[10px] text-muted-foreground">e.g. 0.5, 1, 2, 6</p>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold flex items-center gap-1">
                  <Calendar className="h-3.5 w-3.5 text-emerald-600" /> Cycle (Days)
                </Label>
                <Input
                  type="number"
                  min={1}
                  max={90}
                  value={configForm.cleaning_cycle_days}
                  onChange={(e) => setConfigForm({ ...configForm, cleaning_cycle_days: e.target.value })}
                />
                <p className="text-[10px] text-muted-foreground">Repeat interval</p>
              </div>
            </div>

            {/* Allowed Weekdays */}
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Allowed Cleaning Days</Label>
              <div className="flex flex-wrap gap-1.5">
                {WEEKDAY_OPTIONS.map((w) => {
                  const active = configForm.allowed_weekdays.includes(w.value);
                  return (
                    <button
                      key={w.value}
                      type="button"
                      onClick={() => toggleConfigWeekday(w.value)}
                      className={`px-3 py-1.5 rounded-md text-xs font-semibold border transition-colors ${active
                          ? "bg-primary text-primary-foreground border-primary"
                          : "bg-background text-muted-foreground hover:text-foreground"
                        }`}
                    >
                      {w.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs">Water Supply Notes</Label>
                <Input
                  placeholder="e.g. Booster pump / tanker needed"
                  value={configForm.water_source_notes}
                  onChange={(e) => setConfigForm({ ...configForm, water_source_notes: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Equipment Requirements</Label>
                <Input
                  placeholder="e.g. 50m pipe, ladder, safety harnesses"
                  value={configForm.equipment_requirements}
                  onChange={(e) => setConfigForm({ ...configForm, equipment_requirements: e.target.value })}
                />
              </div>
            </div>

            {/* Structured Operational Site DNA & Standby Routing */}
            <div className="p-3 rounded-lg border bg-muted/20 space-y-3">
              <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Structured Site DNA &amp; Adaptive Dispatch Flags
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <label className="flex items-center gap-2 cursor-pointer text-xs">
                  <input
                    type="checkbox"
                    checked={configForm.has_sprinklers}
                    onChange={(e) => setConfigForm({ ...configForm, has_sprinklers: e.target.checked })}
                    className="rounded"
                  />
                  <span>Has Sprinklers</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-xs">
                  <input
                    type="checkbox"
                    checked={configForm.dry_clean_approved}
                    onChange={(e) => setConfigForm({ ...configForm, dry_clean_approved: e.target.checked })}
                    className="rounded"
                  />
                  <span>Dry-Clean Approved</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-xs">
                  <input
                    type="checkbox"
                    checked={configForm.equipment_staged}
                    onChange={(e) => setConfigForm({ ...configForm, equipment_staged: e.target.checked })}
                    className="rounded"
                  />
                  <span>Equipment Staged</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-xs">
                  <input
                    type="checkbox"
                    checked={configForm.is_standby_eligible}
                    onChange={(e) => setConfigForm({ ...configForm, is_standby_eligible: e.target.checked })}
                    className="rounded"
                  />
                  <span>Standby-Eligible</span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs">Corridor Tag</Label>
                  <Select
                    value={configForm.corridor_tag || "none"}
                    onValueChange={(v) => setConfigForm({ ...configForm, corridor_tag: v === "none" ? "" : v })}
                  >
                    <SelectTrigger className="h-9 text-xs">
                      <SelectValue placeholder="Select corridor..." />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Unassigned</SelectItem>
                      {CORRIDOR_TAG_OPTIONS.map((tag) => (
                        <SelectItem key={tag} value={tag}>{tag}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">Est. Wash Mins (2-person team)</Label>
                  <Input
                    type="number"
                    min={15}
                    max={480}
                    placeholder="Auto-calibrated from kWp / GPS"
                    value={configForm.estimated_wash_mins}
                    onChange={(e) => setConfigForm({ ...configForm, estimated_wash_mins: e.target.value })}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs">Gate Contact Name</Label>
                  <Input
                    placeholder="e.g. Security Supervisor / Society Manager"
                    value={configForm.gate_contact_name}
                    onChange={(e) => setConfigForm({ ...configForm, gate_contact_name: e.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">Gate WhatsApp Phone</Label>
                  <Input
                    type="tel"
                    placeholder="e.g. +91 98765 43210"
                    value={configForm.gate_contact_phone}
                    onChange={(e) => setConfigForm({ ...configForm, gate_contact_phone: e.target.value })}
                  />
                </div>
              </div>
            </div>

            {/* Client Access & Approval Governance Mode */}
            <div className="p-3 rounded-lg border bg-muted/20 space-y-3">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Client Login &amp; Cleaning Approval Mode</Label>
                <Select
                  value={configForm.governance_mode}
                  onValueChange={(v) =>
                    setConfigForm({
                      ...configForm,
                      governance_mode: v as "consolidated_owner" | "society_multi_resident",
                    })
                  }
                >
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="consolidated_owner">
                      Consolidated Owner (1 shared login approves &amp; gets all alerts — e.g. Omya)
                    </SelectItem>
                    <SelectItem value="society_multi_resident">
                      Society + Multi-Resident (Society approves; each flat login gets info notices — e.g. Majestica)
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">
                  {configForm.governance_mode === "society_multi_resident"
                    ? "Society Approver Login (gives cleaning permission)"
                    : "Primary Consolidated Client Login"}
                </Label>
                <Select
                  value={configForm.approver_client_id || "none"}
                  onValueChange={(v) => setConfigForm({ ...configForm, approver_client_id: v === "none" ? "" : v })}
                >
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue placeholder="Select client login" />
                  </SelectTrigger>
                  <SelectContent className="max-h-60">
                    <SelectItem value="none">None selected</SelectItem>
                    {clientProfiles.map((cp) => (
                      <SelectItem key={cp.id} value={cp.id}>
                        {cp.username || cp.full_name || cp.id} {cp.full_name ? `— ${cp.full_name}` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">Gate / Access &amp; Operational Notes</Label>
              <Textarea
                rows={2}
                placeholder="e.g. Security gate pass needed, coordinate with plant manager"
                value={configForm.notes}
                onChange={(e) => setConfigForm({ ...configForm, notes: e.target.value })}
              />
            </div>

            {(activeLocation?.sites?.length || 0) > 0 && (
              <label className="flex items-start gap-2.5 p-2.5 rounded-lg border bg-muted/30 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={configForm.syncToMemberSites}
                  onChange={(e) =>
                    setConfigForm({ ...configForm, syncToMemberSites: e.target.checked })
                  }
                  className="mt-0.5 rounded"
                />
                <span className="text-[11px] text-foreground/90 leading-snug">
                  Apply cleaning cycle ({configForm.cleaning_cycle_days}d), allowed weekdays, and crew sizing across all{" "}
                  <strong>{activeLocation.sites.length}</strong> member sites in this group.
                </span>
              </label>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpenConfigDialog(false)}>Cancel</Button>
            <Button onClick={handleSaveConfig} disabled={savingConfig}>
              {savingConfig ? "Saving..." : "Save Configuration"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ───────────────────────────────────────────────────────── */}
      {/* DIALOG 2: Create New Installation (Cleaning-Only or Monitored) */}
      {/* ───────────────────────────────────────────────────────── */}
      <Dialog open={openNewSiteDialog} onOpenChange={setOpenNewSiteDialog}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>New Solar Installation / Site Record</DialogTitle>
            <DialogDescription>
              Add a new customer installation. Cleaning-only sites do not require inverter telemetry or OEM credentials.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label>Contract Service Tier *</Label>
              <Select
                value={siteForm.service_tier}
                onValueChange={(val: any) => setSiteForm({ ...siteForm, service_tier: val })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="cleaning_only">
                    Cleaning Only (No Inverters/Telemetry Required)
                  </SelectItem>
                  <SelectItem value="full_om">
                    Full O&amp;M / Monitored (Requires Telemetry &amp; Inverters)
                  </SelectItem>
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                {siteForm.service_tier === "cleaning_only"
                  ? "✓ Zero OEM credentials needed. No false offline alerts. Appears in cleaning schedules and reports."
                  : "Includes full technical string monitoring, telemetry ingestion, and inverter diagnostics."}
              </p>
            </div>

            <div className="space-y-1.5">
              <Label>Installation / Customer Name *</Label>
              <Input
                placeholder="e.g. Majestica Flat 101 - A. Mehta"
                value={siteForm.name}
                onChange={(e) => setSiteForm({ ...siteForm, name: e.target.value })}
              />
            </div>

            <div className="space-y-1.5">
              <Label>Physical Location / Address *</Label>
              <Input
                placeholder="e.g. Thane West, Maharashtra"
                value={siteForm.location}
                onChange={(e) => setSiteForm({ ...siteForm, location: e.target.value })}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Installed Capacity (kWp)</Label>
                <Input
                  type="number"
                  step="0.1"
                  value={siteForm.capacity_kwp}
                  onChange={(e) => setSiteForm({ ...siteForm, capacity_kwp: e.target.value })}
                />
              </div>

              <div className="space-y-1.5">
                <Label>Cleaning Cycle (Days)</Label>
                <Input
                  type="number"
                  value={siteForm.cleaning_cycle_days}
                  onChange={(e) => setSiteForm({ ...siteForm, cleaning_cycle_days: e.target.value })}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Assign to Cleaning Location Group (Optional)</Label>
              <Select
                value={siteForm.cleaning_location_id}
                onValueChange={(val) => setSiteForm({ ...siteForm, cleaning_location_id: val })}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Standalone Installation (No Group)" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="">Standalone Installation (No Group)</SelectItem>
                  {locations.map((loc) => (
                    <SelectItem key={loc.id} value={loc.id}>
                      {loc.name} ({loc.address})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpenNewSiteDialog(false)}>Cancel</Button>
            <Button onClick={handleCreateInstallation}>Save Installation</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ───────────────────────────────────────────────────────── */}
      {/* DIALOG 3: Add Existing Site to Location */}
      {/* ───────────────────────────────────────────────────────── */}
      <Dialog open={openAddMemberDialog} onOpenChange={setOpenAddMemberDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add Installation to {activeLocation?.name}</DialogTitle>
            <DialogDescription>
              Link an existing site in Solar Assist to this physical cleaning location.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label>Select Installation</Label>
              {availableSitesToAdd.length === 0 ? (
                <p className="text-xs text-muted-foreground py-2">
                  All sites are already assigned to a cleaning group. Remove a site from its current group first to reassign it.
                </p>
              ) : (
                <Select value={selectedSiteIdToAdd} onValueChange={setSelectedSiteIdToAdd}>
                  <SelectTrigger>
                    <SelectValue placeholder="Choose an unassigned site from fleet..." />
                  </SelectTrigger>
                  <SelectContent className="max-h-60">
                    {availableSitesToAdd.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name} ({s.capacity_kwp} kWp · {s.service_tier === "cleaning_only" ? "Cleaning Only" : "Full O&M"})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpenAddMemberDialog(false)}>Cancel</Button>
            <Button onClick={handleAddMemberSite} disabled={!selectedSiteIdToAdd}>Add to Group</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ───────────────────────────────────────────────────────── */}
      {/* DIALOG 4: Schedule Coordinated Visit */}
      {/* ───────────────────────────────────────────────────────── */}
      <Dialog open={openScheduleDialog} onOpenChange={setOpenScheduleDialog}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Schedule Coordinated Visit for {activeLocation?.name}</DialogTitle>
            <DialogDescription>
              Dispatches one cleaning crew to service all selected installations at this physical location in one coordinated visit.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            {activeLocation && (
              <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-lg border bg-muted/30 text-xs">
                <span className="font-semibold text-foreground">Group Requirements:</span>
                <Badge variant="outline" className="text-[11px] gap-1">
                  <Users className="h-3 w-3 text-primary" />
                  {Number(activeLocation.required_technicians ?? 2)}{" "}
                  {Number(activeLocation.required_technicians ?? 2) === 1 ? "Person" : "People"}
                </Badge>
                <Badge variant="outline" className="text-[11px] gap-1">
                  <Clock className="h-3 w-3 text-orange-600" />
                  {formatDurationDays(activeLocation.estimated_duration_days)}
                </Badge>
                {activeLocation.preferred_time_window && (
                  <Badge variant="secondary" className="text-[11px]">
                    {activeLocation.preferred_time_window}
                  </Badge>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Target Date *</Label>
                <Input
                  type="date"
                  value={scheduleForm.scheduled_date}
                  onChange={(e) => setScheduleForm({ ...scheduleForm, scheduled_date: e.target.value })}
                />
              </div>

              <div className="space-y-1.5">
                <Label>Assign Cleaning Crew *</Label>
                <Select
                  value={scheduleForm.team_id}
                  onValueChange={(val) => setScheduleForm({ ...scheduleForm, team_id: val })}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select team..." />
                  </SelectTrigger>
                  <SelectContent>
                    {teams.map((t) => (
                      <SelectItem key={t.id} value={t.id}>
                        {t.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Access &amp; Shift Notes</Label>
              <Input
                placeholder="e.g. Coordinated building wash with society security"
                value={scheduleForm.notes}
                onChange={(e) => setScheduleForm({ ...scheduleForm, notes: e.target.value })}
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <Label className="text-xs">Installations Included ({scheduleForm.selectedSiteIds.length} of {activeLocation?.sites?.length || 0})</Label>
                <div className="space-x-2">
                  <button
                    type="button"
                    onClick={() => setScheduleForm({ ...scheduleForm, selectedSiteIds: (activeLocation?.sites || []).map((s: any) => s.id) })}
                    className="text-primary hover:underline"
                  >
                    Select All
                  </button>
                  <span>·</span>
                  <button
                    type="button"
                    onClick={() => setScheduleForm({ ...scheduleForm, selectedSiteIds: [] })}
                    className="text-muted-foreground hover:underline"
                  >
                    Clear
                  </button>
                </div>
              </div>

              <div className="max-h-48 overflow-y-auto border rounded-md p-2 space-y-1.5 bg-muted/10">
                {(activeLocation?.sites || []).map((site: any) => {
                  const isChecked = scheduleForm.selectedSiteIds.includes(site.id);
                  return (
                    <label
                      key={site.id}
                      className="flex items-center gap-2 p-1.5 rounded hover:bg-muted/40 cursor-pointer text-xs"
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setScheduleForm({
                              ...scheduleForm,
                              selectedSiteIds: [...scheduleForm.selectedSiteIds, site.id],
                            });
                          } else {
                            setScheduleForm({
                              ...scheduleForm,
                              selectedSiteIds: scheduleForm.selectedSiteIds.filter((id) => id !== site.id),
                            });
                          }
                        }}
                        className="rounded border-gray-300 text-primary focus:ring-primary h-4 w-4"
                      />
                      <span className="font-medium text-foreground">{site.name}</span>
                      <span className="text-muted-foreground text-[11px] ml-auto">
                        {site.capacity_kwp} kWp · {site.service_tier === "cleaning_only" ? "Cleaning Only" : "Full O&M"}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpenScheduleDialog(false)}>Cancel</Button>
            <Button onClick={handleScheduleCoordinatedVisit} className="bg-emerald-600 hover:bg-emerald-700 text-white">
              Schedule {scheduleForm.selectedSiteIds.length} Installations
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ───────────────────────────────────────────────────────── */}
      {/* DIALOG 5: Execution & Installation Checklist Modal */}
      {/* ───────────────────────────────────────────────────────── */}
      <Dialog open={openExecutionDialog} onOpenChange={setOpenExecutionDialog}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Coordinated Visit Checklist &amp; Evidence</DialogTitle>
            <DialogDescription>
              {activeVisit?.cleaning_locations?.name} • Scheduled {formatDate(activeVisit?.scheduled_date || activeVisit?.target_due_date)}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            {/* Quick action bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 p-3 bg-muted/20 border rounded-lg">
              <div>
                <span className="text-xs font-semibold text-foreground">
                  Completion Progress:{" "}
                  {visitItems.filter((i) => i.status === "completed").length} of {visitItems.length} Installations Done
                </span>
              </div>
              <Button
                type="button"
                onClick={handleMarkAllItemsCompleted}
                size="sm"
                variant="outline"
                className="gap-1.5 text-xs bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20"
              >
                <Check className="h-3.5 w-3.5" /> Mark All 100% Completed
              </Button>
            </div>

            {/* Installation items checklist */}
            <div className="space-y-2">
              <Label className="text-xs font-semibold">Individual Installation Status</Label>
              <div className="border rounded-md divide-y max-h-72 overflow-y-auto">
                {visitItems.map((item, idx) => {
                  const siteName = item.sites?.name || "Installation";
                  const isCompleted = item.status === "completed";

                  return (
                    <div key={item.id || idx} className="p-2.5 flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-muted/10">
                      <div className="space-y-0.5 max-w-[280px]">
                        <div className="font-semibold text-foreground flex items-center gap-1.5">
                          <span>{idx + 1}.</span> {siteName}
                        </div>
                        {item.notes && (
                          <div className="text-[11px] text-amber-600 dark:text-amber-400 italic">
                            Exception: {item.notes}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 ml-auto">
                        <Select
                          value={item.status}
                          onValueChange={(val) => {
                            if (val === "incomplete" || val === "skipped" || val === "issue") {
                              const note = prompt(`Enter reason for ${val} on "${siteName}":`, item.notes || "Terrace locked / access issue");
                              handleUpdateItemStatus(item.site_id, val, note || "Access unavailable");
                            } else {
                              handleUpdateItemStatus(item.site_id, val);
                            }
                          }}
                        >
                          <SelectTrigger className="h-8 text-xs w-32">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="completed">Completed</SelectItem>
                            <SelectItem value="pending">Pending</SelectItem>
                            <SelectItem value="incomplete">Incomplete</SelectItem>
                            <SelectItem value="skipped">Skipped</SelectItem>
                            <SelectItem value="issue">Issue</SelectItem>
                          </SelectContent>
                        </Select>

                        <Badge
                          variant={isCompleted ? "default" : "secondary"}
                          className={isCompleted ? "bg-emerald-600 text-white text-[10px]" : "text-[10px]"}
                        >
                          {item.status}
                        </Badge>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Shared Photographic Evidence Note */}
            <div className="p-3 bg-blue-500/5 border border-blue-500/20 rounded-lg text-xs space-y-1 text-blue-900 dark:text-blue-300">
              <div className="font-semibold flex items-center gap-1.5">
                <Camera className="h-4 w-4" /> Shared Photographic Evidence
              </div>
              <p className="text-[11px] text-muted-foreground">
                Visit-level photographs (Safety gear, Before, After) apply across all installations at this shared society rooftop. Technicians are not forced to upload 25 duplicate sets of photos for a single building.
              </p>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpenExecutionDialog(false)}>Cancel</Button>
            <Button onClick={handleSaveExecution} className="bg-primary text-primary-foreground">
              Save Execution Checklist
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Coordinated Visit Dialog */}
      <Dialog open={openEditVisitDialog} onOpenChange={setOpenEditVisitDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Edit Scheduled Coordinated Visit</DialogTitle>
            <DialogDescription>
              Reschedule or reassign {editingVisit?.cleaning_locations?.name || "this group visit"}. Updates sync automatically to the Monthly Planner, Technician Route, and Client Portal.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2 text-xs">
            <div className="space-y-1.5">
              <Label>Scheduled Date *</Label>
              <Input
                type="date"
                value={editVisitForm.scheduled_date}
                onChange={(e) => setEditVisitForm({ ...editVisitForm, scheduled_date: e.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Assigned Team</Label>
              <Select
                value={editVisitForm.team_id}
                onValueChange={(val) => setEditVisitForm({ ...editVisitForm, team_id: val })}
              >
                <SelectTrigger className="h-9 text-xs">
                  <SelectValue placeholder="Select team" />
                </SelectTrigger>
                <SelectContent>
                  {teams.map((tm) => (
                    <SelectItem key={tm.id} value={tm.id}>
                      {tm.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Notes</Label>
              <Textarea
                value={editVisitForm.notes}
                onChange={(e) => setEditVisitForm({ ...editVisitForm, notes: e.target.value })}
                rows={3}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpenEditVisitDialog(false)}>
              Cancel
            </Button>
            <Button onClick={handleSaveEditVisit} disabled={savingEditVisit}>
              {savingEditVisit ? "Saving..." : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

