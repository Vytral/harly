import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import {
  applications,
  candidates,
  db,
  effectiveStageKind,
  emailSuppressions,
  jobStages,
  offers,
  workspaceSettings,
} from "@harly/db";

import { parseStageEmailConfig } from "@/features/pipeline/stage-lifecycle";
import { rejectionNotices, rejectionTold } from "@/features/portal/rejection-visibility";

import {
  activeMembers,
  hiringTeams,
  visibleRecords,
  type ActiveMember,
  type Visibility,
} from "./audience";
import {
  NOTIFICATION_KINDS,
  type EmailMode,
  type NotificationKind,
  type NotificationKindKey,
} from "./kinds";
import {
  effectiveStageMode,
  resolveRejectionEmail,
  resolveStageEmail,
  type ApplicationStatus,
  type CandidateChoice,
  type EmailVerdict,
  type SkipReason,
  type StageEmailMode,
  type Surface,
} from "./policy";
import { latest } from "./rejection-hold";
import { readCommsSettings, type CommsSettings } from "./settings";

export type { CandidateChoice, SkipReason, StageEmailMode, Surface } from "./policy";

export type CommsEvent =
  | {
      kind: "stage_move";
      applicationId: string;
      fromStageId: string | null;
      toStageId: string;
      /** Status before the move; read from the application when omitted. */
      fromStatus?: ApplicationStatus;
    }
  | {
      kind: "rejection" | "reactivation";
      applicationId: string;
      toStageId: string;
      fromStatus?: ApplicationStatus;
      /** Rejection only: how long the email, and with it the news, is held back. */
      delayMinutes?: number;
    }
  | {
      kind: "candidate_message";
      applicationId: string | null;
      candidateId: string;
      purpose:
        | "interview"
        | "offer"
        | "signature"
        | "document"
        | "automation"
        | "bulk"
        | "system";
      transactional: boolean;
    }
  | {
      kind: "team";
      type: NotificationKindKey;
      jobId?: string;
      candidateId?: string;
      applicationId?: string;
      /** Named people (a mention, an assignee); replaces the kind's audience. */
      recipients?: string[];
    };

export type DecideInput = {
  workspaceId: string;
  event: CommsEvent;
  actorUserId: string | null;
  surface: Surface;
  /** Default `"default"`. */
  choice?: CandidateChoice;
  now?: Date;
};

export type CandidateDecision =
  | {
      send: true;
      sendAt: Date | null;
      sender: "member" | "workspace";
      holdReason?: "delayed_rejection" | "grace_period";
      /** The change writes a portal notice, visible from `sendAt` when held for a rejection. */
      portal: boolean;
    }
  | {
      send: false;
      reason: SkipReason;
      portal: boolean;
      /**
       * Only with `suppressed`: the email is still queued for this time, so that
       * delivery records the failure and tells the sender, as it does today.
       */
      queue?: { sendAt: Date | null };
    };

export type TeamRecipient = {
  userId: string;
  because: "explicit" | "owner" | "team" | "follower" | "admin" | "stage_rule";
  inApp: boolean;
  email: { mode: EmailMode; notBefore: Date | null };
};

export type Decision = {
  candidate: null | CandidateDecision;
  /** The dashboard should show the choice. */
  askUser: boolean;
  /** The stage-email rule that applied; null where none governs the event. */
  mode: StageEmailMode | null;
  team: TeamRecipient[];
  /** Workspace chat channels. Always empty until the preview package lists them. */
  channels: Array<"slack" | "discord" | "telegram" | "outlook">;
};

export async function decide(input: DecideInput, database: typeof db = db): Promise<Decision> {
  return (await decideMany([input], database))[0]!;
}

export type DecideOptions = {
  /** `false` answers for the candidate only, with `team` left empty. */
  team?: boolean;
};

/**
 * `decide()` for many events of one workspace, without side effects and with a
 * query count that does not grow with them: at most 10 for the candidate side
 * and, for the team, 4 more plus up to two per distinct non-owner member role.
 *
 * Moves into the same stage count as one bulk move: in a workspace with no rule,
 * a default move into an offer stage is silent for all of them when any lacks a
 * sent offer.
 */
