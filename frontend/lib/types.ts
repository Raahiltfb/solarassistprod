// Shared TypeScript types mirroring the Supabase schema.

export type Role = "super_admin" | "epc_admin" | "senior_technician" | "technician" | "client";

export type AlertSeverity = "low" | "medium" | "high" | "critical";
export type AlertStatus = "open" | "acknowledged" | "resolved";
export type TicketStatus = "open" | "in_progress" | "on_hold" | "resolved" | "closed";
export type TicketPriority = "p1" | "p2" | "p3" | "p4";
export type OemProvider = "solis" | "growatt" | "sungrow" | "feston" | "suryalogix";
export type TroubleshootingStage =
  | "new"
  | "acknowledged"
  | "diagnosing"
  | "physical_inspection_required"
  | "delegated"
  | "visit_in_progress"
  | "awaiting_senior_review"
  | "resolved"
  | "closed"
  | "escalated";
export type ResolutionMode = "auto_resolved" | "remote_resolved" | "physically_resolved";
export type InverterStatus = "online" | "offline" | "fault" | "standby";

export type WorkOrderType = "cleaning" | "maintenance" | "inspection" | "alarm_investigation";
export type WorkOrderStatus = "draft" | "scheduled" | "en_route" | "in_progress" | "completed" | "cancelled";
export type RouteStatus = "draft" | "optimized" | "published" | "completed";
export type NotificationChannel = "email" | "sms";
export type NotificationStatus = "pending" | "sent" | "failed" | "cancelled";

export interface Organization {
  id: string;
  name: string;
  slug: string;
  logo_url: string | null;
  primary_color: string | null;
  created_at: string;
}

export interface Profile {
  id: string;
  org_id: string | null;
  username?: string | null;
  email?: string | null;
  full_name: string;
  role: Role;
  phone: string | null;
  avatar_url: string | null;
  base_latitude?: number | null;
  base_longitude?: number | null;
  base_address?: string | null;
  created_at: string;
}

export interface Site {
  id: string;
  org_id: string;
  name: string;
  location: string;
  latitude: number;
  longitude: number;
  capacity_kwp: number;
  commissioned_on: string;
  cleaning_cycle_days: number;
  last_cleaned_on: string | null;
  next_cleaning_date: string | null;
  cleaning_schedule_type: "suggested" | "manual" | "approved" | null;
  cleaning_schedule_notes: string | null;
  client_id: string | null;
  client_org_id: string | null;
  grid_tariff_inr_per_kwh: number | null;
  status: "active" | "inactive" | "commissioning";
  service_tier: "full_om" | "cleaning_only";
  cleaning_location_id?: string | null;
  has_sprinklers?: boolean;
  dry_clean_approved?: boolean;
  equipment_staged?: boolean;
  is_standby_eligible?: boolean;
  estimated_wash_mins?: number | null;
  setup_overhead_mins?: number | null;
  corridor_tag?: string | null;
  gate_contact_name?: string | null;
  gate_contact_phone?: string | null;
  gate_rejection_count?: number | null;
  last_gate_rejection_weekday?: number | null;
  timezone: string;
  created_at: string;
}

export const CORRIDOR_TAG_OPTIONS = [
  "Palava-Shilphata",
  "Taloja-MIDC",
  "Panvel-Khandeshwar",
  "Sion-Panvel-Highway",
  "Mumbai-Suburbs",
  "Thane",
  "Alibaug",
  "Pune-PCMC",
] as const;

export type TeamPodType = "core_amc" | "heavy_ci" | "trial_overflow" | "pune_regional";

