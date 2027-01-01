import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";

import {
  applications,
  candidates,
  db,
  effectiveStageKind,
  emailSuppressions,
  jobStages,
  offers,
  workspaceSettings,
  type StageTeamNotice,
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
import { isNamedByTeamNotice } from "./team-notice";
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
      /** The stage the application has just entered: its team rule adds people. */
      stageId?: string;
      applicationId?: string;
      /** Named people (a mention, an assignee); replaces the kind's audience. */
      recipients?: string[];
      /** Changes who the kind's audience is. Followers and mute still apply. */
      audience?: {
        /** Owners and admins too, whatever the kind says. */
        admins?: boolean;
        /** Every member, whatever the job's hiring team. */
        everyone?: boolean;
        /** A list the caller computed, instead of the job's hiring team. */
        members?: string[];
        /** Extra people on top of the audience (a thread's owner). */
        also?: string[];
      };
      /** People on the interview: being on it counts as assigned for role scope. */
      panel?: string[];
      /** The recipients can already open the thing itself (their own task). */
      ownRecord?: boolean;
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

/** Either the shared connection or an open transaction. */
export type CommsDatabase = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export type TeamRecipient = {
  userId: string;
  because: "explicit" | "owner" | "team" | "follower" | "admin" | "stage_rule";
  /** The stage's team rule names them, whatever else brought them here. */
  byRule?: true;
  inApp: boolean;
  /** `chosen`: the member or the workspace asked for this mode; it is not the built-in one. */
  email: { mode: EmailMode; notBefore: Date | null; chosen?: true };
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

export async function decide(input: DecideInput, database: CommsDatabase = db): Promise<Decision> {
  return (await decideMany([input], database))[0]!;
}

export type DecideOptions = {
  /** `false` answers for the candidate only, with `team` left empty. */
  team?: boolean;
};

/**
 * `decide()` for many events of one workspace, without side effects and with a
 * query count that grows with neither the events nor the members: at most 10 for
 * the candidate side and, for the team, 8 more plus up to two per distinct
 * non-owner member role.
 *
 * Moves into the same stage count as one bulk move: in a workspace with no rule,
 * a default move into an offer stage is silent for all of them when any lacks a
 * sent offer.
 */
export async function decideMany(
  inputs: readonly DecideInput[],
  database: CommsDatabase = db,
  options: DecideOptions = {},
): Promise<Decision[]> {
  if (inputs.length === 0) return [];
  const workspaceId = inputs[0]!.workspaceId;
  if (inputs.some((input) => input.workspaceId !== workspaceId)) {
    throw new Error("decideMany takes the events of one workspace.");
  }
  const facts = await loadFacts(
    workspaceId,
    inputs,
    database as typeof db,
    options.team !== false,
  );
  return inputs.map((input) => decideOne(input, facts));
}

type ApplicationFacts = {
  id: string;
  candidateId: string;
  jobId: string;
  status: ApplicationStatus;
  ownerId: string | null;
  /** The address they applied with, which may differ from the profile's today. */
  appliedWith: string | null;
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
  teams: Map<string, Map<string, string>>;
  teamNotices: Map<string, { jobId: string; notice: StageTeamNotice }>;
  visibility: Visibility;
  /** The same, for people whose assignment to the record widens `assigned`. */
  panelVisibility: Visibility;
  /** Candidate id to the mailboxes that are theirs. */
  identities: Map<string, Set<string>>;
};

const unique = <T>(values: readonly (T | null | undefined)[]): T[] => [
  ...new Set(values.filter((value): value is T => value !== null && value !== undefined)),
];

/**
 * One mailbox, however it is written: case, surrounding space and a `+tag` do
 * not make a different person.
 */
export function mailboxKey(address: string): string {
  const normal = address.normalize("NFC").trim().toLowerCase();
  const at = normal.lastIndexOf("@");
  const plus = normal.indexOf("+");
  return plus > 0 && plus < at ? normal.slice(0, plus) + normal.slice(at) : normal;
}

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
          appliedWith: sql<string | null>`${applications.snapshot} ->> 'email'`,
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

  const teamEvents = events.filter(
    (event): event is Extract<CommsEvent, { kind: "team" }> => event.kind === "team",
  );
  const members =
    withTeam && events.some(hasTeam) ? await activeMembers(workspaceId, database) : [];
  const jobIds = unique([
    ...applicationRows.map((row) => row.jobId),
    ...teamEvents.map((event) => event.jobId),
  ]);
  const teams = members.length
    ? await hiringTeams(workspaceId, jobIds, database)
    : new Map<string, Map<string, string>>();
  const enteredIds = members.length
    ? unique(teamEvents.map((event) => event.stageId))
    : [];
  const noticeRows = enteredIds.length
    ? await database
        .select({ id: jobStages.id, jobId: jobStages.jobId, notice: jobStages.teamNotice })
        .from(jobStages)
        .where(and(eq(jobStages.workspaceId, workspaceId), inArray(jobStages.id, enteredIds)))
    : [];
  // A job named with a candidate is judged as part of their application, a job
  // on its own by the permission to see jobs.
  const aboutCandidate = (event: CommsEvent) =>
    event.kind !== "team" || Boolean(event.candidateId ?? event.applicationId);
  const jobOf = (event: CommsEvent) =>
    ("applicationId" in event && event.applicationId
      ? byId.get(event.applicationId)?.jobId
      : null) ?? (event.kind === "team" ? event.jobId : null);
  const visibility = await visibleRecords(
    {
      workspaceId,
      members,
      candidateIds: members.length ? candidateIds : [],
      jobIds: unique(events.filter((event) => !aboutCandidate(event)).map(jobOf)),
      applicationJobIds: unique(events.filter(aboutCandidate).map(jobOf)),
    },
    database,
  );
  const panel = new Set(teamEvents.flatMap((event) => event.panel ?? []));
  const panelVisibility = panel.size
    ? await visibleRecords(
        {
          workspaceId,
          members: members.filter((row) => panel.has(row.userId)),
          candidateIds,
          jobIds: unique(teamEvents.filter((event) => !aboutCandidate(event)).map(jobOf)),
          applicationJobIds: unique(teamEvents.filter(aboutCandidate).map(jobOf)),
          assigned: true,
        },
        database,
      )
    : visibility;

  const identities = new Map<string, Set<string>>();
  const know = (candidateId: string, address: string | null) => {
    if (!address) return;
    identities.set(candidateId, (identities.get(candidateId) ?? new Set()).add(mailboxKey(address)));
  };
  for (const row of candidateRows) know(row.id, row.email);
  for (const row of applicationRows) know(row.candidateId, row.appliedWith);

  return {
    settings: await readCommsSettings(
      {
        workspaceId,
        stageIds,
        userIds: members.map((row) => row.userId),
        candidateIds,
        jobIds,
      },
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
    teamNotices: new Map(
      noticeRows.flatMap(({ id, jobId, notice }) =>
        notice ? [[id, { jobId, notice }] as const] : [],
      ),
    ),
    visibility,
    panelVisibility,
    identities,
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

  const mode = effectiveStageMode({
    stage: facts.settings.stageModes.get(toStage.id)?.stage ?? null,
    job: facts.settings.stageModes.get(toStage.id)?.job ?? null,
    workspace: facts.settings.stageEmailPolicy,
  });

  if (event.kind === "rejection" || (event.kind === "stage_move" && toStage.kind === "rejected")) {
    const verdict = resolveRejectionEmail({
      surface: input.surface,
      choice,
      hasAddress: Boolean(address),
      previousStatus,
      mode,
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
  subject: Omit<Extract<CommsEvent, { kind: "team" }>, "kind" | "type">,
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
  const activeTeam = facts.members.some((row) => team?.has(row.userId));
  const isAdmin = (row: ActiveMember) => row.role === "owner" || row.role === "admin";
  const { recipients: named, audience = {}, panel, ownRecord } = subject;
  const admins = audience.admins ?? kind.admins;
  const identities = candidateId ? facts.identities.get(candidateId) : undefined;
  const entered = subject.stageId ? facts.teamNotices.get(subject.stageId) : undefined;
  const rule = entered && entered.jobId === jobId ? entered.notice : undefined;
  const ruleNames = (row: ActiveMember) =>
    Boolean(
      rule &&
        isNamedByTeamNotice(rule, {
          userId: row.userId,
          ownsApplication: application?.ownerId === row.userId,
          teamRole: team?.get(row.userId),
        }),
    );

  const subscription = (userId: string) => {
    const rows = facts.settings.subscriptions.get(userId);
    // What someone said about this candidate beats what they said about the job.
    return (
      (candidateId ? rows?.candidates.get(candidateId) : undefined) ??
      (jobId ? rows?.jobs.get(jobId) : undefined)
    );
  };

  const fromAudience = (row: ActiveMember): TeamRecipient["because"] | null => {
    if (kind.audience === "explicit") return null;
    const own = application?.ownerId === row.userId;
    if (audience.members) return audience.members.includes(row.userId) ? "team" : null;
    if (audience.everyone) return own ? "owner" : "team";
    // With no job to go by, mail-like kinds go to whoever triages.
    if (kind.audience === "admins" || (!jobId && !admins)) return isAdmin(row) ? "admin" : null;
    if (team?.has(row.userId)) return own ? "owner" : "team";
    if (admins && isAdmin(row)) return own ? "owner" : "admin";
    // A job with no hiring team is everybody's, as before.
    return team ? null : own ? "owner" : "team";
  };

  const why = (row: ActiveMember): TeamRecipient["because"] | null => {
    if (named) return named.includes(row.userId) ? "explicit" : null;
    const because = fromAudience(row);
    if (because) return because;
    if (audience.also?.includes(row.userId)) return "explicit";
    if (ruleNames(row)) return "stage_rule";
    if (kind.audience !== "job") return null;
    if (subscription(row.userId) === "following") return "follower";
    // Owning the application adds nobody until they say they want the kind.
    return application?.ownerId === row.userId &&
      facts.settings.preferences.get(row.userId)?.[kind.category]
      ? "owner"
      : null;
  };

  // Muting silences what reaches someone as an audience, never what names them.
  const mutable = kind.audience !== "explicit" && !kind.inAppLocked && !kind.emailLocked && !named;

  return facts.members.flatMap((row): TeamRecipient[] => {
    const because = why(row);
    if (!because || row.userId === input.actorUserId) return [];
    // An internal applicant hears nothing about their own application.
    if (identities?.has(mailboxKey(row.email))) return [];
    if (mutable && subscription(row.userId) === "muted") return [];
    if (!ownRecord) {
      const visibility = panel?.includes(row.userId) ? facts.panelVisibility : facts.visibility;
      if (candidateId && !visibility.candidates.get(candidateId)?.has(row.userId)) return [];
      const jobs = candidateId ? visibility.applicationJobs : visibility.jobs;
      if (jobId && !jobs.get(jobId)?.has(row.userId)) return [];
    }

    const own = facts.settings.preferences.get(row.userId)?.[kind.category];
    const shared = facts.settings.teamDefaults[kind.category];
    // Without a preference only those 0.6.4 emailed are (named people, the
    // hiring team, or the owners of a job without one) and followers. A
    // workspace default changes how they are emailed, not who is.
    const byRule = ruleNames(row);
    const emailed =
      byRule ||
      because === "explicit" ||
      because === "follower" ||
      Boolean(team?.has(row.userId)) ||
      (!activeTeam && row.role === "owner");
    const chosen = own?.email ?? (emailed ? shared?.email : undefined);
    const asked = !kind.emailLocked && chosen && kind.emailModes.includes(chosen) ? chosen : null;
    // Being named by a stage's rule is a reason to be emailed, unless they or
    // the workspace chose otherwise.
    const mode = kind.emailLocked
      ? kind.defaultEmail
      : asked
        ? asked
        : byRule
          ? "now"
          : emailed
            ? kind.defaultEmail
            : "off";
    return [
      {
        userId: row.userId,
        because,
        inApp: kind.inAppLocked || (own?.inApp ?? shared?.inApp ?? true),
        email: {
          mode,
          notBefore: null,
          ...(asked || (byRule && mode !== "off") ? { chosen: true as const } : {}),
        },
        ...(byRule ? { byRule: true as const } : {}),
      },
    ];
  });
}