export async function decideMany(
  inputs: readonly DecideInput[],
  database: typeof db = db,
  options: DecideOptions = {},
): Promise<Decision[]> {
  if (inputs.length === 0) return [];
  const workspaceId = inputs[0]!.workspaceId;
  if (inputs.some((input) => input.workspaceId !== workspaceId)) {
    throw new Error("decideMany takes the events of one workspace.");
  }
  const facts = await loadFacts(workspaceId, inputs, database, options.team !== false);
  return inputs.map((input) => decideOne(input, facts));
}

type ApplicationFacts = {
  id: string;
  candidateId: string;
  jobId: string;
  status: ApplicationStatus;
  ownerId: string | null;
};

type StageFacts = {
  id: string;
  jobId: string;
  order: number;
  kind: ReturnType<typeof effectiveStageKind>;
  enabled: boolean;
};

type Facts = {
  settings: CommsSettings;
  applications: Map<string, ApplicationFacts>;
  addresses: Map<string, string>;
  stages: Map<string, StageFacts>;
  /** Applications with a sent or accepted offer. */
  offered: Set<string>;
  /** Destinations some application of this batch moves into without one. */
  missingOffer: Set<string>;
  /** Lowercased addresses to the strongest block: every email, or bulk only. */
  suppressed: Map<string, "all" | "bulk">;
  holds: Map<string, Date>;
  /** Applications, or candidates, whose rejection the candidate is never to hear of. */
  untold: Set<string>;
  showStatus: boolean;
  members: ActiveMember[];
  teams: Map<string, Set<string>>;
  visibility: Visibility;
};

const unique = <T>(values: readonly (T | null | undefined)[]): T[] => [
  ...new Set(values.filter((value): value is T => value !== null && value !== undefined)),
];

/** Events that may notify the team. */
const hasTeam = (event: CommsEvent) => event.kind !== "candidate_message";