export interface CleaningLocation {
  id: string;
  org_id: string;
  name: string;
  address: string;
  latitude?: number | null;
  longitude?: number | null;
  notes?: string | null;
  required_technicians?: number | null;
  estimated_duration_days?: number | null;
  cleaning_cycle_days?: number | null;
  allowed_weekdays?: number[] | null;
  preferred_time_window?: string | null;
  water_source_notes?: string | null;
  equipment_requirements?: string | null;
  has_sprinklers?: boolean;
  dry_clean_approved?: boolean;
  equipment_staged?: boolean;
  is_standby_eligible?: boolean;
  estimated_wash_mins?: number | null;
  setup_overhead_mins?: number | null;
  corridor_tag?: string | null;
  gate_contact_name?: string | null;
  gate_contact_phone?: string | null;
  gate_rejection_count?: number | null;
  last_gate_rejection_weekday?: number | null;
  requires_all_region_teams?: boolean;
  governance_mode?: "consolidated_owner" | "society_multi_resident";
  approver_client_id?: string | null;
  created_at: string;
  updated_at: string;
  sites?: Site[];
  total_installations?: number;
  total_capacity_kwp?: number;
}

export type CleaningVisitItemStatus = "pending" | "completed" | "incomplete" | "skipped" | "issue";

export interface CleaningVisitItem {
  id: string;
  cleaning_visit_id: string;
  site_id: string;
  status: CleaningVisitItemStatus;
  notes?: string | null;
  completed_at?: string | null;
  before_photo_url?: string | null;
  after_photo_url?: string | null;
  created_at: string;
  updated_at: string;
  sites?: Site;
}

export interface Inverter {
  id: string;
  site_id: string;
  oem: OemProvider;
  oem_device_id: string;
  model: string;
  serial_number: string;
  capacity_kw: number;
  string_count: number;
  status: InverterStatus;
  last_seen_at: string | null;
  installed_on: string;
}

export interface StringEntity {
  id: string;
  inverter_id: string;
  string_index: number;
  modules_count?: number | null;
  capacity_kw: number;
  status: "ok" | "underperforming" | "fault";
}

export interface Telemetry {
  id: string;
  inverter_id: string;
  timestamp: string;
  ac_power_kw: number;
  dc_power_kw: number;
  energy_kwh: number;
  efficiency_pct: number;
  temperature_c: number;
}

export type ActionDecisionClass =
  | "MONITOR"
  | "NOTIFY"
  | "INVESTIGATE"
  | "SCHEDULE"
  | "DISPATCH_IMMEDIATELY"
  | "ESCALATE";

export interface DecisionResult {
  decision_class: ActionDecisionClass;
  confidence_pct: number;
  reasoning: string;
  affected_capacity_kwp?: number;
  recurrence_count_7d?: number;
  recommended_technician_id?: string | null;
  recommended_technician_name?: string | null;
  automated_ticket_created: boolean;
  automated_job_created: boolean;
  automated_job_id?: string | null;
  admin_override_required: boolean;
}

export interface Alert {
  id: string;
  org_id: string;
  site_id: string;
  inverter_id: string | null;
  code: string;
  title: string;
  description: string | null;
  severity: AlertSeverity;
  status: AlertStatus;
  triggered_at: string;
  acknowledged_at: string | null;
  acknowledged_by: string | null;
  resolved_at: string | null;
  requires_technician?: boolean | null;
  ticket_id?: string | null;
  alarm_code?: string | null;
  oem?: string | null;
  category?: string | null;
  is_auto_resolvable?: boolean | null;
  recommended_action?: string | null;
  action_decision_class?: ActionDecisionClass | null;
  decision_confidence_pct?: number | null;
  decision_reasoning?: string | null;
}

export interface Ticket {
  id: string;
  org_id: string;
  site_id: string;
  alert_id: string | null;
  title: string;
  description: string | null;
  status: TicketStatus;
  priority: TicketPriority;
  assignee_id: string | null;
  created_by: string | null;
  sla_due_at: string | null;
  resolved_at: string | null;
  created_at: string;
  action_decision_class?: ActionDecisionClass | null;
  decision_confidence_pct?: number | null;
  decision_reasoning?: string | null;
}

