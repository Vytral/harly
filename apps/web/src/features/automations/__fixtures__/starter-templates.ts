/**
 * The starter templates Harly offered up to 0.6. Automations made from them are
 * still stored in installations, so compatibility tests keep their exact shape.
 */

import type { WorkflowDefinitionInput } from "../schema";

export type WorkflowTemplate = {
  id: string;
  build: () => WorkflowDefinitionInput;
};
export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: "notify-slack-on-apply",
    build: () => ({
      name: "Notify chat on new application",
      description: "Posts to the workspace chat channel when a candidate applies.",
      enabled: true,
      trigger: { event: "application.created" },
      conditions: [],
      actions: [
        {
          type: "send_slack",
          config: { message: "New application received for {{job_title}} — {{candidate_full_name}}." },
          continueOnError: true,
        },
      ],
    }),
  },
  {
    // A score never rejects by itself, so this asks a person to decide.
    id: "review-low-match-juniors",
    build: () => ({
      name: "Flag low-match applicants for review",
      description: "Tags junior-role applicants with a low AI match score and creates a review task.",
      enabled: false,
      trigger: { event: "application.created" },
      conditions: [
        {
          type: "and",
          children: [
            { type: "leaf", field: { kind: "job", path: "experienceLevel" }, op: "contains", value: "junior" },
            { type: "leaf", field: { kind: "ai", path: "score" }, op: "lt", value: 40 },
          ],
        },
      ],
      actions: [
        {
          type: "create_task",
          config: { title: "Review low-match applicant", priority: "medium" },
          continueOnError: false,
        },
        {
          type: "add_tag",
          config: { label: "needs review" },
          continueOnError: true,
        },
      ],
    }),
  },
  {
    id: "screening-task-on-stage",
    build: () => ({
      name: "Create screening task on stage change",
      description: "Assigns a phone-screen task when an application reaches a screening stage.",
      enabled: true,
      trigger: { event: "application.stage_changed", filter: { toStageKind: "screening" } },
      conditions: [],
      actions: [
        {
          type: "create_task",
          config: { title: "Phone screen candidate", priority: "high" },
          continueOnError: false,
        },
      ],
    }),
  },
  {
    id: "tag-vip-candidates",
    build: () => ({
      name: "Tag high-fit candidates",
      description: "Tags strong applicants as 'vip' based on AI score.",
      enabled: true,
      trigger: { event: "application.created" },
      conditions: [
        { type: "leaf", field: { kind: "ai", path: "score" }, op: "gte", value: 80 },
      ],
      actions: [
        {
          type: "add_tag",
          config: { label: "vip" },
          continueOnError: true,
        },
        {
          type: "send_slack",
          config: { message: "High-fit candidate applied: {{candidate_full_name}} for {{job_title}}." },
          continueOnError: true,
        },
      ],
    }),
  },
  {
    id: "note-on-reject",
    build: () => ({
      name: "Log a note on rejection",
      description: "Adds a timestamped note when an application is rejected.",
      enabled: true,
      trigger: { event: "application.rejected" },
      conditions: [],
      actions: [
        {
          type: "add_note",
          config: { body: "Application rejected. Review the stage history for context." },
          continueOnError: true,
        },
      ],
    }),
  },
  {
    id: "interview-prep-task",
    build: () => ({
      name: "Prep task on interview scheduled",
      description: "Creates an interview-prep task when an interview is booked.",
      enabled: true,
      trigger: { event: "interview.scheduled" },
      conditions: [],
      actions: [
        {
          type: "create_task",
          config: { title: "Prepare for upcoming interview", priority: "medium" },
          continueOnError: false,
        },
      ],
    }),
  },
  {
    id: "notify-hire",
    build: () => ({
      name: "Celebrate hires in chat",
      description: "Posts to the team channel when an application is marked hired.",
      enabled: true,
      trigger: { event: "application.hired" },
      conditions: [],
      actions: [
        {
          type: "send_slack",
          config: { message: "{{candidate_full_name}} accepted — welcome aboard!" },
          continueOnError: true,
        },
      ],
    }),
  },
  {
    id: "tag-new-candidate",
    build: () => ({
      name: "Tag new candidates by source",
      description: "Adds a 'new' tag to every freshly created candidate.",
      enabled: false,
      trigger: { event: "candidate.created" },
      conditions: [],
      actions: [
        {
          type: "add_tag",
          config: { label: "new" },
          continueOnError: true,
        },
      ],
    }),
  },
];
