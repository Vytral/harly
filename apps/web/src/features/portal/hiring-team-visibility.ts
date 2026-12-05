/** Fields that identify a staff member on a candidate-facing interview. */
export type PortalInterviewerFields = {
  interviewerName: string | null;
  interviewerImage: string | null;
};

/**
 * Enforce the workspace's "Show hiring team" portal setting on interviews
 * before they reach the candidate: when it is off (the default, for the
 * team's privacy) no interviewer name or photo leaves the server.
 */
export function applyHiringTeamVisibility<T extends PortalInterviewerFields>(
  interviews: T[],
  showHiringTeam: boolean,
): T[] {
  if (showHiringTeam) return interviews;
  return interviews.map((interview) => ({
    ...interview,
    interviewerName: null,
    interviewerImage: null,
  }));
}
