/**
 * Client Portal Sanitizer Utility.
 * Ensures all client-facing copy is presentation-focused, OEM-agnostic, and reassuring.
 * Completely strips out raw OEM error codes, string/MPPT metadata, internal SLAs, and technician phone numbers.
 * Reflects Phase 6 Telemetry Verification lifecycle transparently.
 */
import { getTodayIST, toDateIST, isWithinAdvanceWindow, diffCalendarDays } from "./cleaning-schedule-sync";
import { parsePhotoUrls } from "./photo-evidence";

/**
 * Strips internal operational tags (e.g. [GPS: 19.17, 73.07 (±50m)], [Group: Alcove], [Day 1/2 ...])
 * from technician remarks before displaying them in the client portal or client reports.
 */
export function sanitizeClientRemarks(remarks: string | null | undefined): string {
  if (!remarks) return "";
  return remarks
    .replace(/\[GPS:[^\]]*\]/gi, "")
    .replace(/\[Group:[^\]]*\]/gi, "")
    .replace(/\[Day\s+\d+\/\d+[^\]]*\]/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export interface ClientInverterStatus {
  badgeText: string;
  badgeVariant: "success" | "warning" | "destructive" | "secondary";
  message: string;
}

export function getSanitizedInverterStatus(
  status: string | undefined,
  serialNumber: string,
  isStale: boolean
): ClientInverterStatus {
  if (isStale || status === "offline") {
    return {
      badgeText: "Attention Needed",
      badgeVariant: "warning",
      message: `Solar Inverter (${serialNumber}) needs attention. Solar Assist is actively investigating this item.`,
    };
  }

  const st = status?.toLowerCase();
  if (st === "fault") {
    return {
      badgeText: "Service Check",
      badgeVariant: "warning",
      message: `Solar Inverter (${serialNumber}) experienced a minor operational pause. Solar Assist is monitoring performance closely.`,
    };
  }

  if (st === "standby") {
    return {
      badgeText: "Standby",
      badgeVariant: "secondary",
      message: `Solar Inverter (${serialNumber}) is in standby mode (low sunlight or grid sync pause).`,
    };
  }

  return {
    badgeText: "Operating Normally",
    badgeVariant: "success",
    message: `Solar Inverter (${serialNumber}) is running smoothly.`,
  };
}

export interface ClientServiceEvent {
  id: string;
  type: "detected" | "auto_resolved" | "technician_visit" | "verifying" | "reopened";
  title: string;
  description: string;
  timestamp: string;
  safety_photo_url?: string | null;
  before_photo_url?: string | null;
  after_photo_url?: string | null;
  damage_photo_url?: string | null;
  photos?: string[];
  actionable?: "cleaning_ack" | "cleaning_schedule_ack";
  actionableId?: string;
  actionableStatus?: "pending" | "completed";
  actionableContext?: any;
  verificationStatus?: string | null;
  technicianFindings?: string | null;
}

export type ClientActionStatus = 
  | "auto_resolved"
  | "acknowledged"
  | "scheduled"
  | "dispatched"
  | "in_progress"
  | "physically_resolved"
  | "escalated"
  | "reported";

export type ResolutionType = "automated" | "technician" | "none";

export interface WorkflowStepItem {
  label: string;
  desc: string;
  status: "completed" | "current" | "upcoming";
  timestamp?: string;
}

export interface ClientServiceRequest {
  id: string;
  ticketNumber: string;
  siteName: string;
  title: string;
  macroCategory: "Inverter Service" | "String Optimization" | "Connectivity & Gateway" | "Panel Maintenance" | "Grid Outage";
  status: ClientActionStatus;
  statusLabel: string;
  statusBadgeVariant: "default" | "success" | "warning" | "secondary" | "destructive";
  resolutionType: ResolutionType;
  actionTakenLabel: string;
  explanation: string;
  whatIsGoingOn: string;
  whatSaIsDoing: string;
  resolutionSummary?: string;
  technicianFindings?: string | null;
  preRepairMetric?: string | null;
  postRepairMetric?: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string | null;
  beforePhotoUrl?: string | null;
  afterPhotoUrl?: string | null;
  workflowSteps: WorkflowStepItem[];
}

export interface MacroTechnicalInfo {
  title: string;
  description: string;
  whatIsGoingOn: string;
  whatSaIsDoing: string;
  category: ClientServiceRequest["macroCategory"];
}