async function loadFacts(
  workspaceId: string,
  inputs: readonly DecideInput[],
  database: typeof db,
  withTeam: boolean,
): Promise<Facts> {
  const events = inputs.map((input) => input.event);
  const applicationIds = unique(
    events.map((event) => ("applicationId" in event ? event.applicationId : null)),
  );
  const applicationRows = applicationIds.length
    ? await database
        .select({
          id: applications.id,
          candidateId: applications.candidateId,
          jobId: applications.jobId,
          status: applications.status,
          ownerId: applications.ownerId,
        })
        .from(applications)
        .where(
          and(eq(applications.workspaceId, workspaceId), inArray(applications.id, applicationIds)),
        )
    : [];
  const byId = new Map(applicationRows.map((row) => [row.id, row]));

  const candidateIds = unique([
    ...applicationRows.map((row) => row.candidateId),
    ...events.map((event) => ("candidateId" in event ? event.candidateId : null)),
  ]);
  const candidateRows = candidateIds.length
    ? await database
        .select({ id: candidates.id, email: candidates.email, deletedAt: candidates.deletedAt })
        .from(candidates)
        .where(and(eq(candidates.workspaceId, workspaceId), inArray(candidates.id, candidateIds)))
    : [];
  const addresses = new Map(
    candidateRows.filter((row) => !row.deletedAt).map((row) => [row.id, row.email.trim()]),
  );

  const stageIds = unique(
    events.flatMap((event) =>
      "toStageId" in event
        ? [event.toStageId, "fromStageId" in event ? event.fromStageId : null]
        : [],
    ),
  );
  const stageRows = stageIds.length
    ? await database
        .select()
        .from(jobStages)
        .where(and(eq(jobStages.workspaceId, workspaceId), inArray(jobStages.id, stageIds)))
    : [];
  const stages = new Map<string, StageFacts>(
    stageRows.map((row) => [
      row.id,
      {
        id: row.id,
        jobId: row.jobId,
        order: row.order,
        kind: effectiveStageKind(row),
        enabled: (parseStageEmailConfig(row.emailConfig) ?? { candidateUpdatesEnabled: true })
          .candidateUpdatesEnabled,
      },
    ]),
  );

  const intoOffer = unique(
    events.map((event) =>
      event.kind === "stage_move" && stages.get(event.toStageId)?.kind === "offer"
        ? event.applicationId
        : null,
    ),
  );
  const offerRows = intoOffer.length
    ? await database
        .select({ applicationId: offers.applicationId })
        .from(offers)
        .where(
          and(
            eq(offers.workspaceId, workspaceId),
            inArray(offers.applicationId, intoOffer),
            inArray(offers.status, ["sent", "accepted"]),
          ),
        )
    : [];

  const offered = new Set(offerRows.flatMap((row) => row.applicationId ?? []));
  const missingOffer = new Set(
    events.flatMap((event) =>
      event.kind === "stage_move" && !offered.has(event.applicationId) ? [event.toStageId] : [],
    ),
  );

  const emails = unique([...addresses.values()].map((email) => email.toLowerCase()));
  const suppressionRows =
    emails.length && events.some((event) => event.kind !== "team")
      ? await database
          .select({ email: emailSuppressions.email, reason: emailSuppressions.reason })
          .from(emailSuppressions)
          .where(
            and(
              eq(emailSuppressions.workspaceId, workspaceId),
              inArray(emailSuppressions.email, emails),
            ),
          )
      : [];

  // Held rejections: what waits for them is mail nobody wrote by hand.
  const waiting = events.filter(
    (event): event is Extract<CommsEvent, { kind: "candidate_message" }> =>
      event.kind === "candidate_message" &&
      (event.purpose === "automation" || event.purpose === "system"),
  );
  const unlinked = unique(
    waiting.filter((event) => !event.applicationId).map((event) => event.candidateId),
  );
  const theirs = unlinked.length
    ? await database
        .select({ id: applications.id, candidateId: applications.candidateId })
        .from(applications)
        .where(
          and(
            eq(applications.workspaceId, workspaceId),
            inArray(applications.candidateId, unlinked),
          ),
        )
    : [];
  const notices = await rejectionNotices(
    workspaceId,
    waiting.length
      ? unique([...waiting.map((event) => event.applicationId), ...theirs.map((row) => row.id)])
      : [],
  );
  const now = new Date();
  const holds = new Map<string, Date>();
  const untold = new Set<string>();
  for (const [applicationId, notice] of notices) {
    const told = rejectionTold(notice);
    const dueAt = new Date(notice.notice_at);
    if (told !== "told" && dueAt > now) holds.set(applicationId, dueAt);
    if (told === "never" && notice.application_status === "rejected") untold.add(applicationId);
  }
  for (const candidateId of unlinked) {
    const own = theirs.filter((row) => row.candidateId === candidateId);
    const held = latest(own.flatMap((row) => holds.get(row.id) ?? []));
    if (held) holds.set(candidateId, held);
    if (own.some((row) => untold.has(row.id))) untold.add(candidateId);
  }

  const [workspace] = events.some((event) => event.kind !== "team")
    ? await database
        .select({ show: workspaceSettings.portalShowApplicationStatus })
        .from(workspaceSettings)
        .where(eq(workspaceSettings.organizationId, workspaceId))
        .limit(1)
    : [];

  const members =
    withTeam && events.some(hasTeam) ? await activeMembers(workspaceId, database) : [];
  const jobIds = unique([
    ...applicationRows.map((row) => row.jobId),
    ...events.map((event) => (event.kind === "team" ? event.jobId : null)),
  ]);
  const teams = members.length
    ? await hiringTeams(workspaceId, jobIds, database)
    : new Map<string, Set<string>>();
  const visibility = await visibleRecords(
    { workspaceId, members, candidateIds: members.length ? candidateIds : [], jobIds },
    database,
  );

  return {
    settings: await readCommsSettings(
      { workspaceId, stageIds, userIds: members.map((row) => row.userId) },
      database,
    ),
    applications: byId,
    addresses,
    stages,
    offered,
    missingOffer,
    suppressed: new Map(
      suppressionRows.map((row) => [row.email, row.reason === "unsubscribe" ? "bulk" : "all"]),
    ),
    holds,
    untold,
    showStatus: workspace?.show !== false,
    members,
    teams,
    visibility,
  };
}

