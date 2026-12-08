export interface TeamWithMembers {
  id: string;
  name: string;
  color_code?: string | null;
  technician_team_members?: Array<{
    technician_id: string;
    profiles?: { id?: string; full_name?: string | null } | null;
  }>;
}

export interface VisitTeamRef {
  id: string;
  execution_log_id?: string | null;
  assigned_team_id?: string | null;
  technician_teams?: { id?: string; name?: string | null; color_code?: string | null } | null;
}

export interface CleaningLogCrew {
  teamName: string | null;
  teamColor: string | null;
  techNames: string[];
  performedByName: string | null;
}

export function resolveCleaningLogCrew(
  log: {
    id: string;
    performed_by?: string | null;
    cleaning_visit_id?: string | null;
    profiles?: { full_name?: string | null } | null;
  },
  visits: VisitTeamRef[],
  teams: TeamWithMembers[]
): CleaningLogCrew {
  const performedByName = log.profiles?.full_name || null;

  // 1. Prefer team from linked cleaning_visit (via execution_log_id or cleaning_visit_id)
  const linkedVisit = visits.find(
    (v) =>
      (v.execution_log_id && v.execution_log_id === log.id) ||
      (log.cleaning_visit_id && v.id === log.cleaning_visit_id)
  );

  let matchedTeam: TeamWithMembers | undefined;
  if (linkedVisit?.assigned_team_id) {
    matchedTeam = teams.find((t) => t.id === linkedVisit.assigned_team_id);
  }

  // 2. Fallback: find team containing performed_by technician
  if (!matchedTeam && log.performed_by) {
    matchedTeam = teams.find((t) =>
      (t.technician_team_members || []).some((m) => m.technician_id === log.performed_by)
    );
  }

  const teamName = matchedTeam?.name || linkedVisit?.technician_teams?.name || null;
  const teamColor = matchedTeam?.color_code || linkedVisit?.technician_teams?.color_code || null;

  const techNames = matchedTeam
    ? (matchedTeam.technician_team_members || [])
        .map((m) => m.profiles?.full_name)
        .filter((n): n is string => Boolean(n))
    : [];

  return {
    teamName,
    teamColor,
    techNames,
    performedByName,
  };
}