export function getMacroTechnicalDescription(
  alertOrTitle: any,
  siteName: string
): MacroTechnicalInfo {
  const codeUpper = (
    typeof alertOrTitle === "string"
      ? alertOrTitle
      : alertOrTitle.code || alertOrTitle.alarm_code || ""
  ).toUpperCase();
  const titleUpper = (
    typeof alertOrTitle === "string"
      ? alertOrTitle
      : alertOrTitle.title || ""
  ).toUpperCase();

  // 1. Inverter Safety / Isolation / Shutdown
  if (
    codeUpper.includes("SOLIS_ERR_01") ||
    codeUpper.includes("1038") ||
    titleUpper.includes("SHUTDOWN") ||
    titleUpper.includes("ISOLATION") ||
    titleUpper.includes("INVERTER FAULT") ||
    titleUpper.includes("POWER-FAULT")
  ) {
    return {
      title: "Inverter Safety Monitoring Active",
      description: `Inverter operating parameter variation reached safety boundary at ${siteName}. Solar Assist automated supervisory controls paused feeding while evaluating telemetry.`,
      whatIsGoingOn: `Inverter internal safety sensors detected an abnormal electrical boundary (such as insulation resistance, DC ground leakage, or phase balance) and safely paused the unit.`,
      whatSaIsDoing: `Solar Assist automated supervisory system is monitoring telemetry parameters, evaluating grid stability, and verifying whether automatic recovery occurs.`,
      category: "Inverter Service",
    };
  }

  // 2. String Anomaly / DC Underperformance (Phase 5)
  if (
    codeUpper.includes("STRING_PERFORMANCE") ||
    codeUpper.includes("STR") ||
    titleUpper.includes("STRING") ||
    titleUpper.includes("UNDERPERFORM") ||
    titleUpper.includes("VARIANCE")
  ) {
    return {
      title: "String Performance Variance Supervised",
      description: `String voltage or current variance detected across PV circuits at ${siteName}. Solar Assist telemetry engine is tracking performance.`,
      whatIsGoingOn: `Telemetry sensors detected a minor current or voltage variance between parallel solar panel rows (strings), likely caused by localized roof shading, module dust accumulation, or connection resistance.`,
      whatSaIsDoing: `Solar Assist automated performance engine is continuously analyzing daily string current-voltage curves to track balance across PV strings.`,
      category: "String Optimization",
    };
  }

  // 3. Connectivity / Gateway Offline
  if (
    codeUpper.includes("1D4C2") ||
    codeUpper.includes("COMM") ||
    titleUpper.includes("INTERNET") ||
    titleUpper.includes("WIFI") ||
    titleUpper.includes("GATEWAY") ||
    titleUpper.includes("DISCONNECTED") ||
    titleUpper.includes("COMMUNICATION") ||
    titleUpper.includes("LOSS OF INTERNET")
  ) {
    return {
      title: "Data Gateway Connectivity Supervised",
      description: `Site data gateway communication pause detected at ${siteName}. Inverters continue generating solar electricity normally; Solar Assist is checking local network link.`,
      whatIsGoingOn: `The local communication module (data logger / Wi-Fi dongle) temporarily paused sending telemetry data. Your solar panels and inverters are continuing to generate solar electricity normally.`,
      whatSaIsDoing: `Solar Assist automated systems are running diagnostic ping retries and supervising network re-establishment. All solar generation figures are buffered safely in equipment memory and will automatically sync once connectivity resumes.`,
      category: "Connectivity & Gateway",
    };
  }

  // 4. Grid feeder outage & fluctuations (1015 OV-G-F, 1011/1010 OV-G-V, F015 UN-G-V, 101A PHASE-FAULT, etc.)
  if (
    codeUpper.includes("1015") ||
    codeUpper.includes("1011") ||
    codeUpper.includes("1010") ||
    codeUpper.includes("F015") ||
    codeUpper.includes("101A") ||
    codeUpper.includes("GRID") ||
    titleUpper.includes("GRID") ||
    titleUpper.includes("DISCOM") ||
    titleUpper.includes("FREQUENCY") ||
    titleUpper.includes("OV-G-") ||
    titleUpper.includes("UN-G-") ||
    titleUpper.includes("PHASE-FAULT") ||
    titleUpper.includes("BLACKOUT")
  ) {
    const isOverFreq = codeUpper.includes("1015") || titleUpper.includes("FREQUENCY");
    const isVoltage = codeUpper.includes("1011") || codeUpper.includes("1010") || codeUpper.includes("F015") || titleUpper.includes("VOLTAGE");
    const specificType = isOverFreq
      ? "Frequency Variation"
      : isVoltage
      ? "Voltage Fluctuation"
      : "Outage / Instability";

    return {
      title: "External Utility Grid Outage Monitored",
      description: `External electricity board (DISCOM) grid power is currently unavailable at ${siteName}. System will automatically resume export as soon as grid stabilizes.`,
      whatIsGoingOn: `The external power grid supplied by the local electricity board (DISCOM) experienced a temporary ${specificType.toLowerCase()} outside standard utility operating boundaries.`,
      whatSaIsDoing: `Solar Assist automated safety controls safely paused inverter export to protect your on-site electrical assets from utility surges. Automated sensors are continuously monitoring the grid line and will reconnect solar power generation the moment utility parameters stabilize.`,
      category: "Grid Outage",
    };
  }

  // 5. Inefficient Power Plants / Low Generation Benchmark
  if (
    codeUpper.includes("1D4C3") ||
    titleUpper.includes("INEFFICIENT") ||
    titleUpper.includes("LOW GENERATION") ||
    titleUpper.includes("UNDER-GENERATION")
  ) {
    return {
      title: "Solar Yield Supervised",
      description: `Site generation at ${siteName} tracked below sunlight benchmark. Solar Assist is analyzing performance parameters.`,
      whatIsGoingOn: `Daily solar production for this installation was lower than expected given regional sunlight levels, typically caused by seasonal soiling, cloudy spells, or temporary inverter clipping.`,
      whatSaIsDoing: `Solar Assist is cross-referencing satellite irradiance readings, evaluating soiling impact, and tracking generation baselines against regional peer installations.`,
      category: "String Optimization",
    };
  }

  // 6. Thermal / Temperature
  if (
    codeUpper.includes("TEMPERATURE") ||
    titleUpper.includes("TEMPERATURE") ||
    titleUpper.includes("THERMAL") ||
    titleUpper.includes("OVERHEAT")
  ) {
    return {
      title: "Equipment Thermal Management Active",
      description: `Inverter enclosure cooling check scheduled at ${siteName} to prevent solar clipping and maintain peak summer yield.`,
      whatIsGoingOn: `Inverter internal operating temperature approached the upper design limit during peak sunshine hours.`,
      whatSaIsDoing: `Solar Assist monitored fan cooling airflow cycles to prevent thermal throttling, protect electronic components, and maintain maximum solar generation.`,
      category: "Inverter Service",
    };
  }

  // Default reassuring
  return {
    title: "System Performance Optimization Active",
    description: `Solar Assist identified an operational item at ${siteName}. Our 24/7 O&M team is supervising resolution.`,
    whatIsGoingOn: `A minor operational variance was identified during continuous system monitoring at ${siteName}.`,
    whatSaIsDoing: `Solar Assist 24/7 engineering team and automated telemetry supervisory system are tracking the item and supervising resolution.`,
    category: "Inverter Service",
  };
}

export interface LocationGovernanceInfo {
  id: string;
  name: string;
  governance_mode: "consolidated_owner" | "society_multi_resident";
  approver_client_id: string | null;
}

export interface SanitizeServiceOptions {
  currentUserId?: string;
  readReceiptKeys?: Set<string>;
  locationGovernanceMap?: Map<string, LocationGovernanceInfo>;
}