function decideOne(input: DecideInput, facts: Facts): Decision {
  const { event } = input;
  const nothing: Decision = {
    candidate: null,
    askUser: false,
    mode: null,
    team: [],
    channels: [],
  };

  if (event.kind === "team") return { ...nothing, team: teamFor(input, event.type, event, facts) };

  const application = event.applicationId ? facts.applications.get(event.applicationId) : undefined;
  const candidateId =
    event.kind === "candidate_message" ? event.candidateId : application?.candidateId;
  const address = candidateId ? facts.addresses.get(candidateId) : undefined;
  const refused: Decision = {
    ...nothing,
    candidate: { send: false, reason: "not_applicable", portal: false },
  };
  // A foreign or deleted record is told nothing and nobody hears about it.
  if (address === undefined || (event.applicationId && !application)) return refused;
  if (application && application.candidateId !== candidateId) return refused;

  const now = input.now ?? new Date();
  const choice = input.choice ?? "default";

  if (event.kind === "candidate_message") {
    const unattended = event.purpose === "automation" || event.purpose === "system";
    const subject = event.applicationId ?? event.candidateId;
    const held = unattended ? facts.holds.get(subject) : undefined;
    const verdict: EmailVerdict =
      choice === "skip"
        ? { send: false, reason: "caller_skipped", askUser: false }
        : !address
          ? { send: false, reason: "no_address", askUser: false }
          : unattended && facts.untold.has(subject)
            ? { send: false, reason: "rejection_not_told", askUser: false }
            : { send: true, askUser: false };
    return {
      ...nothing,
      candidate: candidateDecision(verdict, {
        facts,
        address,
        bulk: !event.transactional,
        portal: false,
        sendAt: held ?? null,
        holdReason: held ? "delayed_rejection" : undefined,
      }),
    };
  }

  const toStage = facts.stages.get(event.toStageId);
  if (!application || !toStage || toStage.jobId !== application.jobId) return refused;
  const previousStatus = event.fromStatus ?? application.status;
  const team = teamFor(
    input,
    "application.progress",
    { applicationId: application.id },
    facts,
  );
  const portal = (status: "hired" | "rejected") => facts.showStatus && previousStatus !== status;

  if (event.kind === "rejection" || (event.kind === "stage_move" && toStage.kind === "rejected")) {
    const verdict = resolveRejectionEmail({
      surface: input.surface,
      choice,
      hasAddress: Boolean(address),
      previousStatus,
      viaMove: event.kind === "stage_move",
    });
    const delay = event.kind === "rejection" ? (event.delayMinutes ?? 0) : 0;
    const held = delay > 0 ? new Date(now.getTime() + delay * 60_000) : null;
    return {
      ...nothing,
      team,
      askUser: verdict.askUser,
      candidate: candidateDecision(verdict, {
        facts,
        address,
        bulk: false,
        portal: portal("rejected"),
        sendAt: held,
        holdReason: held ? "delayed_rejection" : undefined,
      }),
    };
  }

  if (toStage.kind === "hired" || toStage.kind === "withdrawn") {
    return {
      ...nothing,
      team,
      candidate: {
        send: false,
        reason: "not_applicable",
        portal: toStage.kind === "hired" && portal("hired"),
      },
    };
  }

  if (event.kind === "reactivation" && previousStatus === "active") return { ...refused, team };

  const mode = effectiveStageMode({
    stage: facts.settings.stageModes.get(toStage.id)?.stage ?? null,
    job: facts.settings.stageModes.get(toStage.id)?.job ?? null,
    workspace: facts.settings.stageEmailPolicy,
  });
  const fromStage =
    event.kind === "stage_move" && event.fromStageId
      ? facts.stages.get(event.fromStageId)
      : undefined;
  const offerPending =
    toStage.kind === "offer" &&
    // With no rule, a bulk move is silent as a whole, as before.
    (mode === "legacy" ? facts.missingOffer.has(toStage.id) : !facts.offered.has(application.id));
  const verdict = resolveStageEmail({
    mode,
    surface: input.surface,
    choice,
    hasAddress: Boolean(address),
    stageEnabled: toStage.enabled,
    previousStatus,
    fromOrder: fromStage?.order ?? null,
    toOrder: toStage.order,
    offerPending,
  });
  const grace = mode === "automatic" ? facts.settings.stageEmailDelayMinutes : 0;
  return {
    candidate: candidateDecision(verdict, {
      facts,
      address,
      bulk: false,
      portal: false,
      sendAt: grace > 0 ? new Date(now.getTime() + grace * 60_000) : null,
      holdReason: grace > 0 ? "grace_period" : undefined,
    }),
    askUser: verdict.askUser,
    mode,
    team,
    channels: [],
  };
}

