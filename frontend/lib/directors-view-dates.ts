export type DatePreset =
  | "today"
  | "yesterday"
  | "last_7_days"
  | "last_30_days"
  | "this_month"
  | "previous_month"
  | "last_3_months"
  | "last_6_months"
  | "ytd"
  | "previous_year"
  | "financial_year"
  | "custom";

export type ComparisonMode = "none" | "previous_period" | "same_period_last_year";

export type BucketGranularity = "daily" | "weekly" | "monthly";

export interface DateRangeWindow {
  startDate: string; // YYYY-MM-DD in org timezone
  endDate: string; // YYYY-MM-DD in org timezone (inclusive)
  startIso: string; // ISO timestamptz at 00:00:00.000 in org timezone
  endIso: string; // ISO timestamptz at 23:59:59.999 in org timezone
  days: number;
  label: string;
}

export interface ResolvedDateContext {
  preset: DatePreset;
  compare: ComparisonMode;
  timezone: string;
  todayStr: string;
  current: DateRangeWindow;
  comparison: DateRangeWindow | null;
  granularity: BucketGranularity;
}

export const DATE_PRESET_OPTIONS: Array<{ value: DatePreset; label: string; group: string }> = [
  { value: "today", label: "Today", group: "Recent" },
  { value: "yesterday", label: "Yesterday", group: "Recent" },
  { value: "last_7_days", label: "Last 7 days", group: "Rolling" },
  { value: "last_30_days", label: "Last 30 days", group: "Rolling" },
  { value: "this_month", label: "This month", group: "Monthly" },
  { value: "previous_month", label: "Previous month", group: "Monthly" },
  { value: "last_3_months", label: "Last 3 months", group: "Multi-month" },
  { value: "last_6_months", label: "Last 6 months", group: "Multi-month" },
  { value: "ytd", label: "Year to date", group: "Annual" },
  { value: "previous_year", label: "Previous year", group: "Annual" },
  { value: "financial_year", label: "Financial year (Apr–Mar)", group: "Annual" },
  { value: "custom", label: "Custom date range", group: "Custom" },
];

export const COMPARISON_OPTIONS: Array<{ value: ComparisonMode; label: string }> = [
  { value: "previous_period", label: "Previous equivalent period" },
  { value: "same_period_last_year", label: "Same period last year" },
  { value: "none", label: "No comparison" },
];

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Normalize legacy/non-IANA timezone strings (e.g. "UTC+05:30", "IST") to a valid IANA zone. */
export function normalizeTimeZone(tz?: string | null): string {
  if (!tz) return "Asia/Kolkata";
  const trimmed = tz.trim();
  if (!trimmed || /^(utc|gmt)?\s*\+0?5:?30$/i.test(trimmed) || /^ist$/i.test(trimmed)) {
    return "Asia/Kolkata";
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    return trimmed;
  } catch {
    return "Asia/Kolkata";
  }
}

/** Return YYYY-MM-DD for a given Date in the target IANA timezone (default Asia/Kolkata). */
export function formatDateInTz(date: Date, timeZone = "Asia/Kolkata"): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const y = parts.find((p) => p.type === "year")?.value ?? "2026";
    const m = parts.find((p) => p.type === "month")?.value ?? "01";
    const d = parts.find((p) => p.type === "day")?.value ?? "01";
    return `${y}-${m}-${d}`;
  } catch {
    const ist = new Date(date.getTime() + 5.5 * 3600_000);
    return ist.toISOString().slice(0, 10);
  }
}

export function isoToTzDateStr(isoStr: string | null | undefined, timeZone = "Asia/Kolkata"): string {
  if (!isoStr) return "";
  if (ISO_DATE_RE.test(isoStr)) return isoStr;
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return String(isoStr).slice(0, 10);
  return formatDateInTz(d, timeZone);
}

/** Get UTC offset string like "+05:30" for a timezone at a given YYYY-MM-DD date. */
function getTzOffsetString(dateStr: string, timeZone = "Asia/Kolkata"): string {
  if (timeZone === "Asia/Kolkata" || timeZone === "Asia/Calcutta") {
    return "+05:30";
  }
  try {
    const probe = new Date(`${dateStr}T12:00:00Z`);
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "shortOffset",
    }).formatToParts(probe);
    const tzName = parts.find((p) => p.type === "timeZoneName")?.value || "GMT+05:30";
    const m = tzName.match(/GMT([+-])(\d{1,2})(?::?(\d{2}))?/);
    if (!m) return "+05:30";
    const sign = m[1];
    const hh = m[2].padStart(2, "0");
    const mm = (m[3] || "00").padStart(2, "0");
    return `${sign}${hh}:${mm}`;
  } catch {
    return "+05:30";
  }
}

export function tzStartOfDayIso(dateStr: string, timeZone = "Asia/Kolkata"): string {
  const offset = getTzOffsetString(dateStr, timeZone);
  return new Date(`${dateStr}T00:00:00.000${offset}`).toISOString();
}