export function sanitizeServiceEvents(
  alerts: any[] = [],
  workOrders: any[] = [],
  cleaningLogs: any[] = [],
  tickets: any[] = [],
  cleaningVisits: any[] = [],
  sites: any[] = [],
  options?: SanitizeServiceOptions
): ClientServiceEvent[] {
  const events: ClientServiceEvent[] = [];
  const currentUserId = options?.currentUserId || "";
  const readReceiptKeys = options?.readReceiptKeys || new Set<string>();
  const locationGovernanceMap = options?.locationGovernanceMap || new Map<string, LocationGovernanceInfo>();

  function resolveNoticeMode(
    locId: string | null | undefined,
    isSchedule: boolean
  ): { noticeMode: "society_approval" | "resident_info" | "owner_ack"; societyName?: string } {
    if (!locId) return { noticeMode: "owner_ack" };
    const gov = locationGovernanceMap.get(locId);
    if (!gov || gov.governance_mode !== "society_multi_resident") {
      return { noticeMode: "owner_ack" };
    }
    const isApprover = Boolean(currentUserId && gov.approver_client_id && gov.approver_client_id === currentUserId);
    if (isSchedule && isApprover) {
      return { noticeMode: "society_approval", societyName: gov.name };
    }
    // Individual resident (scheduled OR completed) OR society approver viewing completed cleaning evidence:
    // Informational notice / evidence log dismissed independently per user via client_notice_reads.
    return { noticeMode: "resident_info", societyName: gov.name };
  }

  function hasReadReceipt(entityType: string, entityId: string): boolean {
    return readReceiptKeys.has(`${entityType}:${entityId}`);
  }

  // Index tickets by alert_id or id for verification data lookup
  const ticketMap = new Map<string, any>();
  for (const t of tickets) {
    if (t.id) ticketMap.set(t.id, t);
    if (t.alert_id) ticketMap.set(t.alert_id, t);
  }

  const nowTime = Date.now();
  const todayDateOnly = new Date();
  todayDateOnly.setHours(0, 0, 0, 0);

  // Helper to test if a scheduled date is within 2 days in advance (diff <= 2 calendar days, or up to 54 hours ahead)
  const todayDateStr = getTodayIST();

  function checkIsWithin2Days(scheduledDateStr: string | null | undefined): boolean {
    return isWithinAdvanceWindow(scheduledDateStr, 2, todayDateStr);
  }

  function formatScheduleMessage(siteName: string, scheduledDate: string): string {
    const diff = diffCalendarDays(scheduledDate, todayDateStr);
    if (diff === 0) {
      return `We have scheduled solar panel cleaning at ${siteName} today (${scheduledDate}).`;
    }
    if (diff === 1) {
      return `We have scheduled solar panel cleaning at ${siteName} tomorrow (${scheduledDate}).`;
    }
    if (diff === 2) {
      return `Solar Assist has scheduled routine solar panel cleaning for ${siteName} on ${scheduledDate} (2 days advance notice).`;
    }
    return `Solar Assist has scheduled routine solar panel cleaning for ${siteName} on ${scheduledDate}.`;
  }

  // 1. Sanitized Alerts & Incidents
  for (const a of alerts) {
    const siteName = a.site_name || a.sites?.name || "your solar installation";
    const linkedTicket = ticketMap.get(a.id) || ticketMap.get(a.ticket_id);
    const verStatus = linkedTicket?.verification_status || a.verification_status;
    const isReopened = (linkedTicket?.reopened_count || 0) > 0;

    if (a.status === "open") {
      const macro = getMacroTechnicalDescription(a, siteName);

      if (verStatus === "under_verification") {
        events.push({
          id: `alert-ver-${a.id}`,
          type: "verifying",
          title: "Technician Completed Work • Telemetry Verifying",
          description: `Field technician completed on-site service at ${siteName}. Solar Assist automated telemetry engine is verifying power generation recovery.`,
          timestamp: linkedTicket?.resolved_at || a.triggered_at,
          verificationStatus: "under_verification",
          technicianFindings: linkedTicket?.verification_notes || linkedTicket?.post_repair_metric,
        });
      } else if (verStatus === "verification_failed" || isReopened) {
        events.push({
          id: `alert-reopen-${a.id}`,
          type: "reopened",
          title: "Follow-Up Service Scheduled",
          description: `Telemetry verification detected persistent variance at ${siteName}. Solar Assist has automatically escalated this item for follow-up technician inspection.`,
          timestamp: linkedTicket?.reopened_at || a.triggered_at,
          verificationStatus: "verification_failed",
          technicianFindings: linkedTicket?.pre_repair_metric,
        });
      } else {
        events.push({
          id: `alert-open-${a.id}`,
          type: "detected",
          title: macro.title,
          description: macro.description,
          timestamp: a.triggered_at,
        });
      }
    } else if (a.status === "resolved") {
      const isVerified = verStatus === "verified_recovered";
      events.push({
        id: `alert-res-${a.id}`,
        type: "auto_resolved",
        title: isVerified ? "Issue Resolved & Telemetry Verified" : "Performance Check Resolved",
        description: isVerified
          ? `Operational item at ${siteName} confirmed resolved. Live telemetry verified normal power output and efficiency.`
          : `Operational item at ${siteName} has been resolved and system is operating normally.`,
        timestamp: a.resolved_at || a.triggered_at,
        verificationStatus: verStatus || "verified_recovered",
        technicianFindings: linkedTicket?.post_repair_metric,
      });
    }
  }

  // Track scheduled cleaning sites & location groups to prevent duplicate prompts
  const scheduledCleaningCovered = new Set<string>();
  const siteById = new Map<string, any>();
  for (const s of sites) siteById.set(s.id, s);

  function markSiteOrGroupCovered(siteId: string | null | undefined, locationId: string | null | undefined, dateStr: string) {
    if (siteId) scheduledCleaningCovered.add(`${siteId}-${dateStr}`);
    const resolvedLocId = locationId || (siteId ? siteById.get(siteId)?.cleaning_location_id : null);
    if (resolvedLocId) {
      scheduledCleaningCovered.add(`loc:${resolvedLocId}-${dateStr}`);
      for (const s of sites) {
        if (s.cleaning_location_id === resolvedLocId) {
          scheduledCleaningCovered.add(`${s.id}-${dateStr}`);
        }
      }
    }
  }

  // 2. Sanitized Work Orders / Dispatches
  for (const wo of workOrders) {
    const siteName = wo.sites?.name || "your site";
    const linkedTicket = ticketMap.get(wo.ticket_id) || wo.tickets;
    const verStatus = wo.verification_status || linkedTicket?.verification_status;
    const isCleaning = wo.type === "cleaning";

    if (wo.status === "completed") {
      const photos: string[] = [];
      const beforePhoto = wo.before_photo_url || linkedTicket?.before_photo_url;
      const afterPhoto = wo.after_photo_url || linkedTicket?.after_photo_url;
      if (beforePhoto) photos.push(beforePhoto);
      if (afterPhoto) photos.push(afterPhoto);

      let title = "Technician Visit Completed";
      let desc = isCleaning
        ? `Solar Assist technician visited ${siteName} and completed panel cleaning.`
        : `Solar Assist technician visited ${siteName} and completed maintenance service.`;

      if (verStatus === "under_verification") {
        title = "Technician Service Completed • Telemetry Verifying";
        desc = `Physical work finished at ${siteName}. Telemetry verification active to confirm solar generation recovery.`;
      } else if (verStatus === "verified_recovered") {
        title = "Service Completed & Telemetry Verified";
        desc = `Technician visit at ${siteName} completed and full generation recovery confirmed by post-repair telemetry.`;
      }

      // Completed cleaning popup ONLY applies if completed TODAY (IST); past cleanings stay in history only
      const completedDateIST = toDateIST(wo.completed_at || wo.scheduled_date || wo.created_at);
      const isCompletedToday = completedDateIST === todayDateStr;
      const isPendingAck = isCleaning && isCompletedToday && !wo.client_acknowledged_at && !hasReadReceipt("work_order", wo.id);

      events.push({
        id: `wo-${wo.id}`,
        type: "technician_visit",
        title,
        description: desc,
        timestamp: wo.completed_at || wo.created_at,
        before_photo_url: beforePhoto || null,
        after_photo_url: afterPhoto || null,
        photos: photos.length > 0 ? photos : undefined,
        verificationStatus: verStatus,
        technicianFindings: linkedTicket?.post_repair_metric || wo.post_repair_metric,
        actionable: isPendingAck ? "cleaning_ack" : undefined,
        actionableId: isPendingAck ? wo.id : undefined,
        actionableStatus: isPendingAck ? "pending" : undefined,
        actionableContext: isCleaning ? { site_name: siteName, entityType: "work_order" } : undefined,
      });
    } else if (wo.status !== "cancelled") {
      const schDate = (wo.scheduled_date || "").slice(0, 10);
      const isUpcoming = Boolean(schDate && schDate >= todayDateStr);
      const isWithin2Days = isCleaning && checkIsWithin2Days(schDate);
      const isEligibleForPrompt = isCleaning && isWithin2Days;

      if (isCleaning && schDate) {
        const locId = wo.sites?.cleaning_location_id || siteById.get(wo.site_id)?.cleaning_location_id || null;
        if (scheduledCleaningCovered.has(`${wo.site_id}-${schDate}`) || (locId && scheduledCleaningCovered.has(`loc:${locId}-${schDate}`))) {
          continue;
        }
        markSiteOrGroupCovered(wo.site_id, locId, schDate);
      }

      const woLocId = wo.sites?.cleaning_location_id || siteById.get(wo.site_id)?.cleaning_location_id || null;
      const { noticeMode, societyName } = resolveNoticeMode(woLocId, true);
      const isDismissed =
        noticeMode === "resident_info"
          ? hasReadReceipt("work_order", wo.id)
          : Boolean(wo.client_acknowledged_at || hasReadReceipt("work_order", wo.id));

      events.push({
        id: `wo-active-${wo.id}`,
        type: "technician_visit",
        title: isCleaning ? "Solar Panel Cleaning Scheduled" : "Technician Visit Dispatched",
        description: isCleaning
          ? formatScheduleMessage(siteName, schDate || wo.scheduled_date)
          : `Solar Assist certified field engineer dispatched to ${siteName} for equipment inspection.`,
        timestamp: schDate || wo.created_at,
        actionable: isEligibleForPrompt ? "cleaning_schedule_ack" : undefined,
        actionableId: isEligibleForPrompt ? wo.id : undefined,
        actionableStatus: isEligibleForPrompt ? (isDismissed ? "completed" : "pending") : undefined,
        actionableContext: isCleaning ? { scheduled_date: schDate || wo.scheduled_date, site_name: siteName, entityType: "work_order", isWithin2Days, noticeMode, societyName } : undefined,
      });
    }
  }

  // 3. Canonical Cleaning Visits (Scheduled in advance or Completed — supports both standalone and Location Group visits)
  for (const v of cleaningVisits) {
    const schDate = (v.scheduled_date || "").slice(0, 10);
    const locId = v.cleaning_location_id || (v.site_id ? siteById.get(v.site_id)?.cleaning_location_id : null) || null;
    const siteName = v.cleaning_locations?.name || v.sites?.name || "your site";
    const key = v.site_id ? `${v.site_id}-${schDate}` : `loc:${locId}-${schDate}`;
    if (scheduledCleaningCovered.has(key) || (locId && scheduledCleaningCovered.has(`loc:${locId}-${schDate}`))) continue;

    if (v.status === "completed") {
      const completedDateIST = toDateIST(v.completed_at || schDate);
      const isCompletedToday = completedDateIST === todayDateStr;
      const isPendingAck = isCompletedToday && !v.acknowledged_at && !hasReadReceipt("cleaning_visit", v.id);
      events.push({
        id: `visit-cmp-${v.id}`,
        type: "technician_visit",
        title: "Solar Panel Cleaning Completed",
        description: `Solar Assist certified cleaning crew completed module washing at ${siteName} on ${schDate || "schedule"}.`,
        timestamp: v.completed_at || schDate || new Date().toISOString(),
        actionable: isPendingAck ? "cleaning_ack" : undefined,
        actionableId: isPendingAck ? v.id : undefined,
        actionableStatus: isPendingAck ? "pending" : undefined,
        actionableContext: { site_name: siteName, entityType: "cleaning_visit" },
      });
    } else if (v.status !== "cancelled" && schDate) {
      const isWithin2Days = checkIsWithin2Days(schDate);
      const isEligibleForPrompt = isWithin2Days;
      markSiteOrGroupCovered(v.site_id, locId, schDate);

      const { noticeMode, societyName } = resolveNoticeMode(locId, true);
      const isVisitDismissed =
        noticeMode === "resident_info"
          ? hasReadReceipt("cleaning_visit", v.id)
          : noticeMode === "society_approval"
          ? Boolean(v.society_approved_at || v.acknowledged_at || hasReadReceipt("cleaning_visit", v.id))
          : Boolean(v.acknowledged_at || hasReadReceipt("cleaning_visit", v.id));

      events.push({
        id: `visit-active-${v.id}`,
        type: "technician_visit",
        title: "Solar Panel Cleaning Scheduled",
        description: formatScheduleMessage(siteName, schDate),
        timestamp: schDate,
        actionable: isEligibleForPrompt ? "cleaning_schedule_ack" : undefined,
        actionableId: isEligibleForPrompt ? v.id : undefined,
        actionableStatus: isEligibleForPrompt ? (isVisitDismissed ? "completed" : "pending") : undefined,
        actionableContext: { scheduled_date: schDate, site_name: siteName, entityType: "cleaning_visit", isWithin2Days, noticeMode, societyName },
      });
    }
  }

  // 4. Cleaning Logs (Historical & Completed Cleanings)
  // Deduplicate same-day completed cleaning pop-ups for multi-site groups owned/approved by one login
  const completedLogPopupCovered = new Set<string>();
  for (const cl of cleaningLogs) {
    const siteName = cl.sites?.name || "your site";
    const clLocId = cl.sites?.cleaning_location_id || siteById.get(cl.site_id)?.cleaning_location_id || null;
    const { noticeMode, societyName } = resolveNoticeMode(clLocId, false);
    const photos = [
      ...parsePhotoUrls(cl.safety_photo_url),
      ...parsePhotoUrls(cl.before_photo_url),
      ...parsePhotoUrls(cl.after_photo_url),
      ...parsePhotoUrls(cl.damage_photo_url),
    ];
    let desc = `Comprehensive solar panel cleaning completed at ${siteName} to maximize output.`;
    if (cl.damage_observed) {
      desc += ` Roof & panel condition note: ${cl.damage_type || 'minor surface observation recorded'}.`;
    }
    const performedDateIST = toDateIST(cl.performed_at);
    const isCompletedToday = performedDateIST === todayDateStr;

    const popupGroupKey = clLocId ? `loc:${clLocId}:${performedDateIST}` : `site:${cl.site_id}:${performedDateIST}`;
    const alreadyCoveredForPopup = completedLogPopupCovered.has(popupGroupKey);

    const isCompletedAck =
      noticeMode === "resident_info"
        ? hasReadReceipt("cleaning_log", cl.id)
        : Boolean(cl.client_acknowledged_at || cl.client_acknowledged || hasReadReceipt("cleaning_log", cl.id));

    // Only make TODAY's unacknowledged cleanings actionable for a pop-up; past cleanings stay in history only!
    const isActionablePopup = isCompletedToday && !alreadyCoveredForPopup;
    if (isActionablePopup) {
      completedLogPopupCovered.add(popupGroupKey);
    }

    events.push({
      id: `cln-${cl.id}`,
      type: "technician_visit",
      title: "Solar Panel Cleaning Completed",
      description: desc,
      timestamp: cl.performed_at,
      safety_photo_url: cl.safety_photo_url || null,
      before_photo_url: cl.before_photo_url || null,
      after_photo_url: cl.after_photo_url || null,
      damage_photo_url: (cl.damage_observed || cl.damage_photo_url) ? (cl.damage_photo_url || null) : null,
      photos: photos.length > 0 ? photos : undefined,
      actionable: isActionablePopup ? "cleaning_ack" : undefined,
      actionableId: isActionablePopup ? cl.id : undefined,
      actionableStatus: isActionablePopup ? (isCompletedAck ? "completed" : "pending") : undefined,
      actionableContext: {
        damage_observed: cl.damage_observed,
        damage_type: cl.damage_type,
        remarks: cl.remarks,
        site_name: clLocId && societyName && sites.length > 1 ? societyName : siteName,
        entityType: "cleaning_log",
        noticeMode,
        societyName,
      },
    });
  }

  // 5. Scheduled Cleanings directly on sites table (e.g. manual / approved schedule dates)
  for (const s of sites) {
    if (!s.next_cleaning_date) continue;
    const schDate = (s.next_cleaning_date || "").slice(0, 10);
    const siteName = s.name || "your site";
    const locId = s.cleaning_location_id || null;
    if (scheduledCleaningCovered.has(`${s.id}-${schDate}`) || (locId && scheduledCleaningCovered.has(`loc:${locId}-${schDate}`))) continue;

    const isWithin2Days = checkIsWithin2Days(schDate);
    const isEligibleForPrompt = isWithin2Days;
    markSiteOrGroupCovered(s.id, locId, schDate);

    const { noticeMode, societyName } = resolveNoticeMode(locId, true);
    const isAcknowledged =
      noticeMode === "resident_info"
        ? hasReadReceipt("site_schedule", s.id)
        : Boolean(
            s.cleaning_schedule_acknowledged_at ||
            hasReadReceipt("site_schedule", s.id) ||
            (s.cleaning_schedule_notes && s.cleaning_schedule_notes.includes("[ACKNOWLEDGED]"))
          );

    events.push({
      id: `site-clean-${s.id}`,
      type: "technician_visit",
      title: "Solar Panel Cleaning Scheduled",
      description: formatScheduleMessage(siteName, schDate),
      timestamp: schDate,
      actionable: isEligibleForPrompt ? "cleaning_schedule_ack" : undefined,
      actionableId: s.id,
      actionableStatus: isEligibleForPrompt ? (isAcknowledged ? "completed" : "pending") : undefined,
      actionableContext: {
        scheduled_date: schDate,
        site_name: siteName,
        entityType: "site",
        isWithin2Days,
        noticeMode,
        societyName,
      },
    });
  }

  // Sort upcoming events chronologically ascending (nearest upcoming first), past events descending
  return events.sort((a, b) => {
    const now = Date.now();
    const tA = new Date(a.timestamp).getTime();
    const tB = new Date(b.timestamp).getTime();
    const isFutureA = tA > now;
    const isFutureB = tB > now;

    if (isFutureA && isFutureB) return tA - tB;
    if (isFutureA) return -1;
    if (isFutureB) return 1;
    return tB - tA;
  });
}