function candidateDecision(
  verdict: EmailVerdict,
  context: {
    facts: Facts;
    address: string;
    bulk: boolean;
    portal: boolean;
    sendAt: Date | null;
    holdReason: "delayed_rejection" | "grace_period" | undefined;
  },
): CandidateDecision {
  const { portal, sendAt, holdReason } = context;
  if (!verdict.send) return { send: false, reason: verdict.reason, portal };
  const block = context.facts.suppressed.get(context.address.toLowerCase());
  if (block === "all" || (block === "bulk" && context.bulk)) {
    return { send: false, reason: "suppressed", portal, queue: { sendAt } };
  }
  return {
    send: true,
    sendAt,
    sender: context.facts.settings.candidateSenderMode,
    ...(holdReason ? { holdReason } : {}),
    portal,
  };
}

function teamFor(
  input: DecideInput,
  kindKey: NotificationKindKey,
  subject: {
    jobId?: string;
    candidateId?: string;
    applicationId?: string;
    recipients?: string[];
  },
  facts: Facts,
): TeamRecipient[] {
  const kind: NotificationKind = NOTIFICATION_KINDS[kindKey];
  const application = subject.applicationId
    ? facts.applications.get(subject.applicationId)
    : undefined;
  if (subject.applicationId && !application) return [];
  const candidateId = application?.candidateId ?? subject.candidateId;
  const jobId = application?.jobId ?? subject.jobId;
  const team = jobId ? facts.teams.get(jobId) : undefined;
  const isAdmin = (row: ActiveMember) => row.role === "owner" || row.role === "admin";

  const why = (row: ActiveMember): TeamRecipient["because"] | null => {
    if (subject.recipients) return subject.recipients.includes(row.userId) ? "explicit" : null;
    if (kind.audience === "explicit") return null;
    // With no job to go by, mail-like kinds go to whoever triages.
    if (kind.audience === "admins" || (!jobId && !kind.admins)) {
      return isAdmin(row) ? "admin" : null;
    }
    if (application?.ownerId === row.userId) return "owner";
    if (team?.has(row.userId)) return "team";
    if (kind.admins && isAdmin(row)) return "admin";
    // A job with no hiring team is everybody's, as before.
    return team ? null : "team";
  };

  const candidateEmail = candidateId ? facts.addresses.get(candidateId)?.toLowerCase() : undefined;
  return facts.members.flatMap((row): TeamRecipient[] => {
    const because = why(row);
    if (!because || row.userId === input.actorUserId) return [];
    // An internal applicant hears nothing about their own application.
    if (candidateEmail && row.email.toLowerCase() === candidateEmail) return [];
    if (candidateId && !facts.visibility.candidates.get(candidateId)?.has(row.userId)) return [];
    if (jobId && !facts.visibility.jobs.get(jobId)?.has(row.userId)) return [];

    const own = facts.settings.preferences.get(row.userId)?.[kind.category];
    const shared = facts.settings.teamDefaults[kind.category];
    // Without a preference only those 0.6.4 emailed are: named people, the
    // hiring team, or the owners of a job without one.
    const emailedBefore =
      because === "explicit" || Boolean(team?.has(row.userId)) || (!team && row.role === "owner");
    const chosen = own?.email ?? shared?.email;
    const mode = kind.emailLocked
      ? kind.defaultEmail
      : chosen && kind.emailModes.includes(chosen)
        ? chosen
        : emailedBefore
          ? kind.defaultEmail
          : "off";
    return [
      {
        userId: row.userId,
        because,
        inApp: kind.inAppLocked || (own?.inApp ?? shared?.inApp ?? true),
        email: { mode, notBefore: null },
      },
    ];
  });
}