export interface WorkOrder {
  id: string;
  org_id: string;
  site_id: string;
  ticket_id?: string | null;
  technician_id?: string | null;
  created_by?: string | null;
  title: string;
  description?: string | null;
  type: WorkOrderType;
  status: WorkOrderStatus;
  scheduled_date?: string | null;
  estimated_duration_mins: number;
  check_in_at?: string | null;
  check_in_lat?: number | null;
  check_in_lng?: number | null;
  completed_at?: string | null;
  client_acknowledged_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface DailyRoute {
  id: string;
  org_id: string;
  technician_id: string;
  date: string;
  status: RouteStatus;
  start_location_lat?: number | null;
  start_location_lng?: number | null;
  total_distance_km: number;
  total_travel_mins: number;
  created_at: string;
}

export interface RouteStop {
  id: string;
  route_id: string;
  work_order_id: string;
  sequence_order: number;
  estimated_arrival?: string | null;
  travel_time_mins: number;
  distance_km: number;
  created_at: string;
}

export interface WorkOrderNotification {
  id: string;
  org_id: string;
  work_order_id: string;
  recipient_id?: string | null;
  recipient_email: string;
  channel: NotificationChannel;
  event_type: string;
  status: NotificationStatus;
  scheduled_for: string;
  sent_at?: string | null;
  error_message?: string | null;
  created_at: string;
}

export interface CleaningLog {
  id: string;
  site_id: string;
  work_order_id?: string | null;
  cleaning_visit_id?: string | null;
  performed_by: string | null;
  performed_at: string;
  next_due_on: string | null;
  remarks: string | null;
  before_photo_url: string | null;
  after_photo_url: string | null;
  safety_photo_url: string | null;
  damage_observed: boolean;
  damage_type: string | null;
  damage_photo_url: string | null;
  attempt_status?: "completed" | "attempted_not_completed" | null;
  not_done_reason?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  gps_accuracy?: number | null;
  geo_tagged_at?: string | null;
  client_acknowledged_at?: string | null;
  client_acknowledged_damage?: boolean | null;
}

export interface MaintenanceRemark {
  id: string;
  ticket_id: string;
  author_id: string;
  body: string;
  created_at: string;
}

export interface OemIntegration {
  id: string;
  org_id: string;
  provider: OemProvider;
  config: Record<string, unknown>;
  is_active: boolean;
  last_sync_at: string | null;
}

export type PlanStatus = "draft" | "review" | "approved" | "published" | "completed";
export type ConstraintSeverity = "valid" | "warning" | "blocking";

export interface TechnicianTeam {
  id: string;
  org_id: string;
  name: string;
  base_latitude?: number | null;
  base_longitude?: number | null;
  base_address?: string | null;
  color_code?: string | null;
  is_active: boolean;
  team_pod_type?: TeamPodType;
  daily_shift_mins?: number | null;
  buffer_reserve_pct?: number | null;
  created_at: string;
}

export interface TechnicianTeamMember {
  id: string;
  team_id: string;
  technician_id: string;
  created_at: string;
  profiles?: Profile | null;
}

export const DEFAULT_SYSTEM_CLEANING_POLICY = {
  normal_interval_days: 15,
  monsoon_interval_days: 30,
  monsoon_start_md: "06-01",
  monsoon_end_md: "09-30",
  allowed_weekdays: [1, 2, 3, 4, 5],
  estimated_cleaning_mins: 90,
  required_teams: 1,
};

export interface SiteCleaningRule {
  id: string;
  site_id: string;
  is_configured: boolean;
  is_override?: boolean;
  normal_interval_days: number | null;
  monsoon_interval_days: number | null;
  monsoon_start_md: string | null;
  monsoon_end_md: string | null;
  allowed_weekdays: number[] | null;
  blackout_dates: string[] | null;
  estimated_cleaning_mins: number;
  required_teams?: number | null;
  created_at: string;
  updated_at: string;
}

export interface CleaningPlan {
  id: string;
  org_id: string;
  year: number;
  month: number;
  status: PlanStatus;
  planning_capacity_mins: number;
  scheduling_tolerance_days: number;
  notes?: string | null;
  created_by?: string | null;
  approved_by?: string | null;
  approved_at?: string | null;
  published_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CleaningPlanAssignment {
  id: string;
  plan_id: string;
  site_id: string;
  team_id: string;
  target_date: string;
  scheduled_date: string;
  sequence_order: number;
  estimated_cleaning_mins: number;
  estimated_travel_mins: number;
  estimated_distance_km: number;
  constraint_state: ConstraintSeverity;
  constraint_notes?: string | null;
  scheduler_rationale?: string | null;
  created_at: string;
  updated_at: string;
  sites?: Site | null;
  technician_teams?: TechnicianTeam | null;
}

export type { CleaningVisitStatus, CleaningVisit, UnscheduledReason } from "./cleaning-domain";

// ─────────────────────────────────────────────────────────────
// PHASE 9: OPERATIONAL INFRASTRUCTURE TYPES
// ─────────────────────────────────────────────────────────────

export type InventoryCategory =
  | "inverter_spare"
  | "dc_electrical"
  | "ac_electrical"
  | "modules"
  | "sensors_monitoring"
  | "cleaning_tools"
  | "consumables";

export interface InventoryItem {
  id: string;
  org_id: string;
  sku: string;
  name: string;
  category: InventoryCategory;
  description?: string | null;
  unit_of_measure: string;
  unit_cost_inr: number;
  quantity_on_hand: number;
  min_reorder_level: number;
  storage_location: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export type InventoryTransactionType =
  | "stock_in"
  | "consumed"
  | "transferred"
  | "returned"
  | "adjusted";

export interface InventoryTransaction {
  id: string;
  org_id: string;
  item_id: string;
  site_id?: string | null;
  ticket_id?: string | null;
  work_order_id?: string | null;
  transaction_type: InventoryTransactionType;
  quantity: number;
  unit_cost_inr?: number | null;
  performed_by?: string | null;
  notes?: string | null;
  created_at: string;
  inventory_items?: InventoryItem | null;
  sites?: Site | null;
  profiles?: Profile | null;
}

export type ContractType =
  | "cleaning_only_amc"
  | "full_om"
  | "comprehensive_amc"
  | "semi_comprehensive"
  | "preventive_cleaning"
  | "monitoring_only";

export type ContractStatus = "active" | "pending_renewal" | "expired" | "terminated";

export type BillingFrequency = "monthly" | "quarterly" | "half_yearly" | "annually";

export type SlaTier = "premium" | "standard" | "basic";

export interface Contract {
  id: string;
  org_id: string;
  site_id: string;
  client_org_id?: string | null;
  contract_number: string;
  contract_type: ContractType;
  start_date: string;
  end_date: string;
  status: ContractStatus;
  billing_frequency: BillingFrequency;
  contract_value_inr: number;
  billing_amount_per_cycle_inr: number;
  annual_escalation_pct?: number;
  sla_tier: SlaTier;
  payment_terms_days: number;
  contracted_cleanings_count?: number | null;
  auto_renew: boolean;
  terms_notes?: string | null;
  created_at: string;
  updated_at: string;
  sites?: Site | null;
  sla_policies?: SlaPolicy[] | null;
}

export interface SlaPolicy {
  id: string;
  org_id: string;
  contract_id: string;
  tier_name: SlaTier;
  p1_response_hours: number;
  p1_resolution_hours: number;
  p2_response_hours: number;
  p2_resolution_hours: number;
  p3_response_hours: number;
  p3_resolution_hours: number;
  uptime_guarantee_percent: number;
  penalty_per_hour_breach_inr: number;
  created_at: string;
}

export type InvoiceStatus = "draft" | "issued" | "paid" | "overdue" | "cancelled";

export interface BillingInvoice {
  id: string;
  org_id: string;
  contract_id?: string | null;
  site_id?: string | null;
  invoice_number: string;
  invoice_date: string;
  due_date: string;
  period_start: string;
  period_end: string;
  base_amount_inr: number;
  spares_amount_inr: number;
  penalty_credit_inr: number;
  tax_amount_inr: number;
  total_amount_inr: number;
  status: InvoiceStatus;
  payment_date?: string | null;
  payment_reference?: string | null;
  notes?: string | null;
  created_at: string;
  updated_at: string;
  contracts?: Contract | null;
  sites?: Site | null;
}




