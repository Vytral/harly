/** Turns a recipe and its answers into the automation file an import reads. */
import { FORMAT, FORMAT_VERSION } from "../portability/format";
import type { AutomationFile, FileRef, Mapping } from "../portability/types";
import type { Resource } from "../portability/rules";
import type { JsonValue, WorkflowGraphV2 } from "../definition/schema-v2";
import type { ActionType, WorkflowEvent } from "../schema";
import type { Answers, Recipe, RecipeId } from "./catalog";

/** Words saved with the automation, in the language of the person creating it. */
export type RecipeWords = (key: string, values?: Record<string, string>) => string;

type Ref = (resource: Resource, id: string) => string;

type Plan = {
  event: WorkflowEvent;
  filter?: Record<string, string>;
  action: ActionType;
  input: Record<string, JsonValue>;
};

/** Template variables, passed into translated text so ICU leaves them alone. */
const VARIABLES = { candidate: "{{candidate_full_name}}", job: "{{job_title}}" };

const threshold = (answers: Answers) => ({ timeThreshold: `${answers.days}d` });

function notice(answers: Answers, ref: Ref, words: RecipeWords): Pick<Plan, "action" | "input"> {
  return {
    action: "notify_team",
    input: {
      ...(answers.who === "owner" ? { toOwner: true } : {}),
      ...(answers.who === "job_team" ? { toJobTeam: true } : {}),
      ...(answers.who === "members" ? { members: (answers.members ?? []).map((id) => ref("member", id)) } : {}),
      title: words("noticeTitle", VARIABLES),
      body: words("noticeBody", VARIABLES),
    },
  };
}

const PLANS: Record<RecipeId, (answers: Answers, ref: Ref, words: RecipeWords) => Plan> = {
  assignApplications: (answers, ref) => ({
    event: "application.created",
    action: "assign_owner",
    input: {
      strategy: "rotation",
      pool: answers.pool!,
      ...(answers.pool === "members" ? { members: (answers.members ?? []).map((id) => ref("member", id)) } : {}),
      onlyIfUnowned: true,
    },
  }),
  announceApplications: (_answers, _ref, words) => ({
    event: "application.created",
    action: "send_slack",
    input: { message: words("noticeTitle", VARIABLES) },
  }),
  idleApplications: (answers, ref, words) => ({
    event: "application.stage_idle",
    filter: { ...threshold(answers), ...(answers.stageKind ? { stageKind: answers.stageKind } : {}) },
    ...notice(answers, ref, words),
  }),
  schedulingLink: (answers, ref) => ({
    event: "application.stage_changed",
    // Once per application and stage: going back and forth sends nothing again.
    filter: { ...(answers.stageKind ? { toStageKind: answers.stageKind } : {}), runAgain: "stage" },
    action: "send_scheduling_link",
    input: { templateId: ref("interviewType", answers.interviewTypeId!) },
  }),
  panelFeedback: (answers) => ({
    event: "interview.completed",
    action: "request_feedback",
    input: { reviewers: "interview_panel", dueInDays: answers.days! },
  }),
  overdueFeedback: (answers, ref, words) => ({
    event: "interview.feedback_overdue",
    filter: threshold(answers),
    ...notice(answers, ref, words),
  }),
  noShow: (answers, ref, words) => ({
    event: "interview.no_show",
    action: "create_task",
    input: {
      title: words("taskTitle", VARIABLES),
      priority: "high",
      dueOffsetDays: 1,
      ...(answers.assigneeId ? { ownerId: ref("member", answers.assigneeId) } : {}),
    },
  }),
  offerExpiring: (answers, ref, words) => ({
    event: "offer.expiring",
    filter: threshold(answers),
    ...notice(answers, ref, words),
  }),
  hireNotice: (answers, ref, words) => ({ event: "application.hired", ...notice(answers, ref, words) }),
  overdueDocuments: (answers, ref, words) => ({
    event: "document_request.overdue",
    filter: threshold(answers),
    ...notice(answers, ref, words),
  }),
};

export function buildRecipe(
  recipe: Recipe,
  answers: Answers,
  words: RecipeWords,
): { file: AutomationFile; mapping: Mapping } {
  const refs: FileRef[] = [];
  const mapping: Mapping = {};
  const ref: Ref = (resource, id) => {
    const name = `$ref:${refs.length}`;
    refs.push({ ref: name, resource });
    mapping[name] = id;
    return name;
  };
  const plan = PLANS[recipe.id](answers, ref, words);
  const filter = { ...plan.filter, ...(answers.jobId ? { jobId: ref("job", answers.jobId) } : {}) };
  const graph: WorkflowGraphV2 = {
    schemaVersion: 2,
    entryNodeId: "trigger",
    nodes: [
      { id: "trigger", type: "trigger", event: plan.event, ...(Object.keys(filter).length ? { filter } : {}) },
      {
        id: "step",
        type: "action",
        actionType: plan.action,
        toolVersion: 1,
        failurePolicy: "stop",
        input: Object.fromEntries(Object.entries(plan.input).map(([key, value]) => [key, { kind: "literal", value }])),
      },
      { id: "end", type: "end", result: "completed" },
    ],
    edges: [
      { id: "start", source: "trigger", port: "next", target: "step" },
      { id: "done", source: "step", port: "success", target: "end" },
    ],
  };
  return {
    file: {
      format: FORMAT,
      formatVersion: FORMAT_VERSION,
      harlyVersion: "recipe",
      name: words("name"),
      graph,
      requires: [{ kind: "action", id: plan.action, version: 1 }],
      refs,
    },
    mapping,
  };
}
