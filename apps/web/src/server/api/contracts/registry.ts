import { jobsContracts } from "./jobs";
import { criteriaContracts } from "./criteria";
import { candidatesContracts } from "./candidates";
import { applicationsContracts } from "./applications";
import { apiKeysContracts } from "./api-keys";
import { webhooksContracts } from "./webhooks";
import { interviewsContracts } from "./interviews";
import { offersContracts } from "./offers";
import { integratorContracts } from "./integrator";
import { recruiterContracts } from "./recruiter";
import { interviewSchedulingContracts } from "./interview-scheduling";
import { candidateRequestsContracts } from "./candidate-requests";
import { scorecardsContracts } from "./scorecards";
import { tasksContracts } from "./tasks";
import { activityEventsContracts } from "./activity-events";
import { poolEntriesContracts } from "./pool-entries";
import { meContracts } from "./me";
import { membersContracts } from "./members";
import { automationsContracts } from "./automations";
import { hiringTeamContracts } from "./hiring-team";
import { rejectionReasonsContracts } from "./rejection-reasons";
import { candidateEmailContracts } from "./candidate-email";
import { teamNoticeContracts } from "./team-notice";
import { candidateSurveyContracts } from "./candidate-survey";
import type { RouteDefinition } from "./types";

export const apiContracts: RouteDefinition[] = [
  ...jobsContracts,
  ...criteriaContracts,
  ...candidatesContracts,
  ...applicationsContracts,
  ...apiKeysContracts,
  ...webhooksContracts,
  ...interviewsContracts,
  ...interviewSchedulingContracts,
  ...recruiterContracts,
  ...integratorContracts,
  ...offersContracts,
  ...candidateRequestsContracts,
  ...scorecardsContracts,
  ...tasksContracts,
  ...activityEventsContracts,
  ...poolEntriesContracts,
  ...meContracts,
  ...membersContracts,
  ...automationsContracts,
  ...hiringTeamContracts,
  ...rejectionReasonsContracts,
  ...candidateEmailContracts,
  ...teamNoticeContracts,
  ...candidateSurveyContracts,
];