export function tzEndOfDayIso(dateStr: string, timeZone = "Asia/Kolkata"): string {
  const offset = getTzOffsetString(dateStr, timeZone);
  return new Date(`${dateStr}T23:59:59.999${offset}`).toISOString();
}

export function addDays(dateStr: string, deltaDays: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

export function addMonthsClamped(dateStr: string, deltaMonths: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const targetFirst = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  const lastDay = new Date(
    Date.UTC(targetFirst.getUTCFullYear(), targetFirst.getUTCMonth() + 1, 0)
  ).getUTCDate();
  const clampedDay = Math.min(d, lastDay);
  const res = new Date(Date.UTC(targetFirst.getUTCFullYear(), targetFirst.getUTCMonth(), clampedDay));
  return res.toISOString().slice(0, 10);
}

export function addYearsClamped(dateStr: string, deltaYears: number): string {
  return addMonthsClamped(dateStr, deltaYears * 12);
}

export function diffDaysInclusive(startDate: string, endDate: string): number {
  const s = new Date(`${startDate}T00:00:00Z`).getTime();
  const e = new Date(`${endDate}T00:00:00Z`).getTime();
  return Math.max(1, Math.round((e - s) / 86400_000) + 1);
}

export function formatShortRangeLabel(startDate: string, endDate: string): string {
  const fmt = (s: string) =>
    new Date(`${s}T00:00:00Z`).toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    });
  if (startDate === endDate) return fmt(startDate);
  return `${fmt(startDate)} – ${fmt(endDate)}`;
}

function buildWindow(startDate: string, endDate: string, timeZone: string): DateRangeWindow {
  const s = startDate <= endDate ? startDate : endDate;
  const e = startDate <= endDate ? endDate : startDate;
  return {
    startDate: s,
    endDate: e,
    startIso: tzStartOfDayIso(s, timeZone),
    endIso: tzEndOfDayIso(e, timeZone),
    days: diffDaysInclusive(s, e),
    label: formatShortRangeLabel(s, e),
  };
}

export function resolveDateContext(params: {
  preset?: string | null;
  start?: string | null;
  end?: string | null;
  compare?: string | null;
  timezone?: string | null;
  now?: Date;
}): ResolvedDateContext {
  const timezone = normalizeTimeZone(params.timezone);
  const now = params.now ?? new Date();
  const todayStr = formatDateInTz(now, timezone);
  const [curY, curM] = todayStr.split("-").map(Number);

  const validPresets = new Set<DatePreset>(DATE_PRESET_OPTIONS.map((o) => o.value));
  const preset: DatePreset =
    params.preset && validPresets.has(params.preset as DatePreset)
      ? (params.preset as DatePreset)
      : "last_30_days";

  const validCompare = new Set<ComparisonMode>(["none", "previous_period", "same_period_last_year"]);
  const compare: ComparisonMode =
    params.compare && validCompare.has(params.compare as ComparisonMode)
      ? (params.compare as ComparisonMode)
      : "previous_period";

  let startDate = todayStr;
  let endDate = todayStr;

  switch (preset) {
    case "today":
      startDate = todayStr;
      endDate = todayStr;
      break;
    case "yesterday": {
      const yest = addDays(todayStr, -1);
      startDate = yest;
      endDate = yest;
      break;
    }
    case "last_7_days":
      startDate = addDays(todayStr, -6);
      endDate = todayStr;
      break;
    case "last_30_days":
      startDate = addDays(todayStr, -29);
      endDate = todayStr;
      break;
    case "this_month":
      startDate = `${String(curY).padStart(4, "0")}-${String(curM).padStart(2, "0")}-01`;
      endDate = todayStr;
      break;
    case "previous_month": {
      const firstOfPrev = new Date(Date.UTC(curY, curM - 2, 1));
      const lastOfPrev = new Date(Date.UTC(curY, curM - 1, 0));
      startDate = firstOfPrev.toISOString().slice(0, 10);
      endDate = lastOfPrev.toISOString().slice(0, 10);
      break;
    }
    case "last_3_months":
      startDate = addDays(addMonthsClamped(todayStr, -3), 1);
      endDate = todayStr;
      break;
    case "last_6_months":
      startDate = addDays(addMonthsClamped(todayStr, -6), 1);
      endDate = todayStr;
      break;
    case "ytd":
      startDate = `${curY}-01-01`;
      endDate = todayStr;
      break;
    case "previous_year":
      startDate = `${curY - 1}-01-01`;
      endDate = `${curY - 1}-12-31`;
      break;
    case "financial_year": {
      // Indian Financial Year: April 1 to March 31 (capped at today if active FY)
      const fyStartYear = curM >= 4 ? curY : curY - 1;
      startDate = `${fyStartYear}-04-01`;
      const fyEndCap = `${fyStartYear + 1}-03-31`;
      endDate = todayStr < fyEndCap ? todayStr : fyEndCap;
      break;
    }
    case "custom": {
      const sValid = params.start && ISO_DATE_RE.test(params.start) ? params.start : addDays(todayStr, -29);
      const eValid = params.end && ISO_DATE_RE.test(params.end) ? params.end : todayStr;
      startDate = sValid;
      endDate = eValid;
      break;
    }
  }

  const current = buildWindow(startDate, endDate, timezone);

  let comparison: DateRangeWindow | null = null;
  if (compare === "previous_period") {
    if (preset === "previous_month") {
      // Calendar month immediately preceding previous_month
      const [sy, sm] = current.startDate.split("-").map(Number);
      const prevStart = new Date(Date.UTC(sy, sm - 2, 1)).toISOString().slice(0, 10);
      const prevEnd = new Date(Date.UTC(sy, sm - 1, 0)).toISOString().slice(0, 10);
      comparison = buildWindow(prevStart, prevEnd, timezone);
    } else if (preset === "previous_year") {
      const sy = Number(current.startDate.slice(0, 4)) - 1;
      comparison = buildWindow(`${sy}-01-01`, `${sy}-12-31`, timezone);
    } else {
      const compEnd = addDays(current.startDate, -1);
      const compStart = addDays(compEnd, -(current.days - 1));
      comparison = buildWindow(compStart, compEnd, timezone);
    }
  } else if (compare === "same_period_last_year") {
    const compStart = addYearsClamped(current.startDate, -1);
    const compEnd = addYearsClamped(current.endDate, -1);
    comparison = buildWindow(compStart, compEnd, timezone);
  }

  let granularity: BucketGranularity = "daily";
  if (current.days > 140) granularity = "monthly";
  else if (current.days > 45) granularity = "weekly";

  return {
    preset,
    compare,
    timezone,
    todayStr,
    current,
    comparison,
    granularity,
  };
}

