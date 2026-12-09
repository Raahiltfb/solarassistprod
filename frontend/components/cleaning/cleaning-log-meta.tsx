"use client";

import React from "react";
import { Badge } from "@/components/ui/badge";
import { MapPin, ExternalLink, Users, AlertTriangle } from "lucide-react";
import type { CleaningLogCrew, TeamWithMembers, VisitTeamRef } from "@/lib/cleaning-log-helpers";
export { resolveCleaningLogCrew } from "@/lib/cleaning-log-helpers";
export type { CleaningLogCrew, TeamWithMembers, VisitTeamRef };

export function CleaningLogCrewInfo({
  crew,
  compact = false,
}: {
  crew: CleaningLogCrew;
  compact?: boolean;
}) {
  const { teamName, teamColor, techNames, performedByName } = crew;

  if (!teamName && techNames.length === 0 && !performedByName) {
    return <span className="text-muted-foreground text-[11px]">—</span>;
  }

  const loggerOutsideTeam =
    performedByName && (techNames.length === 0 || !techNames.includes(performedByName));

  return (
    <div className={compact ? "space-y-0.5" : "space-y-1"}>
      {teamName && (
        <Badge
          variant="outline"
          className="text-[10px] font-semibold gap-1"
          style={teamColor ? { borderColor: teamColor } : undefined}
        >
          <Users className="h-2.5 w-2.5 shrink-0" />
          {teamName}
        </Badge>
      )}
      {techNames.length > 0 && (
        <div className="text-[11px] text-foreground leading-snug">
          {techNames.join(", ")}
        </div>
      )}
      {loggerOutsideTeam && (
        <div className="text-[10px] text-muted-foreground">
          Logged by: {performedByName}
        </div>
      )}
    </div>
  );
}

export function CleaningLogGpsLink({
  latitude,
  longitude,
  gpsAccuracy,
}: {
  latitude?: number | null;
  longitude?: number | null;
  gpsAccuracy?: number | null;
}) {
  if (latitude == null || longitude == null) {
    return <span className="text-muted-foreground text-[11px]">No GPS</span>;
  }

  const lat = Number(latitude);
  const lng = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return <span className="text-muted-foreground text-[11px]">No GPS</span>;
  }

  const accuracyText =
    gpsAccuracy != null && Number.isFinite(Number(gpsAccuracy))
      ? `±${Math.round(Number(gpsAccuracy))}m`
      : null;

  return (
    <a
      href={`https://www.google.com/maps?q=${lat},${lng}`}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 text-primary hover:underline font-mono text-[11px]"
      title={
        accuracyText
          ? `GPS Accuracy: ${accuracyText} — Click to verify on Google Maps`
          : "Click to verify GPS on Google Maps"
      }
    >
      <MapPin className="h-3 w-3 shrink-0" />
      <span>
        {lat.toFixed(5)}, {lng.toFixed(5)}
      </span>
      {accuracyText && (
        <span className="text-[10px] text-muted-foreground no-underline">({accuracyText})</span>
      )}
      <ExternalLink className="h-2.5 w-2.5 shrink-0 opacity-70" />
    </a>
  );
}

export function CleaningAttemptStatusBadge({
  attemptStatus,
  notDoneReason,
}: {
  attemptStatus?: string | null;
  notDoneReason?: string | null;
}) {
  if (attemptStatus !== "attempted_not_completed") {
    return null;
  }

  return (
    <div className="space-y-1">
      <Badge
        variant="outline"
        className="text-[10px] font-semibold border-amber-500/50 bg-amber-500/15 text-amber-800 dark:text-amber-300 gap-1"
      >
        <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
        Cleaning Attempted — Not Complete
      </Badge>
      {notDoneReason && (
        <div className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
          Reason: {notDoneReason}
        </div>
      )}
    </div>
  );
}
