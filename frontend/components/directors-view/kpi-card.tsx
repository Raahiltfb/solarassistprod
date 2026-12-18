"use client";

import { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  ArrowDownRight,
  ArrowUpRight,
  ChevronRight,
  Info,
  Minus,
} from "lucide-react";
import type { DirectorKpi, MetricClassification } from "@/lib/directors-view-types";

const METRIC_TYPE_STYLE: Record<
  MetricClassification,
  { label: string; className: string }
> = {
  point_in_time: {
    label: "Live Snapshot",
    className:
      "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/20",
  },
  period: {
    label: "Period",
    className:
      "bg-slate-500/10 text-slate-700 dark:text-slate-300 border-slate-500/20",
  },
  cumulative: {
    label: "Cumulative",
    className:
      "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20",
  },
};

function formatDeltaText(kpi: DirectorKpi): string {
  if (kpi.absDelta === null) return "";
  const sign = kpi.absDelta > 0 ? "+" : "";
  const unitSuffix = kpi.unit ? kpi.unit : "";
  const absStr = `${sign}${kpi.absDelta.toLocaleString("en-IN", {
    maximumFractionDigits: 1,
  })}${unitSuffix}`;

  if (kpi.pctDelta !== null) {
    const pctSign = kpi.pctDelta > 0 ? "+" : "";
    return `${pctSign}${kpi.pctDelta.toFixed(1)}% (${absStr})`;
  }
  return `${absStr} vs 0`;
}

export function DirectorKpiCard({
  kpi,
  onDrillDown,
  hasComparison,
}: {
  kpi: DirectorKpi;
  onDrillDown?: (kpi: DirectorKpi) => void;
  hasComparison: boolean;
}) {
  const [showInfo, setShowInfo] = useState(false);
  const typeMeta = METRIC_TYPE_STYLE[kpi.metricType];

  const hasDelta = hasComparison && kpi.metricType !== "point_in_time" && kpi.absDelta !== null;
  let deltaTone = "text-muted-foreground bg-muted/60 border-border";
  let DeltaIcon = Minus;

  if (hasDelta && kpi.absDelta !== null) {
    if (kpi.absDelta > 0) {
      DeltaIcon = ArrowUpRight;
      if (kpi.higherIsBetter === true) {
        deltaTone =
          "text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border-emerald-500/25";
      } else if (kpi.higherIsBetter === false) {
        deltaTone = "text-rose-700 dark:text-rose-400 bg-rose-500/10 border-rose-500/25";
      }
    } else if (kpi.absDelta < 0) {
      DeltaIcon = ArrowDownRight;
      if (kpi.higherIsBetter === true) {
        deltaTone = "text-rose-700 dark:text-rose-400 bg-rose-500/10 border-rose-500/25";
      } else if (kpi.higherIsBetter === false) {
        deltaTone =
          "text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border-emerald-500/25";
      }
    }
  }

  const clickable = Boolean(onDrillDown && kpi.drilldownKey);

  return (
    <Card
      className={`relative border shadow-sm transition-colors ${
        clickable ? "hover:border-primary/50 cursor-pointer" : ""
      }`}
      onClick={() => {
        if (clickable && onDrillDown) onDrillDown(kpi);
      }}
    >
      <CardContent className="p-3.5 sm:p-4 flex flex-col justify-between h-full gap-2">
        <div className="flex items-start justify-between gap-1.5">
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground leading-tight">
              {kpi.label}
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <Badge
              variant="outline"
              className={`text-[9px] font-medium px-1.5 py-0 h-4 ${typeMeta.className}`}
            >
              {typeMeta.label}
            </Badge>
            <button
              type="button"
              aria-label={`Methodology for ${kpi.label}`}
              className="p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
              onClick={(e) => {
                e.stopPropagation();
                setShowInfo((prev) => !prev);
              }}
            >
              <Info className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div>
          <div
            className={`text-xl sm:text-2xl font-bold font-mono tracking-tight ${
              kpi.value === null ? "text-muted-foreground" : "text-foreground"
            }`}
          >
            {kpi.displayValue}
          </div>
          {kpi.sublabel && (
            <div className="text-[11px] text-muted-foreground mt-0.5 leading-snug">
              {kpi.sublabel}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/60 min-h-[24px]">
          {hasDelta ? (
            <span
              className={`inline-flex items-center gap-0.5 text-[10px] font-mono font-medium px-1.5 py-0.5 rounded border ${deltaTone}`}
            >
              <DeltaIcon className="h-3 w-3 shrink-0" />
              {formatDeltaText(kpi)}
            </span>
          ) : kpi.metricType === "point_in_time" ? (
            <span className="text-[10px] text-muted-foreground">
              Current operational state
            </span>
          ) : hasComparison ? (
            <span className="text-[10px] text-muted-foreground">
              No baseline data in comparison window
            </span>
          ) : (
            <span className="text-[10px] text-muted-foreground">
              Source: {kpi.source}
            </span>
          )}

          {clickable && (
            <span className="inline-flex items-center text-[10px] font-medium text-primary shrink-0">
              Drill down <ChevronRight className="h-3 w-3" />
            </span>
          )}
        </div>

        {showInfo && (
          <div
            className="mt-1 p-2.5 rounded-md bg-muted/80 border text-[11px] space-y-1 text-foreground"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="leading-snug">{kpi.definition}</p>
            <p className="text-[10px] text-muted-foreground font-mono">
              Formula: {kpi.formula}
            </p>
            <p className="text-[10px] text-muted-foreground">
              Data Source: <span className="font-medium text-foreground">{kpi.source}</span>
            </p>
            {kpi.dataGapNote && (
              <p className="text-[10px] text-amber-700 dark:text-amber-400 font-medium">
                Note: {kpi.dataGapNote}
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
