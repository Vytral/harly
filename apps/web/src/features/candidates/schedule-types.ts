/** Shapes shared by the schedule drawer, the interview card and the profile data. */

export type ScheduleApplicationOption = {
  applicationId: string;
  jobTitle: string;
  currentStageName: string | null;
  status?: string | null;
};

export type ScheduleMemberOption = {
  userId: string;
  name: string;
  image?: string | null;
};

/** An application that can still take an interview: rejected, hired and withdrawn ones cannot. */
export function isSchedulable(application: ScheduleApplicationOption): boolean {
  return !application.status || application.status === "active";
}

export type ScheduleCalConfig = {
  enabled: boolean;
  bookingUrl: string | null;
};