function generateWorkflowSteps(
  status: ClientActionStatus,
  dates: { created: string; updated: string; resolved?: string | null; scheduledDate?: string | null }
): WorkflowStepItem[] {
  if (status === "auto_resolved") {
    return [
      { label: "1. Detected", desc: "Telemetry Anomaly Flagged", status: "completed", timestamp: dates.created },
      { label: "2. Telemetry Normalization", desc: "Inverter Telemetry Returned to Baseline", status: "completed", timestamp: dates.resolved || dates.updated },
      { label: "3. Automatically Resolved", desc: "No Physical Intervention Recorded", status: "completed", timestamp: dates.resolved || dates.updated },
    ];
  }
  if (status === "physically_resolved") {
    return [
      { label: "1. Detected", desc: "Operational Item Flagged", status: "completed", timestamp: dates.created },
      { label: "2. Dispatched", desc: "Field Technician Assigned", status: "completed" },
      { label: "3. On Site Work", desc: "Physical Maintenance Performed", status: "completed" },
      { label: "4. Telemetry Verified", desc: "Generation Recovery Confirmed", status: "completed" },
      { label: "5. Physically Resolved", desc: "Service Signed Off With Evidence", status: "completed", timestamp: dates.resolved || dates.updated },
    ];
  }
  if (status === "in_progress") {
    return [
      { label: "1. Detected", desc: "Operational Item Flagged", status: "completed", timestamp: dates.created },
      { label: "2. Dispatched", desc: "Technician Assigned", status: "completed" },
      { label: "3. On Site Work", desc: "Physical Service in Progress", status: "current" },
      { label: "4. Telemetry Verified", desc: "Awaiting Verification", status: "upcoming" },
    ];
  }
  if (status === "dispatched") {
    return [
      { label: "1. Detected", desc: "Operational Item Flagged", status: "completed", timestamp: dates.created },
      { label: "2. Dispatched", desc: "Technician Assigned & Dispatched", status: "current" },
      { label: "3. On Site Work", desc: "Awaiting Arrival", status: "upcoming" },
    ];
  }
  if (status === "scheduled") {
    return [
      { label: "1. Detected", desc: "Operational Item Flagged", status: "completed", timestamp: dates.created },
      { label: "2. Scheduled", desc: dates.scheduledDate ? `Service Visit on ${dates.scheduledDate}` : "Service Visit Scheduled", status: "current" },
      { label: "3. Dispatched", desc: "Awaiting Route Dispatch", status: "upcoming" },
    ];
  }
  if (status === "acknowledged") {
    return [
      { label: "1. Detected", desc: "Operational Item Flagged", status: "completed", timestamp: dates.created },
      { label: "2. Acknowledged", desc: "Operator Monitored · No Physical Work", status: "current" },
    ];
  }
  if (status === "escalated") {
    return [
      { label: "1. Detected", desc: "Operational Item Flagged", status: "completed", timestamp: dates.created },
      { label: "2. Escalated", desc: "Senior Engineering Review Required", status: "current" },
    ];
  }
  return [
    { label: "1. Detected", desc: "Monitored 24/7 by Solar Assist", status: "current", timestamp: dates.created },
    { label: "2. Supervision", desc: "Evaluating Subsequent Telemetry", status: "upcoming" },
  ];
}

