import type {
  BucketGranularity,
  ComparisonMode,
  DatePreset,
  DateRangeWindow,
} from "./directors-view-dates";

export type MetricClassification = "point_in_time" | "period" | "cumulative";

export interface DirectorKpi {
  key: string;
  label: string;
  value: number | null;
  displayValue: string;
  sublabel?: string;
  unit?: string;
  metricType: MetricClassification;
  comparisonValue: number | null;
  comparisonDisplay?: string | null;
  absDelta: number | null;
  pctDelta: number | null;
  higherIsBetter: boolean | null; // null = neutral informational
  definition: string;
  formula: string;
  source: string;
  drilldownKey?: string;
  dataGapNote?: string;
}

export interface DataGapDisclosure {
  id: string;
  section: "operations" | "fleet_health" | "team_performance" | "historical";
  title: string;
  status: "missing_schema" | "partial_history" | "model_estimate";
  impact: string;
  currentBehavior: string;
  recommendedSchema: string;
}

export interface CleaningTrendPoint {
  bucketKey: string;
  label: string;
  scheduled: number;
  completed: number;
  attemptedNotDone: number;
  completionRatePct: number | null;
  kwCleaned: number;
}

export interface MaintenanceTrendPoint {
  bucketKey: string;
  label: string;
  preventiveScheduled: number;
  preventiveCompleted: number;
  correctiveJobs: number;
  correctiveCompleted: number;
}

export interface TicketTrendPoint {
  bucketKey: string;
  label: string;
  raised: number;
  resolved: number;
  backlogAtEnd: number;
  avgResolutionHours: number | null;
  slaCompliancePct: number | null;
}

export interface RecurringFaultTrendPoint {
  bucketKey: string;
  label: string;
  recurringTickets: number;
  repeatSiteAlerts: number;
}

export interface OperationsCleaningJobRow {
  id: string;
  recordType: "log" | "scheduled_visit";
  siteId: string;
  siteName: string;
  capacityKwp: number;
  date: string;
  status: string;
  technicianName: string;
  teamName: string;
  remarks: string | null;
}

export interface OperationsMaintenanceJobRow {
  id: string;
  siteId: string;
  siteName: string;
  title: string;
  category: "preventive" | "corrective";
  rawType: string;
  status: string;
  scheduledDate: string | null;
  completedAt: string | null;
  technicianName: string;
  teamName: string;
}

export interface OperationsTicketRow {
  id: string;
  siteId: string;
  siteName: string;
  title: string;
  status: string;
  priority: string;
  createdAt: string;
  resolvedAt: string | null;
  slaDueAt: string | null;
  isOverdue: boolean;
  slaBreached: boolean | null;
  resolutionHours: number | null;
  reopenedCount: number;
  requestSource: string | null;
  ownerName: string;
}

export interface RecurringIssueRow {
  siteId: string;
  siteName: string;
  category: string;
  occurrences: number;
  reopenedTickets: number;
  latestAt: string;
  source: "tickets" | "alerts";
}

export interface FleetTrendPoint {
  bucketKey: string;
  label: string;
  inverterAvailabilityPct: number | null;
  siteUptimePct: number | null;
  telemetryCoveragePct: number | null;
  actualGenerationKwh: number | null;
  expectedGenerationKwh: number | null;
  reportingInverterDays: number;
  onlineInverterDays: number;
  offlineInverterDays: number;
  actualZeroGenInverterDays: number;
  missingTelemetryInverterDays: number;
}

export interface InverterHealthRow {
  id: string;
  serialNumber: string;
  model: string;
  oem: string;
  capacityKw: number;
  currentStatus: "ONLINE" | "STANDBY" | "FAULT" | "OFFLINE" | "NO GRID";
  lastSeenAt: string | null;
  periodGenerationKwh: number | null;
  reportingDays: number;
  onlineDays: number;
  offlineDays: number;
  actualZeroGenDays: number;
  missingTelemetryDays: number;
  availabilityPct: number | null;
  alertCount: number;
}