export interface TimeBucket {
  key: string; // YYYY-MM-DD (day or week Monday) or YYYY-MM
  label: string;
  startDate: string;
  endDate: string;
  days: number;
}

/** Return Monday YYYY-MM-DD of the ISO week containing dateStr. */
export function startOfIsoWeek(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

export function getBucketKey(dateStr: string, granularity: BucketGranularity): string {
  if (granularity === "daily") return dateStr;
  if (granularity === "weekly") return startOfIsoWeek(dateStr);
  return dateStr.slice(0, 7);
}

export function generateBuckets(
  startDate: string,
  endDate: string,
  granularity: BucketGranularity
): TimeBucket[] {
  const buckets: TimeBucket[] = [];
  if (startDate > endDate) return buckets;

  if (granularity === "daily") {
    let cur = startDate;
    while (cur <= endDate) {
      const d = new Date(`${cur}T00:00:00Z`);
      buckets.push({
        key: cur,
        label: d.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" }),
        startDate: cur,
        endDate: cur,
        days: 1,
      });
      cur = addDays(cur, 1);
    }
    return buckets;
  }

  if (granularity === "weekly") {
    let cur = startOfIsoWeek(startDate);
    while (cur <= endDate) {
      const weekEnd = addDays(cur, 6);
      const clampedStart = cur < startDate ? startDate : cur;
      const clampedEnd = weekEnd > endDate ? endDate : weekEnd;
      const d = new Date(`${clampedStart}T00:00:00Z`);
      buckets.push({
        key: cur,
        label: d.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" }),
        startDate: clampedStart,
        endDate: clampedEnd,
        days: diffDaysInclusive(clampedStart, clampedEnd),
      });
      cur = addDays(cur, 7);
    }
    return buckets;
  }

  // Monthly
  const [sy, sm] = startDate.split("-").map(Number);
  const [ey, em] = endDate.split("-").map(Number);
  let y = sy;
  let m = sm;
  while (y < ey || (y === ey && m <= em)) {
    const key = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`;
    const first = `${key}-01`;
    const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    const clampedStart = first < startDate ? startDate : first;
    const clampedEnd = last > endDate ? endDate : last;
    const d = new Date(`${first}T00:00:00Z`);
    buckets.push({
      key,
      label: d.toLocaleDateString("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" }),
      startDate: clampedStart,
      endDate: clampedEnd,
      days: diffDaysInclusive(clampedStart, clampedEnd),
    });
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return buckets;
}

export function enumerateDates(startDate: string, endDate: string): string[] {
  const out: string[] = [];
  let cur = startDate;
  while (cur <= endDate) {
    out.push(cur);
    cur = addDays(cur, 1);
  }
  return out;
}

export function computeDelta(
  current: number | null,
  previous: number | null
): { absDelta: number | null; pctDelta: number | null } {
  if (current === null || previous === null) {
    return { absDelta: null, pctDelta: null };
  }
  const absDelta = Number((current - previous).toFixed(2));
  if (previous === 0) {
    return {
      absDelta,
      pctDelta: current === 0 ? 0 : null,
    };
  }
  const pctDelta = Number((((current - previous) / Math.abs(previous)) * 100).toFixed(1));
  return { absDelta, pctDelta };
}