export interface ClientInverterIssue {
  siteId: string;
  siteName: string;
  inverterId: string;
  serialNumber?: string | null;
  model?: string | null;
  status: "OFFLINE" | "FAULT" | "NO GRID";
  lastSeenAt?: string | null;
  totalInvertersAtSite: number;
  affectedCountAtSite: number;
}

/**
 * Transforms tickets, alerts, work orders, and live inverter health issues into structured,
 * transparent client service requests and operational error logs so Question 1 and Question 2 never contradict.
 */
export function formatClientServiceRequests(
  tickets: any[] = [],
  workOrders: any[] = [],
  sitesMap: Map<string, any> = new Map(),
  alerts: any[] = [],
  inverterIssues: ClientInverterIssue[] = []
): ClientServiceRequest[] {
  const requests: ClientServiceRequest[] = [];

  // Map work orders by ticket_id
  const woByTicket = new Map<string, any>();
  for (const wo of workOrders) {
    if (wo.ticket_id) woByTicket.set(wo.ticket_id, wo);
  }

  // Set of alert IDs processed through tickets
  const processedAlertIds = new Set<string>();

  for (const ticket of tickets) {
    const site = sitesMap.get(ticket.site_id) || ticket.sites;
    const siteName = site?.name || "Solar Installation";
    const linkedWo = woByTicket.get(ticket.id);

    if (ticket.alert_id) {
      processedAlertIds.add(ticket.alert_id);
    }

    const macro = getMacroTechnicalDescription(ticket.title, siteName);

    // Lifecycle status mapping based strictly on persisted workflow records
    let status: ClientActionStatus = "reported";
    let statusLabel = "Detected & Monitored";
    let statusBadgeVariant: ClientServiceRequest["statusBadgeVariant"] = "secondary";
    let resolutionType: ResolutionType = "none";
    let actionTakenLabel = "Automated 24/7 Monitoring";
    let explanation = macro.description;
    let resolutionSummary: string | undefined = undefined;

    const hasCompletedWorkOrder = linkedWo && (linkedWo.status === "completed" || Boolean(linkedWo.completed_at));
    const woEvidencePhotos: string[] = Array.isArray(linkedWo?.evidence_photos)
      ? linkedWo.evidence_photos.filter((u: any) => typeof u === "string" && u.trim().length > 0)
      : [];
    const hasPhysicalEvidence = Boolean(
      ticket.before_photo_url ||
      ticket.after_photo_url ||
      linkedWo?.before_photo_url ||
      linkedWo?.after_photo_url ||
      woEvidencePhotos.length > 0
    );
    const hasDelegatedTechnician = Boolean(
      ticket.delegated_technician_id ||
      (linkedWo && linkedWo.type !== "cleaning" && (linkedWo.technician_id || linkedWo.assigned_technician_id))
    );
    const stage = String(ticket.troubleshooting_stage || "").toLowerCase();
    const resMode = String(ticket.resolution_mode || "").toLowerCase();

    const isClosedOrResolved = ticket.status === "closed" || ticket.status === "resolved";

    if (isClosedOrResolved) {
      if (resMode === "physically_resolved" || (resMode !== "remote_resolved" && (hasCompletedWorkOrder || hasPhysicalEvidence))) {
        status = "physically_resolved";
        statusLabel = "Physically Resolved & Verified";
        statusBadgeVariant = "success";
        resolutionType = "technician";
        actionTakenLabel = "On-Site Service & Senior Verification";
        explanation = ticket.post_repair_metric
          ? `Physically resolved and verified by our senior engineering team. Post-service telemetry confirmed: ${ticket.post_repair_metric}`
          : "Physically resolved. On-site technical service was completed and verified by our senior engineering team.";
        resolutionSummary = "On-site physical intervention completed and verified by Solar Assist engineering.";
      } else if (resMode === "remote_resolved") {
        status = "auto_resolved";
        statusLabel = "Resolved Remotely & Verified";
        statusBadgeVariant = "success";
        resolutionType = "automated";
        actionTakenLabel = "Remote Engineering Resolution";
        explanation = "Resolved remotely by Solar Assist senior engineering without requiring a site visit. Live inverter parameters confirmed normal.";
        resolutionSummary = "Diagnosed and resolved remotely by Solar Assist senior engineering; system operating normally.";
      } else {
        // Automatically resolved without physical work
        status = "auto_resolved";
        statusLabel = "Automatically Resolved";
        statusBadgeVariant = "success";
        resolutionType = "automated";
        actionTakenLabel = "Automated Telemetry Recovery";
        explanation = "Automatically resolved. Subsequent inverter telemetry indicates that the condition has returned to normal. No physical intervention was recorded.";
        resolutionSummary = "Subsequent inverter telemetry verified condition returned to normal baseline. No physical intervention was recorded.";
      }
    } else if (stage === "escalated" || ticket.status === "escalated" || (ticket.priority === "p1" && ticket.status === "on_hold")) {
      status = "escalated";
      statusLabel = "Escalated";
      statusBadgeVariant = "destructive";
      resolutionType = "none";
      actionTakenLabel = "Senior Engineering Escalation";
      explanation = "Escalated to senior engineering for priority root-cause investigation and corrective planning.";
      resolutionSummary = "Escalated to senior engineering.";
    } else if (stage === "awaiting_senior_review") {
      status = "in_progress";
      statusLabel = "Work Completed · Engineering Review";
      statusBadgeVariant = "warning";
      resolutionType = "technician";
      actionTakenLabel = "Senior Engineering Verification";
      explanation = "On-site technical inspection is complete. Our senior engineering team is reviewing field findings and verifying full system recovery.";
    } else if (stage === "visit_in_progress" || (hasDelegatedTechnician && linkedWo?.status === "in_progress")) {
      status = "in_progress";
      statusLabel = "Technician On-Site";
      statusBadgeVariant = "warning";
      resolutionType = "technician";
      actionTakenLabel = "Field Inspection In Progress";
      explanation = "A certified Solar Assist technician is currently on site performing physical inspection and corrective checks.";
    } else if (stage === "delegated" || (hasDelegatedTechnician && (linkedWo?.status === "scheduled" || linkedWo?.status === "en_route" || ticket.expected_visit_date))) {
      status = "scheduled";
      statusLabel = "Site Inspection Scheduled";
      statusBadgeVariant = "warning";
      resolutionType = "technician";
      actionTakenLabel = "Delegated Field Inspection";
      const visitDate = ticket.expected_visit_date || linkedWo?.scheduled_date;
      explanation = visitDate
        ? `Following engineering diagnosis, a physical site inspection has been scheduled for ${visitDate}.`
        : "Following engineering diagnosis, a field technician has been assigned for physical site inspection.";
    } else if (stage === "physical_inspection_required") {
      status = "acknowledged";
      statusLabel = "Physical Inspection Planned";
      statusBadgeVariant = "warning";
      resolutionType = "none";
      actionTakenLabel = "Engineering Diagnosis";
      explanation = "Our senior engineering team determined a physical site check is needed and is coordinating technician dispatch.";
    } else if (stage === "diagnosing" || ticket.status === "in_progress") {
      status = "acknowledged";
      statusLabel = "Under Engineering Diagnosis";
      statusBadgeVariant = "secondary";
      resolutionType = "none";
      actionTakenLabel = "Remote Engineering Diagnosis";
      explanation = "Solar Assist senior engineering team is actively analyzing live inverter and string telemetry to determine the root cause.";
    } else if (stage === "acknowledged" || ticket.status === "acknowledged") {
      status = "acknowledged";
      statusLabel = "Acknowledged by Engineering";
      statusBadgeVariant = "secondary";
      resolutionType = "none";
      actionTakenLabel = "Senior Engineering Queue";
      explanation = "Acknowledged by Solar Assist engineering team and queued for technical diagnosis.";
    } else {
      status = "reported";
      statusLabel = "Detected & Monitored";
      statusBadgeVariant = "secondary";
      resolutionType = "none";
      actionTakenLabel = "Automated 24/7 Monitoring";
      explanation = macro.description;
    }

    const workflowSteps = generateWorkflowSteps(status, {
      created: ticket.created_at,
      updated: linkedWo?.completed_at || ticket.verified_at || ticket.resolved_at || ticket.created_at,
      resolved: ticket.resolved_at,
      scheduledDate: ticket.expected_visit_date || linkedWo?.scheduled_date,
    });

    const sanitizedFindings =
      isClosedOrResolved && (ticket.verification_notes || linkedWo?.senior_review_notes)
        ? (ticket.verification_notes || linkedWo?.senior_review_notes)
        : null;

    const resolvedBeforePhoto =
      ticket.before_photo_url ||
      linkedWo?.before_photo_url ||
      linkedWo?.tickets?.before_photo_url ||
      (woEvidencePhotos.length > 1 ? woEvidencePhotos[0] : null);
    const resolvedAfterPhoto =
      ticket.after_photo_url ||
      linkedWo?.after_photo_url ||
      linkedWo?.tickets?.after_photo_url ||
      (woEvidencePhotos.length > 0 ? woEvidencePhotos[woEvidencePhotos.length - 1] : null);

    requests.push({
      id: ticket.id,
      ticketNumber: `SR-${ticket.id.slice(0, 8).toUpperCase()}`,
      siteName,
      title: macro.title,
      macroCategory: macro.category,
      status,
      statusLabel,
      statusBadgeVariant,
      resolutionType,
      actionTakenLabel,
      explanation,
      whatIsGoingOn: macro.whatIsGoingOn,
      whatSaIsDoing: explanation,
      resolutionSummary,
      technicianFindings: sanitizedFindings,
      preRepairMetric: ticket.pre_repair_metric || null,
      postRepairMetric: ticket.post_repair_metric || null,
      createdAt: ticket.created_at,
      updatedAt: linkedWo?.completed_at || ticket.verified_at || ticket.resolved_at || ticket.created_at,
      resolvedAt: ticket.resolved_at,
      beforePhotoUrl: resolvedBeforePhoto,
      afterPhotoUrl: resolvedAfterPhoto,
      workflowSteps,
    });
  }

  // 2. Add alerts that do not have dedicated tickets to the Client Operational Log
  for (const alert of alerts) {
    if (processedAlertIds.has(alert.id) || (alert.ticket_id && processedAlertIds.has(alert.ticket_id))) {
      continue;
    }

    const site = sitesMap.get(alert.site_id) || alert.sites;
    const siteName = site?.name || alert.site_name || "Solar Installation";
    const macro = getMacroTechnicalDescription(alert, siteName);

    const isResolved = alert.status === "resolved";
    let status: ClientActionStatus = "reported";
    let statusLabel = "Detected & Monitored";
    let statusBadgeVariant: ClientServiceRequest["statusBadgeVariant"] = "secondary";
    let resolutionType: ResolutionType = "none";
    let actionTakenLabel = "Automated Telemetry Monitoring";
    let explanation = macro.description;
    let resolutionSummary: string | undefined = undefined;

    if (isResolved) {
      status = "auto_resolved";
      statusLabel = "Automatically Resolved";
      statusBadgeVariant = "success";
      resolutionType = "automated";
      actionTakenLabel = "Automated Telemetry Recovery";
      explanation = "Automatically resolved. Subsequent inverter telemetry indicates that the condition has returned to normal. No physical intervention was recorded.";
      resolutionSummary = "Subsequent inverter telemetry verified condition returned to normal baseline. No physical intervention was recorded.";
    } else if (alert.status === "acknowledged") {
      status = "acknowledged";
      statusLabel = "Acknowledged";
      statusBadgeVariant = "secondary";
      resolutionType = "none";
      actionTakenLabel = "Operator Acknowledged";
      explanation = "Acknowledged by operations. Monitored closely under 24/7 supervision; no physical intervention scheduled.";
    } else {
      status = "reported";
      statusLabel = "Detected & Monitored";
      statusBadgeVariant = "secondary";
      resolutionType = "none";
      actionTakenLabel = "Automated 24/7 Monitoring";
      explanation = macro.description;
    }

    const workflowSteps = generateWorkflowSteps(status, {
      created: alert.triggered_at,
      updated: alert.resolved_at || alert.triggered_at,
      resolved: alert.resolved_at,
    });

    requests.push({
      id: alert.id,
      ticketNumber: `INC-${(alert.code || alert.id.slice(0, 8)).toUpperCase()}`,
      siteName,
      title: macro.title,
      macroCategory: macro.category,
      status,
      statusLabel,
      statusBadgeVariant,
      resolutionType,
      actionTakenLabel,
      explanation,
      whatIsGoingOn: macro.whatIsGoingOn,
      whatSaIsDoing: macro.whatSaIsDoing,
      resolutionSummary,
      createdAt: alert.triggered_at,
      updatedAt: alert.resolved_at || alert.triggered_at,
      resolvedAt: alert.resolved_at,
      workflowSteps,
    });
  }

  // 3. Surface live offline / faulted / no-grid inverters that don't yet have an open ticket or alert
  //    so "1 Site Needs Attention" in Question 1 ALWAYS has a clear matching explanation in Question 2!
  const sitesWithOpenRequest = new Set(
    requests
      .filter((r) => r.status !== "auto_resolved" && r.status !== "physically_resolved")
      .map((r) => r.siteName)
  );
  const groupedIssuesBySite = new Map<string, ClientInverterIssue[]>();
  for (const iss of inverterIssues) {
    const list = groupedIssuesBySite.get(iss.siteId) || [];
    list.push(iss);
    groupedIssuesBySite.set(iss.siteId, list);
  }

  for (const [siteId, siteIssues] of groupedIssuesBySite.entries()) {
    const primary = siteIssues[0];
    if (!primary || sitesWithOpenRequest.has(primary.siteName)) continue;

    const offlineCount = siteIssues.filter((i) => i.status === "OFFLINE").length;
    const faultCount = siteIssues.filter((i) => i.status === "FAULT").length;
    const noGridCount = siteIssues.filter((i) => i.status === "NO GRID").length;
    const totalInvs = Math.max(primary.totalInvertersAtSite, siteIssues.length);
    const affectedCount = siteIssues.length;
    const healthyCount = Math.max(0, totalInvs - affectedCount);
    const lastSeenIso = primary.lastSeenAt || new Date().toISOString();

    let title = "";
    let macroCategory: ClientServiceRequest["macroCategory"] = "Connectivity & Gateway";
    let whatIsGoingOn = "";
    let whatSaIsDoing = "";

    if (faultCount > 0) {
      title =
        totalInvs > 1
          ? `Inverter Protection Fault (${faultCount} of ${totalInvs} Units)`
          : "Inverter Protection Fault Detected";
      macroCategory = "Inverter Service";
      whatIsGoingOn = `${faultCount} of ${totalInvs} solar inverter(s) at ${primary.siteName} reported an active protection fault.${
        healthyCount > 0 ? ` The remaining ${healthyCount} inverter(s) continue generating normally.` : ""
      }`;
      whatSaIsDoing =
        "Solar Assist engineering is reviewing the fault condition and coordinating diagnostic recovery to restore full generation.";
    } else if (noGridCount > 0) {
      title =
        totalInvs > 1
          ? `Grid Supply Interruption (${noGridCount} of ${totalInvs} Units)`
          : "Utility Grid Supply Interruption";
      macroCategory = "Grid Outage";
      whatIsGoingOn = `${noGridCount} of ${totalInvs} inverter(s) at ${primary.siteName} detected a utility grid outage and entered safe standby per anti-islanding standards.`;
      whatSaIsDoing =
        "Solar Assist is monitoring grid restoration — the inverter will automatically resume solar export once stable utility power returns.";
    } else {
      title =
        totalInvs > 1
          ? `Inverter Communication Offline (${offlineCount} of ${totalInvs} Units)`
          : "Monitoring Communication Offline";
      macroCategory = "Connectivity & Gateway";
      whatIsGoingOn =
        totalInvs > 1 && healthyCount > 0
          ? `${offlineCount} of ${totalInvs} solar inverter(s) at ${primary.siteName} are currently not reporting live telemetry. The remaining ${healthyCount} inverter(s) continue to generate solar power normally.`
          : `Live telemetry communication from ${primary.siteName} is currently interrupted. This typically points to a Wi-Fi/datalogger disconnection or an offline inverter unit.`;
      whatSaIsDoing =
        "Solar Assist 24/7 operations is tracking the communication interruption and coordinating an on-site check of the datalogger, internet connectivity, and AC/DC isolator switches.";
    }

    const workflowSteps = generateWorkflowSteps("reported", {
      created: lastSeenIso,
      updated: new Date().toISOString(),
    });

    requests.push({
      id: `inv-health-${siteId}`,
      ticketNumber: `MON-${siteId.slice(0, 6).toUpperCase()}`,
      siteName: primary.siteName,
      title,
      macroCategory,
      status: "reported",
      statusLabel: "Under Supervision",
      statusBadgeVariant: "warning",
      resolutionType: "none",
      actionTakenLabel: "24/7 Telemetry Supervision",
      explanation: whatIsGoingOn,
      whatIsGoingOn,
      whatSaIsDoing,
      createdAt: lastSeenIso,
      updatedAt: new Date().toISOString(),
      workflowSteps,
    });
  }

  // Sort: active/open requests first, newest first
  return requests.sort((a, b) => {
    const isClosedA = a.status === "auto_resolved" || a.status === "physically_resolved";
    const isClosedB = b.status === "auto_resolved" || b.status === "physically_resolved";
    if (isClosedA !== isClosedB) return isClosedA ? 1 : -1;
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });
}

/**
 * Formats financial savings strictly if grid_tariff_inr_per_kwh is configured (non-null).
 * Returns null if no tariff is set so the UI displays "Not configured".
 */
export function calculateFinancialSavings(
  totalKwh: number,
  tariffInrPerKwh: number | null | undefined
): { formatted: string; amount: number; rate: number } | null {
  if (tariffInrPerKwh === null || tariffInrPerKwh === undefined || isNaN(Number(tariffInrPerKwh))) {
    return null;
  }

  const rate = Number(tariffInrPerKwh);
  const amount = totalKwh * rate;

  return {
    amount,
    rate,
    formatted: `₹${Math.round(amount).toLocaleString("en-IN")}`,
  };
}