export interface SiteHealthRow {
  siteId: string;
  siteName: string;
  location: string;
  serviceTier: string;
  capacityKwp: number;
  inverterCount: number;
  currentStatus: string;
  hasCommFailure: boolean;
  hasGenerationAnomaly: boolean;
  criticalOpenFaults: number;
  requiresInspection: boolean;
  periodGenerationKwh: number | null;
  expectedGenerationKwh: number | null;
  performanceVsExpectedPct: number | null;
  availabilityPct: number | null;
  uptimePct: number | null;
  telemetryCoveragePct: number | null;
  reportingDays: number;
  offlineIncidentDays: number;
  actualZeroGenDays: number;
  missingTelemetryDays: number;
  faultCountInPeriod: number;
  openTicketsCount: number;
  inverters: InverterHealthRow[];
}

export interface TeamComparisonRow {
  teamId: string;
  teamName: string;
  colorCode: string | null;
  memberCount: number;
  memberNames: string[];
  jobsAssigned: number;
  jobsCompleted: number;
  jobsPending: number;
  overdueAssignments: number;
  completionRatePct: number | null;
  cleaningsCompleted: number;
  maintenanceCompleted: number;
  totalKwpServiced: number;
  avgSiteSizeKwp: number | null;
  activeWorkingDays: number;
  kwpPerActiveDay: number | null;
  avgCompletionHours: number | null;
  repeatVisits: number;
  attributionNote?: string;
}

export interface TechnicianComparisonRow {
  technicianId: string;
  name: string;
  role: string;
  teamId: string | null;
  teamName: string;
  jobsAssigned: number;
  jobsCompleted: number;
  jobsPending: number;
  overdueAssignments: number;
  completionRatePct: number | null;
  cleaningsCompleted: number;
  cleaningsAttemptedNotDone: number;
  maintenanceCompleted: number;
  totalKwpServiced: number;
  avgSiteSizeKwp: number | null;
  complexityWeightScore: number;
  activeWorkingDays: number;
  kwpPerActiveDay: number | null;
  avgCompletionHours: number | null;
  firstTimeResolutionPct: number | null;
  repeatVisits: number;
}

export interface TeamTrendPoint {
  bucketKey: string;
  label: string;
  jobsAssigned: number;
  jobsCompleted: number;
  cleaningsCompleted: number;
  maintenanceCompleted: number;
  completionRatePct: number | null;
}

export interface TeamJobDrilldownRow {
  id: string;
  jobKind: "cleaning_log" | "cleaning_visit" | "work_order" | "ticket";
  title: string;
  siteId: string;
  siteName: string;
  capacityKwp: number;
  teamId: string | null;
  teamName: string;
  technicianId: string | null;
  technicianName: string;
  status: string;
  date: string;
  completedAt: string | null;
  durationHours: number | null;
  isOverdue: boolean;
  isRepeatVisit: boolean;
}

export interface DirectorsViewPayload {
  meta: {
    preset: DatePreset;
    compare: ComparisonMode;
    timezone: string;
    todayStr: string;
    currentRange: DateRangeWindow;
    comparisonRange: DateRangeWindow | null;
    granularity: BucketGranularity;
    refreshedAt: string;
    isDemoOrg: boolean;
    orgName: string;
    earliestTelemetryDate: string | null;
    latestTelemetryDate: string | null;
    dataGaps: DataGapDisclosure[];
  };
  operations: {
    kpis: DirectorKpi[];
    cleaningTrend: CleaningTrendPoint[];
    maintenanceTrend: MaintenanceTrendPoint[];
    ticketTrend: TicketTrendPoint[];
    recurringFaultTrend: RecurringFaultTrendPoint[];
    drilldown: {
      cleaningJobs: OperationsCleaningJobRow[];
      maintenanceJobs: OperationsMaintenanceJobRow[];
      tickets: OperationsTicketRow[];
      recurringIssues: RecurringIssueRow[];
    };
  };
  fleetHealth: {
    kpis: DirectorKpi[];
    trends: FleetTrendPoint[];
    dataQualitySummary: {
      totalExpectedInverterDays: number;
      reportingInverterDays: number;
      onlineInverterDays: number;
      offlineInverterDays: number;
      actualZeroGenInverterDays: number;
      missingTelemetryInverterDays: number;
      coveragePct: number | null;
    };
    criticalExceptions: SiteHealthRow[];
    sitesBreakdown: SiteHealthRow[];
  };
  teamPerformance: {
    kpis: DirectorKpi[];
    teamsComparison: TeamComparisonRow[];
    techniciansComparison: TechnicianComparisonRow[];
    trends: TeamTrendPoint[];
    jobsDrilldown: TeamJobDrilldownRow[];
  };
}
