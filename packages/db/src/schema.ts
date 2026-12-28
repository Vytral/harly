import { relations, sql } from "drizzle-orm";
import type { DocumentTargetType } from "./document-targets";
import { supportedEmailLocales, type EmailLocale } from "@harly/config/email-locale";
import {
  type AnyPgColumn,
  boolean,
  bigint,
  check,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const timestamps = () => ({
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

/** Values of `jobs.stage_email_mode` and `job_stages.email_mode`. */
export type StageEmailMode = "never" | "ask" | "automatic";
export type NotificationCategoryPreferences = Record<
  string,
  { inApp?: boolean; email?: string }
>;
export type StageTeamNotice = {
  owner?: boolean;
  team?: boolean;
  roles?: ("recruiter" | "hiring_manager" | "interviewer")[];
  userIds?: string[];
};

// Enums
export const employmentTypeEnum = pgEnum("employment_type", [
  "full_time",
  "part_time",
  "contract",
  "internship",
]);

export const workplaceTypeEnum = pgEnum("workplace_type", [
  "remote",
  "hybrid",
  "onsite",
]);

export const jobStatusEnum = pgEnum("job_status", ["draft", "open", "closed"]);

export const jobApprovalStatusEnum = pgEnum("job_approval_status", [
  "pending",
  "approved",
  "rejected",
  "cancelled",
]);

export const boardStyleEnum = pgEnum("board_style", ["hero", "minimal"]);

export const logoStyleEnum = pgEnum("logo_style", ["bordered", "full"]);

export const applicationStatusEnum = pgEnum("application_status", [
  "active",
  "hired",
  "rejected",
  "withdrawn",
]);

/**
 * Semantic meaning of a pipeline stage, independent of its display name.
 * `custom` is an active, non-terminal stage with no special behavior.
 * `hired`, `rejected` and `withdrawn` are terminal and drive application
 * status. A NULL kind on a row means "written by a pre-0.2.4 build"; readers
 * must fall back to inferring the kind from the stage name.
 */
export const jobStageKindEnum = pgEnum("job_stage_kind", [
  "applied",
  "screening",
  "interview",
  "offer",
  "hired",
  "rejected",
  "withdrawn",
  "custom",
]);

export const activityEntityTypeEnum = pgEnum("activity_entity_type", [
  "candidate",
  "application",
  "job",
  "note",
  "document",
  "task",
]);

export const scorecardRatingEnum = pgEnum("scorecard_rating", [
  "strong",
  "mixed",
  "weak",
]);

export const messageDirectionEnum = pgEnum("message_direction", [
  "outbound",
  "inbound",
]);

export const mailSourceEnum = pgEnum("mail_source", [
  "imap",
  "legacy-webhook",
  "provider",
  "smtp",
]);

export const mailIdempotencyStatusEnum = pgEnum("mail_idempotency_status", [
  "pending",
  "sending",
  "sent",
  "failed",
  "unknown",
]);

export const messageStatusEnum = pgEnum("message_status", [
  "queued",
  "sent",
  "failed",
]);

export const hiringTeamRoleEnum = pgEnum("hiring_team_role", [
  "recruiter",
  "hiring_manager",
  "interviewer",
]);

export const interviewTypeEnum = pgEnum("interview_type", [
  "screening",
  "culture_fit",
  "technical",
  "onsite",
  "final",
]);

export const interviewModeEnum = pgEnum("interview_mode", [
  "video",
  "phone",
  "onsite",
]);

export const interviewStatusEnum = pgEnum("interview_status", [
  "scheduled",
  "completed",
  "canceled",
  // The candidate did not show up. Closed like completed, never reopened.
  "no_show",
]);

export const interviewSyncProviderEnum = pgEnum("interview_sync_provider", [
  "google_calendar",
  "zoom",
  "microsoft_teams",
  "jitsi",
  "outlook_calendar",
]);

export const interviewSyncOperationEnum = pgEnum("interview_sync_operation", [
  "upsert",
  "cancel",
]);

export const interviewSyncStatusEnum = pgEnum("interview_sync_status", [
  "pending",
  "synced",
  "failed",
  "canceled",
  // Retries stopped for good: attempts exhausted, the interview is no longer
  // scheduled or already past, or the provider was disconnected.
  "abandoned",
]);

export const interviewFeedbackRequestStatusEnum = pgEnum(
  "interview_feedback_request_status",
  ["pending", "submitted", "waived"],
);

export const aiRecommendationEnum = pgEnum("ai_recommendation", [
  "strong_yes",
  "yes",
  "maybe",
  "no",
  // A must-have lacks evidence: no verdict either way.
  "needs_information",
]);

/** Criterion verdicts. A stored `unknown` reads as `insufficient_evidence`. */
export const criterionVerdicts = [
  "met",
  "partial",
  "not_met",
  "insufficient_evidence",
  "not_applicable",
] as const;
export type CriterionVerdict = (typeof criterionVerdicts)[number];

export const offerStatusEnum = pgEnum("offer_status", [
  "draft",
  "sent",
  "accepted",
  "declined",
  "withdrawn",
  // Added after the first release: an offer whose respond-by date passed
  // without a decision. (An offer waiting for approval stays `draft`; the
  // pending `offer_approvals` row says so.)
  "expired",
]);

export const poolEntrySourceEnum = pgEnum("pool_entry_source", [
  "applied",
  "imported",
  "sourced",
  "referred",
]);

export const salaryPeriodEnum = pgEnum("salary_period", ["annual", "monthly"]);

// Workflow engine: per-execution lifecycle of a workflow run.
export const workflowRunStatusEnum = pgEnum("workflow_run_status", [
  "running",
  "succeeded",
  "failed",
  "skipped",
  "dead_letter",
  "cancelled",
]);

/** Lifecycle of a workflow definition, independent from an execution run. */
export const workflowDefinitionStatusEnum = pgEnum(
  "workflow_definition_status",
  ["draft", "published", "paused"],
);

export const memberStatusEnum = pgEnum("member_status", [
  "active",
  "inactive",
  "suspended",
]);

// Better Auth
export const user = pgTable(
  "user",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").default(false).notNull(),
    image: text("image"),
    jobTitle: text("job_title"),
    phone: text("phone"),
    location: text("location"),
    bio: text("bio"),
    linkedinUrl: text("linkedin_url"),
    githubUrl: text("github_url"),
    websiteUrl: text("website_url"),
    username: text("username"),
    timezone: text("timezone"),
    preferredEmailLocale: text("preferred_email_locale").$type<EmailLocale>(),
    specialties: text("specialties").array(),
    languages: text("languages").array(),
    weeklyAvailability: jsonb(
      "weekly_availability",
    ).$type<WeeklyAvailability>(),
    capacityHoursPerWeek: integer("capacity_hours_per_week"),
    twoFactorEnabled: boolean("two_factor_enabled").default(false).notNull(),
    // Set when an owner provisions the account with a temporary password; the
    // member is forced through /change-password on next sign-in, after which it
    // clears. Keeps the provisioning owner from retaining a working credential.
    mustChangePassword: boolean("must_change_password")
      .default(false)
      .notNull(),
    onboardingCompletedAt: timestamp("onboarding_completed_at", {
      withTimezone: true,
    }),
    onboardingRole: text("onboarding_role"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("user_username_uidx").on(table.username),
    check(
      "user_preferred_email_locale_check",
      sql`${table.preferredEmailLocale} is null or ${table.preferredEmailLocale} in (${sql.raw(supportedEmailLocales.map((locale) => `'${locale}'`).join(", "))})`,
    ),
  ],
);

export type TimeRange = { start: string; end: string };
export type WeeklyAvailability = {
  monday: TimeRange[];
  tuesday: TimeRange[];
  wednesday: TimeRange[];
  thursday: TimeRange[];
  friday: TimeRange[];
  saturday: TimeRange[];
  sunday: TimeRange[];
};

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => new Date())
      .notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    activeOrganizationId: text("active_organization_id"),
  },
  (table) => [index("session_userId_idx").on(table.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at"),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index("account_userId_idx").on(table.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

// Better Auth twoFactor plugin storage. Keep the exported model name in
// camelCase: Better Auth resolves this exact key from the schema object
// passed to the Drizzle adapter.
export const twoFactor = pgTable(
  "two_factor",
  {
    id: text("id").primaryKey(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    verified: boolean("verified").default(true).notNull(),
    failedVerificationCount: integer("failed_verification_count")
      .default(0)
      .notNull(),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
  },
  (table) => [index("two_factor_userId_idx").on(table.userId)],
);

export const organization = pgTable(
  "organization",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    logo: text("logo"),
    logoEmail: text("logo_email"), // PNG/JPG/WebP version for email compatibility
    createdAt: timestamp("created_at").notNull(),
    metadata: text("metadata"),
  },
  (table) => [uniqueIndex("organization_slug_uidx").on(table.slug)],
);

export const member = pgTable(
  "member",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").default("member").notNull(),
    // Tenant-local attributes used by contextual RBAC. They intentionally live
    // on membership rather than user because one person may belong to several
    // workspaces with different reporting lines and regional access.
    department: text("department"),
    region: text("region"),
    team: text("team"),
    // Validated as a same-workspace member in the service layer. Keeping this
    // nullable reference unbound avoids a Better Auth self-relation cycle in
    // the generated TypeScript schema.
    managerMemberId: text("manager_member_id"),
    status: memberStatusEnum("status").default("active").notNull(),
    scimExternalId: text("scim_external_id"),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("member_organization_user_uidx").on(
      table.organizationId,
      table.userId,
    ),
    index("member_organizationId_idx").on(table.organizationId),
    index("member_userId_idx").on(table.userId),
    index("member_manager_idx").on(table.managerMemberId),
    uniqueIndex("member_org_scim_external_id_idx").on(
      table.organizationId,
      table.scimExternalId,
    ),
  ],
);

export type Member = typeof member.$inferSelect;
export type NewMember = typeof member.$inferInsert;

/** Workspace-scoped bearer credentials for SCIM provisioning. Only the hash
 * is persisted; the raw token is shown once at creation time. */
export const scimTokens = pgTable(
  "scim_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenPrefix: text("token_prefix").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    createdBy: text("created_by").references(() => user.id, {
      onDelete: "set null",
    }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index("scim_tokens_workspace_idx").on(table.workspaceId),
    index("scim_tokens_active_idx").on(table.workspaceId, table.revokedAt),
  ],
);

export type ScimToken = typeof scimTokens.$inferSelect;
export type NewScimToken = typeof scimTokens.$inferInsert;

/** Virtual per-recruiter sender identity (From display only). Never a real
 * mailbox — inbound routing stays on the per-application reply-token system. */
export const memberSenderIdentity = pgTable(
  "member_sender_identity",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => member.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    localPart: text("local_part").notNull(),
    displayName: text("display_name"),
    isManuallyEdited: boolean("is_manually_edited").default(false).notNull(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("member_sender_identity_member_uidx").on(table.memberId),
    uniqueIndex("member_sender_identity_org_localpart_uidx").on(
      table.organizationId,
      table.localPart,
    ),
    index("member_sender_identity_org_idx").on(table.organizationId),
  ],
);

export const usernameHistory = pgTable(
  "username_history",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    oldUsername: text("old_username").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("username_history_old_username_uidx").on(table.oldUsername),
    index("username_history_userId_idx").on(table.userId),
  ],
);

export type UsernameHistory = typeof usernameHistory.$inferSelect;
export type NewUsernameHistory = typeof usernameHistory.$inferInsert;

export type MemberSenderIdentity = typeof memberSenderIdentity.$inferSelect;
export type NewMemberSenderIdentity = typeof memberSenderIdentity.$inferInsert;

export const invitation = pgTable(
  "invitation",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role"),
    status: text("status").default("pending").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    inviterId: text("inviter_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("invitation_organizationId_idx").on(table.organizationId),
    index("invitation_email_idx").on(table.email),
  ],
);

// Enterprise SSO providers managed by the @better-auth/sso plugin.
// Keep the exported model name in camelCase: Better Auth resolves this exact
// key from the schema object passed to the Drizzle adapter.
export const ssoProvider = pgTable(
  "sso_provider",
  {
    id: text("id").primaryKey(),
    issuer: text("issuer").notNull(),
    domain: text("domain").notNull(),
    oidcConfig: text("oidc_config"),
    samlConfig: text("saml_config"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    providerId: text("provider_id").notNull().unique(),
    organizationId: text("organization_id").references(() => organization.id, {
      onDelete: "set null",
    }),
    domainVerified: boolean("domain_verified").default(false).notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("sso_provider_domain_idx").on(table.domain),
    index("sso_provider_organization_idx").on(table.organizationId),
  ],
);

/**
 * One row per deployment. It is deliberately separate from Better Auth so the
 * first account and workspace can be reserved and completed under a
 * PostgreSQL row lock.
 */
export const deploymentBootstrap = pgTable(
  "deployment_bootstrap",
  {
    id: integer("id").default(1).primaryKey(),
    authorizedEmail: text("authorized_email").notNull(),
    claimId: uuid("claim_id"),
    claimExpiresAt: timestamp("claim_expires_at", { withTimezone: true }),
    ownerUserId: text("owner_user_id").references(() => user.id, {
      onDelete: "restrict",
    }),
    organizationId: text("organization_id").references(() => organization.id, {
      onDelete: "restrict",
    }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    check("deployment_bootstrap_singleton_check", sql`${table.id} = 1`),
  ],
);

export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
  twoFactors: many(twoFactor),
  members: many(member),
  invitations: many(invitation),
}));

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, {
    fields: [session.userId],
    references: [user.id],
  }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, {
    fields: [account.userId],
    references: [user.id],
  }),
}));

export const twoFactorRelations = relations(twoFactor, ({ one }) => ({
  user: one(user, {
    fields: [twoFactor.userId],
    references: [user.id],
  }),
}));

export const organizationRelations = relations(organization, ({ many }) => ({
  members: many(member),
  invitations: many(invitation),
}));

export const memberRelations = relations(member, ({ one }) => ({
  organization: one(organization, {
    fields: [member.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [member.userId],
    references: [user.id],
  }),
}));

export const invitationRelations = relations(invitation, ({ one }) => ({
  organization: one(organization, {
    fields: [invitation.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [invitation.inviterId],
    references: [user.id],
  }),
}));

// Workspace branding settings (satellite of the Better Auth organization)
export const workspaceSettings = pgTable("workspace_settings", {
  organizationId: text("organization_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  mailUnificationEnabled: boolean("mail_unification_enabled")
    .default(false)
    .notNull(),
  tagline: text("tagline"),
  description: text("description"),
  websiteUrl: text("website_url"),
  primaryColor: text("primary_color"),
  heroImageUrl: text("hero_image_url"),
  boardStyle: boardStyleEnum("board_style").default("hero").notNull(),
  logoStyle: logoStyleEnum("logo_style").default("bordered").notNull(),
  sidebarLogoStyle: logoStyleEnum("sidebar_logo_style")
    .default("bordered")
    .notNull(),
  // Extended/wordmark logo shown in the dashboard sidebar when sidebarLogoStyle
  // is "full". Separate light/dark assets so the mark stays legible on either
  // sidebar theme; dark falls back to light when unset.
  sidebarLogoUrl: text("sidebar_logo_url"),
  sidebarLogoDarkUrl: text("sidebar_logo_dark_url"),
  // When true, product emails omit the "Powered by Harly" footer credit and
  // system emails (invites, welcome) show the workspace name instead of Harly.
  hideHarlyBranding: boolean("hide_harly_branding").default(false).notNull(),
  // Show Gravatar profile pictures for candidates without an uploaded photo.
  // On by default for new workspaces: it sends a hash of each candidate's
  // email address to gravatar.com, and an admin can turn it off.
  gravatarEnabled: boolean("gravatar_enabled").default(true).notNull(),
  // Use the portrait embedded in a candidate's own resume (PDF or DOCX) as
  // their avatar when they have no photo. Read locally, nothing is sent to a
  // third party; on by default and an admin can turn it off.
  useResumePhoto: boolean("use_resume_photo").default(true).notNull(),
  // Blind feedback: an interviewer sees other people's scorecards on an
  // application only after submitting their own. Admins can turn it off.
  blindFeedbackEnabled: boolean("blind_feedback_enabled").default(true).notNull(),
  // IANA time zone (e.g. "America/Los_Angeles") that day and month buckets in
  // hiring reports and the dashboard are computed in. NULL means UTC.
  timezone: text("timezone"),
  // AI provider config (bring-your-own-key). The API key is encrypted at rest
  // (AES-256-GCM) — never stored or returned in plaintext.
  aiEnabled: boolean("ai_enabled").default(false).notNull(),
  aiProvider: text("ai_provider"),
  aiModelId: text("ai_model_id"),
  // Optional custom API base URL for self-hosted / proxy endpoints.
  aiBaseUrl: text("ai_base_url"),
  aiApiKeyCiphertext: text("ai_api_key_ciphertext"),
  aiApiKeyIv: text("ai_api_key_iv"),
  aiApiKeyTag: text("ai_api_key_tag"),
  // Automatically score new applications when AI is configured.
  aiAutoScore: boolean("ai_auto_score").default(false).notNull(),
  // Automatically detect potential duplicate candidates when AI is configured.
  aiDuplicateCheck: boolean("ai_duplicate_check").default(false).notNull(),
  // Redact identifying candidate details (name, contact, links, demographic
  // signals) from resumes during application review to reduce unconscious bias.
  aiResumeAnonymization: boolean("ai_resume_anonymization")
    .default(false)
    .notNull(),
  // Cal.com scheduling (bring-your-own-key). Same AES-256-GCM encryption as the
  // AI key — the API key is never stored or returned in plaintext.
  calEnabled: boolean("cal_enabled").default(false).notNull(),
  // Base URL of the Cal.com API v2. Defaults to cloud; override for self-hosted.
  calBaseUrl: text("cal_base_url"),
  // Default event type used for programmatic bookings / slot lookups.
  calDefaultEventTypeId: integer("cal_default_event_type_id"),
  // Public Cal.com booking page (e.g. https://cal.com/acme/interview) used to
  // build prefilled self-scheduling links for candidates.
  calBookingUrl: text("cal_booking_url"),
  calApiKeyCiphertext: text("cal_api_key_ciphertext"),
  calApiKeyIv: text("cal_api_key_iv"),
  calApiKeyTag: text("cal_api_key_tag"),
  // Shared secret used to verify inbound Cal.com webhook signatures.
  calWebhookSecret: text("cal_webhook_secret"),
  // Encrypted form of the secret above (AES-256-GCM, same helper as the API
  // key). New writes go here and null the plaintext column; reads prefer these.
  calWebhookSecretCiphertext: text("cal_webhook_secret_ciphertext"),
  calWebhookSecretIv: text("cal_webhook_secret_iv"),
  calWebhookSecretTag: text("cal_webhook_secret_tag"),
  // Outbound email config (bring-your-own Resend key or SMTP). Same
  // AES-256-GCM encryption as the AI/Cal.com keys above. When disabled, the
  // platform falls back to the RESEND_API_KEY/EMAIL_FROM env vars.
  emailEnabled: boolean("email_enabled").default(false).notNull(),
  emailProvider: text("email_provider"), // 'resend' | 'smtp'
  emailFrom: text("email_from"),
  emailApiKeyCiphertext: text("email_api_key_ciphertext"),
  emailApiKeyIv: text("email_api_key_iv"),
  emailApiKeyTag: text("email_api_key_tag"),
  // SMTP-only fields (host/port/secure/user). Password is stored in the
  // emailApiKey* columns above, alongside the Resend API key.
  emailSmtpHost: text("email_smtp_host"),
  emailSmtpPort: integer("email_smtp_port"),
  emailSmtpSecure: boolean("email_smtp_secure"),
  emailSmtpUser: text("email_smtp_user"),
  // Inbound email (receiving candidate replies). Independent toggle from
  // outbound — a workspace can send via SMTP and receive via Resend, etc.
  emailInboundEnabled: boolean("email_inbound_enabled")
    .default(false)
    .notNull(),
  emailInboundProvider: text("email_inbound_provider"), // 'resend' | 'postmark'
  // Domain used to build the Reply-To address (reply+{token}@{domain}) on
  // outbound sends, and shown in the UI as the domain the self-hoster must
  // point at their provider (MX record for Postmark; verified receiving
  // domain for Resend). Distinct from the outbound sending domain — a
  // self-hoster may send from mail.acme.com but receive on reply.acme.com.
  emailInboundReplyDomain: text("email_inbound_reply_domain"),
  // Shared verification secret (Postmark: Basic Auth password embedded in
  // the webhook URL, since Postmark has no HMAC scheme; Resend: passed
  // straight into resend.webhooks.verify as the svix secret). Plaintext —
  // same class as calWebhookSecret, not a bearer credential.
  emailInboundWebhookSecret: text("email_inbound_webhook_secret"),
  // Encrypted form of the secret above; new writes go here, reads prefer it.
  emailInboundWebhookSecretCiphertext: text("email_inbound_webhook_secret_ciphertext"),
  emailInboundWebhookSecretIv: text("email_inbound_webhook_secret_iv"),
  emailInboundWebhookSecretTag: text("email_inbound_webhook_secret_tag"),
  // Resend-only: API key for the follow-up emails.receiving.get() call.
  // Separate from the outbound emailApiKey* triple on purpose — inbound and
  // outbound providers are independent, so a workspace on SMTP-outbound +
  // Resend-inbound has no outbound Resend key to borrow.
  emailInboundResendApiKeyCiphertext: text(
    "email_inbound_resend_api_key_ciphertext",
  ),
  emailInboundResendApiKeyIv: text("email_inbound_resend_api_key_iv"),
  emailInboundResendApiKeyTag: text("email_inbound_resend_api_key_tag"),
  // Require all workspace members to enable two-factor authentication.
  require2fa: boolean("require_2fa").default(false).notNull(),
  // Enterprise access controls. Empty lists mean the control is disabled.
  securityIpAllowlist: jsonb("security_ip_allowlist")
    .default(sql`'[]'::jsonb`)
    .notNull(),
  securityAllowedDomains: jsonb("security_allowed_domains")
    .default(sql`'[]'::jsonb`)
    .notNull(),
  securityRiskDetectionEnabled: boolean("security_risk_detection_enabled")
    .default(true)
    .notNull(),
  securityReauthMinutes: integer("security_reauth_minutes")
    .default(15)
    .notNull(),
  securityRequirePasskey: boolean("security_require_passkey")
    .default(false)
    .notNull(),
  // Curated allow-list of staff login methods shown on the sign-in screen.
  // Values: "password" | "google" | "microsoft" | "github" | "linkedin" |
  // "sso" | "magic_link" | "passkey". An empty array means "auto": the login
  // screen falls back to showing every method that is actually configured
  // (OAuth creds present, an SSO provider registered, email sender set, etc.).
  // A non-empty array is an explicit admin choice — only those methods render,
  // and each is still additionally gated by whether it is actually configured.
  enabledLoginMethods: jsonb("enabled_login_methods")
    .default(sql`'[]'::jsonb`)
    .notNull(),
  // Shape lives in apps/web/src/features/career-page/config.ts.
  careerPageConfig: jsonb("career_page_config")
    .default(sql`'{}'::jsonb`)
    .notNull(),
  // Turnstile CAPTCHA (Cloudflare). Site key is public; secret is
  // AES-256-GCM encrypted at rest, same scheme as the AI/Cal.com keys.
  turnstileEnabled: boolean("turnstile_enabled").default(false).notNull(),
  turnstileSiteKey: text("turnstile_site_key"),
  turnstileSecretCiphertext: text("turnstile_secret_ciphertext"),
  turnstileSecretIv: text("turnstile_secret_iv"),
  turnstileSecretTag: text("turnstile_secret_tag"),
  // Active CAPTCHA provider selector (mirror of chatProvider / chatEnabled).
  // One provider active per workspace; keys per provider are kept so switching
  // doesn't lose them. Turnstile keys reuse the turnstile* columns above.
  captchaEnabled: boolean("captcha_enabled").default(false).notNull(),
  captchaProvider: text("captcha_provider"), // 'turnstile' | 'recaptcha' | 'hcaptcha'
  // Google reCAPTCHA v2 keys. Secret AES-256-GCM encrypted at rest.
  recaptchaSiteKey: text("recaptcha_site_key"),
  recaptchaSecretCiphertext: text("recaptcha_secret_ciphertext"),
  recaptchaSecretIv: text("recaptcha_secret_iv"),
  recaptchaSecretTag: text("recaptcha_secret_tag"),
  // hCaptcha keys. Secret AES-256-GCM encrypted at rest.
  hcaptchaSiteKey: text("hcaptcha_site_key"),
  hcaptchaSecretCiphertext: text("hcaptcha_secret_ciphertext"),
  hcaptchaSecretIv: text("hcaptcha_secret_iv"),
  hcaptchaSecretTag: text("hcaptcha_secret_tag"),
  // Chat notifications (Slack / Discord incoming-webhook). The webhook URL
  // is the only secret — encrypted at rest (AES-256-GCM).
  chatEnabled: boolean("chat_enabled").default(false).notNull(),
  chatProvider: text("chat_provider"), // 'slack' | 'discord'
  chatWebhookCiphertext: text("chat_webhook_ciphertext"),
  chatWebhookIv: text("chat_webhook_iv"),
  chatWebhookTag: text("chat_webhook_tag"),
  chatEvents: jsonb("chat_events").default(sql`'[]'::jsonb`),
  // Slack App OAuth (full API access). Bot token encrypted at rest (AES-256-GCM).
  // Client ID is public; Client Secret encrypted same as other keys.
  slackClientId: text("slack_client_id"),
  slackClientSecretCiphertext: text("slack_client_secret_ciphertext"),
  slackClientSecretIv: text("slack_client_secret_iv"),
  slackClientSecretTag: text("slack_client_secret_tag"),
  slackEnabled: boolean("slack_enabled").default(false).notNull(),
  slackTeamId: text("slack_team_id"),
  slackTeamName: text("slack_team_name"),
  slackAppId: text("slack_app_id"),
  slackBotUserId: text("slack_bot_user_id"),
  slackEnterpriseId: text("slack_enterprise_id"),
  slackScopes: jsonb("slack_scopes").default(sql`'[]'::jsonb`),
  slackInstallerUserId: text("slack_installer_user_id"),
  slackInstalledAt: timestamp("slack_installed_at", { withTimezone: true }),
  slackLastValidatedAt: timestamp("slack_last_validated_at", {
    withTimezone: true,
  }),
  slackRevokedAt: timestamp("slack_revoked_at", { withTimezone: true }),
  slackChannelId: text("slack_channel_id"),
  slackChannelName: text("slack_channel_name"),
  slackBotTokenCiphertext: text("slack_bot_token_ciphertext"),
  slackBotTokenIv: text("slack_bot_token_iv"),
  slackBotTokenTag: text("slack_bot_token_tag"),
  slackEvents: jsonb("slack_events").default(sql`'[]'::jsonb`),
  // Google Calendar OAuth (per-user-who-connected). Refresh token encrypted at
  // rest (AES-256-GCM). Client ID/Secret come from env vars.
  gcalEnabled: boolean("gcal_enabled").default(false).notNull(),
  gcalAccountEmail: text("gcal_account_email"),
  gcalCalendarId: text("gcal_calendar_id"),
  gcalRefreshTokenCiphertext: text("gcal_refresh_token_ciphertext"),
  gcalRefreshTokenIv: text("gcal_refresh_token_iv"),
  gcalRefreshTokenTag: text("gcal_refresh_token_tag"),
  acquisitionSource: text("acquisition_source"),
  // Legal & compliance settings — per-workspace legal entity info, retention
  // policies, and customizable legal page content (Privacy Policy, Terms of
  // Service, Cookie Policy, Candidate Notice, AI Transparency Notice).
  legalEntityName: text("legal_entity_name"),
  legalEntityAddress: text("legal_entity_address"),
  legalEntityEmail: text("legal_entity_email"),
  legalEntityWebsite: text("legal_entity_website"),
  legalJurisdiction: text("legal_jurisdiction"), // 'eu' | 'us' | 'cl' | 'br' | 'other'
  dpoEmail: text("dpo_email"), // Data Protection Officer email
  dataRetentionApplicantsMonths: integer("data_retention_applicants_months")
    .default(6)
    .notNull(),
  dataRetentionTalentPoolMonths: integer("data_retention_talent_pool_months")
    .default(24)
    .notNull(),
  // Opt-in switch for the retention-enforcement cron. Off by default: the
  // months above are advisory until a workspace explicitly turns on
  // automatic anonymization, so no one loses data they didn't ask to purge.
  dataRetentionEnabled: boolean("data_retention_enabled")
    .default(false)
    .notNull(),
  // Audit records are retained independently from candidate PII. A minimum
  // window keeps compliance evidence available without allowing unbounded
  // tenant growth. Enforcement is performed by the retention cron.
  auditLogRetentionMonths: integer("audit_log_retention_months")
    .default(24)
    .notNull(),
  consentCheckboxText: text("consent_checkbox_text"),
  // JSONB storing legal page content keyed by page type:
  // { privacyPolicy: string, termsOfService: string, cookiePolicy: string,
  //   candidateNotice: string, aiTransparencyNotice: string }
  legalPages: jsonb("legal_pages")
    .default(sql`'{}'::jsonb`)
    .notNull(),
  legalConfigured: boolean("legal_configured").default(false).notNull(),
  // Candidate portal — self-service portal for candidates to view their applications.
  candidatePortalEnabled: boolean("candidate_portal_enabled")
    .default(false)
    .notNull(),
  // Which candidate-portal sign-in methods the recruiter enabled:
  // { password, magicLink, google, github, linkedin, passkey, accessCode }.
  // NULL means "never configured": defaults to password + access code, which
  // need no external service. Availability also depends on requirements (email,
  // OAuth credentials); see getPortalAuthMethods().
  portalAuthMethods: jsonb("portal_auth_methods"),
  // Portal OAuth — Google. Client secret encrypted at rest (AES-256-GCM).
  portalGoogleClientId: text("portal_google_client_id"),
  portalGoogleClientSecretCiphertext: text(
    "portal_google_client_secret_ciphertext",
  ),
  portalGoogleClientSecretIv: text("portal_google_client_secret_iv"),
  portalGoogleClientSecretTag: text("portal_google_client_secret_tag"),
  // Portal OAuth — GitHub. Client secret encrypted at rest (AES-256-GCM).
  portalGithubClientId: text("portal_github_client_id"),
  portalGithubClientSecretCiphertext: text(
    "portal_github_client_secret_ciphertext",
  ),
  portalGithubClientSecretIv: text("portal_github_client_secret_iv"),
  portalGithubClientSecretTag: text("portal_github_client_secret_tag"),
  // Portal OAuth — LinkedIn. Client secret encrypted at rest (AES-256-GCM).
  portalLinkedinClientId: text("portal_linkedin_client_id"),
  portalLinkedinClientSecretCiphertext: text(
    "portal_linkedin_client_secret_ciphertext",
  ),
  portalLinkedinClientSecretIv: text("portal_linkedin_client_secret_iv"),
  portalLinkedinClientSecretTag: text("portal_linkedin_client_secret_tag"),
  // Portal UI options.
  portalShowApplicationStatus: boolean("portal_show_application_status")
    .default(true)
    .notNull(),
  // Keep the hiring team private unless a workspace explicitly opts in.
  portalShowHiringTeam: boolean("portal_show_hiring_team")
    .default(false)
    .notNull(),
  // Shareable invite link — anyone with the token can join with inviteLinkRole.
  inviteLinkToken: text("invite_link_token"),
  inviteLinkRole: text("invite_link_role").default("recruiter").notNull(),
  inviteLinkEnabled: boolean("invite_link_enabled").default(false).notNull(),
  // Microsoft Outlook OAuth (per-workspace credentials). Tokens encrypted at
  // rest (AES-256-GCM). Client ID/Secret from env vars or per-workspace DB.
  outlookClientId: text("outlook_client_id"),
  outlookClientSecretCiphertext: text("outlook_client_secret_ciphertext"),
  outlookClientSecretIv: text("outlook_client_secret_iv"),
  outlookClientSecretTag: text("outlook_client_secret_tag"),
  outlookEnabled: boolean("outlook_enabled").default(false).notNull(),
  outlookAccountEmail: text("outlook_account_email"),
  outlookAccessTokenCiphertext: text("outlook_access_token_ciphertext"),
  outlookAccessTokenIv: text("outlook_access_token_iv"),
  outlookAccessTokenTag: text("outlook_access_token_tag"),
  outlookRefreshTokenCiphertext: text("outlook_refresh_token_ciphertext"),
  outlookRefreshTokenIv: text("outlook_refresh_token_iv"),
  outlookRefreshTokenTag: text("outlook_refresh_token_tag"),
  outlookCalendarId: text("outlook_calendar_id"),
  outlookEvents: jsonb("outlook_events").default(sql`'[]'::jsonb`),
  // Where new interview events are written. NULL = Google when connected.
  calendarWriter: text("calendar_writer").$type<"google_calendar" | "outlook_calendar">(),
  // Read interviewers' busy time through the workspace's Google or Microsoft
  // connection. NULL = nobody has chosen yet, which reads nothing.
  readMemberCalendars: boolean("read_member_calendars"),
  // Job alerts on the career page. NULL = off.
  jobAlertsEnabled: boolean("job_alerts_enabled"),
  // Zoom OAuth (per-workspace credentials). Token encrypted at rest (AES-256-GCM).
  zoomClientId: text("zoom_client_id"),
  zoomClientSecretCiphertext: text("zoom_client_secret_ciphertext"),
  zoomClientSecretIv: text("zoom_client_secret_iv"),
  zoomClientSecretTag: text("zoom_client_secret_tag"),
  zoomEnabled: boolean("zoom_enabled").default(false).notNull(),
  zoomAccountId: text("zoom_account_id"),
  zoomAccountEmail: text("zoom_account_email"),
  zoomTokenCiphertext: text("zoom_token_ciphertext"),
  zoomTokenIv: text("zoom_token_iv"),
  zoomTokenTag: text("zoom_token_tag"),
  zoomRefreshTokenCiphertext: text("zoom_refresh_token_ciphertext"),
  zoomRefreshTokenIv: text("zoom_refresh_token_iv"),
  zoomRefreshTokenTag: text("zoom_refresh_token_tag"),
  zoomEvents: jsonb("zoom_events").default(sql`'[]'::jsonb`),

  // Telegram notifications. Bot token is the only secret (AES-GCM triple);
  // chat id is a plain destination identifier. Rides the same event emission
  // points as chat/webhooks.
  telegramEnabled: boolean("telegram_enabled").default(false).notNull(),
  telegramBotTokenCiphertext: text("telegram_bot_token_ciphertext"),
  telegramBotTokenIv: text("telegram_bot_token_iv"),
  telegramBotTokenTag: text("telegram_bot_token_tag"),
  telegramChatId: text("telegram_chat_id"),
  telegramBotUsername: text("telegram_bot_username"),
  telegramEvents: jsonb("telegram_events").default(sql`'[]'::jsonb`),

  // Jitsi Meet video links. No API, no secrets , the workspace's instance base
  // URL is the only config; rooms are random slugs composed per interview.
  jitsiEnabled: boolean("jitsi_enabled").default(false).notNull(),
  jitsiBaseUrl: text("jitsi_base_url"),
  // DocuSeal (self-hosted e-signature). Base instance URL + an API token
  // (X-Auth-Token, encrypted at rest) is all that's needed — no OAuth. The
  // webhook secret is a plaintext shared token appended to the callback URL and
  // checked on inbound submission events (same class as calWebhookSecret).
  docusealEnabled: boolean("docuseal_enabled").default(false).notNull(),
  docusealUrl: text("docuseal_url"),
  docusealApiTokenCiphertext: text("docuseal_api_token_ciphertext"),
  docusealApiTokenIv: text("docuseal_api_token_iv"),
  docusealApiTokenTag: text("docuseal_api_token_tag"),
  docusealWebhookSecret: text("docuseal_webhook_secret"),
  // Encrypted form of the secret above; new writes go here, reads prefer it.
  docusealWebhookSecretCiphertext: text("docuseal_webhook_secret_ciphertext"),
  docusealWebhookSecretIv: text("docuseal_webhook_secret_iv"),
  docusealWebhookSecretTag: text("docuseal_webhook_secret_tag"),
  // Native signing rollout and workspace policy. Native is deliberately off
  // by default so each workspace can be enabled progressively.
  nativeSignEnabled: boolean("native_sign_enabled").default(true).notNull(),
  remoteSignEnabled: boolean("remote_sign_enabled").default(false).notNull(),
  savedSignaturesEnabled: boolean("saved_signatures_enabled")
    .default(false)
    .notNull(),
  // Vector signature capture (Firefox/pdf.js-style outlines). Off by default;
  // Fase 1 ships capture behind NEXT_PUBLIC_VECTOR_SIGNS, Fase 2 gates saved
  // vector signatures per workspace with this flag. PNG rows keep working.
  vectorSignaturesEnabled: boolean("vector_signatures_enabled")
    .default(false)
    .notNull(),
  signatureOtpEnabled: boolean("signature_otp_enabled")
    .default(false)
    .notNull(),
  signatureTimelineEnabled: boolean("signature_timeline_enabled")
    .default(false)
    .notNull(),
  signatureSecurityMode: text("signature_security_mode")
    .default("link_only")
    .notNull(),
  signatureExpirationDays: integer("signature_expiration_days")
    .default(30)
    .notNull(),
  // Reminder cadence for native signing links, measured from the moment the
  // CURRENT signer was invited. 0 turns automatic reminders off.
  signatureReminderCadenceDays: integer("signature_reminder_cadence_days")
    .default(3)
    .notNull(),
  // Maximum automatic reminders per signer (manual reminders do not count).
  signatureMaxReminders: integer("signature_max_reminders")
    .default(3)
    .notNull(),
  // Offer delivery channel: "native" (the candidate signs in the portal), "esign"
  // (DocuSeal) or "email" (read or decline in the portal). New workspaces are
  // created with "native". The "email" column default is deliberate: it is what
  // older workspaces without a settings row keep when one is created lazily.
  offerSignatureChannel: text("offer_signature_channel")
    .default("email")
    .notNull(),
  // When true an offer must be approved by someone holding `offers:approve`
  // before it can be sent.
  offersRequireApproval: boolean("offers_require_approval")
    .default(false)
    .notNull(),
  // From here to the timestamps: nullable and without a default, so that NULL
  // means "as before 0.7.0", also for settings rows created lazily. Values
  // meant for new workspaces are written when the workspace is created.

  // Candidate stage emails. NULL policy keeps the per-surface behaviour.
  stageEmailPolicy: text("stage_email_policy").$type<StageEmailMode>(),
  // Grace period of `automatic` emails. NULL = 2.
  stageEmailDelayMinutes: integer("stage_email_delay_minutes"),
  // NULL = the "application received" email is sent.
  applicationReceivedEmail: boolean("application_received_email"),
  // NULL = "member".
  candidateSenderMode: text("candidate_sender_mode").$type<
    "member" | "workspace"
  >(),
  candidateSenderName: text("candidate_sender_name"),
  // NULL = built-in team notification defaults.
  teamNotificationDefaults: jsonb(
    "team_notification_defaults",
  ).$type<NotificationCategoryPreferences>(),
  // NULL = Monday to Friday, 09:00 to 17:00.
  schedulingDefaultHours: jsonb(
    "scheduling_default_hours",
  ).$type<WeeklyAvailability>(),
  // Hold before a rejection decided in a review session is sent. NULL = 10,
  // 0 = at once.
  reviewRejectionHoldMinutes: integer("review_rejection_hold_minutes"),
  // Response time promised to candidates. NULL = none shown.
  candidateResponseDays: integer("candidate_response_days"),
  candidateWithdrawEnabled: boolean("candidate_withdraw_enabled"),
  candidateMessagesEnabled: boolean("candidate_messages_enabled"),
  candidateSurveyEnabled: boolean("candidate_survey_enabled"),
  // Length of a talent pool consent. NULL = candidates are not asked.
  talentConsentMonths: integer("talent_consent_months"),
  careerPageDraft: jsonb("career_page_draft").$type<Record<string, unknown>>(),
  // Where candidates ask for an accommodation: free text plus at most one
  // channel. Harly stores no accommodation request.
  accommodationContactText: text("accommodation_contact_text"),
  accommodationContactChannel: text("accommodation_contact_channel").$type<
    "email" | "phone" | "url"
  >(),
  accommodationContactValue: text("accommodation_contact_value"),
  // NULL = onboarding has not had an answer to the candidate portal question;
  // `candidate_portal_enabled` alone cannot tell "no" from "never asked".
  candidatePortalPromptAnsweredAt: timestamp(
    "candidate_portal_prompt_answered_at",
    { withTimezone: true },
  ),
  // NULL = no monthly AI token limit.
  aiMonthlyTokenLimit: bigint("ai_monthly_token_limit", { mode: "number" }),
  // NULL = provider default.
  aiConcurrency: integer("ai_concurrency"),
  blindFeedbackStrict: boolean("blind_feedback_strict"),
  // NULL = the public XML job feed is off.
  jobFeedEnabled: boolean("job_feed_enabled"),
  ...timestamps(),
}, (table) => [
  check(
    "workspace_settings_stage_email_policy_check",
    sql`${table.stageEmailPolicy} in ('never', 'ask', 'automatic')`,
  ),
  check(
    "workspace_settings_stage_email_delay_check",
    sql`${table.stageEmailDelayMinutes} between 0 and 1440`,
  ),
  check(
    "workspace_settings_candidate_sender_mode_check",
    sql`${table.candidateSenderMode} in ('member', 'workspace')`,
  ),
  check(
    "workspace_settings_review_rejection_hold_check",
    sql`${table.reviewRejectionHoldMinutes} between 0 and 1440`,
  ),
  check(
    "workspace_settings_candidate_response_days_check",
    sql`${table.candidateResponseDays} between 1 and 365`,
  ),
  check(
    "workspace_settings_talent_consent_months_check",
    sql`${table.talentConsentMonths} between 1 and 120`,
  ),
  check(
    "workspace_settings_accommodation_channel_check",
    sql`${table.accommodationContactChannel} in ('email', 'phone', 'url')`,
  ),
  check(
    "workspace_settings_accommodation_value_check",
    sql`(${table.accommodationContactChannel} is null) = (${table.accommodationContactValue} is null)`,
  ),
  check(
    "workspace_settings_ai_monthly_token_limit_check",
    sql`${table.aiMonthlyTokenLimit} > 0`,
  ),
  check(
    "workspace_settings_ai_concurrency_check",
    sql`${table.aiConcurrency} between 1 and 64`,
  ),
  check(
    "workspace_settings_calendar_writer_check",
    sql`${table.calendarWriter} in ('google_calendar', 'outlook_calendar')`,
  ),
]);

/**
 * Durable Slack notification queue. Slack is an external side effect, so the
 * hiring transaction only needs to persist this row; the cron dispatcher owns
 * retries and delivery state.
 */
export const slackDeliveries = pgTable(
  "slack_deliveries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    event: text("event").notNull(),
    channelId: text("channel_id").notNull(),
    payload: jsonb("payload")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    dedupeKey: text("dedupe_key"),
    // pending | processing | success | failed | dead_letter
    status: text("status").default("pending").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    responseStatus: integer("response_status"),
    slackError: text("slack_error"),
    lastError: text("last_error"),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedBy: text("locked_by"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    deadLetteredAt: timestamp("dead_lettered_at", { withTimezone: true }),
    replayOfId: uuid("replay_of_id"),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("slack_deliveries_workspace_dedupe_idx").on(
      table.workspaceId,
      table.dedupeKey,
    ),
    index("slack_deliveries_status_next_retry_idx").on(
      table.status,
      table.nextRetryAt,
    ),
    index("slack_deliveries_workspace_created_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    index("slack_deliveries_workspace_channel_updated_idx").on(
      table.workspaceId,
      table.channelId,
      table.updatedAt,
    ),
  ],
);

/**
 * Per-workspace health of each external integration, written from real call
 * sites (token refresh, sync API calls, deliveries, explicit connection tests).
 * One row per (workspace, integration). `last_error` is sanitized before it is
 * stored and never contains tokens, secrets or URL query strings.
 */
export const integrationHealth = pgTable(
  "integration_health",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    integration: text("integration").notNull(),
    // connected | degraded | needs_reconnect | error | not_connected
    state: text("state").default("connected").notNull(),
    lastOkAt: timestamp("last_ok_at", { withTimezone: true }),
    lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
    lastError: text("last_error"),
    consecutiveFailures: integer("consecutive_failures").default(0).notNull(),
    stateChangedAt: timestamp("state_changed_at", { withTimezone: true }),
    // NULL = 0.
    remindedCount: integer("reminded_count"),
    ...timestamps(),
  },
  (table) => [
    primaryKey({
      name: "integration_health_pk",
      columns: [table.workspaceId, table.integration],
    }),
    check(
      "integration_health_state_check",
      sql`${table.state} in ('connected', 'degraded', 'needs_reconnect', 'error', 'not_connected')`,
    ),
    check(
      "integration_health_last_error_length_check",
      sql`char_length(${table.lastError}) <= 300`,
    ),
    index("integration_health_attention_idx").on(table.workspaceId, table.state),
  ],
);

export const slackDeliveryAttempts = pgTable(
  "slack_delivery_attempts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    deliveryId: uuid("delivery_id")
      .notNull()
      .references(() => slackDeliveries.id, { onDelete: "cascade" }),
    attempt: integer("attempt").notNull(),
    status: text("status").notNull(),
    responseStatus: integer("response_status"),
    slackError: text("slack_error"),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("slack_delivery_attempts_delivery_attempt_idx").on(
      table.deliveryId,
      table.attempt,
    ),
    index("slack_delivery_attempts_workspace_started_idx").on(
      table.workspaceId,
      table.startedAt,
    ),
  ],
);

/**
 * One shared recruiting mailbox per workspace in v1. Secrets are kept as
 * AES-GCM triples; plaintext credentials never leave the server process.
 */
export const mailboxes = pgTable(
  "mailboxes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    address: text("address").notNull(),
    enabled: boolean("enabled").default(false).notNull(),
    imapHost: text("imap_host").notNull(),
    imapPort: integer("imap_port").notNull(),
    imapTls: boolean("imap_tls").default(true).notNull(),
    imapUser: text("imap_user").notNull(),
    imapPasswordCiphertext: text("imap_password_ciphertext").notNull(),
    imapPasswordIv: text("imap_password_iv").notNull(),
    imapPasswordTag: text("imap_password_tag").notNull(),
    sourceFolder: text("source_folder").default("INBOX").notNull(),
    sentFolder: text("sent_folder"),
    smtpHost: text("smtp_host").notNull(),
    smtpPort: integer("smtp_port").notNull(),
    smtpTls: boolean("smtp_tls").default(true).notNull(),
    smtpUser: text("smtp_user").notNull(),
    smtpPasswordCiphertext: text("smtp_password_ciphertext").notNull(),
    smtpPasswordIv: text("smtp_password_iv").notNull(),
    smtpPasswordTag: text("smtp_password_tag").notNull(),
    uidValidity: text("uid_validity"),
    lastUid: integer("last_uid").default(0).notNull(),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    lastHealthyAt: timestamp("last_healthy_at", { withTimezone: true }),
    lastError: text("last_error"),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("mailboxes_workspace_unique").on(table.workspaceId),
    index("mailboxes_workspace_enabled_idx").on(
      table.workspaceId,
      table.enabled,
    ),
  ],
);

export const mailThreads = pgTable(
  "mail_threads",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    mailboxId: uuid("mailbox_id").references(() => mailboxes.id, {
      onDelete: "cascade",
    }),
    source: mailSourceEnum("source").default("imap").notNull(),
    conversationId: uuid("conversation_id").defaultRandom().notNull(),
    subject: text("subject").notNull(),
    normalizedSubject: text("normalized_subject").notNull(),
    participantEmail: text("participant_email"),
    candidateId: uuid("candidate_id").references(() => candidates.id, {
      onDelete: "set null",
    }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    ownerId: text("owner_id").references(() => user.id, {
      onDelete: "set null",
    }),
    status: text("status").default("open").notNull(),
    unreadCount: integer("unread_count").default(0).notNull(),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    // Set on the thread a candidate reads and writes in the portal. Only these
    // threads are ever shown to the candidate.
    portalAt: timestamp("portal_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index("mail_threads_workspace_status_last_idx").on(
      table.workspaceId,
      table.status,
      table.lastMessageAt,
    ),
    index("mail_threads_mailbox_participant_idx").on(
      table.mailboxId,
      table.participantEmail,
    ),
    index("mail_threads_candidate_idx").on(table.candidateId),
    index("mail_threads_application_idx").on(table.applicationId),
    index("mail_threads_workspace_conversation_idx").on(
      table.workspaceId,
      table.conversationId,
    ),
    check(
      "mail_threads_source_mailbox_check",
      sql`(${table.source} = 'imap' AND ${table.mailboxId} IS NOT NULL) OR (${table.source} IN ('legacy-webhook', 'provider', 'smtp') AND ${table.mailboxId} IS NULL)`,
    ),
  ],
);

export const mailMessages = pgTable(
  "mail_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => mailThreads.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id").references(() => candidates.id, {
      onDelete: "set null",
    }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    imapUid: integer("imap_uid"),
    messageId: text("message_id"),
    inReplyTo: text("in_reply_to"),
    references: text("references"),
    direction: messageDirectionEnum("direction").notNull(),
    fromEmail: text("from_email").notNull(),
    toEmails: jsonb("to_emails")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    subject: text("subject").notNull(),
    textBody: text("text_body").notNull(),
    htmlBody: text("html_body"),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    /** Outbound only: `bounced` or `complained`, set by provider delivery events. */
    deliveryStatus: text("delivery_status"),
    deliveryDetail: text("delivery_detail"),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("mail_messages_thread_uid_unique").on(
      table.threadId,
      table.imapUid,
    ),
    uniqueIndex("mail_messages_workspace_message_id_unique").on(
      table.workspaceId,
      table.messageId,
    ),
    index("mail_messages_thread_received_idx").on(
      table.threadId,
      table.receivedAt,
    ),
    index("mail_messages_candidate_idx").on(table.candidateId),
    index("mail_messages_application_idx").on(table.applicationId),
  ],
);

export const mailAttachments = pgTable(
  "mail_attachments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    messageId: uuid("message_id")
      .notNull()
      .references(() => mailMessages.id, { onDelete: "cascade" }),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    size: integer("size").notNull(),
    storageKey: text("storage_key").notNull(),
    ...timestamps(),
  },
  (table) => [
    index("mail_attachments_workspace_message_idx").on(
      table.workspaceId,
      table.messageId,
    ),
  ],
);

// Custom roles — admin-defined roles with their own permission sets. Built-in
// roles (owner/admin/recruiter/hiring_manager) live in code; these extend them.
// `key` is the slug stored in member.role for assigned members.
export const customRoles = pgTable(
  "custom_roles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    name: text("name").notNull(),
    // Array of permission keys (see features/workspaces/permissions.ts).
    permissions: jsonb("permissions")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    // Contextual constraints are evaluated server-side in addition to the
    // permission set. Empty arrays mean unrestricted access for that axis.
    scope: jsonb("scope")
      .$type<{
        jobAccess?: "all" | "assigned";
        departments?: string[];
        regions?: string[];
      }>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("custom_roles_workspace_key_idx").on(
      table.workspaceId,
      table.key,
    ),
    index("custom_roles_workspace_idx").on(table.workspaceId),
  ],
);

export type CustomRole = typeof customRoles.$inferSelect;
export type NewCustomRole = typeof customRoles.$inferInsert;

// Jobs and hiring pipeline
export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    slug: text("slug").notNull(),
    department: text("department"),
    location: text("location"),
    employmentType: employmentTypeEnum("employment_type").notNull(),
    workplaceType: workplaceTypeEnum("workplace_type").notNull(),
    description: text("description").notNull(),
    requirements: text("requirements"),
    benefits: text("benefits"),
    // Flexible, recruiter-authored description blocks: [{ id, title, body }].
    contentSections: jsonb("content_sections")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    sector: text("sector"),
    experienceLevel: text("experience_level"),
    education: text("education"),
    evaluationMode: text("evaluation_mode").default("balanced").notNull(),
    keywords: jsonb("keywords")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    salaryMin: integer("salary_min"),
    salaryMax: integer("salary_max"),
    currency: text("currency"),
    // 'annual' | 'monthly'
    salaryPeriod: text("salary_period"),
    // On-site / hybrid office details shown on the public page.
    officeAddress: text("office_address"),
    officeLat: doublePrecision("office_lat"),
    officeLng: doublePrecision("office_lng"),
    officePhotos: jsonb("office_photos")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    // Structured public-job fields used for JobPosting schema and Google for Jobs.
    jobLocationCountry: text("job_location_country"),
    jobLocationRegion: text("job_location_region"),
    remoteEligibleCountries: jsonb("remote_eligible_countries")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    validThrough: timestamp("valid_through", { withTimezone: true }),
    // How many hires fill this job. The job closes itself with reason
    // 'filled' when hired applications reach this number.
    openings: integer("openings").default(1).notNull(),
    // Set when status becomes closed, cleared when the job reopens. The reason
    // is one of JOB_CLOSED_REASONS ('filled', 'cancelled', 'on_hold',
    // 'expired', 'other').
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedReason: text("closed_reason"),
    applicationConfig: jsonb("application_config")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    boardConfig: jsonb("board_config")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    status: jobStatusEnum("status").default("draft").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    // Soft-delete: non-null = in trash, restorable.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdById: text("created_by_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    // Overrides the workspace stage email policy. NULL inherits.
    stageEmailMode: text("stage_email_mode").$type<StageEmailMode>(),
    // Default interview type offered for this job.
    interviewTemplateId: uuid("interview_template_id").references(
      (): AnyPgColumn => interviewTemplates.id,
      { onDelete: "set null" },
    ),
    ...timestamps(),
  },
  (table) => [
    check(
      "jobs_stage_email_mode_check",
      sql`${table.stageEmailMode} in ('never', 'ask', 'automatic')`,
    ),
    // Trashed jobs do not hold their slug: a new job may reuse it, and a
    // restore that would collide is given a fresh slug (see restoreJob).
    uniqueIndex("jobs_workspace_slug_idx")
      .on(table.workspaceId, table.slug)
      .where(sql`${table.deletedAt} is null`),
    index("jobs_workspace_status_idx").on(table.workspaceId, table.status),
    index("jobs_workspace_created_at_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    index("jobs_workspace_deleted_created_idx").on(
      table.workspaceId,
      table.deletedAt,
      table.createdAt,
    ),
    index("jobs_created_by_idx").on(table.createdById),
  ],
);

export const jobApprovalRequests = pgTable(
  "job_approval_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    requesterId: text("requester_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    approverId: text("approver_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    status: jobApprovalStatusEnum("status").default("pending").notNull(),
    comment: text("comment"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index("job_approval_requests_workspace_idx").on(table.workspaceId),
    index("job_approval_requests_job_idx").on(table.jobId),
    index("job_approval_requests_approver_status_idx").on(
      table.approverId,
      table.status,
    ),
    // One open request per job: a second concurrent request cannot slip in.
    uniqueIndex("job_approval_requests_pending_job_idx")
      .on(table.jobId)
      .where(sql`${table.status} = 'pending'`),
  ],
);

export type JobApprovalRequest = typeof jobApprovalRequests.$inferSelect;
export type NewJobApprovalRequest = typeof jobApprovalRequests.$inferInsert;

export const jobStages = pgTable(
  "job_stages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /**
     * What candidates see in the portal and in emails. Null shows `name`.
     * Internal stage names ("Phone screen - weak") must never leak out.
     */
    publicName: text("public_name"),
    color: text("color"),
    order: integer("order").notNull(),
    kind: jobStageKindEnum("kind"),
    /**
     * Days an active application may sit in this stage before it counts as
     * over SLA. Null falls back to the workspace-wide default.
     */
    slaDays: integer("sla_days"),
    /**
     * Retired stages keep their history and past applications but are hidden
     * from boards and pickers and free their name and position.
     */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    emailConfig: jsonb("email_config")
      .default(sql`'{"candidateUpdatesEnabled":true}'::jsonb`)
      .notNull(),
    // Overrides the job and workspace stage email mode. A column rather than a
    // key of `email_config`, whose parsers drop unknown keys.
    emailMode: text("email_mode").$type<StageEmailMode>(),
    // Who on the team is told when an application reaches this stage.
    teamNotice: jsonb("team_notice").$type<StageTeamNotice>(),
    // Candidate-facing "what happens next"; never derived from internal fields.
    candidateNextStep: text("candidate_next_step"),
    candidateResponseDays: integer("candidate_response_days"),
    // Interview type offered at this stage. NULL falls back to the job's.
    interviewTemplateId: uuid("interview_template_id").references(
      (): AnyPgColumn => interviewTemplates.id,
      { onDelete: "set null" },
    ),
    ...timestamps(),
  },
  (table) => [
    check(
      "job_stages_sla_days_check",
      sql`${table.slaDays} is null or (${table.slaDays} >= 1 and ${table.slaDays} <= 365)`,
    ),
    check(
      "job_stages_email_mode_check",
      sql`${table.emailMode} in ('never', 'ask', 'automatic')`,
    ),
    check(
      "job_stages_candidate_response_days_check",
      sql`${table.candidateResponseDays} between 1 and 365`,
    ),
    uniqueIndex("job_stages_job_order_idx")
      .on(table.jobId, table.order)
      .where(sql`${table.archivedAt} is null`),
    uniqueIndex("job_stages_job_name_idx")
      .on(table.jobId, table.name)
      .where(sql`${table.archivedAt} is null`),
    index("job_stages_workspace_idx").on(table.workspaceId),
    index("job_stages_job_idx").on(table.jobId),
  ],
);

export const applicationQuestions = pgTable(
  "application_questions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    label: text("label").notNull(),
    type: text("type").notNull(),
    required: boolean("required").default(false).notNull(),
    minLength: integer("min_length"),
    placeholder: text("placeholder"),
    options: jsonb("options")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    order: integer("order").notNull(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("application_questions_job_key_idx").on(table.jobId, table.key),
    index("application_questions_workspace_idx").on(table.workspaceId),
    index("application_questions_job_idx").on(table.jobId),
  ],
);

// Candidates and applications
export const candidates = pgTable(
  "candidates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),
    email: text("email").notNull(),
    preferredEmailLocale: text("preferred_email_locale").$type<EmailLocale>(),
    // IANA zone the candidate lives in, when known. Candidate emails and
    // calendar invites use it instead of the recruiter's zone.
    timezone: text("timezone"),
    phone: text("phone"),
    address: text("address"),
    location: text("location"),
    linkedinUrl: text("linkedin_url"),
    githubUrl: text("github_url"),
    websiteUrl: text("website_url"),
    avatarUrl: text("avatar_url"),
    headline: text("headline"),
    summary: text("summary"),
    skills: jsonb("skills")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    experienceYears: integer("experience_years"),
    educationEntries: jsonb("education_entries")
      .$type<CandidateEducationEntry[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    experienceEntries: jsonb("experience_entries")
      .$type<CandidateExperienceEntry[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    // Set by the data-retention cron when this candidate's PII was redacted
    // (see anonymize.ts). Distinct from deletedAt: an anonymized candidate's
    // row + pipeline history stay for metrics, only identity fields are wiped.
    anonymizedAt: timestamp("anonymized_at", { withTimezone: true }),
    // Set when this candidate was merged into another one. The row is
    // soft-deleted (deletedAt) and kept only so old links redirect to the
    // surviving candidate; everything it owned moved there.
    mergedIntoId: uuid("merged_into_id").references(
      (): AnyPgColumn => candidates.id,
      { onDelete: "set null" },
    ),
    mergedAt: timestamp("merged_at", { withTimezone: true }),
    // Last thing that happened with this person. NULL until written or
    // backfilled; readers fall back to `updated_at`.
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true })
      // Runtime only (no DDL): every insert and update of a row is activity.
      .$onUpdate(() => new Date()),
    // Lower-cased skills, employers and titles for search. Personal data:
    // cleared wherever the profile is wiped.
    searchText: text("search_text"),
    // Stated by the candidate for the hiring team. Never used for scoring.
    earliestStartDate: date("earliest_start_date"),
    noticePeriod: text("notice_period"),
    interviewAvailability: text("interview_availability"),
    ...timestamps(),
  },
  (table) => [
    index("candidates_merged_into_idx").on(table.mergedIntoId),
    check(
      "candidates_preferred_email_locale_check",
      sql`${table.preferredEmailLocale} is null or ${table.preferredEmailLocale} in (${sql.raw(supportedEmailLocales.map((locale) => `'${locale}'`).join(", "))})`,
    ),
    uniqueIndex("candidates_workspace_email_idx")
      .on(table.workspaceId, sql`lower(${table.email})`)
      .where(sql`${table.deletedAt} is null`),
    index("candidates_workspace_created_at_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    index("candidates_workspace_name_idx").on(
      table.workspaceId,
      table.lastName,
      table.firstName,
    ),
    index("candidates_workspace_deleted_idx").on(
      table.workspaceId,
      table.deletedAt,
    ),
    index("candidates_workspace_deleted_updated_idx").on(
      table.workspaceId,
      table.deletedAt,
      table.updatedAt,
    ),
    index("candidates_workspace_anonymized_idx").on(
      table.workspaceId,
      table.anonymizedAt,
    ),
    index("candidates_skills_idx").using("gin", table.skills),
    index("candidates_workspace_activity_idx")
      .on(table.workspaceId, table.lastActivityAt.desc(), table.id.desc())
      .where(sql`${table.deletedAt} is null`),
    // `updatedSince` in the API pages by (updated_at, id).
    index("candidates_workspace_updated_idx")
      .on(table.workspaceId, table.updatedAt, table.id)
      .where(sql`${table.deletedAt} is null`),
  ],
);

/**
 * Durable candidate erasure queue. Database rows and object storage are two
 * separate systems, so candidate deletion must survive process restarts and
 * be safely retried instead of relying on an in-process request.
 */
export const candidateDeletionJobs = pgTable(
  "candidate_deletion_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id").references(() => candidates.id, {
      onDelete: "set null",
    }),
    requestId: uuid("request_id"),
    // The generated fallback keeps an in-flight migration safe if a worker
    // inserts a row between the table and column migrations.
    dedupeKey: text("dedupe_key")
      .default(sql`'legacy:' || gen_random_uuid()::text`)
      .notNull(),
    requestType: text("request_type").default("candidate_delete").notNull(),
    status: text("status").default("pending").notNull(),
    phase: text("phase").default("queued").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedBy: text("locked_by"),
    lastError: text("last_error"),
    blockedReason: text("blocked_reason"),
    requestedBy: text("requested_by"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    stats: jsonb("stats").$type<Record<string, number>>(),
    durationMs: integer("duration_ms"),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("candidate_deletion_jobs_workspace_request_idx").on(
      table.workspaceId,
      table.requestId,
    ),
    uniqueIndex("candidate_deletion_jobs_workspace_dedupe_idx").on(
      table.workspaceId,
      table.dedupeKey,
    ),
    index("candidate_deletion_jobs_due_idx").on(
      table.status,
      table.nextRetryAt,
      table.lockedAt,
    ),
    index("candidate_deletion_jobs_workspace_candidate_idx").on(
      table.workspaceId,
      table.candidateId,
    ),
  ],
);

export type CandidateDeletionJob = typeof candidateDeletionJobs.$inferSelect;
export type NewCandidateDeletionJob = typeof candidateDeletionJobs.$inferInsert;

export const applications = pgTable(
  "applications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    currentStageId: uuid("current_stage_id")
      .notNull()
      .references(() => jobStages.id, { onDelete: "restrict" }),
    pipelineOrder: integer("pipeline_order").default(0).notNull(),
    source: text("source"),
    status: applicationStatusEnum("status").default("active").notNull(),
    coverLetter: text("cover_letter"),
    snapshot: jsonb("snapshot")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    appliedAt: timestamp("applied_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    // Opaque routing token for inbound email replies (reply+{token}@...).
    // Lazily generated on first candidate-facing send — see
    // ensureApplicationInboundToken in apps/web/src/lib/email.
    inboundToken: text("inbound_token").unique(),
    // Why the application was rejected. `rejectionReasonCode` is a stable code
    // from the workspace's `rejection_reasons` catalog (defaults included);
    // the note is internal and never shown to the candidate. All nullable:
    // rejections recorded before this existed, and stage-drag rejections,
    // carry no reason.
    rejectionReasonCode: text("rejection_reason_code"),
    rejectionNote: text("rejection_note"),
    rejectedById: text("rejected_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    rejectedAt: timestamp("rejected_at", { withTimezone: true }),
    // The recruiter accountable for this application. Defaults from the job's
    // hiring team when the application is created; "My candidates" filters on
    // it. Nulled when the user is deleted.
    ownerId: text("owner_id").references(() => user.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (table) => [
    index("applications_workspace_owner_idx").on(
      table.workspaceId,
      table.ownerId,
    ),
    uniqueIndex("applications_workspace_candidate_job_idx")
      .on(table.workspaceId, table.candidateId, table.jobId)
      .where(sql`${table.status} = 'active'`),
    // Composite identity used by dependent business records. It prevents an
    // offer or interview from mixing an application with another workspace,
    // candidate, or job even when every individual UUID exists.
    uniqueIndex("applications_workspace_id_candidate_job_uidx").on(
      table.workspaceId,
      table.id,
      table.candidateId,
      table.jobId,
    ),
    index("applications_workspace_status_idx").on(
      table.workspaceId,
      table.status,
    ),
    index("applications_candidate_idx").on(table.candidateId),
    index("applications_job_stage_idx").on(
      table.jobId,
      table.currentStageId,
      table.pipelineOrder,
    ),
    // A board column in its own order, so equal positions cost no sort.
    index("applications_job_stage_order_idx").on(
      table.jobId,
      table.currentStageId,
      table.pipelineOrder,
      table.appliedAt.desc().nullsFirst(),
      table.id,
    ),
    // The next position at the end of a column, read on every move and arrival.
    index("applications_stage_tail_idx").on(table.currentStageId, table.pipelineOrder),
    // The API lists applications newest first.
    index("applications_workspace_created_idx").on(table.workspaceId, table.createdAt, table.id),
    index("applications_applied_at_idx").on(table.workspaceId, table.appliedAt),
    index("applications_workspace_updated_idx").on(table.workspaceId, table.updatedAt, table.id),
    index("applications_workspace_job_applied_idx").on(
      table.workspaceId,
      table.jobId,
      table.appliedAt,
    ),
  ],
);

/** Optional self-identification data, kept separate from candidate PII. */
export const candidateDemographics = pgTable(
  "candidate_demographics",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    gender: text("gender"),
    ethnicity: text("ethnicity"),
    disability: text("disability"),
    veteranStatus: text("veteran_status"),
    consentAt: timestamp("consent_at", { withTimezone: true }).notNull(),
    source: text("source").notNull().default("self_reported"),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("candidate_demographics_candidate_uidx").on(table.candidateId),
    index("candidate_demographics_workspace_idx").on(table.workspaceId),
  ],
);

export type CandidateDemographics = typeof candidateDemographics.$inferSelect;
export type NewCandidateDemographics =
  typeof candidateDemographics.$inferInsert;

export const applicationAnswers = pgTable(
  "application_answers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    questionId: uuid("question_id")
      .notNull()
      .references(() => applicationQuestions.id, { onDelete: "restrict" }),
    answer: text("answer").notNull(),
    // The question as the candidate saw it. Editing the job's questions later
    // must not rewrite what past candidates were asked. Null on rows stored
    // before snapshots existed (readers fall back to the question row).
    questionLabel: text("question_label"),
    questionType: text("question_type"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("application_answers_application_question_idx").on(
      table.applicationId,
      table.questionId,
    ),
    index("application_answers_workspace_idx").on(table.workspaceId),
    index("application_answers_application_idx").on(table.applicationId),
    index("application_answers_question_idx").on(table.questionId),
  ],
);

export const applicationStageHistory = pgTable(
  "application_stage_history",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    fromStageId: uuid("from_stage_id").references(() => jobStages.id, {
      onDelete: "set null",
    }),
    toStageId: uuid("to_stage_id")
      .notNull()
      .references(() => jobStages.id, { onDelete: "restrict" }),
    movedById: text("moved_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (table) => [
    index("application_stage_history_workspace_idx").on(table.workspaceId),
    index("application_stage_history_application_idx").on(table.applicationId),
    index("application_stage_history_to_stage_idx").on(table.toStageId),
    index("application_stage_history_workspace_created_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    index("application_stage_history_moved_by_idx").on(table.movedById),
  ],
);

export const applicationStageHistoryRelations = relations(
  applicationStageHistory,
  ({ one }) => ({
    fromStage: one(jobStages, {
      fields: [applicationStageHistory.fromStageId],
      references: [jobStages.id],
      relationName: "application_stage_history_from_stage",
    }),
    toStage: one(jobStages, {
      fields: [applicationStageHistory.toStageId],
      references: [jobStages.id],
      relationName: "application_stage_history_to_stage",
    }),
  }),
);

// Candidate collaboration
export const candidateNotes = pgTable(
  "candidate_notes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    authorId: text("author_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    body: text("body").notNull(),
    // @mentions: [{ userId, name }] captured at write time. Drives the
    // highlighted pills + the "mentioned you" activity events.
    mentions: jsonb("mentions")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    // Stable effect identity used by workflow retries. Nullable for human-authored notes.
    workflowEffectId: text("workflow_effect_id"),
    ...timestamps(),
  },
  (table) => [
    index("candidate_notes_workspace_idx").on(table.workspaceId),
    index("candidate_notes_candidate_created_at_idx").on(
      table.candidateId,
      table.createdAt,
    ),
    index("candidate_notes_author_idx").on(table.authorId),
    uniqueIndex("candidate_notes_workflow_effect_uidx").on(
      table.workflowEffectId,
    ),
  ],
);

/** One work-experience entry parsed from a résumé (structured timeline). */
export type ResumeExperienceItem = {
  company: string;
  title: string;
  dateRange: string | null;
  bullets: string[];
};

/** One education entry parsed from a résumé. */
export type ResumeEducationItem = {
  school: string;
  degree: string | null;
  field: string | null;
  dateRange: string | null;
};

export type CandidateEducationEntry = {
  id: string;
  school: string;
  degree: string | null;
  field: string | null;
  startDate: string | null;
  endDate: string | null;
  description: string | null;
};

export type CandidateExperienceEntry = {
  id: string;
  company: string;
  title: string;
  startDate: string | null;
  endDate: string | null;
  current: boolean | null;
  location: string | null;
  description: string | null;
};

export const candidateFiles = pgTable(
  "candidate_files",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    fileName: text("file_name").notNull(),
    fileUrl: text("file_url").notNull(),
    fileType: text("file_type"),
    fileSize: integer("file_size"),
    contentHash: text("content_hash"),
    parsedSummary: text("parsed_summary"),
    parsedSkills: jsonb("parsed_skills")
      .$type<string[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    parsedEducation: text("parsed_education"),
    parsedExperienceYears: integer("parsed_experience_years"),
    parsedExperience: jsonb("parsed_experience")
      .$type<ResumeExperienceItem[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    parsedEducationItems: jsonb("parsed_education_items")
      .$type<ResumeEducationItem[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    parsedAt: timestamp("parsed_at", { withTimezone: true }),
    uploadedById: text("uploaded_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (table) => [
    index("candidate_files_workspace_idx").on(table.workspaceId),
    index("candidate_files_candidate_created_at_idx").on(
      table.candidateId,
      table.createdAt,
    ),
    index("candidate_files_uploaded_by_idx").on(table.uploadedById),
    index("candidate_files_candidate_hash_idx").on(
      table.candidateId,
      table.contentHash,
    ),
  ],
);

// ATS documents. These tables deliberately keep storage keys private: every
// read goes through the authenticated document download route.
export const documents = pgTable(
  "documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    originalName: text("original_name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    checksum: text("checksum").notNull(),
    storageKey: text("storage_key").notNull(),
    categoryId: uuid("category_id").references(() => documentCategories.id, {
      onDelete: "set null",
    }),
    status: text("status").default("active").notNull(),
    signatureStatus: text("signature_status").default("unsigned").notNull(),
    signatureProvider: text("signature_provider"),
    signatureEnvelopeId: text("signature_envelope_id"),
    signatureEnvelopeRefId: uuid("signature_envelope_ref_id").references(
      () => signatureEnvelopes.id,
      { onDelete: "set null" },
    ),
    signatureUrl: text("signature_url"),
    // Frozen FieldPlacement[] snapshot taken at send time (see signatureFields
    // below) — finalize.ts bakes from this, never from the live draft table,
    // so a later edit to the draft can't retroactively change an in-flight
    // signature. Null means "legacy" (no recruiter-placed fields — fall back
    // to free client placement) or "not yet sent."
    fieldsSnapshot: jsonb("fields_signature_snapshot"),
    // Stable effect identity for documents generated by an automation. A
    // retry must return the same document instead of creating another PDF.
    workflowEffectId: text("workflow_effect_id"),
    // Manual "signed offline" attestation. Only set for non-externally-managed
    // providers when a manager marks a document signed by hand: who attested,
    // when, and a mandatory note (e.g. "signed in person 2026-07-22, scan on
    // file"). Externally-managed providers (DocuSeal) leave these null — their
    // evidence is the combined PDF + audit-log artifacts.
    manualSignedById: text("manual_signed_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    manualSignedAt: timestamp("manual_signed_at", { withTimezone: true }),
    manualSignatureNote: text("manual_signature_note"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    ownerId: text("owner_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    legacyCandidateFileId: uuid("legacy_candidate_file_id").references(
      () => candidateFiles.id,
      { onDelete: "set null" },
    ),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("documents_workspace_legacy_candidate_file_idx").on(
      table.workspaceId,
      table.legacyCandidateFileId,
    ),
    uniqueIndex("documents_workspace_workflow_effect_uidx").on(
      table.workspaceId,
      table.workflowEffectId,
    ),
    index("documents_workspace_status_idx").on(table.workspaceId, table.status),
    index("documents_workspace_updated_at_idx").on(
      table.workspaceId,
      table.updatedAt,
    ),
    index("documents_workspace_category_idx").on(
      table.workspaceId,
      table.categoryId,
    ),
    index("documents_workspace_signature_envelope_idx").on(
      table.workspaceId,
      table.signatureEnvelopeRefId,
    ),
  ],
);

export const documentCategories = pgTable(
  "document_categories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    accent: text("accent").default("pine").notNull(),
    active: boolean("active").default(true).notNull(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("document_categories_workspace_slug_idx").on(
      table.workspaceId,
      table.slug,
    ),
    index("document_categories_workspace_idx").on(table.workspaceId),
  ],
);

export const documentVersions = pgTable(
  "document_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    versionNumber: integer("version_number").notNull(),
    storageKey: text("storage_key").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    checksum: text("checksum").notNull(),
    // MIME type of this version's bytes. Null on versions created before the
    // column existed; readers fall back to the document's current mime type.
    mimeType: text("mime_type"),
    uploadedById: text("uploaded_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    isCurrent: boolean("is_current").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("document_versions_document_version_idx").on(
      table.documentId,
      table.versionNumber,
    ),
    index("document_versions_workspace_document_idx").on(
      table.workspaceId,
      table.documentId,
    ),
  ],
);

export const documentAssociations = pgTable(
  "document_associations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    targetType: text("target_type").$type<DocumentTargetType>().notNull(),
    targetId: uuid("target_id"),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("document_associations_target_idx").on(
      table.documentId,
      table.targetType,
      table.targetId,
    ),
    index("document_associations_workspace_target_idx").on(
      table.workspaceId,
      table.targetType,
      table.targetId,
    ),
  ],
);

// Recruiter-authored signature/text field placements for native e-signature.
// This is the EDITABLE DRAFT layout for a document, freely rewritten while
// still unsent. At send time the current rows are copied verbatim into
// `documents.fieldsSnapshot` (frozen) — finalize.ts only ever reads that
// frozen snapshot, never these live rows, so a later edit here can't affect
// an already-sent envelope. `type` is plain text (not a pgEnum) to match the
// precedent in `applicationQuestions` earlier in this file: field types are expected to grow
// (date, initials, checkbox...) without a migration per addition; validated
// in zod at the application layer and constrained here via CHECK.
export const signatureFields = pgTable(
  "signature_fields",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    type: text("type").notNull(), // "signature" | "text" | "date"
    page: integer("page").notNull(),
    x: doublePrecision("x").notNull(),
    y: doublePrecision("y").notNull(),
    w: doublePrecision("w").notNull(),
    h: doublePrecision("h").notNull(),
    label: text("label"), // e.g. "Date" — shown to the candidate for text fields
    required: boolean("required").default(true).notNull(),
    order: integer("order").default(0).notNull(), // candidate fill/tab order
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (table) => [
    index("signature_fields_workspace_document_idx").on(
      table.workspaceId,
      table.documentId,
    ),
    check(
      "signature_fields_type_check",
      sql`${table.type} in ('signature', 'text', 'date')`,
    ),
    check(
      "signature_fields_geometry_check",
      sql`${table.page} >= 1 AND ${table.x} >= 0 AND ${table.y} >= 0 AND ${table.w} > 0 AND ${table.h} > 0 AND ${table.x} + ${table.w} <= 1 AND ${table.y} + ${table.h} <= 1`,
    ),
  ],
);

export const documentAccessRoles = pgTable(
  "document_access_roles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    roleKey: text("role_key").notNull(),
    accessLevel: text("access_level").default("read").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("document_access_roles_document_role_idx").on(
      table.documentId,
      table.roleKey,
    ),
    index("document_access_roles_workspace_idx").on(table.workspaceId),
  ],
);

export const documentAccessMembers = pgTable(
  "document_access_members",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessLevel: text("access_level").default("read").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("document_access_members_document_user_idx").on(
      table.documentId,
      table.userId,
    ),
    index("document_access_members_workspace_idx").on(table.workspaceId),
  ],
);

export const documentAssignments = pgTable(
  "document_assignments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    assignmentType: text("assignment_type").default("reviewer").notNull(),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("document_assignments_document_user_type_idx").on(
      table.documentId,
      table.userId,
      table.assignmentType,
    ),
    index("document_assignments_workspace_idx").on(table.workspaceId),
  ],
);

export const documentRequirements = pgTable(
  "document_requirements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    stageId: uuid("stage_id").references(() => jobStages.id, {
      onDelete: "cascade",
    }),
    categoryId: uuid("category_id").references(() => documentCategories.id, {
      onDelete: "cascade",
    }),
    label: text("label").notNull(),
    required: boolean("required").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("document_requirements_workspace_job_idx").on(
      table.workspaceId,
      table.jobId,
    ),
  ],
);

// A legal hold is deliberately separate from document status and retention
// dates. Multiple independent notices may protect the same document; releasing
// one must not release another. Physical objects remain untouched while a hold
// is active.
export const documentLegalHolds = pgTable(
  "document_legal_holds",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // Keep the hold record authoritative: a physical deletion must be
    // explicitly reconciled instead of cascading through the hold. Null only on
    // a released one, whose document retention has erased since.
    documentId: uuid("document_id")
      .references(() => documents.id, { onDelete: "restrict" }),
    reason: text("reason").notNull(),
    reference: text("reference"),
    placedById: text("placed_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    placedAt: timestamp("placed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    releasedById: text("released_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releaseReason: text("release_reason"),
    // From when normal retention applies again. A released hold without it (from
    // before 0.7, or released on 0.6) keeps blocking until somebody confirms.
    retentionResumedAt: timestamp("retention_resumed_at", { withTimezone: true }),
    retentionResumedById: text("retention_resumed_by_id").references(
      () => user.id,
      { onDelete: "set null" },
    ),
    ...timestamps(),
  },
  (table) => [
    index("document_legal_holds_workspace_document_idx").on(
      table.workspaceId,
      table.documentId,
    ),
    index("document_legal_holds_workspace_active_idx").on(
      table.workspaceId,
      table.releasedAt,
    ),
  ],
);

// A durable package is the identity of one workflow request_documents action.
// Keeping it separate from the individual rows prevents a document wait from
// accidentally observing unrelated requests on the same application.
export const documentRequestPackages = pgTable(
  "document_request_packages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    // One workflow effect creates one package. Retries reuse this exact key.
    workflowEffectId: text("workflow_effect_id"),
    version: integer("version").default(1).notNull(),
    status: text("status").default("pending").notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    requestedById: text("requested_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (table) => [
    index("document_request_packages_workspace_application_idx").on(
      table.workspaceId,
      table.applicationId,
      table.createdAt,
    ),
    index("document_request_packages_workspace_status_idx").on(
      table.workspaceId,
      table.status,
      table.dueAt,
    ),
    uniqueIndex("document_request_packages_workspace_effect_uidx").on(
      table.workspaceId,
      table.workflowEffectId,
    ),
    check("document_request_packages_version_check", sql`${table.version} > 0`),
    check(
      "document_request_packages_status_check",
      sql`${table.status} in ('pending', 'completed', 'declined', 'expired', 'cancelled')`,
    ),
  ],
);

// Document requests: a recruiter asks a candidate to provide a document (ID,
// signed NDA, tax form, …) through the candidate portal. Scoped to an
// application; candidateId is denormalized for the candidate-profile view. When
// the candidate uploads, `documentId` links the resulting Documents-hub file and
// status advances to `submitted`, then a reviewer accepts/declines/waives it.
export const documentRequests = pgTable(
  "document_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    packageId: uuid("package_id").references(() => documentRequestPackages.id, {
      onDelete: "cascade",
    }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    instructions: text("instructions"),
    // pending → submitted → accepted | declined ; or waived from pending/submitted.
    status: text("status").default("pending").notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }),
    // The uploaded Documents-hub file fulfilling this request (null until submitted).
    documentId: uuid("document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    // Stable workflow effect identity. A retry of the same node must return
    // the existing request package instead of creating duplicate portal work.
    workflowEffectId: text("workflow_effect_id"),
    requestedById: text("requested_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    reviewedById: text("reviewed_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewNote: text("review_note"),
    // Last due-date reminder sent to the candidate (one per day at most).
    lastReminderAt: timestamp("last_reminder_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index("document_requests_workspace_candidate_idx").on(
      table.workspaceId,
      table.candidateId,
    ),
    index("document_requests_workspace_application_status_idx").on(
      table.workspaceId,
      table.applicationId,
      table.status,
    ),
    index("document_requests_document_idx").on(table.documentId),
    index("document_requests_package_idx").on(table.packageId),
    uniqueIndex("document_requests_workspace_effect_uidx").on(
      table.workspaceId,
      table.workflowEffectId,
    ),
  ],
);

export type Document = typeof documents.$inferSelect;
export type NewDocument = typeof documents.$inferInsert;
export type DocumentCategory = typeof documentCategories.$inferSelect;
export type DocumentVersion = typeof documentVersions.$inferSelect;
export type DocumentLegalHold = typeof documentLegalHolds.$inferSelect;
export type DocumentRequest = typeof documentRequests.$inferSelect;
export type NewDocumentRequest = typeof documentRequests.$inferInsert;
export type DocumentRequestPackage =
  typeof documentRequestPackages.$inferSelect;
export type NewDocumentRequestPackage =
  typeof documentRequestPackages.$inferInsert;

// Audit trail
export const activityEvents = pgTable(
  "activity_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    actorId: text("actor_id").references(() => user.id, {
      onDelete: "set null",
    }),
    entityType: activityEntityTypeEnum("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    // Flexible dot-delimited event name, e.g. application.created, stage.changed, note.added.
    type: text("type").notNull(),
    metadata: jsonb("metadata"),
    ...timestamps(),
  },
  (table) => [
    index("activity_events_workspace_created_at_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    index("activity_events_actor_idx").on(table.actorId),
    index("activity_events_entity_idx").on(table.entityType, table.entityId),
    index("activity_events_type_idx").on(table.workspaceId, table.type),
  ],
);

// Structured interview evaluations (scorecards)
export const scorecards = pgTable(
  "scorecards",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    stageId: uuid("stage_id").references(() => jobStages.id, {
      onDelete: "set null",
    }),
    stageName: text("stage_name"),
    // The interview this feedback is about. Null for stage-level scorecards.
    interviewId: uuid("interview_id").references(() => interviews.id, {
      onDelete: "set null",
    }),
    authorId: text("author_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    rating: scorecardRatingEnum("rating").notNull(),
    comment: text("comment"),
    // Per-criterion scores: [{ key?, label, rating?, score?, note? }].
    criteria: jsonb("criteria")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    // Rubric version the criteria keys belong to.
    rubricId: uuid("rubric_id").references(
      (): AnyPgColumn => evaluationRubrics.id,
      { onDelete: "set null" },
    ),
    ...timestamps(),
  },
  (table) => [
    // Application-backed scorecards are upserted per author and stage. A
    // candidate-only scorecard intentionally has no such uniqueness: it may
    // outlive a deleted application and multiple candidates share a workspace.
    uniqueIndex("scorecards_workspace_application_author_stage_uidx")
      .on(
        table.workspaceId,
        table.applicationId,
        table.authorId,
        sql`coalesce(${table.stageId}::text, '')`,
      )
      .where(
        sql`${table.applicationId} is not null and ${table.interviewId} is null`,
      ),
    // Interview feedback is one scorecard per author and interview.
    uniqueIndex("scorecards_workspace_application_author_interview_uidx")
      .on(
        table.workspaceId,
        table.applicationId,
        table.authorId,
        table.interviewId,
      )
      .where(
        sql`${table.applicationId} is not null and ${table.interviewId} is not null`,
      ),
    index("scorecards_interview_idx").on(table.interviewId),
    index("scorecards_workspace_idx").on(table.workspaceId),
    index("scorecards_candidate_created_at_idx").on(
      table.candidateId,
      table.createdAt,
    ),
    index("scorecards_application_idx").on(table.applicationId),
    index("scorecards_author_idx").on(table.authorId),
  ],
);

// Job offers — formal compensation offers extended to a candidate's
// application. At most one draft/sent offer is active per application;
// declined/withdrawn/accepted rows remain for history.
export const offers = pgTable(
  "offers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    status: offerStatusEnum("status").default("draft").notNull(),
    // Offered role title — may differ from the job posting title.
    title: text("title").notNull(),
    salaryAmount: integer("salary_amount"),
    currency: text("currency"),
    salaryPeriod: salaryPeriodEnum("salary_period"),
    equity: text("equity"),
    startDate: timestamp("start_date", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    notes: text("notes"),
    createdById: text("created_by_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    /** Stable idempotency identity for a create_offer workflow effect. */
    workflowEffectId: text("workflow_effect_id"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    // When the offer reached the candidate (draft -> sent).
    sentAt: timestamp("sent_at", { withTimezone: true }),
    // Where the decision came from: dashboard, api, portal, docuseal,
    // native_signature, reconciliation.
    decisionSource: text("decision_source"),
    // Decline reason: a short category code plus optional free text.
    declineReasonCode: text("decline_reason_code"),
    declineReason: text("decline_reason"),
    // The earlier offer this one replaces when an offer is re-issued.
    supersedesOfferId: uuid("supersedes_offer_id").references(
      (): AnyPgColumn => offers.id,
      { onDelete: "set null" },
    ),
    // Workspace document template the offer letter is rendered from. Null uses
    // the built-in letter.
    letterTemplateId: uuid("letter_template_id").references(
      () => workflowDocumentTemplates.id,
      { onDelete: "set null" },
    ),
    // Hash of the terms the current offer letter / signature request was
    // generated from. A letter whose hash differs from the live terms is stale.
    letterTermsHash: text("letter_terms_hash"),
    // Approval: who approved and which terms version they approved.
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    approvedById: text("approved_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    approvedTermsHash: text("approved_terms_hash"),
    // Candidate reminders and the recruiter's pre-expiry warning.
    lastReminderAt: timestamp("last_reminder_at", { withTimezone: true }),
    reminderCount: integer("reminder_count").default(0).notNull(),
    expiryWarningSentAt: timestamp("expiry_warning_sent_at", {
      withTimezone: true,
    }),
    // DocuSeal submission id (provider-neutral e-signature). Correlates the
    // inbound submission webhook back to the offer. Null for email-only offers.
    esignSubmissionId: text("esign_submission_id"),
    signatureEnvelopeRefId: uuid("signature_envelope_ref_id").references(
      () => signatureEnvelopes.id,
      { onDelete: "set null" },
    ),
    ...timestamps(),
  },
  (table) => [
    foreignKey({
      name: "offers_application_context_fk",
      columns: [
        table.workspaceId,
        table.applicationId,
        table.candidateId,
        table.jobId,
      ],
      foreignColumns: [
        applications.workspaceId,
        applications.id,
        applications.candidateId,
        applications.jobId,
      ],
    }).onDelete("cascade"),
    uniqueIndex("offers_application_active_uidx")
      .on(table.applicationId)
      .where(sql`${table.status} in ('draft', 'sent')`),
    index("offers_supersedes_idx").on(table.supersedesOfferId),
    index("offers_workspace_created_at_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    index("offers_application_idx").on(table.applicationId),
    index("offers_candidate_idx").on(table.candidateId),
    index("offers_workspace_status_idx").on(table.workspaceId, table.status),
    index("offers_workspace_signature_envelope_idx").on(
      table.workspaceId,
      table.signatureEnvelopeRefId,
    ),
    uniqueIndex("offers_workspace_workflow_effect_uidx").on(
      table.workspaceId,
      table.workflowEffectId,
    ),
  ],
);

/**
 * One approval round for an offer. A row is created when someone asks for the
 * offer to be approved and is resolved by an approver (approved or rejected) or
 * cancelled by the requester. The rows are the approval history.
 */
export const offerApprovals = pgTable(
  "offer_approvals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    offerId: uuid("offer_id")
      .notNull()
      .references(() => offers.id, { onDelete: "cascade" }),
    // pending | approved | rejected | cancelled
    status: text("status").default("pending").notNull(),
    requestedById: text("requested_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    requestNote: text("request_note"),
    decidedById: text("decided_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    decisionComment: text("decision_comment"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    // Hash of the offer terms that were put up for approval.
    termsHash: text("terms_hash").notNull(),
    ...timestamps(),
  },
  (table) => [
    index("offer_approvals_offer_idx").on(table.offerId, table.createdAt),
    index("offer_approvals_workspace_status_idx").on(
      table.workspaceId,
      table.status,
    ),
    uniqueIndex("offer_approvals_offer_pending_uidx")
      .on(table.offerId)
      .where(sql`${table.status} = 'pending'`),
    check(
      "offer_approvals_status_check",
      sql`${table.status} in ('pending', 'approved', 'rejected', 'cancelled')`,
    ),
  ],
);

export type Offer = typeof offers.$inferSelect;
export type OfferApproval = typeof offerApprovals.$inferSelect;
export type NewOffer = typeof offers.$inferInsert;

// Provider-independent signing domain. The provider's identifiers are stored
// for reconciliation, while Harly owns the lifecycle, recipients, evidence, and
// document relationships. This lets another provider be added without adding
// more provider-specific columns to documents or offers.
export const signatureEnvelopes = pgTable(
  "signature_envelopes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    provider: text("provider").default("docuseal").notNull(),
    providerEnvelopeId: text("provider_envelope_id").notNull(),
    kind: text("kind").default("document").notNull(),
    status: text("status").default("created").notNull(),
    // Kept as an indexed correlation field. The offer owns the FK to avoid a
    // circular Drizzle initializer between offers and signature envelopes.
    offerId: uuid("offer_id"),
    subject: text("subject"),
    // Stable workflow effect identity for idempotent signature invitations.
    workflowEffectId: text("workflow_effect_id"),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    declinedAt: timestamp("declined_at", { withTimezone: true }),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    lastEventAt: timestamp("last_event_at", { withTimezone: true }),
    lastEventKey: text("last_event_key"),
    lastReconciledAt: timestamp("last_reconciled_at", { withTimezone: true }),
    nextReconcileAt: timestamp("next_reconcile_at", { withTimezone: true }),
    reconcileLockedUntil: timestamp("reconcile_locked_until", {
      withTimezone: true,
    }),
    reconcileAttempts: integer("reconcile_attempts").default(0).notNull(),
    reconcileError: text("reconcile_error"),
    // Belt-and-suspenders copy of the FieldPlacement[] the signer actually
    // saw, taken from documents.fieldsSnapshot at envelope-creation time —
    // keeps the audit trail self-contained on the envelope even if the
    // document's snapshot is later overwritten by a new send cycle.
    fieldsSnapshot: jsonb("fields_snapshot"),
    // Sender message shown on the signer page and in the invitation email.
    message: text("message"),
    // Per-send link lifetime (days, counted from when each signer is invited).
    // Null falls back to the workspace default.
    expirationDays: integer("expiration_days"),
    voidReason: text("void_reason"),
    // The document this envelope was created for. Kept on the envelope (no FK)
    // so voided/declined/expired links can still name the document after the
    // document has been reset for a new send.
    documentId: uuid("document_id"),
    documentName: text("document_name"),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("signature_envelopes_workspace_provider_id_idx").on(
      table.workspaceId,
      table.provider,
      table.providerEnvelopeId,
    ),
    uniqueIndex("signature_envelopes_workspace_effect_uidx").on(
      table.workspaceId,
      table.workflowEffectId,
    ),
    index("signature_envelopes_workspace_status_idx").on(
      table.workspaceId,
      table.status,
    ),
    index("signature_envelopes_workspace_offer_idx").on(
      table.workspaceId,
      table.offerId,
    ),
    index("signature_envelopes_reconcile_idx").on(
      table.workspaceId,
      table.status,
      table.nextReconcileAt,
    ),
  ],
);

export const signatureRecipients = pgTable(
  "signature_recipients",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    envelopeId: uuid("envelope_id")
      .notNull()
      .references(() => signatureEnvelopes.id, { onDelete: "cascade" }),
    providerRecipientId: text("provider_recipient_id").notNull(),
    role: text("role").default("signer").notNull(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    routingOrder: integer("routing_order").default(1).notNull(),
    clientUserId: text("client_user_id"),
    // Provider hosted signing URL for this recipient (DocuSeal embed_src /
    // `${url}/s/{slug}`). Lets the portal redirect the candidate to sign without
    // a second provider round-trip. Null for remote (email-driven) signers.
    signingUrl: text("signing_url"),
    linkExpiresAt: timestamp("link_expires_at", { withTimezone: true }),
    status: text("status").default("created").notNull(),
    signedAt: timestamp("signed_at", { withTimezone: true }),
    declinedAt: timestamp("declined_at", { withTimezone: true }),
    declinedReason: text("declined_reason"),
    // When this signer's link was issued (expiry and reminders count from here).
    invitedAt: timestamp("invited_at", { withTimezone: true }),
    // First time the signer opened their link.
    viewedAt: timestamp("viewed_at", { withTimezone: true }),
    // Server-stamped e-sign consent (never client supplied) and the version of
    // the disclosure text that was shown.
    consentAt: timestamp("consent_at", { withTimezone: true }),
    consentVersion: text("consent_version"),
    reminderCount: integer("reminder_count").default(0).notNull(),
    lastReminderAt: timestamp("last_reminder_at", { withTimezone: true }),
    // Hashes of earlier links for this signer. Reminders issue a fresh link
    // but earlier emails keep working until the signer finishes or it expires.
    previousTokenHashes: text("previous_token_hashes")
      .array()
      .default(sql`'{}'::text[]`)
      .notNull(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("signature_recipients_envelope_provider_id_idx").on(
      table.envelopeId,
      table.providerRecipientId,
    ),
    index("signature_recipients_previous_tokens_idx").using(
      "gin",
      table.previousTokenHashes,
    ),
    index("signature_recipients_workspace_envelope_idx").on(
      table.workspaceId,
      table.envelopeId,
    ),
  ],
);

export const signatureEvents = pgTable(
  "signature_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    envelopeId: uuid("envelope_id")
      .notNull()
      .references(() => signatureEnvelopes.id, { onDelete: "cascade" }),
    eventKey: text("event_key").notNull(),
    eventType: text("event_type").notNull(),
    generatedAt: timestamp("generated_at", { withTimezone: true }),
    retryCount: integer("retry_count"),
    payload: jsonb("payload").notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    processingError: text("processing_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("signature_events_workspace_key_idx").on(
      table.workspaceId,
      table.eventKey,
    ),
    index("signature_events_workspace_envelope_idx").on(
      table.workspaceId,
      table.envelopeId,
    ),
  ],
);

export const signatureArtifacts = pgTable(
  "signature_artifacts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    envelopeId: uuid("envelope_id")
      .notNull()
      .references(() => signatureEnvelopes.id, { onDelete: "cascade" }),
    documentId: uuid("document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    documentVersionId: uuid("document_version_id").references(
      () => documentVersions.id,
      { onDelete: "set null" },
    ),
    kind: text("kind").notNull(),
    storageKey: text("storage_key").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    checksum: text("checksum").notNull(),
    certificateVersion: integer("certificate_version"),
    metadata: jsonb("metadata")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("signature_artifacts_envelope_kind_idx").on(
      table.envelopeId,
      table.kind,
    ),
    index("signature_artifacts_workspace_envelope_idx").on(
      table.workspaceId,
      table.envelopeId,
    ),
  ],
);

export type SignatureEnvelope = typeof signatureEnvelopes.$inferSelect;
export type SignatureRecipient = typeof signatureRecipients.$inferSelect;
export type SignatureEvent = typeof signatureEvents.$inferSelect;
export type SignatureArtifact = typeof signatureArtifacts.$inferSelect;

// Private, reusable signature images. ownerId intentionally has no foreign key:
// dashboard users and portal candidates are different identity tables.
//
// `kind` distinguishes the two representations: "png" rows are the legacy
// raster capture (storage holds PNG bytes); "vector" rows hold a pdf.js-style
// compressed outline as a base64 deflate payload (storage holds that ASCII
// payload, mimeType text/plain). Readers must branch on `kind` — never assume
// storage bytes are a PNG. Delete path is identical for both (drop the row +
// delete the storage file).
export const savedSignatures = pgTable(
  "saved_signatures",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    ownerType: text("owner_type").notNull(),
    ownerId: text("owner_id").notNull(),
    kind: text("kind").default("png").notNull(),
    storageKey: text("storage_key").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    checksum: text("checksum").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("saved_signatures_workspace_owner_idx").on(
      table.workspaceId,
      table.ownerType,
      table.ownerId,
    ),
  ],
);

export const nativeSignatureOtpChallenges = pgTable(
  "native_signature_otp_challenges",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    recipientId: uuid("recipient_id")
      .notNull()
      .references(() => signatureRecipients.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    attempts: integer("attempts").default(0).notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("native_signature_otp_recipient_idx").on(table.recipientId),
    index("native_signature_otp_expiry_idx").on(table.expiresAt),
  ],
);

export const signatureEvidenceEvents = pgTable(
  "signature_evidence_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    envelopeId: uuid("envelope_id")
      .notNull()
      .references(() => signatureEnvelopes.id, { onDelete: "cascade" }),
    recipientId: uuid("recipient_id").references(() => signatureRecipients.id, {
      onDelete: "set null",
    }),
    eventType: text("event_type").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    payload: jsonb("payload")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    previousHash: text("previous_hash"),
    currentHash: text("current_hash").notNull(),
    retentionExpiresAt: timestamp("retention_expires_at", {
      withTimezone: true,
    }),
    legalHold: boolean("legal_hold").default(false).notNull(),
    redactedAt: timestamp("redacted_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("signature_evidence_event_hash_idx").on(table.currentHash),
    index("signature_evidence_workspace_envelope_idx").on(
      table.workspaceId,
      table.envelopeId,
      table.occurredAt,
    ),
  ],
);

export type SavedSignature = typeof savedSignatures.$inferSelect;
export type NativeSignatureOtpChallenge =
  typeof nativeSignatureOtpChallenges.$inferSelect;
export type SignatureEvidenceEvent =
  typeof signatureEvidenceEvents.$inferSelect;

/** Durable queue for outbound candidate communications. Workers may retry a
 * pending row safely; application mutations never depend on a dropped promise. */
export const emailOutbox = pgTable(
  "email_outbox",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    payload: jsonb("payload").notNull(),
    status: text("status").default("pending").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    lastError: text("last_error"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedBy: text("locked_by"),
    dedupeKey: text("dedupe_key")
      .default(sql`'legacy:' || gen_random_uuid()::text`)
      .notNull(),
    providerMessageId: text("provider_message_id"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    /**
     * Earliest time the row may be sent. Null sends as soon as a worker claims
     * it. A deferred row stays `pending` and cancellable until this time.
     */
    sendAt: timestamp("send_at", { withTimezone: true }),
    actorId: text("actor_id").references(() => user.id, {
      onDelete: "set null",
    }),
    // Who the message is about, for the communication log. Plain ids without a
    // foreign key: a row may be queued about a record that is being deleted,
    // and enqueueing must not fail for it. Erasure removes the rows.
    candidateId: uuid("candidate_id"),
    applicationId: uuid("application_id"),
    ...timestamps(),
  },
  (table) => [
    // Partial: rows written before 0.7.0 carry no candidate.
    index("email_outbox_candidate_idx")
      .on(table.workspaceId, table.candidateId, table.createdAt)
      .where(sql`${table.candidateId} is not null`),
    index("email_outbox_workspace_status_retry_idx").on(
      table.workspaceId,
      table.status,
      table.nextRetryAt,
    ),
    uniqueIndex("email_outbox_workspace_dedupe_uidx").on(
      table.workspaceId,
      table.dedupeKey,
    ),
  ],
);

/** Operational history only: no job payloads. `status` is one of
 * `succeeded | failed | skipped`; `error` holds a short, sanitized message for
 * failed runs (legacy rows may carry `success` and a null error). */
export const cronRuns = pgTable(
  "cron_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    job: text("job").notNull(),
    runId: uuid("run_id").notNull(),
    status: text("status").notNull(),
    durationMs: integer("duration_ms").notNull(),
    counters: jsonb("counters")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("cron_runs_run_id_uidx").on(table.runId),
    index("cron_runs_job_created_idx").on(table.job, table.createdAt),
  ],
);

/**
 * Instance-wide updater state (a single row). The web app never touches
 * Docker: it records what the release channel offers and when the host-side
 * updater (`harly updater run`) last polled, and the updater does the work.
 */
export const instanceUpdateState = pgTable(
  "instance_update_state",
  {
    id: integer("id").default(1).primaryKey(),
    latestVersion: text("latest_version"),
    latestNotesUrl: text("latest_notes_url"),
    // Short plain-text excerpt of the release notes. Rendered as text, never HTML.
    latestNotesSummary: text("latest_notes_summary"),
    latestCheckedAt: timestamp("latest_checked_at", { withTimezone: true }),
    latestCheckError: text("latest_check_error"),
    updaterLastSeenAt: timestamp("updater_last_seen_at", { withTimezone: true }),
    updaterVersion: text("updater_version"),
    ...timestamps(),
  },
  (table) => [
    check("instance_update_state_singleton_check", sql`${table.id} = 1`),
  ],
);

/**
 * Per-workspace auto-update policy. `days` are ISO weekdays (1 = Monday …
 * 7 = Sunday); the window runs from `startHour` (inclusive) to `endHour`
 * (exclusive) in `timezone` and may cross midnight.
 */
export const workspaceUpdateSettings = pgTable(
  "workspace_update_settings",
  {
    organizationId: text("organization_id")
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    autoUpdateEnabled: boolean("auto_update_enabled").default(false).notNull(),
    // 'patch' installs x.y.Z releases only; 'minor' also installs x.Y.0.
    autoUpdateLevel: text("auto_update_level").default("patch").notNull(),
    windowDays: integer("window_days")
      .array()
      .default(sql`'{1,2,3,4,5}'::integer[]`)
      .notNull(),
    windowStartHour: integer("window_start_hour").default(2).notNull(),
    windowEndHour: integer("window_end_hour").default(5).notNull(),
    windowTimezone: text("window_timezone").default("UTC").notNull(),
    updatedBy: text("updated_by").references(() => user.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (table) => [
    check(
      "workspace_update_settings_level_check",
      sql`${table.autoUpdateLevel} in ('patch', 'minor')`,
    ),
    check(
      "workspace_update_settings_hours_check",
      sql`${table.windowStartHour} between 0 and 23 and ${table.windowEndHour} between 0 and 23 and ${table.windowStartHour} <> ${table.windowEndHour}`,
    ),
  ],
);

/**
 * One row per requested update. The web app inserts `pending` rows; the
 * host-side updater claims one, reports progress, and finishes it. At most one
 * request may be active at a time (partial unique index).
 */
export const updateRequests = pgTable(
  "update_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    requestedBy: text("requested_by").references(() => user.id, {
      onDelete: "set null",
    }),
    trigger: text("trigger").default("manual").notNull(),
    fromVersion: text("from_version").notNull(),
    targetVersion: text("target_version").notNull(),
    status: text("status").default("pending").notNull(),
    // Short human-readable progress / failure line. Never a secret.
    message: text("message"),
    logTail: text("log_tail"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    check(
      "update_requests_status_check",
      sql`${table.status} in ('pending', 'claimed', 'running', 'succeeded', 'failed', 'rolled_back', 'cancelled')`,
    ),
    check(
      "update_requests_trigger_check",
      sql`${table.trigger} in ('manual', 'auto')`,
    ),
    uniqueIndex("update_requests_one_active_uidx")
      .on(sql`(true)`)
      .where(sql`${table.status} in ('pending', 'claimed', 'running')`),
    index("update_requests_org_created_idx").on(
      table.organizationId,
      table.createdAt,
    ),
  ],
);

export type InstanceUpdateState = typeof instanceUpdateState.$inferSelect;
export type WorkspaceUpdateSettings = typeof workspaceUpdateSettings.$inferSelect;
export type UpdateRequest = typeof updateRequests.$inferSelect;

export type EmailOutbox = typeof emailOutbox.$inferSelect;
export type NewEmailOutbox = typeof emailOutbox.$inferInsert;

/** Durable domain-event queue. Realtime delivery is intentionally separate:
 * SSE notifications are ephemeral, while these rows support retries for
 * integrations, automations, and other durable consumers. */
export const domainEventOutbox = pgTable(
  "domain_event_outbox",
  {
    id: bigint("id", { mode: "number" })
      .generatedAlwaysAsIdentity()
      .primaryKey(),
    eventId: uuid("event_id").defaultRandom().notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    eventName: text("event_name").notNull(),
    eventVersion: integer("event_version").notNull(),
    schemaVersion: integer("schema_version").notNull(),
    aggregateType: text("aggregate_type"),
    aggregateId: text("aggregate_id"),
    actorId: text("actor_id").references(() => user.id, {
      onDelete: "set null",
    }),
    payload: jsonb("payload").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    attempts: integer("attempts").default(0).notNull(),
    lastError: text("last_error"),
    // Durable consumer checkpoint for workflow dispatch. Realtime publication
    // and automation dispatch are independent consumers of this event log.
    automationsDispatchedAt: timestamp("automations_dispatched_at", {
      withTimezone: true,
    }),
    automationAttempts: integer("automation_attempts").default(0).notNull(),
    automationLastError: text("automation_last_error"),
    automationParentRunId: uuid("automation_parent_run_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("domain_event_outbox_workspace_created_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    index("domain_event_outbox_workspace_event_id_idx").on(
      table.workspaceId,
      table.eventName,
      table.id,
    ),
    index("domain_event_outbox_pending_idx").on(
      table.publishedAt,
      table.createdAt,
    ),
    index("domain_event_outbox_automations_pending_idx").on(
      table.automationsDispatchedAt,
      table.createdAt,
    ),
  ],
);

export type DomainEventOutbox = typeof domainEventOutbox.$inferSelect;
export type NewDomainEventOutbox = typeof domainEventOutbox.$inferInsert;

// Reusable outbound email templates with {{variable}} placeholders.
// Workspace catalog of rejection reasons. `code` is the stable key stored on
// `applications.rejection_reason_code`; renaming changes only `label`, and
// archiving hides a reason from new rejections without touching history.
// Default reasons are seeded lazily per workspace (see
// apps/web/src/features/rejection-reasons).
export const rejectionReasons = pgTable(
  "rejection_reasons",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    label: text("label").notNull(),
    position: integer("position").default(0).notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("rejection_reasons_workspace_code_idx").on(
      table.workspaceId,
      table.code,
    ),
    index("rejection_reasons_workspace_position_idx").on(
      table.workspaceId,
      table.position,
    ),
  ],
);

export type RejectionReason = typeof rejectionReasons.$inferSelect;
export type NewRejectionReason = typeof rejectionReasons.$inferInsert;

export const emailTemplates = pgTable(
  "email_templates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type", {
      enum: [
        "general",
        "interview_invite",
        "rejection",
        "offer",
        "screening",
        "stage_change",
      ],
    })
      .notNull()
      .default("general"),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    // When true, this template replaces the hardcoded system email for its
    // `type` (reject/stage-change/offer/interview). At most one active
    // template per (workspaceId, type), enforced by the partial unique index
    // below as well as the action transaction.
    isActive: boolean("is_active").default(false).notNull(),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("email_templates_workspace_name_idx").on(
      table.workspaceId,
      sql`lower(${table.name})`,
    ),
    index("email_templates_workspace_updated_idx").on(
      table.workspaceId,
      table.updatedAt,
    ),
    index("email_templates_workspace_type_active_idx").on(
      table.workspaceId,
      table.type,
      table.isActive,
    ),
    uniqueIndex("email_templates_one_active_type_idx")
      .on(table.workspaceId, table.type)
      .where(sql`${table.isActive} = true`),
  ],
);

export type EmailTemplate = typeof emailTemplates.$inferSelect;
export type NewEmailTemplate = typeof emailTemplates.$inferInsert;

/**
 * Other-language versions of a template. The template row itself is the
 * workspace default; a candidate whose email language has a variant receives
 * it instead.
 */
export const emailTemplateVariants = pgTable(
  "email_template_variants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    templateId: uuid("template_id")
      .notNull()
      .references(() => emailTemplates.id, { onDelete: "cascade" }),
    locale: text("locale").notNull(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("email_template_variants_template_locale_idx").on(
      table.templateId,
      table.locale,
    ),
    index("email_template_variants_workspace_idx").on(table.workspaceId),
  ],
);

export type EmailTemplateVariant = typeof emailTemplateVariants.$inferSelect;

/** Previous content of a template (or one of its variants), kept for restore. */
export const emailTemplateVersions = pgTable(
  "email_template_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    templateId: uuid("template_id")
      .notNull()
      .references(() => emailTemplates.id, { onDelete: "cascade" }),
    /** Null for the template's default content, a locale code for a variant. */
    locale: text("locale"),
    name: text("name").notNull(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    savedById: text("saved_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("email_template_versions_template_created_idx").on(
      table.templateId,
      table.createdAt,
    ),
  ],
);

export type EmailTemplateVersion = typeof emailTemplateVersions.$inferSelect;

/**
 * Addresses a workspace must not email. `bounce` and `complaint` entries block
 * every send; `unsubscribe` entries block bulk and automated mail only, so a
 * candidate who opted out of mass mail still receives their interview invite.
 */
export const emailSuppressions = pgTable(
  "email_suppressions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** Lowercased address. */
    email: text("email").notNull(),
    reason: text("reason", {
      enum: ["bounce", "complaint", "unsubscribe", "manual"],
    }).notNull(),
    detail: text("detail"),
    outboxId: uuid("outbox_id"),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("email_suppressions_workspace_email_idx").on(
      table.workspaceId,
      table.email,
    ),
  ],
);

export type EmailSuppression = typeof emailSuppressions.$inferSelect;

// Reusable document templates for Automations v2. The body is sanitized by
// the document-template service before it is stored; the runtime snapshots
// the selected content into the generated PDF, so later edits cannot change
// an already-created document.
export const workflowDocumentTemplates = pgTable(
  "workflow_document_templates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    format: text("format").default("rich_text").notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    updatedById: text("updated_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("workflow_document_templates_workspace_name_idx").on(
      table.workspaceId,
      sql`lower(${table.name})`,
    ),
    index("workflow_document_templates_workspace_updated_idx").on(
      table.workspaceId,
      table.updatedAt,
    ),
    index("workflow_document_templates_workspace_active_idx").on(
      table.workspaceId,
      table.archivedAt,
    ),
  ],
);

export type WorkflowDocumentTemplate =
  typeof workflowDocumentTemplates.$inferSelect;
export type NewWorkflowDocumentTemplate =
  typeof workflowDocumentTemplates.$inferInsert;

// In-app notifications (mentions, and later: assignments, interviews, …)
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // Recipient.
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    actorId: text("actor_id").references(() => user.id, {
      onDelete: "set null",
    }),
    // Dot-delimited kind, e.g. note.mentioned.
    type: text("type").notNull(),
    title: text("title").notNull(),
    body: text("body"),
    // In-app destination, e.g. /dashboard/candidates/<id>.
    href: text("href"),
    metadata: jsonb("metadata"),
    // Stable event key used to make retried domain notifications idempotent.
    dedupeKey: text("dedupe_key"),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("notifications_user_read_created_idx").on(
      table.userId,
      table.readAt,
      table.createdAt,
    ),
    // One person's notices, newest first.
    index("notifications_user_recent_idx").on(
      table.workspaceId,
      table.userId,
      table.createdAt.desc().nullsFirst(),
      table.id.desc().nullsFirst(),
    ),
    index("notifications_workspace_idx").on(table.workspaceId),
    uniqueIndex("notifications_workspace_user_dedupe_idx").on(
      table.workspaceId,
      table.userId,
      table.dedupeKey,
    ),
  ],
);

export type Notification = typeof notifications.$inferSelect;
export type NewNotification = typeof notifications.$inferInsert;

/**
 * A member's saved filter set for the candidates directory or the pipeline.
 * Both screens keep their filters in the URL, so a view is just a name, the
 * screen it belongs to and the query string. Per user: a view is applied
 * through the viewer's own permissions and role scope, never shared.
 */
export const savedViews = pgTable(
  "saved_views",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // "candidates", "pipeline", "tasks" or "pool".
    surface: text("surface").notNull(),
    name: text("name").notNull(),
    // The URL query string without the leading "?".
    query: text("query").notNull(),
    // NULL = private to its author.
    visibility: text("visibility").$type<"private" | "workspace">(),
    ...timestamps(),
  },
  (table) => [
    check(
      "saved_views_visibility_check",
      sql`${table.visibility} in ('private', 'workspace')`,
    ),
    uniqueIndex("saved_views_user_surface_name_uidx").on(
      table.workspaceId,
      table.userId,
      table.surface,
      sql`lower(${table.name})`,
    ),
    index("saved_views_user_idx").on(
      table.workspaceId,
      table.userId,
      table.surface,
    ),
  ],
);

export type SavedView = typeof savedViews.$inferSelect;
export type NewSavedView = typeof savedViews.$inferInsert;

// Versioned, recruiter-approved evaluation rubric. AI and deterministic rules
// are both consumers of this neutral contract.
export const evaluationRubrics = pgTable(
  "evaluation_rubrics",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    status: text("status").default("draft").notNull(),
    // Immutable snapshot of the rubric metadata and weights.
    configHash: text("config_hash").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    // Change note written on publish.
    note: text("note"),
    publishedById: text("published_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    // The version this one was drafted from.
    basedOnId: uuid("based_on_id").references(
      (): AnyPgColumn => evaluationRubrics.id,
      { onDelete: "set null" },
    ),
    // Show the public criteria to candidates. NULL = no.
    publishCriteria: boolean("publish_criteria"),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("evaluation_rubrics_workspace_job_version_idx").on(
      table.workspaceId,
      table.jobId,
      table.version,
    ),
    uniqueIndex("evaluation_rubrics_workspace_job_hash_idx").on(
      table.workspaceId,
      table.jobId,
      table.configHash,
    ),
    index("evaluation_rubrics_workspace_job_status_idx").on(
      table.workspaceId,
      table.jobId,
      table.status,
    ),
  ],
);

export const evaluationCriteria = pgTable(
  "evaluation_criteria",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    rubricId: uuid("rubric_id")
      .notNull()
      .references(() => evaluationRubrics.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    label: text("label").notNull(),
    type: text("type").notNull(),
    importance: text("importance").default("preferred").notNull(),
    weight: integer("weight").notNull(),
    // Phase 2 governance (§2.3, §3.4): gate semantics belong to the published
    // rubric rows, not just the JSON snapshot — a knockout/exclusion must
    // survive the normalized read path.
    isKnockout: boolean("is_knockout").default(false).notNull(),
    excluded: boolean("excluded").default(false).notNull(),
    sourceProvenance: jsonb("source_provenance"),
    aliases: jsonb("aliases")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    minimumValue: integer("minimum_value"),
    // Private guidance for evaluators and the model. Never shown to candidates.
    description: text("description"),
    isPrivate: boolean("is_private"),
    position: integer("position"),
    // NULL = both.
    assessedIn: text("assessed_in").$type<
      "application" | "interview" | "both"
    >(),
    // Rating anchors, keyed by score.
    anchors: jsonb("anchors").$type<Record<string, string>>(),
    // `application_questions.key` that answers this criterion.
    questionKey: text("question_key"),
    ...timestamps(),
  },
  (table) => [
    check(
      "evaluation_criteria_assessed_in_check",
      sql`${table.assessedIn} in ('application', 'interview', 'both')`,
    ),
    uniqueIndex("evaluation_criteria_rubric_key_idx").on(
      table.rubricId,
      table.key,
    ),
    index("evaluation_criteria_rubric_idx").on(table.rubricId),
  ],
);

// Candidate-vs-job evaluations. The legacy table name is retained for a
// backwards-compatible rollout; the source/engine fields make the contract
// explicitly neutral to AI.
export const aiEvaluations = pgTable(
  "ai_evaluations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    rubricId: uuid("rubric_id").references(() => evaluationRubrics.id, {
      onDelete: "set null",
    }),
    engine: text("engine").default("harly").notNull(),
    engineVersion: text("engine_version").default("legacy").notNull(),
    rubricVersion: text("rubric_version").default("legacy").notNull(),
    inputHash: text("input_hash"),
    outputHash: text("output_hash"),
    evidenceCoverage: integer("evidence_coverage"),
    confidence: integer("confidence"),
    requiresHumanReview: boolean("requires_human_review")
      .default(true)
      .notNull(),
    evaluationStatus: text("evaluation_status").default("completed").notNull(),
    rubricSnapshot: jsonb("rubric_snapshot"),
    // Versioned deterministic-evaluation inputs retained for replay and audit.
    candidateFactsSnapshot: jsonb("candidate_facts_snapshot"),
    skillProfilesSnapshot: jsonb("skill_profiles_snapshot"),
    // Full-fidelity evaluation trace (Audit doc §17.3, short-term): version
    // metadata + per-criterion details, so any historical score stays
    // replayable and auditable without re-running the engine.
    evaluationMetadataSnapshot: jsonb("evaluation_metadata_snapshot"),
    criterionDetailsSnapshot: jsonb("criterion_details_snapshot"),
    // Phase 5 (§13): top quantified achievements for recruiter comprehension.
    // Display-only enrichment — never an input to scoring.
    impactHighlightsSnapshot: jsonb("impact_highlights_snapshot"),
    // Evaluation engine: "ai" for provider-backed scoring, "rules" for the
    // deterministic, explainable Harly Algorithm.
    source: text("source").default("ai").notNull(),
    provider: text("provider").notNull(),
    modelId: text("model_id").notNull(),
    // NULL when coverage is below the floor: there is no score, not a low one.
    score: integer("score"),
    recommendation: aiRecommendationEnum("recommendation").notNull(),
    summary: text("summary").notNull(),
    // string[]
    strengths: jsonb("strengths")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    // string[]
    gaps: jsonb("gaps")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    // [{ label, score (0-100), evidence }]
    criteria: jsonb("criteria")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    // True when the evaluation had resume text available (not just profile fields).
    usedResume: boolean("used_resume").default(false).notNull(),
    generatedById: text("generated_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    // Suspicious content found in the inputs. Quotes candidate text.
    inputWarnings:
      jsonb("input_warnings").$type<
        { kind: string; excerpt: string; source: string }[]
      >(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewedById: text("reviewed_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    // Recomputed by the server from the effective verdicts.
    reviewedScore: integer("reviewed_score"),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("ai_evaluations_workspace_application_idx").on(
      table.workspaceId,
      table.applicationId,
    ),
    index("ai_evaluations_candidate_idx").on(table.candidateId),
    index("ai_evaluations_workspace_idx").on(table.workspaceId),
    index("ai_evaluations_job_idx").on(table.jobId),
    check(
      "ai_evaluations_reviewed_score_check",
      sql`${table.reviewedScore} between 0 and 100`,
    ),
  ],
);

/**
 * Immutable prior versions of the current application evaluation.
 * `ai_evaluations` remains the compatibility/current-row read model, while
 * this append-only table prevents a regenerated score or a new resume from
 * erasing the evidence that produced the previous result.
 */
export const aiEvaluationRevisions = pgTable(
  "ai_evaluation_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    evaluationId: uuid("evaluation_id")
      .notNull()
      .references(() => aiEvaluations.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    snapshot: jsonb("snapshot").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("ai_evaluation_revisions_evaluation_revision_idx").on(
      table.evaluationId,
      table.revision,
    ),
    index("ai_evaluation_revisions_workspace_application_idx").on(
      table.workspaceId,
      table.applicationId,
      table.createdAt,
    ),
  ],
);

export const evaluationCriterionResults = pgTable(
  "evaluation_criterion_results",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    evaluationId: uuid("evaluation_id")
      .notNull()
      .references(() => aiEvaluations.id, { onDelete: "cascade" }),
    criterionKey: text("criterion_key").notNull(),
    label: text("label").notNull(),
    status: text("status").notNull(),
    score: integer("score"),
    weight: integer("weight"),
    evidence: text("evidence"),
    evidenceSource: text("evidence_source"),
    confidence: integer("confidence"),
    missingReason: text("missing_reason"),
    // Whether the quoted evidence was found in the material. NULL = not checked.
    quoteVerified: boolean("quote_verified"),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("evaluation_criterion_results_evaluation_key_idx").on(
      table.evaluationId,
      table.criterionKey,
    ),
    index("evaluation_criterion_results_evaluation_idx").on(table.evaluationId),
  ],
);

// Durable evaluation work queue. Application writes enqueue work; workers may
// claim/retry it without relying on an in-process promise surviving a restart.
export const evaluationJobs = pgTable(
  "evaluation_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    status: text("status").default("pending").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    lastError: text("last_error"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedBy: text("locked_by"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    dedupeKey: text("dedupe_key").notNull(),
    // Set when the job belongs to a re-evaluation run.
    runId: uuid("run_id"),
    ...timestamps(),
  },
  (table) => [
    foreignKey({
      name: "evaluation_jobs_run_fk",
      columns: [table.workspaceId, table.runId],
      foreignColumns: [evaluationRuns.workspaceId, evaluationRuns.id],
    }).onDelete("cascade"),
    index("evaluation_jobs_run_idx")
      .on(table.runId, table.status)
      .where(sql`${table.runId} is not null`),
    uniqueIndex("evaluation_jobs_workspace_dedupe_idx").on(
      table.workspaceId,
      table.dedupeKey,
    ),
    index("evaluation_jobs_due_idx").on(
      table.status,
      table.nextRetryAt,
      table.lockedAt,
    ),
    index("evaluation_jobs_workspace_status_idx").on(
      table.workspaceId,
      table.status,
    ),
    index("evaluation_jobs_job_idx").on(table.jobId),
    index("evaluation_jobs_candidate_idx").on(table.candidateId),
    index("evaluation_jobs_application_idx").on(table.applicationId),
  ],
);

// Embedding vector for a candidate's combined profile text (resume + skills +
// headline). Powers semantic candidate-to-job matching across the whole
// workspace, not just active applicants. Plain jsonb float array — no pgvector
// extension required, since self-hosted deployments can't assume it's installed.
export const candidateEmbeddings = pgTable(
  "candidate_embeddings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    model: text("model").notNull(),
    // number[]
    embedding: jsonb("embedding").notNull(),
    // sha256 of the source text — skip re-embedding when nothing changed.
    sourceHash: text("source_hash").notNull(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("candidate_embeddings_workspace_candidate_idx").on(
      table.workspaceId,
      table.candidateId,
    ),
    index("candidate_embeddings_workspace_idx").on(table.workspaceId),
  ],
);

// Embedding vector for a job's combined text (title + description + requirements + keywords).
export const jobEmbeddings = pgTable(
  "job_embeddings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    model: text("model").notNull(),
    // number[]
    embedding: jsonb("embedding").notNull(),
    sourceHash: text("source_hash").notNull(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("job_embeddings_workspace_job_idx").on(
      table.workspaceId,
      table.jobId,
    ),
    index("job_embeddings_workspace_idx").on(table.workspaceId),
  ],
);

// Candidate pairs a recruiter confirmed are different people. The duplicate
// detector never suggests a dismissed pair again. The pair is stored once,
// ordered (candidate_a_id < candidate_b_id) so either side finds it. Undoing
// the decision deletes the row.
export const candidateDuplicateDismissals = pgTable(
  "candidate_duplicate_dismissals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    candidateAId: uuid("candidate_a_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    candidateBId: uuid("candidate_b_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    dismissedById: text("dismissed_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("candidate_duplicate_dismissals_pair_uidx").on(
      table.workspaceId,
      table.candidateAId,
      table.candidateBId,
    ),
    index("candidate_duplicate_dismissals_b_idx").on(
      table.workspaceId,
      table.candidateBId,
    ),
    check(
      "candidate_duplicate_dismissals_order_check",
      sql`${table.candidateAId} < ${table.candidateBId}`,
    ),
  ],
);

// Candidate tags
export const candidateTags = pgTable(
  "candidate_tags",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    workflowEffectId: text("workflow_effect_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("candidate_tags_candidate_label_idx").on(
      table.candidateId,
      sql`lower(${table.label})`,
    ),
    index("candidate_tags_workspace_idx").on(table.workspaceId),
    index("candidate_tags_candidate_idx").on(table.candidateId),
    index("candidate_tags_label_idx").on(
      table.workspaceId,
      sql`lower(${table.label})`,
    ),
    index("candidate_tags_workspace_label_candidate_idx").on(
      table.workspaceId,
      sql`lower(${table.label})`,
      table.candidateId,
    ),
    uniqueIndex("candidate_tags_workflow_effect_uidx").on(
      table.workflowEffectId,
    ),
  ],
);

// Candidate referrals — internal "so-and-so recommends this candidate"
// records, distinct from poolEntries (talent-pool membership): a referral
// can exist for a candidate who isn't in the pool at all, credits a specific
// referrer (who may differ from whoever logged it), and can be flagged
// "featured" to highlight a standout recommendation.
export const candidateReferrals = pgTable(
  "candidate_referrals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    // Nullable: a referral can exist before any requisition. CASCADE (not SET
    // NULL): if the job is deleted, only the job-specific referral row goes
    // with it — SET NULL would let two job-scoped referrals from the same
    // referrer collapse onto the same "no job" identity and collide with the
    // unique index below, blocking the job deletion. General (no-job)
    // referrals never reference a job either way. In practice job hard-delete
    // (permanentlyDeleteJob) removes job-scoped referrals explicitly first
    // (with full event/webhook emission) — this cascade is a backstop.
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "cascade" }),
    // Who is credited with the referral (e.g. "Jane from Sales"). Not
    // necessarily the person who submitted the form.
    referredById: text("referred_by_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    // Who actually performed the action (always the authenticated actor).
    // Used as actorId in events/webhooks/audit logs — never referredById.
    createdById: text("created_by_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    note: text("note"),
    featured: boolean("featured").default(false).notNull(),
    featuredById: text("featured_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    featuredAt: timestamp("featured_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    // Same referrer can't double-refer the same candidate for the same job.
    // jobId coalesced to a sentinel so the "no job" case is deduped too
    // (NULL <> NULL in a plain unique index).
    uniqueIndex("candidate_referrals_candidate_referrer_job_uidx").on(
      table.candidateId,
      table.referredById,
      sql`coalesce(${table.jobId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
    index("candidate_referrals_workspace_idx").on(table.workspaceId),
    index("candidate_referrals_candidate_idx").on(table.candidateId),
    index("candidate_referrals_job_idx").on(table.jobId),
  ],
);

// Candidate pool — tracks which candidates are in the talent pool and why
export const poolEntries = pgTable(
  "pool_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    reason: text("reason"),
    source: poolEntrySourceEnum("source").default("applied").notNull(),
    addedById: text("added_by_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    addedAt: timestamp("added_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("pool_entries_active_workspace_candidate_idx")
      .on(table.workspaceId, table.candidateId)
      .where(sql`${table.removedAt} is null`),
    index("pool_entries_workspace_idx").on(table.workspaceId),
    index("pool_entries_candidate_idx").on(table.candidateId),
    index("pool_entries_job_idx").on(table.jobId),
    index("pool_entries_added_at_idx").on(table.workspaceId, table.addedAt),
  ],
);

// Hiring team — members assigned to a job
export const jobHiringTeam = pgTable(
  "job_hiring_team",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: hiringTeamRoleEnum("role").default("recruiter").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("job_hiring_team_job_user_idx").on(table.jobId, table.userId),
    index("job_hiring_team_workspace_idx").on(table.workspaceId),
    index("job_hiring_team_job_idx").on(table.jobId),
    index("job_hiring_team_user_idx").on(table.userId),
  ],
);

// Candidate communications (email thread)
export const candidateMessages = pgTable(
  "candidate_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    authorId: text("author_id").references(() => user.id, {
      onDelete: "set null",
    }),
    direction: messageDirectionEnum("direction").default("outbound").notNull(),
    toEmail: text("to_email").notNull(),
    fromEmail: text("from_email"),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    status: messageStatusEnum("status").default("sent").notNull(),
    providerMessageId: text("provider_message_id"),
    // Threading (inbound only). Raw Message-ID header this reply is
    // responding to, plus the full References chain (space-joined, RFC
    // 2822 style) for clients that preserve it.
    inReplyTo: text("in_reply_to"),
    references: text("references"),
    // Inbound attachment metadata only — bytes live in the configured
    // StorageAdapter, this just points at the key.
    attachments: jsonb("attachments"),
    // A reply stays unread until a workspace member opens it from the
    // dedicated replies mailbox or from the candidate communication thread.
    readAt: timestamp("read_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index("candidate_messages_workspace_idx").on(table.workspaceId),
    index("candidate_messages_candidate_created_at_idx").on(
      table.candidateId,
      table.createdAt,
    ),
    index("candidate_messages_author_idx").on(table.authorId),
    index("candidate_messages_application_idx").on(table.applicationId),
    uniqueIndex("candidate_messages_workspace_provider_message_id_unique").on(
      table.workspaceId,
      table.providerMessageId,
    ),
    index("candidate_messages_workspace_direction_read_created_idx").on(
      table.workspaceId,
      table.direction,
      table.readAt,
      table.createdAt,
    ),
  ],
);

export const mailUnificationMigrations = pgTable(
  "mail_unification_migrations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    candidateMessageId: uuid("candidate_message_id")
      .notNull()
      .references(() => candidateMessages.id, { onDelete: "cascade" }),
    mailMessageId: uuid("mail_message_id").references(() => mailMessages.id, {
      onDelete: "set null",
    }),
    fingerprint: text("fingerprint").notNull(),
    status: text("status").default("migrated").notNull(),
    error: text("error"),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("mail_unification_migrations_candidate_unique").on(
      table.workspaceId,
      table.candidateMessageId,
    ),
    index("mail_unification_migrations_workspace_status_idx").on(
      table.workspaceId,
      table.status,
    ),
  ],
);

export const mailIdempotencyKeys = pgTable(
  "mail_idempotency_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key").notNull(),
    messageId: text("message_id").notNull(),
    status: mailIdempotencyStatusEnum("status").default("pending").notNull(),
    candidateId: uuid("candidate_id").references(() => candidates.id, {
      onDelete: "set null",
    }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    threadId: uuid("thread_id").references(() => mailThreads.id, {
      onDelete: "set null",
    }),
    mailMessageId: uuid("mail_message_id").references(() => mailMessages.id, {
      onDelete: "set null",
    }),
    providerMessageId: text("provider_message_id"),
    payloadHash: text("payload_hash").notNull(),
    error: text("error"),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("mail_idempotency_workspace_key_unique").on(
      table.workspaceId,
      table.idempotencyKey,
    ),
    index("mail_idempotency_workspace_status_idx").on(
      table.workspaceId,
      table.status,
    ),
  ],
);

// Scheduled interviews — power the dashboard agenda and hiring-velocity metrics.
export const interviews = pgTable(
  "interviews",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    // Interviewer is nullable so a deleted teammate doesn't cascade the interview away.
    interviewerId: text("interviewer_id").references(() => user.id, {
      onDelete: "set null",
    }),
    // Optional human title (e.g. "Culture fit interview"); falls back to `type`.
    title: text("title"),
    type: interviewTypeEnum("type").default("screening").notNull(),
    mode: interviewModeEnum("mode").default("video").notNull(),
    status: interviewStatusEnum("status").default("scheduled").notNull(),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
    durationMins: integer("duration_mins").default(45).notNull(),
    location: text("location"),
    // Internal notes for the hiring team. Never sent to the candidate.
    notes: text("notes"),
    // Optional message shown to the candidate in the invitation email, the
    // calendar event and the portal.
    candidateMessage: text("candidate_message"),
    // Set when the 24h reminder went to the candidate and the interviewers.
    reminderSentAt: timestamp("reminder_sent_at", { withTimezone: true }),
    // Candidate answers from the portal.
    candidateConfirmedAt: timestamp("candidate_confirmed_at", {
      withTimezone: true,
    }),
    rescheduleRequestedAt: timestamp("reschedule_requested_at", {
      withTimezone: true,
    }),
    rescheduleRequestNote: text("reschedule_request_note"),
    // How this interview was created: in-app or synced from Cal.com.
    source: text("source").default("manual").notNull(),
    // Stable workflow effect identity. Retries must return the same meeting,
    // never schedule a second slot for the candidate or interviewer.
    workflowEffectId: text("workflow_effect_id"),
    // Cal.com booking UID — set when the interview originates from / is synced
    // with a Cal.com booking. Lets the webhook upsert instead of duplicating.
    calBookingUid: text("cal_booking_uid"),
    gcalEventId: text("gcal_event_id"),
    outlookEventId: text("outlook_event_id"),
    meetLink: text("meet_link"),
    teamsMeetingId: text("teams_meeting_id"),
    zoomMeetingId: text("zoom_meeting_id"),
    // Jitsi room slug (e.g. "hsy-qiab-ksn"). Non-null ⟹ Jitsi built the link.
    jitsiRoom: text("jitsi_room"),
    briefContent: jsonb("brief_content"),
    // Time kept free around the interview. NULL = none.
    bufferBeforeMins: integer("buffer_before_mins"),
    bufferAfterMins: integer("buffer_after_mins"),
    ...timestamps(),
  },
  (table) => [
    foreignKey({
      name: "interviews_application_context_fk",
      columns: [
        table.workspaceId,
        table.applicationId,
        table.candidateId,
        table.jobId,
      ],
      foreignColumns: [
        applications.workspaceId,
        applications.id,
        applications.candidateId,
        applications.jobId,
      ],
    }).onDelete("cascade"),
    check(
      "interviews_duration_mins_check",
      sql`${table.durationMins} between 1 and 1440`,
    ),
    check(
      "interviews_buffer_mins_check",
      sql`${table.bufferBeforeMins} between 0 and 1440 and ${table.bufferAfterMins} between 0 and 1440`,
    ),
    check(
      "interviews_single_video_provider_check",
      sql`num_nonnulls(${table.teamsMeetingId}, ${table.zoomMeetingId}, ${table.jitsiRoom}) <= 1`,
    ),
    index("interviews_workspace_scheduled_at_idx").on(
      table.workspaceId,
      table.scheduledAt,
    ),
    index("interviews_application_idx").on(table.applicationId),
    index("interviews_job_idx").on(table.jobId),
    index("interviews_candidate_idx").on(table.candidateId),
    index("interviews_interviewer_idx").on(table.interviewerId),
    // Composite (not global) so a Cal.com booking uid is unique *per workspace*.
    // A global index would let a webhook for workspace B collide-and-overwrite
    // workspace A's interview via the upsert conflict target. Postgres treats
    // NULLs as distinct, so manual interviews (no uid) are unaffected.
    uniqueIndex("interviews_workspace_cal_booking_uid_idx").on(
      table.workspaceId,
      table.calBookingUid,
    ),
    uniqueIndex("interviews_workspace_workflow_effect_uidx").on(
      table.workspaceId,
      table.workflowEffectId,
    ),
  ],
);

export const interviewsRelations = relations(interviews, ({ one }) => ({
  application: one(applications, {
    fields: [interviews.applicationId],
    references: [applications.id],
  }),
  job: one(jobs, {
    fields: [interviews.jobId],
    references: [jobs.id],
  }),
  candidate: one(candidates, {
    fields: [interviews.candidateId],
    references: [candidates.id],
  }),
  interviewer: one(user, {
    fields: [interviews.interviewerId],
    references: [user.id],
  }),
}));

/**
 * Durable provider synchronization state. The interview remains the source
 * of truth; this table records the desired provider operation and makes
 * failures visible/reclaimable instead of leaving them only in logs.
 */
export const interviewSyncs = pgTable(
  "interview_syncs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    interviewId: uuid("interview_id")
      .notNull()
      .references(() => interviews.id, { onDelete: "cascade" }),
    provider: interviewSyncProviderEnum("provider").notNull(),
    operation: interviewSyncOperationEnum("operation")
      .default("upsert")
      .notNull(),
    status: interviewSyncStatusEnum("status").default("pending").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    syncedAt: timestamp("synced_at", { withTimezone: true }),
    providerResourceId: text("provider_resource_id"),
    providerUrl: text("provider_url"),
    lastError: text("last_error"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedBy: text("locked_by"),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("interview_syncs_interview_provider_idx").on(
      table.interviewId,
      table.provider,
    ),
    index("interview_syncs_due_idx").on(table.status, table.nextRetryAt),
    index("interview_syncs_workspace_status_idx").on(
      table.workspaceId,
      table.status,
    ),
  ],
);

/**
 * People on an interview. `interviews.interviewerId` stays the lead (and is
 * mirrored here as role `lead`); a panel adds more rows so one interview has
 * one candidate invitation and one calendar event.
 */
export const interviewParticipants = pgTable(
  "interview_participants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    interviewId: uuid("interview_id")
      .notNull()
      .references(() => interviews.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // lead | interviewer | observer. Observers are invited but owe no feedback.
    role: text("role").default("interviewer").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("interview_participants_interview_user_uidx").on(
      table.interviewId,
      table.userId,
    ),
    index("interview_participants_user_idx").on(table.workspaceId, table.userId),
  ],
);

/**
 * One row per interviewer who owes feedback on an interview. Created when the
 * interview is completed or its time has passed; cleared when the scorecard
 * is submitted. Drives "my pending feedback" and the overdue nudges.
 */
export const interviewFeedbackRequests = pgTable(
  "interview_feedback_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // The interview the feedback is about. Null for a request a teammate made
    // from the candidate profile ("request feedback"); such a request carries
    // `applicationId` instead and is fulfilled by any scorecard on that
    // application.
    interviewId: uuid("interview_id").references(() => interviews.id, {
      onDelete: "cascade",
    }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "cascade",
    }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // Who asked, and why. Only set on requests made by a person.
    requestedById: text("requested_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    note: text("note"),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    status: interviewFeedbackRequestStatusEnum("status")
      .default("pending")
      .notNull(),
    scorecardId: uuid("scorecard_id").references(() => scorecards.id, {
      onDelete: "set null",
    }),
    remindedAt: timestamp("reminded_at", { withTimezone: true }),
    reminderCount: integer("reminder_count").default(0).notNull(),
    ...timestamps(),
  },
  (table) => [
    check(
      "interview_feedback_requests_target_check",
      sql`${table.interviewId} is not null or ${table.applicationId} is not null`,
    ),
    uniqueIndex("interview_feedback_requests_interview_user_uidx").on(
      table.interviewId,
      table.userId,
    ),
    // One open ad-hoc request per person and application.
    uniqueIndex("interview_feedback_requests_application_user_open_uidx")
      .on(table.applicationId, table.userId)
      .where(
        sql`${table.interviewId} is null and ${table.status} = 'pending'`,
      ),
    index("interview_feedback_requests_application_idx").on(
      table.applicationId,
    ),
    index("interview_feedback_requests_user_status_idx").on(
      table.workspaceId,
      table.userId,
      table.status,
    ),
    index("interview_feedback_requests_due_idx").on(table.status, table.dueAt),
  ],
);

export type InterviewParticipant = typeof interviewParticipants.$inferSelect;
export type NewInterviewParticipant = typeof interviewParticipants.$inferInsert;
export type InterviewFeedbackRequest =
  typeof interviewFeedbackRequests.$inferSelect;
export type NewInterviewFeedbackRequest =
  typeof interviewFeedbackRequests.$inferInsert;

export type Scorecard = typeof scorecards.$inferSelect;
export type NewScorecard = typeof scorecards.$inferInsert;
export type EvaluationRubric = typeof evaluationRubrics.$inferSelect;
export type NewEvaluationRubric = typeof evaluationRubrics.$inferInsert;
export type EvaluationCriterion = typeof evaluationCriteria.$inferSelect;
export type NewEvaluationCriterion = typeof evaluationCriteria.$inferInsert;
export type AiEvaluation = typeof aiEvaluations.$inferSelect;
export type NewAiEvaluation = typeof aiEvaluations.$inferInsert;
export type AiEvaluationRevision = typeof aiEvaluationRevisions.$inferSelect;
export type NewAiEvaluationRevision = typeof aiEvaluationRevisions.$inferInsert;
export type EvaluationCriterionResult =
  typeof evaluationCriterionResults.$inferSelect;
export type NewEvaluationCriterionResult =
  typeof evaluationCriterionResults.$inferInsert;
export type EvaluationJob = typeof evaluationJobs.$inferSelect;
export type NewEvaluationJob = typeof evaluationJobs.$inferInsert;
export type CandidateEmbedding = typeof candidateEmbeddings.$inferSelect;
export type NewCandidateEmbedding = typeof candidateEmbeddings.$inferInsert;
export type JobEmbedding = typeof jobEmbeddings.$inferSelect;
export type NewJobEmbedding = typeof jobEmbeddings.$inferInsert;
export type CandidateTag = typeof candidateTags.$inferSelect;
export type NewCandidateTag = typeof candidateTags.$inferInsert;
export type PoolEntry = typeof poolEntries.$inferSelect;
export type NewPoolEntry = typeof poolEntries.$inferInsert;
export type JobHiringTeamMember = typeof jobHiringTeam.$inferSelect;
export type NewJobHiringTeamMember = typeof jobHiringTeam.$inferInsert;
export type CandidateMessage = typeof candidateMessages.$inferSelect;
export type NewCandidateMessage = typeof candidateMessages.$inferInsert;
export type MailThread = typeof mailThreads.$inferSelect;
export type NewMailThread = typeof mailThreads.$inferInsert;
export type MailMessage = typeof mailMessages.$inferSelect;
export type NewMailMessage = typeof mailMessages.$inferInsert;
export type MailAttachment = typeof mailAttachments.$inferSelect;
export type NewMailAttachment = typeof mailAttachments.$inferInsert;
export type MailUnificationMigration =
  typeof mailUnificationMigrations.$inferSelect;
export type NewMailUnificationMigration =
  typeof mailUnificationMigrations.$inferInsert;
export type MailIdempotencyKey = typeof mailIdempotencyKeys.$inferSelect;
export type NewMailIdempotencyKey = typeof mailIdempotencyKeys.$inferInsert;
export type Interview = typeof interviews.$inferSelect;
export type NewInterview = typeof interviews.$inferInsert;
export type InterviewSync = typeof interviewSyncs.$inferSelect;
export type NewInterviewSync = typeof interviewSyncs.$inferInsert;

export type ApplicationAnswer = typeof applicationAnswers.$inferSelect;
export type NewApplicationAnswer = typeof applicationAnswers.$inferInsert;
export type ApplicationQuestion = typeof applicationQuestions.$inferSelect;
export type NewApplicationQuestion = typeof applicationQuestions.$inferInsert;
export type WorkspaceSettings = typeof workspaceSettings.$inferSelect;
export type NewWorkspaceSettings = typeof workspaceSettings.$inferInsert;
export type Job = typeof jobs.$inferSelect;
export type NewJob = typeof jobs.$inferInsert;
export type JobStage = typeof jobStages.$inferSelect;
export type NewJobStage = typeof jobStages.$inferInsert;
export type Candidate = typeof candidates.$inferSelect;
export type NewCandidate = typeof candidates.$inferInsert;
export type CandidateReferral = typeof candidateReferrals.$inferSelect;
export type NewCandidateReferral = typeof candidateReferrals.$inferInsert;
export type Application = typeof applications.$inferSelect;
export type NewApplication = typeof applications.$inferInsert;
export type ApplicationStageHistory =
  typeof applicationStageHistory.$inferSelect;
export type NewApplicationStageHistory =
  typeof applicationStageHistory.$inferInsert;
export type CandidateNote = typeof candidateNotes.$inferSelect;
export type NewCandidateNote = typeof candidateNotes.$inferInsert;
export type CandidateFile = typeof candidateFiles.$inferSelect;
export type NewCandidateFile = typeof candidateFiles.$inferInsert;
export type ActivityEvent = typeof activityEvents.$inferSelect;
export type NewActivityEvent = typeof activityEvents.$inferInsert;
export type AuthUser = typeof user.$inferSelect;
export type NewAuthUser = typeof user.$inferInsert;
export type AuthSession = typeof session.$inferSelect;
export type NewAuthSession = typeof session.$inferInsert;
export type AuthAccount = typeof account.$inferSelect;
export type NewAuthAccount = typeof account.$inferInsert;
export type AuthVerification = typeof verification.$inferSelect;
export type NewAuthVerification = typeof verification.$inferInsert;
export type AuthOrganization = typeof organization.$inferSelect;
export type NewAuthOrganization = typeof organization.$inferInsert;
export type AuthMember = typeof member.$inferSelect;
export type NewAuthMember = typeof member.$inferInsert;
export type AuthInvitation = typeof invitation.$inferSelect;
export type NewAuthInvitation = typeof invitation.$inferInsert;

// ---------------------------------------------------------------------------
// Tasks — workspace-scoped to-dos assigned to team members
// ---------------------------------------------------------------------------

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    // "pending" | "in_progress" | "completed" | "canceled"
    status: text("status").default("pending").notNull(),
    // "low" | "medium" | "high" | "urgent"
    priority: text("priority").default("medium").notNull(),
    dueDate: timestamp("due_date", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id").references(() => candidates.id, {
      onDelete: "set null",
    }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    interviewId: uuid("interview_id").references(() => interviews.id, {
      onDelete: "set null",
    }),
    createdById: text("created_by_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    workflowEffectId: text("workflow_effect_id"),
    // NULL = an ordinary task.
    kind: text("kind").$type<"task" | "follow_up">(),
    // What brings a follow-up due early.
    wakeOn: text("wake_on").$type<"candidate_reply">(),
    ...timestamps(),
  },
  (table) => [
    check("tasks_kind_check", sql`${table.kind} in ('task', 'follow_up')`),
    check("tasks_wake_on_check", sql`${table.wakeOn} in ('candidate_reply')`),
    index("tasks_owner_due_idx")
      .on(table.workspaceId, table.ownerId, table.status, table.dueDate)
      .where(sql`${table.deletedAt} is null`),
    index("tasks_follow_up_application_idx")
      .on(table.workspaceId, table.applicationId)
      .where(sql`${table.kind} = 'follow_up' and ${table.deletedAt} is null`),
    index("tasks_workspace_idx").on(table.workspaceId),
    index("tasks_owner_idx").on(table.ownerId),
    index("tasks_workspace_status_idx").on(table.workspaceId, table.status),
    index("tasks_workspace_deleted_idx").on(table.workspaceId, table.deletedAt),
    uniqueIndex("tasks_workflow_effect_uidx").on(table.workflowEffectId),
  ],
);

export type Task = typeof tasks.$inferSelect;
export type NewTask = typeof tasks.$inferInsert;

// ---------------------------------------------------------------------------
// Developer platform: API keys + outbound webhooks (public API v1)
// ---------------------------------------------------------------------------

/**
 * Workspace-scoped API credentials.
 *
 * Two kinds: `publishable` (pk_, safe in browsers / embed widget — read jobs +
 * submit applications only) and `secret` (sk_, server-to-server full CRUD).
 * The raw key is shown once at creation and never stored; we keep a SHA-256
 * `hashedKey` for O(1) constant-time lookup, plus `prefix`/`last4` for display.
 */
export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // "publishable" | "secret"
    type: text("type").notNull(),
    // "live" | "test"
    environment: text("environment").default("live").notNull(),
    // Human-readable masked prefix shown in the dashboard, e.g. "harly_sk_live_a1b2".
    prefix: text("prefix").notNull(),
    last4: text("last4").notNull(),
    // SHA-256 hex digest of the full raw key. Lookups query this directly.
    hashedKey: text("hashed_key").notNull(),
    // Array of granted scope strings (see packages/api scopes).
    scopes: jsonb("scopes")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    // Non-null = revoked, key no longer authenticates.
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("api_keys_hashed_key_idx").on(table.hashedKey),
    index("api_keys_workspace_idx").on(table.workspaceId),
    index("api_keys_workspace_type_idx").on(table.workspaceId, table.type),
  ],
);

/**
 * Durable responses for mutating developer API requests carrying an
 * `Idempotency-Key`. Keys are scoped to the authenticated credential and route
 * so a retry can safely replay the original result without repeating writes.
 */
export const apiIdempotencyKeys = pgTable(
  "api_idempotency_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    apiKeyId: uuid("api_key_id")
      .notNull()
      .references(() => apiKeys.id, { onDelete: "cascade" }),
    method: text("method").notNull(),
    path: text("path").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    // SHA-256 of the exact request body. Same key with a different body fails.
    requestHash: text("request_hash").notNull(),
    // "processing" | "completed"
    status: text("status").default("processing").notNull(),
    responseStatus: integer("response_status"),
    responseBody: jsonb("response_body"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("api_idempotency_keys_key_route_uidx").on(
      table.apiKeyId,
      table.method,
      table.path,
      table.idempotencyKey,
    ),
    index("api_idempotency_keys_workspace_expires_idx").on(
      table.workspaceId,
      table.expiresAt,
    ),
    index("api_idempotency_keys_expires_idx").on(table.expiresAt),
  ],
);

/**
 * Outbound webhook subscriptions. Each endpoint has its own signing secret,
 * encrypted at rest (AES-256-GCM, same scheme as other workspace secrets), and
 * subscribes to a set of event types.
 */
export const webhookEndpoints = pgTable(
  "webhook_endpoints",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    description: text("description"),
    // Encrypted per-endpoint signing secret (decrypted to sign each delivery).
    secretCiphertext: text("secret_ciphertext").notNull(),
    secretIv: text("secret_iv").notNull(),
    secretTag: text("secret_tag").notNull(),
    // Array of subscribed event types (see server/webhooks/events).
    events: jsonb("events")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    // NULL = every subscribed event.
    filters: jsonb("filters").$type<{
      jobIds?: string[];
      departments?: string[];
    }>(),
    // Set when delivery stopped after repeated failures; events still queue.
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    // The outgoing secret during a rotation, until `secret_switch_at`.
    previousSecretCiphertext: text("previous_secret_ciphertext"),
    previousSecretIv: text("previous_secret_iv"),
    previousSecretTag: text("previous_secret_tag"),
    secretSwitchAt: timestamp("secret_switch_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    check(
      "webhook_endpoints_previous_secret_check",
      sql`num_nulls(${table.previousSecretCiphertext}, ${table.previousSecretIv}, ${table.previousSecretTag}) in (0, 3)`,
    ),
    index("webhook_endpoints_workspace_idx").on(table.workspaceId),
  ],
);

/**
 * Per-attempt delivery log for outbound webhooks. The dispatcher picks rows
 * whose `nextRetryAt` is due and re-sends with exponential backoff until they
 * succeed or are exhausted.
 */
export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    endpointId: uuid("endpoint_id")
      .notNull()
      .references(() => webhookEndpoints.id, { onDelete: "cascade" }),
    event: text("event").notNull(),
    payload: jsonb("payload")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    // "pending" | "processing" | "success" | "failed" | "dead_letter"
    status: text("status").default("pending").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    responseStatus: integer("response_status"),
    responseBody: text("response_body"),
    lastError: text("last_error"),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedBy: text("locked_by"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    deadLetteredAt: timestamp("dead_lettered_at", { withTimezone: true }),
    replayOfId: uuid("replay_of_id"),
    // Marks replays queued in bulk. Only those are limited to one open replay
    // per delivery: older rows may already hold several.
    bulkReplay: boolean("bulk_replay"),
    ...timestamps(),
  },
  (table) => [
    // Dispatcher scans by (status, nextRetryAt) to find due deliveries.
    index("webhook_deliveries_status_next_retry_idx").on(
      table.status,
      table.nextRetryAt,
    ),
    index("webhook_deliveries_endpoint_idx").on(
      table.endpointId,
      table.createdAt,
    ),
    index("webhook_deliveries_workspace_idx").on(table.workspaceId),
    uniqueIndex("webhook_deliveries_open_bulk_replay_uidx")
      .on(table.replayOfId)
      .where(
        sql`${table.bulkReplay} and ${table.status} in ('pending', 'processing')`,
      ),
  ],
);

export type ApiKey = typeof apiKeys.$inferSelect;
export type NewApiKey = typeof apiKeys.$inferInsert;
export type ApiIdempotencyKey = typeof apiIdempotencyKeys.$inferSelect;
export type NewApiIdempotencyKey = typeof apiIdempotencyKeys.$inferInsert;
export type WebhookEndpoint = typeof webhookEndpoints.$inferSelect;
export type NewWebhookEndpoint = typeof webhookEndpoints.$inferInsert;
export type WebhookDelivery = typeof webhookDeliveries.$inferSelect;
export type NewWebhookDelivery = typeof webhookDeliveries.$inferInsert;
export type SlackDelivery = typeof slackDeliveries.$inferSelect;
export type NewSlackDelivery = typeof slackDeliveries.$inferInsert;
export type SlackDeliveryAttempt = typeof slackDeliveryAttempts.$inferSelect;

/** Immutable per-attempt audit trail for outbound webhook delivery. */
export const webhookDeliveryAttempts = pgTable(
  "webhook_delivery_attempts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    deliveryId: uuid("delivery_id")
      .notNull()
      .references(() => webhookDeliveries.id, { onDelete: "cascade" }),
    attempt: integer("attempt").notNull(),
    status: text("status").notNull(),
    responseStatus: integer("response_status"),
    responseBody: text("response_body"),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("webhook_delivery_attempts_delivery_attempt_idx").on(
      table.deliveryId,
      table.attempt,
    ),
    index("webhook_delivery_attempts_workspace_started_idx").on(
      table.workspaceId,
      table.startedAt,
    ),
  ],
);

export type WebhookDeliveryAttempt =
  typeof webhookDeliveryAttempts.$inferSelect;

// ---------------------------------------------------------------------------
// Reporting: durable scheduled reports and delivery history
// ---------------------------------------------------------------------------

export const scheduledReports = pgTable(
  "scheduled_reports",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    reportType: text("report_type").notNull().default("hiring_overview"),
    frequency: text("frequency").notNull().default("monthly"),
    recipients: jsonb("recipients")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    filters: jsonb("filters")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedBy: text("locked_by"),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (table) => [
    index("scheduled_reports_workspace_enabled_next_run_idx").on(
      table.workspaceId,
      table.enabled,
      table.nextRunAt,
    ),
  ],
);

export const scheduledReportRuns = pgTable(
  "scheduled_report_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    scheduledReportId: uuid("scheduled_report_id")
      .notNull()
      .references(() => scheduledReports.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("running"),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
    recipientCount: integer("recipient_count").default(0).notNull(),
    error: text("error"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index("scheduled_report_runs_workspace_created_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    index("scheduled_report_runs_report_created_idx").on(
      table.scheduledReportId,
      table.createdAt,
    ),
  ],
);

export type ScheduledReport = typeof scheduledReports.$inferSelect;
export type NewScheduledReport = typeof scheduledReports.$inferInsert;
export type ScheduledReportRun = typeof scheduledReportRuns.$inferSelect;

// ---------------------------------------------------------------------------
// Advanced workspace security policy
// ---------------------------------------------------------------------------

export const securityReauthChallenges = pgTable(
  "security_reauth_challenges",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    purpose: text("purpose").notNull(),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("security_reauth_challenges_token_hash_idx").on(
      table.tokenHash,
    ),
    index("security_reauth_challenges_user_workspace_idx").on(
      table.userId,
      table.workspaceId,
    ),
  ],
);

export type SecurityReauthChallenge =
  typeof securityReauthChallenges.$inferSelect;

// ---------------------------------------------------------------------------
// Security: WebAuthn passkeys + audit logs
// ---------------------------------------------------------------------------

/**
 * WebAuthn passkeys registered by individual users. Each row stores the
 * credential data returned by `@simplewebauthn/server` during registration.
 */
export const passkeys = pgTable(
  "passkeys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    credentialId: text("credential_id").notNull().unique(),
    credentialPublicKey: text("credential_public_key").notNull(),
    counter: integer("counter").default(0).notNull(),
    deviceType: text("device_type").notNull(),
    backedUp: boolean("backed_up").default(false).notNull(),
    transports: text("transports"),
    name: text("name").default("Passkey").notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("passkeys_credential_id_idx").on(table.credentialId),
    index("passkeys_user_idx").on(table.userId),
  ],
);

/**
 * Short-lived WebAuthn challenges used during registration and authentication.
 * Purged on consumption or expiry.
 */
export const passkeyChallenge = pgTable(
  "passkey_challenge",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    challenge: text("challenge").notNull(),
    type: text("type").notNull(), // "login" | "registration" | "authentication"
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("passkey_challenge_user_type_idx").on(table.userId, table.type),
  ],
);

/** Severity levels for audit log entries. */
export const auditSeverityEnum = pgEnum("audit_severity", [
  "info",
  "warning",
  "critical",
]);

/**
 * Workspace-scoped audit log. Captures security-relevant and admin actions
 * for compliance and visibility.
 */
export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id").references(() => organization.id, {
      onDelete: "set null",
    }),
    actorId: text("actor_id"),
    actorEmail: text("actor_email"),
    action: text("action").notNull(),
    resourceType: text("resource_type"),
    resourceId: text("resource_id"),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    metadata: jsonb("metadata"),
    severity: auditSeverityEnum("severity").default("info").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("audit_logs_workspace_created_at_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    index("audit_logs_actor_idx").on(table.actorId),
    index("audit_logs_action_idx").on(table.workspaceId, table.action),
  ],
);

export type Passkey = typeof passkeys.$inferSelect;
export type NewPasskey = typeof passkeys.$inferInsert;
export type PasskeyChallenge = typeof passkeyChallenge.$inferSelect;
export type NewPasskeyChallenge = typeof passkeyChallenge.$inferInsert;
export type AuditLog = typeof auditLogs.$inferSelect;
export type NewAuditLog = typeof auditLogs.$inferInsert;

// ---------------------------------------------------------------------------
// Candidate portal auth — lightweight JWT-based sessions for the self-service
// candidate portal. Completely separate from recruiter better-auth sessions.
// ---------------------------------------------------------------------------

export const candidatePortalSessions = pgTable(
  "candidate_portal_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // SHA-256 hash of the raw token stored in the cookie — never store raw.
    tokenHash: text("token_hash").notNull().unique(),
    // Device/browser hint for "active sessions" list.
    userAgent: text("user_agent"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("portal_sessions_candidate_idx").on(table.candidateId),
    index("portal_sessions_token_hash_idx").on(table.tokenHash),
  ],
);

// One-time magic link tokens for portal login.
export const candidatePortalMagicLinks = pgTable(
  "candidate_portal_magic_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    email: text("email").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("portal_magic_links_email_idx").on(table.email, table.workspaceId),
    index("portal_magic_links_token_hash_idx").on(table.tokenHash),
  ],
);

// Candidate-facing, durable portal events. These are intentionally separate
// from recruiter in-app notifications, whose recipient is an internal user.
export const candidatePortalNotifications = pgTable(
  "candidate_portal_notifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    /** English fallback. Rows with `params` are translated when rendered. */
    title: text("title").notNull(),
    body: text("body"),
    href: text("href"),
    /** Values for the translated copy of `type`; null on rows written before localization. */
    params: jsonb("params"),
    metadata: jsonb("metadata")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("candidate_portal_notifications_candidate_read_created_idx").on(
      table.candidateId,
      table.readAt,
      table.createdAt,
    ),
    index("candidate_portal_notifications_workspace_candidate_created_idx").on(
      table.workspaceId,
      table.candidateId,
      table.createdAt,
    ),
  ],
);

// Candidate password credential (one per candidate). `passwordHash` is a
// self-describing scrypt string; failed attempts drive a progressive lockout.
export const candidatePortalCredentials = pgTable(
  "candidate_portal_credentials",
  {
    candidateId: uuid("candidate_id")
      .primaryKey()
      .references(() => candidates.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    passwordHash: text("password_hash").notNull(),
    failedAttempts: integer("failed_attempts").default(0).notNull(),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    passwordChangedAt: timestamp("password_changed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("candidate_portal_credentials_workspace_idx").on(table.workspaceId),
  ],
);

// One-use secrets that are not sessions: access codes (first sign-in without
// email or password), recovery codes (generated at registration) and reset
// codes (issued by a recruiter or by email). Only SHA-256 hashes are stored.
export const candidatePortalCodes = pgTable(
  "candidate_portal_codes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // "access" | "recovery" | "reset"
    codeHash: text("code_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    // Recruiter (auth user id) who issued it, null when self-generated.
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("candidate_portal_codes_candidate_kind_idx").on(
      table.candidateId,
      table.kind,
    ),
  ],
);

// WebAuthn credentials registered by candidates (separate from recruiter passkeys).
export const candidatePortalPasskeys = pgTable(
  "candidate_portal_passkeys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    credentialId: text("credential_id").notNull().unique(),
    credentialPublicKey: text("credential_public_key").notNull(),
    counter: integer("counter").default(0).notNull(),
    deviceType: text("device_type").notNull(),
    backedUp: boolean("backed_up").default(false).notNull(),
    transports: text("transports"),
    name: text("name").default("Passkey").notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("candidate_portal_passkeys_candidate_idx").on(table.candidateId)],
);

// Short-lived WebAuthn challenges for the portal (registration/login).
export const candidatePortalChallenges = pgTable("candidate_portal_challenges", {
  id: uuid("id").defaultRandom().primaryKey(),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  candidateId: uuid("candidate_id").references(() => candidates.id, {
    onDelete: "cascade",
  }),
  challenge: text("challenge").notNull(),
  type: text("type").notNull(), // "registration" | "login"
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// ---------------------------------------------------------------------------
// GDPR / Consent records — proves consent was obtained (Art. 7 GDPR).
// ---------------------------------------------------------------------------

export const consentTypeEnum = pgEnum("consent_type", [
  "data_processing",
  "marketing",
  "ai_evaluation",
  "talent_pool",
  "job_alerts",
]);

export const consentRecords = pgTable(
  "consent_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    consentType: consentTypeEnum("consent_type").notNull(),
    consentText: text("consent_text").notNull(),
    granted: boolean("granted").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("consent_records_workspace_idx").on(table.workspaceId),
    index("consent_records_candidate_idx").on(table.candidateId),
    index("consent_records_application_idx").on(table.applicationId),
    index("consent_records_type_idx").on(table.consentType),
  ],
);

// ---------------------------------------------------------------------------
// DSAR (Data Subject Access Request) — tracks export/erasure requests.
// ---------------------------------------------------------------------------

export const dsarStatusEnum = pgEnum("dsar_status", [
  "pending",
  "processing",
  "blocked",
  "completed",
  "denied",
]);

export const dsarTypeEnum = pgEnum("dsar_type", ["export", "erasure"]);

export const dsarRequests = pgTable(
  "dsar_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // Preserve the request evidence after an erasure. The completed record
    // retains its workspace, requester, processor and timestamps.
    candidateId: uuid("candidate_id").references(() => candidates.id, {
      onDelete: "set null",
    }),
    type: dsarTypeEnum("type").notNull(),
    status: dsarStatusEnum("status").default("pending").notNull(),
    requestedBy: text("requested_by"),
    processedBy: text("processed_by"),
    notes: text("notes"),
    blockedReason: text("blocked_reason"),
    blockedBy: text("blocked_by"),
    blockedAt: timestamp("blocked_at", { withTimezone: true }),
    reviewDueAt: timestamp("review_due_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("dsar_requests_workspace_idx").on(table.workspaceId),
    index("dsar_requests_candidate_idx").on(table.candidateId),
    index("dsar_requests_status_idx").on(table.status),
  ],
);

export type ConsentRecord = typeof consentRecords.$inferSelect;
export type NewConsentRecord = typeof consentRecords.$inferInsert;
export type DsarRequest = typeof dsarRequests.$inferSelect;
export type NewDsarRequest = typeof dsarRequests.$inferInsert;

export type CandidatePortalSession =
  typeof candidatePortalSessions.$inferSelect;
export type NewCandidatePortalSession =
  typeof candidatePortalSessions.$inferInsert;
export type CandidatePortalMagicLink =
  typeof candidatePortalMagicLinks.$inferSelect;

// OAuth provider credentials stored per workspace.
// Mirrors the migration in 0041_oauth_providers.sql.
// Secrets encrypted AES-256-GCM, never returned in plaintext.
export const oauthProviders = pgTable(
  "oauth_providers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    clientId: text("client_id").notNull(),
    clientSecretCiphertext: text("client_secret_ciphertext"),
    clientSecretIv: text("client_secret_iv"),
    clientSecretTag: text("client_secret_tag"),
    enabled: boolean("enabled").default(true).notNull(),
    ...timestamps(),
  },
  (table) => [
    index("oauth_providers_workspace_idx").on(table.workspaceId),
    uniqueIndex("oauth_providers_workspace_provider_unique").on(
      table.workspaceId,
      table.provider,
    ),
  ],
);

export type OAuthProvider = typeof oauthProviders.$inferSelect;
export type NewOAuthProvider = typeof oauthProviders.$inferInsert;

// ── Harly AI chat history ────────────────────────────────────────────────────
// Persistent conversations for the in-product AI copilot. Scoped to a single
// user within a workspace. Messages store a bounded, redacted AI SDK
// UIMessage `parts` array so credentials and authorization headers are never
// retained verbatim.
export const aiConversations = pgTable(
  "ai_conversations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // Set when the conversation is opened from a specific candidate's context,
    // so a candidate erasure (GDPR Art. 17) can cascade-delete the chat history
    // that embeds their PII. Null for general workspace copilot chats.
    candidateId: uuid("candidate_id").references(() => candidates.id, {
      onDelete: "cascade",
    }),
    // Derived from the first user message; null until the first turn lands.
    title: text("title"),
    // Drives the history sort order; bumped on every new message.
    lastMessageAt: timestamp("last_message_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    // Enforced on reads and by the scheduled reaper; activity extends the
    // window without making a conversation indefinite.
    retentionUntil: timestamp("retention_until", { withTimezone: true })
      .default(sql`now() + interval '90 days'`)
      .notNull(),
    ...timestamps(),
  },
  (table) => [
    index("ai_conversations_workspace_user_idx").on(
      table.workspaceId,
      table.userId,
      table.lastMessageAt,
    ),
    index("ai_conversations_candidate_idx").on(table.candidateId),
    index("ai_conversations_retention_idx").on(table.retentionUntil),
  ],
);

export const aiMessages = pgTable(
  "ai_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => aiConversations.id, { onDelete: "cascade" }),
    // "user" | "assistant" | "system"
    role: text("role").notNull(),
    // Redacted AI SDK UIMessage.parts[]; this version is auditable when the
    // sanitizer evolves without retaining the sensitive original.
    parts: jsonb("parts")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    redactionVersion: integer("redaction_version").default(1).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("ai_messages_conversation_idx").on(
      table.conversationId,
      table.createdAt,
    ),
  ],
);

/**
 * Many-to-many erasure linkage between a conversation and every candidate
 * referenced in it, not only the single "active" candidate stored on
 * `aiConversations.candidateId`. A candidate can be pulled into a turn via
 * the @mention picker or by the model resolving/returning them through a
 * read tool result; either way their PII may end up embedded in
 * `aiMessages.parts`, so a GDPR Art. 17 erasure (IA-02 / AI15) must reach
 * this row set too, not just the conversation whose `candidateId` happens to
 * match. `ON DELETE CASCADE` on both sides means deleting either the
 * conversation or the candidate removes the link automatically; explicit
 * cleanup in `deleteConversationsForCandidate` stays as defense in depth.
 */
export const aiConversationCandidates = pgTable(
  "ai_conversation_candidates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => aiConversations.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("ai_conversation_candidates_pair_uidx").on(
      table.conversationId,
      table.candidateId,
    ),
    index("ai_conversation_candidates_candidate_idx").on(table.candidateId),
  ],
);

/**
 * Durable confirmation receipts for Harly AI write actions.
 *
 * The UI can retry a server action after a slow network response, so the
 * tool-call id is the stable idempotency key for one confirmation card. The
 * normalized input hash prevents a reused id from targeting a different
 * resource. Results are intentionally stored as the small normalized write
 * result, never as the full AI conversation or prompt.
 */
export const aiActionReceipts = pgTable(
  "ai_action_receipts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    actorId: text("actor_id").references(() => user.id, {
      onDelete: "set null",
    }),
    actionId: text("action_id").notNull(),
    toolName: text("tool_name").notNull(),
    requestHash: text("request_hash").notNull(),
    // "processing" | "completed" | "failed"
    status: text("status").default("processing").notNull(),
    result: jsonb("result"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("ai_action_receipts_workspace_action_uidx").on(
      table.workspaceId,
      table.actionId,
    ),
    index("ai_action_receipts_workspace_created_at_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    index("ai_action_receipts_expires_idx").on(table.expiresAt),
  ],
);

export type AiConversation = typeof aiConversations.$inferSelect;

/**
 * Per-call AI token accounting (IA-04). One row per model invocation, so an
 * employer can see how much of their provider spend each surface consumed.
 * `workspaceId` is nullable because surfaces called outside an explicit
 * workspace scope (e.g. during intake) may not carry it; the provider/model/
 * surface columns are always present.
 */
export const aiUsageEvents = pgTable(
  "ai_usage_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id").references(() => organization.id, {
      onDelete: "cascade",
    }),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    surface: text("surface").notNull(),
    // Hiring job the usage belongs to. No foreign key: usage outlives the job.
    jobId: uuid("job_id"),
    provider: text("provider").notNull(),
    modelId: text("model_id").notNull(),
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("ai_usage_events_workspace_created_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
  ],
);

export type AiUsageEvent = typeof aiUsageEvents.$inferSelect;

/**
 * Server-side OAuth state nonces. Each integration install creates a nonce
 * bound to the acting user + workspace; the provider redirects back to the
 * callback which redeems it. This is single-use, TTL-scoped, and ties the
 * callback to the actor who started the flow (not just the active workspace),
 * closing CSRF/replay/escalation on integration OAuth (F1-04 / F2-01 / F2-02).
 */
export const oauthStateNonces = pgTable(
  "oauth_state_nonces",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    nonce: text("nonce").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("oauth_state_nonces_nonce_idx").on(table.nonce),
    index("oauth_state_nonces_ws_idx").on(table.workspaceId, table.provider),
  ],
);

export type OAuthStateNonce = typeof oauthStateNonces.$inferSelect;
export type NewOAuthStateNonce = typeof oauthStateNonces.$inferInsert;

/**
 * Shared fixed-window rate-limit buckets. Used by the database-backed
 * RateLimitStore so limits are enforced consistently across multiple app
 * instances (single-instance self-hosts use the in-memory store instead).
 */
export const rateLimitBuckets = pgTable(
  "rate_limit_buckets",
  {
    key: text("key").primaryKey(),
    count: integer("count").notNull().default(0),
    resetAt: timestamp("reset_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("rate_limit_buckets_reset_idx").on(table.resetAt)],
);

export type RateLimitBucket = typeof rateLimitBuckets.$inferSelect;
export type NewRateLimitBucket = typeof rateLimitBuckets.$inferInsert;

// ---------------------------------------------------------------------------
// Workflow engine — visual automations (WHEN → IF → DO)
//
// A workflow is a rule: a trigger (a domain event + optional filter), a
// condition tree (AND/OR/NOT over candidate/application/job/ai fields), and a
// sequential list of actions. The shape is arbitrarily nested, so trigger /
// conditions / actions live in jsonb validated strictly by Zod at the edge
// (features/automations/schema.ts). `triggerEvent` is promoted to a real
// column so the dispatch path can index it cheaply on every emitted event.
// ---------------------------------------------------------------------------

/**
 * The definition of a workflow — the persistent rule. Runs with the
 * permissions of `createdById` (decision D1): the workflow acts in the name of
 * the recruiter who created it, until we migrate to a dedicated `automation`
 * role. If that user loses access, runs fail with a clear error (trade-off T1).
 */
export const workflowDefinitions = pgTable(
  "workflow_definitions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    enabled: boolean("enabled").default(true).notNull(),
    status: workflowDefinitionStatusEnum("status")
      .default("published")
      .notNull(),
    definitionVersion: integer("definition_version").default(1).notNull(),
    consecutiveFailureCount: integer("consecutive_failure_count")
      .default(0)
      .notNull(),
    autoPausedAt: timestamp("auto_paused_at", { withTimezone: true }),
    approvalRequestedAt: timestamp("approval_requested_at", {
      withTimezone: true,
    }),
    approvalRequestedById: text("approval_requested_by_id").references(
      () => user.id,
      { onDelete: "set null" },
    ),
    approvedById: text("approved_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    publishedById: text("published_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    maxRunsPerMinute: integer("max_runs_per_minute").default(60).notNull(),
    maxExternalActionsPerMinute: integer("max_external_actions_per_minute")
      .default(30)
      .notNull(),
    circuitBreakerThreshold: integer("circuit_breaker_threshold")
      .default(5)
      .notNull(),
    circuitBreakerCooldownSeconds: integer("circuit_breaker_cooldown_seconds")
      .default(300)
      .notNull(),
    circuitOpenUntil: timestamp("circuit_open_until", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    // The triggering webhook event, promoted to a column for the dispatch index.
    // Kept in sync with `trigger.event` (validated at write time).
    triggerEvent: text("trigger_event").notNull(),
    // { event, filter? } — see automations/schema.ts TriggerSchema.
    trigger: jsonb("trigger")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    // Condition tree (leaf | and | or | not). Empty/absent = always match.
    conditions: jsonb("conditions")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    // Ordered list of { type, config } action descriptors.
    actions: jsonb("actions")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    // v2: live runs keep using trigger/conditions/actions until a new version
    // is published. Drafts live in workflow_drafts.
    engineVersion: integer("engine_version").default(1).notNull(),
    publishedVersionId: uuid("published_version_id"),
    triggerGeneration: integer("trigger_generation").default(0).notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    // NULL = every matching event runs.
    reentryPolicy: jsonb("reentry_policy").$type<{
      scope: "application";
      mode: "once" | "stage" | "cooldown";
      days?: number;
    }>(),
    // Time triggers fire only for thresholds crossed after this.
    timeActivatedAt: timestamp("time_activated_at", { withTimezone: true }),
    // Claim column of the time scan. NULL = not a time trigger.
    nextScanAt: timestamp("next_scan_at", { withTimezone: true }),
    lastAlertedAt: timestamp("last_alerted_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    // Dispatch hot path: on every emitted event, find enabled workflows for
    // this workspace listening to that event. Single index covers both filters.
    index("workflow_definitions_workspace_enabled_event_idx").on(
      table.workspaceId,
      table.enabled,
      table.triggerEvent,
    ),
    index("workflow_definitions_workspace_idx").on(table.workspaceId),
    index("workflow_definitions_published_version_idx").on(
      table.publishedVersionId,
    ),
    index("workflow_definitions_scan_idx")
      .on(table.nextScanAt)
      .where(sql`${table.nextScanAt} is not null`),
  ],
);

/**
 * Authenticated inbound trigger endpoint owned by one published workflow.
 * The URL token is stored only as a hash; the HMAC secret is encrypted at
 * rest and returned once when the endpoint is created. Keeping this separate
 * from outbound webhook_endpoints prevents delivery configuration from being
 * confused with an ingress capability.
 */
export const workflowWebhookEndpoints = pgTable(
  "workflow_webhook_endpoints",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflowDefinitions.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    secretCiphertext: text("secret_ciphertext").notNull(),
    secretIv: text("secret_iv").notNull(),
    secretTag: text("secret_tag").notNull(),
    // Draft 7 JSON Schema enforced on inbound payloads before a receipt/outbox
    // event is committed. The empty object keeps the default permissive.
    payloadSchema: jsonb("payload_schema")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    lastReceivedAt: timestamp("last_received_at", { withTimezone: true }),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("workflow_webhook_endpoints_workspace_token_uidx").on(
      table.workspaceId,
      table.tokenHash,
    ),
    index("workflow_webhook_endpoints_workspace_workflow_idx").on(
      table.workspaceId,
      table.workflowId,
      table.enabled,
    ),
  ],
);

/** One receipt per endpoint and external event identity. */
export const workflowWebhookReceipts = pgTable(
  "workflow_webhook_receipts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    endpointId: uuid("endpoint_id")
      .notNull()
      .references(() => workflowWebhookEndpoints.id, { onDelete: "cascade" }),
    externalEventId: text("external_event_id").notNull(),
    eventId: uuid("event_id").notNull(),
    payloadHash: text("payload_hash").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("workflow_webhook_receipts_endpoint_event_uidx").on(
      table.endpointId,
      table.externalEventId,
    ),
    index("workflow_webhook_receipts_workspace_received_idx").on(
      table.workspaceId,
      table.receivedAt,
    ),
  ],
);

/** Immutable published/edit history for a workflow definition. */
export const workflowDefinitionVersions = pgTable(
  "workflow_definition_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflowDefinitions.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    triggerEvent: text("trigger_event").notNull(),
    trigger: jsonb("trigger").notNull(),
    conditions: jsonb("conditions").notNull(),
    actions: jsonb("actions").notNull(),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    approvedById: text("approved_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    publishedById: text("published_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    maxRunsPerMinute: integer("max_runs_per_minute").default(60).notNull(),
    maxExternalActionsPerMinute: integer("max_external_actions_per_minute")
      .default(30)
      .notNull(),
    circuitBreakerThreshold: integer("circuit_breaker_threshold")
      .default(5)
      .notNull(),
    circuitBreakerCooldownSeconds: integer("circuit_breaker_cooldown_seconds")
      .default(300)
      .notNull(),
    schemaVersion: integer("schema_version").default(1).notNull(),
    graph: jsonb("graph")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    compilerVersion: integer("compiler_version").default(0).notNull(),
    contentHash: text("content_hash").default("").notNull(),
    layoutSnapshot: jsonb("layout_snapshot")
      .default(sql`'{"positions":{},"collapsedNodeIds":[]}'::jsonb`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("workflow_definition_versions_workflow_version_uidx").on(
      table.workflowId,
      table.version,
    ),
    index("workflow_definition_versions_workspace_created_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    index("workflow_definition_versions_content_hash_idx").on(
      table.workspaceId,
      table.contentHash,
    ),
  ],
);

/** Editable working copy. Saving never mutates the published snapshot. */
export const workflowDrafts = pgTable(
  "workflow_drafts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflowDefinitions.id, { onDelete: "cascade" }),
    revision: integer("revision").default(1).notNull(),
    graph: jsonb("graph")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    layout: jsonb("layout")
      .default(sql`'{"positions":{},"collapsedNodeIds":[]}'::jsonb`)
      .notNull(),
    updatedById: text("updated_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    contentHash: text("content_hash").notNull(),
    reviewHash: text("review_hash"),
    validationIssues: jsonb("validation_issues")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("workflow_drafts_workflow_uidx").on(table.workflowId),
    index("workflow_drafts_workspace_updated_idx").on(
      table.workspaceId,
      table.updatedAt,
    ),
  ],
);

/**
 * Server-generated automation changes proposed by Harly AI. A proposal is a
 * bounded, reviewable artifact: it is not a workflow draft and cannot publish
 * or invoke an automation handler. The base revision/hash make stale chat and
 * editor responses fail closed when the user keeps editing.
 */
export const automationAiProposals = pgTable(
  "automation_ai_proposals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    actorId: text("actor_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    workflowId: uuid("workflow_id").references(() => workflowDefinitions.id, {
      onDelete: "cascade",
    }),
    baseRevision: integer("base_revision"),
    baseContentHash: text("base_content_hash"),
    /** Hash of the local Builder snapshot used to author the proposal. */
    localSnapshotHash: text("local_snapshot_hash"),
    name: text("name").notNull(),
    description: text("description"),
    graph: jsonb("graph").notNull(),
    layout: jsonb("layout").notNull(),
    /** Control-plane limits proposed alongside, but never embedded in, graph JSON. */
    operationalPolicy: jsonb("operational_policy"),
    /** Stable, reviewable diff calculated against the verified base snapshot. */
    diff: jsonb("diff")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    validationIssues: jsonb("validation_issues")
      .default(sql`'[]'::jsonb`)
      .notNull(),
    simulation: jsonb("simulation"),
    /** Non-secret redaction/audit facts for retained proposal payloads. */
    redactionMetadata: jsonb("redaction_metadata")
      .default(sql`'{"version":1,"secretsRedacted":true}'::jsonb`)
      .notNull(),
    // prepared | applying | applied | expired | rejected
    status: text("status").default("prepared").notNull(),
    applyActionId: text("apply_action_id"),
    appliedRevision: integer("applied_revision"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (table) => [
    index("automation_ai_proposals_workspace_actor_idx").on(
      table.workspaceId,
      table.actorId,
      table.createdAt,
    ),
    index("automation_ai_proposals_workflow_idx").on(
      table.workspaceId,
      table.workflowId,
      table.createdAt,
    ),
    uniqueIndex("automation_ai_proposals_workspace_action_uidx").on(
      table.workspaceId,
      table.applyActionId,
    ),
    index("automation_ai_proposals_expires_idx").on(table.expiresAt),
  ],
);

/**
 * Durable, workspace-scoped jobs for AI automation work that must outlive an
 * HTTP request. Jobs are deliberately generic so long simulations, future
 * provider-backed dry runs, and resumable build phases share one lease and
 * retry contract. Payloads/results are bounded by the application layer and
 * must never contain provider credentials.
 */
export const automationAiJobs = pgTable(
  "automation_ai_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    actorId: text("actor_id").notNull().references(() => user.id, {
      onDelete: "cascade",
    }),
    kind: text("kind").notNull(),
    status: text("status").default("queued").notNull(),
    idempotencyKey: text("idempotency_key"),
    input: jsonb("input").notNull(),
    result: jsonb("result"),
    error: text("error"),
    attemptCount: integer("attempt_count").default(0).notNull(),
    maxAttempts: integer("max_attempts").default(3).notNull(),
    availableAt: timestamp("available_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedBy: text("locked_by"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    metrics: jsonb("metrics"),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("automation_ai_jobs_workspace_idempotency_uidx").on(
      table.workspaceId,
      table.idempotencyKey,
    ),
    index("automation_ai_jobs_queue_idx").on(
      table.status,
      table.availableAt,
      table.leaseUntil,
    ),
    index("automation_ai_jobs_workspace_created_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
  ],
);

/**
 * Each execution of a workflow — the audit + debug + replay record. Inserted
 * with `status = 'running'` before the engine runs, so a crashed process leaves
 * a reclaimable row (same pattern as webhook_deliveries, trade-off T3).
 */
export const workflowRuns = pgTable(
  "workflow_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflowDefinitions.id, { onDelete: "cascade" }),
    triggerEvent: text("trigger_event").notNull(),
    // The data payload of the emitted event that started this run.
    triggerPayload: jsonb("trigger_payload")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    // { matched, evaluated: [...] } — what the condition evaluator produced.
    conditionResult: jsonb("condition_result"),
    status: workflowRunStatusEnum("status").default("running").notNull(),
    // v2 uses a graph cursor; legacy step indexes/status remain untouched.
    engineVersion: integer("engine_version").default(1).notNull(),
    // Explicit NO ACTION: versions are only removed together with their
    // definition, which cascades to the runs in the same statement.
    versionId: uuid("version_id").references(
      () => workflowDefinitionVersions.id,
      { onDelete: "no action" },
    ),
    logicalStatus: text("logical_status"),
    cursorNodeId: text("cursor_node_id"),
    // Set while a retry is waiting. It survives worker replacement so the
    // next lease can request the failed action again without deleting evidence.
    retryNodeId: text("retry_node_id"),
    fenceToken: bigint("fence_token", { mode: "number" }).default(0).notNull(),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    contextSnapshot: jsonb("context_snapshot"),
    definitionVersion: integer("definition_version").default(1).notNull(),
    // Immutable definition used by this run. Never execute a live mutable row.
    definitionSnapshot: jsonb("definition_snapshot")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    // Stable source event identity prevents duplicate runs when a domain event
    // is delivered more than once or multiple web replicas race to dispatch it.
    sourceEventId: text("source_event_id"),
    // Durable worker state. A run is leased, heartbeated, and retried instead
    // of being executed optimistically by whichever process sees it first.
    attemptCount: integer("attempt_count").default(0).notNull(),
    maxAttempts: integer("max_attempts").default(3).notNull(),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedBy: text("locked_by"),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    deadLetteredAt: timestamp("dead_lettered_at", { withTimezone: true }),
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
    startStepIndex: integer("start_step_index").default(0).notNull(),
    replayOfRunId: uuid("replay_of_run_id"),
    // Best-effort async: a stalled `running` row is reclaimed by the cron,
    // mirroring dispatchDueWebhooks. Used to detect re-entrant loops too.
    startedAt: timestamp("started_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    // Parent run when this run was triggered by an action of another run
    // (loop-detection, FASE 2.4). Null for runs started directly by an event.
    parentRunId: uuid("parent_run_id"),
    // Every event chain has a stable root even after its first run finishes.
    // It makes loop protection and the cross-workflow effect budget enforceable
    // without walking an unbounded parent hierarchy at dispatch time.
    rootRunId: uuid("root_run_id"),
    lineageDepth: integer("lineage_depth").default(0).notNull(),
    lineageExternalActions: integer("lineage_external_actions")
      .default(0)
      .notNull(),
    error: text("error"),
    // Who the run is about. Plain ids without a foreign key: events about a
    // deleted record still have to start runs. Erasure clears them.
    applicationId: uuid("application_id"),
    candidateId: uuid("candidate_id"),
    // A failed run someone has dealt with.
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    acknowledgedById: text("acknowledged_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (table) => [
    // Required for composite FKs (workspace_id, id) from child tables.
    uniqueIndex("workflow_runs_workspace_id_uidx").on(
      table.workspaceId,
      table.id,
    ),
    index("workflow_runs_workspace_started_idx").on(
      table.workspaceId,
      table.startedAt.desc().nullsFirst(),
      table.id.desc().nullsFirst(),
    ),
    index("workflow_runs_workspace_workflow_started_idx").on(
      table.workspaceId,
      table.workflowId,
      table.startedAt,
    ),
    index("workflow_runs_status_started_idx").on(table.status, table.startedAt),
    index("workflow_runs_candidate_idx")
      .on(table.workspaceId, table.candidateId, table.startedAt)
      .where(sql`${table.candidateId} is not null`),
    index("workflow_runs_application_idx")
      .on(table.workspaceId, table.workflowId, table.applicationId)
      .where(sql`${table.applicationId} is not null`),
    index("workflow_runs_attention_idx")
      .on(table.workspaceId, table.startedAt)
      .where(
        sql`${table.logicalStatus} in ('failed', 'uncertain') and ${table.acknowledgedAt} is null`,
      ),
    index("workflow_runs_parent_idx").on(table.parentRunId),
    index("workflow_runs_root_idx").on(table.workspaceId, table.rootRunId),
    index("workflow_runs_v2_queue_idx").on(
      table.engineVersion,
      table.logicalStatus,
      table.nextAttemptAt,
      table.leaseUntil,
    ),
    check(
      "workflow_runs_engine_version_check",
      sql`${table.engineVersion} in (1, 2)`,
    ),
    check(
      "workflow_runs_v2_state_check",
      sql`${table.engineVersion} = 1 or (${table.versionId} is not null and ${table.logicalStatus} is not null and ${table.logicalStatus} in ('queued', 'running', 'waiting', 'retrying', 'succeeded', 'completed_with_warnings', 'stopped', 'failed', 'uncertain', 'cancelled'))`,
    ),
    index("workflow_runs_replay_idx").on(table.replayOfRunId),
    index("workflow_runs_queue_idx").on(
      table.status,
      table.nextAttemptAt,
      table.lockedAt,
    ),
    uniqueIndex("workflow_runs_source_event_uidx").on(
      table.workspaceId,
      table.workflowId,
      table.sourceEventId,
    ),
  ],
);

/**
 * One row per workflow and minute. Reservations are updated atomically before
 * external I/O, so concurrent workers cannot all observe the same stale count.
 */
export const workflowRunBuckets = pgTable(
  "workflow_run_buckets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflowDefinitions.id, { onDelete: "cascade" }),
    bucketStart: timestamp("bucket_start", { withTimezone: true }).notNull(),
    reserved: integer("reserved").default(0).notNull(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("workflow_run_buckets_window_uidx").on(
      table.workspaceId,
      table.workflowId,
      table.bucketStart,
    ),
    index("workflow_run_buckets_cleanup_idx").on(table.bucketStart),
    check("workflow_run_buckets_reserved_check", sql`${table.reserved} >= 0`),
  ],
);

/** Workspace-wide Automations guardrails and the current pause attribution. */
export const workspaceAutomationPolicies = pgTable(
  "workspace_automation_policies",
  {
    workspaceId: text("workspace_id")
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").default(true).notNull(),
    maxRunsPerMinute: integer("max_runs_per_minute").default(300).notNull(),
    maxExternalActionsPerMinute: integer("max_external_actions_per_minute")
      .default(150)
      .notNull(),
    maxConcurrentRuns: integer("max_concurrent_runs").default(20).notNull(),
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    pausedById: text("paused_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    pauseReason: text("pause_reason"),
    updatedById: text("updated_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (table) => [
    check(
      "workspace_automation_policies_run_limit_check",
      sql`${table.maxRunsPerMinute} > 0`,
    ),
    check(
      "workspace_automation_policies_external_limit_check",
      sql`${table.maxExternalActionsPerMinute} > 0`,
    ),
    check(
      "workspace_automation_policies_concurrent_limit_check",
      sql`${table.maxConcurrentRuns} > 0`,
    ),
  ],
);

/** Atomic workspace-wide run admission reservations, one row per UTC minute. */
export const workspaceAutomationRunBuckets = pgTable(
  "workspace_automation_run_buckets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    bucketStart: timestamp("bucket_start", { withTimezone: true }).notNull(),
    reserved: integer("reserved").default(0).notNull(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("workspace_automation_run_buckets_window_uidx").on(
      table.workspaceId,
      table.bucketStart,
    ),
    index("workspace_automation_run_buckets_cleanup_idx").on(table.bucketStart),
    check("workspace_automation_run_buckets_reserved_check", sql`${table.reserved} >= 0`),
  ],
);

/** Atomic workspace-wide external-effect reservations, one row per UTC minute. */
export const workspaceAutomationExternalActionBuckets = pgTable(
  "workspace_automation_external_action_buckets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    bucketStart: timestamp("bucket_start", { withTimezone: true }).notNull(),
    reserved: integer("reserved").default(0).notNull(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("workspace_automation_external_action_buckets_window_uidx").on(
      table.workspaceId,
      table.bucketStart,
    ),
    index("workspace_automation_external_action_buckets_cleanup_idx").on(
      table.bucketStart,
    ),
    check(
      "workspace_automation_external_action_buckets_reserved_check",
      sql`${table.reserved} >= 0`,
    ),
  ],
);

export const workflowExternalActionBuckets = pgTable(
  "workflow_external_action_buckets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflowDefinitions.id, { onDelete: "cascade" }),
    bucketStart: timestamp("bucket_start", { withTimezone: true }).notNull(),
    reserved: integer("reserved").default(0).notNull(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("workflow_external_action_buckets_window_uidx").on(
      table.workspaceId,
      table.workflowId,
      table.bucketStart,
    ),
    index("workflow_external_action_buckets_cleanup_idx").on(table.bucketStart),
    check("workflow_external_action_buckets_reserved_check", sql`${table.reserved} >= 0`),
  ],
);

/**
 * Idempotency receipts for the exceptional case where a reserved action is
 * stopped by a workspace pause before its provider callback starts.
 */
export const workflowExternalActionRefunds = pgTable(
  "workflow_external_action_refunds",
  {
    reservationId: uuid("reservation_id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflowDefinitions.id, { onDelete: "cascade" }),
    rootRunId: uuid("root_run_id")
      .notNull()
      .references(() => workflowRuns.id, { onDelete: "cascade" }),
    bucketStart: timestamp("bucket_start", { withTimezone: true }).notNull(),
    refundedAt: timestamp("refunded_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("workflow_external_action_refunds_cleanup_idx").on(table.refundedAt),
  ],
);

/**
 * Granular per-action log inside a run — one row per executed action, with its
 * input and result. Powers the run timeline in the dashboard and replay.
 */
export const workflowNodeExecutions = pgTable(
  "workflow_node_executions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    runId: uuid("run_id").notNull(),
    nodeId: text("node_id").notNull(),
    status: text("status").default("pending").notNull(),
    inputSnapshot: jsonb("input_snapshot"),
    output: jsonb("output"),
    resolvedPort: text("resolved_port"),
    errorCode: text("error_code"),
    // Structured, redacted execution diagnostics for the inspector and AI
    // repair proposals. Provider response bodies and secrets never belong here.
    errorDetails: jsonb("error_details"),
    retryable: boolean("retryable").default(false).notNull(),
    waitingKind: text("waiting_kind"),
    waitingEventName: text("waiting_event_name"),
    // Outbox identity high-water mark captured when an event wait is
    // registered. It lets the scheduler recover an event committed in the
    // small window around wait registration without replaying older events.
    waitingEventCursor: bigint("waiting_event_cursor", { mode: "number" }),
    waitingResourceId: text("waiting_resource_id"),
    // Explicitly distinguishes a document-request package from a signed
    // document. Both are resolved through the document wait path, but their
    // state lives in different tables and must not be inferred from a UUID.
    waitingResourceType: text("waiting_resource_type"),
    deadlineAt: timestamp("deadline_at", { withTimezone: true }),
    effectKey: text("effect_key").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    // Composite unique must exist before child FKs (workspace_id, id). Keep
    // this constraint early so generate / hand-order SQL can reference it.
    uniqueIndex("workflow_node_executions_workspace_id_uidx").on(
      table.workspaceId,
      table.id,
    ),
    foreignKey({
      columns: [table.workspaceId, table.runId],
      foreignColumns: [workflowRuns.workspaceId, workflowRuns.id],
    }).onDelete("cascade"),
    uniqueIndex("workflow_node_executions_run_node_uidx").on(
      table.runId,
      table.nodeId,
    ),
    uniqueIndex("workflow_node_executions_effect_uidx").on(table.effectKey),
    index("workflow_node_executions_event_wait_idx")
      .on(table.workspaceId, table.waitingEventName, table.waitingEventCursor)
      .where(
        sql`${table.status} = 'waiting' and ${table.waitingKind} = 'event'`,
      ),
    check(
      "workflow_node_executions_status_check",
      sql`${table.status} in ('pending', 'running', 'waiting', 'succeeded', 'failed', 'skipped', 'cancelled', 'uncertain')`,
    ),
  ],
);

/** Attempt evidence is separate from the stable node/effect identity. */
export const workflowNodeAttempts = pgTable(
  "workflow_node_attempts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    executionId: uuid("execution_id").notNull(),
    attemptNo: integer("attempt_no").notNull(),
    fenceToken: bigint("fence_token", { mode: "number" }).notNull(),
    status: text("status").default("running").notNull(),
    errorCode: text("error_code"),
    errorDetails: jsonb("error_details"),
    providerRef: text("provider_ref"),
    startedAt: timestamp("started_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.executionId],
      foreignColumns: [
        workflowNodeExecutions.workspaceId,
        workflowNodeExecutions.id,
      ],
    }).onDelete("cascade"),
    uniqueIndex("workflow_node_attempts_execution_attempt_uidx").on(
      table.executionId,
      table.attemptNo,
    ),
    check(
      "workflow_node_attempts_number_check",
      sql`${table.attemptNo} > 0 and ${table.fenceToken} > 0`,
    ),
    check(
      "workflow_node_attempts_status_check",
      sql`${table.status} in ('running', 'waiting', 'succeeded', 'failed', 'uncertain', 'cancelled')`,
    ),
  ],
);

/** One vote per eligible actor for a durable approval node. */
export const workflowApprovalVotes = pgTable(
  "workflow_approval_votes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    executionId: uuid("execution_id").notNull(),
    actorId: text("actor_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    decision: text("decision").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.executionId],
      foreignColumns: [
        workflowNodeExecutions.workspaceId,
        workflowNodeExecutions.id,
      ],
    }).onDelete("cascade"),
    uniqueIndex("workflow_approval_votes_execution_actor_uidx").on(
      table.executionId,
      table.actorId,
    ),
    index("workflow_approval_votes_workspace_execution_idx").on(
      table.workspaceId,
      table.executionId,
    ),
    check(
      "workflow_approval_votes_decision_check",
      sql`${table.decision} in ('approved', 'rejected')`,
    ),
  ],
);

export const workflowRunSteps = pgTable(
  "workflow_run_steps",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => workflowRuns.id, { onDelete: "cascade" }),
    // Nullable for backwards-compatible migration of historical steps. New
    // steps always set this deterministic action position.
    stepIndex: integer("step_index"),
    actionType: text("action_type").notNull(),
    actionInput: jsonb("action_input")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    // { success, error?, data? } — the action's normalized result.
    result: jsonb("result"),
    status: text("status").default("pending").notNull(),
    effectKey: text("effect_key"),
    retryable: boolean("retryable").default(false).notNull(),
    attemptCount: integer("attempt_count").default(1).notNull(),
    errorCode: text("error_code"),
    startedAt: timestamp("started_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    index("workflow_run_steps_run_idx").on(table.runId),
    uniqueIndex("workflow_run_steps_run_step_uidx").on(
      table.runId,
      table.stepIndex,
    ),
  ],
);

/**
 * Durable effect ledger for workflow actions. The unique run/step key lets a
 * retry resume a completed action without executing it again. External
 * providers still receive the same effect key so they can offer idempotency
 * at their boundary as well.
 */
export const workflowActionEffects = pgTable(
  "workflow_action_effects",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => workflowRuns.id, { onDelete: "cascade" }),
    stepIndex: integer("step_index").notNull(),
    effectKey: text("effect_key").notNull(),
    status: text("status").default("pending").notNull(),
    result: jsonb("result"),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("workflow_action_effects_run_step_uidx").on(
      table.runId,
      table.stepIndex,
    ),
    uniqueIndex("workflow_action_effects_effect_key_uidx").on(table.effectKey),
    index("workflow_action_effects_workspace_status_idx").on(
      table.workspaceId,
      table.status,
    ),
  ],
);

/**
 * Rows created by "Load sample data", one row per tracked entity. Removal
 * deletes exactly these rows, in foreign-key order, and nothing else. There is
 * no foreign key on entity_id because it points at several tables.
 */
export const sampleDataItems = pgTable(
  "sample_data_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    batchId: uuid("batch_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("sample_data_items_entity_uidx").on(
      table.workspaceId,
      table.entityType,
      table.entityId,
    ),
    index("sample_data_items_workspace_batch_idx").on(
      table.workspaceId,
      table.batchId,
    ),
  ],
);

/**
 * A member's getting-started checklist state in one workspace. A missing row
 * means the defaults (not dismissed, nothing skipped). Completion is never
 * stored here; it is derived from real workspace data.
 */
export const setupChecklistStates = pgTable(
  "setup_checklist_states",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    skippedKeys: jsonb("skipped_keys")
      .$type<string[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    ...timestamps(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.userId] })],
);

/**
 * Workspace-level named secrets, encrypted at rest (AES-256-GCM, same scheme
 * as webhook endpoint secrets). Referenced from `http_request` actions as
 * `{{secrets.NAME}}` so secrets never sit in plaintext inside the actions
 * jsonb (trade-off T4). Write-once values; rotate by deleting + recreating.
 */
export const workspaceSecrets = pgTable(
  "workspace_secrets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // Encrypted value (ciphertext / iv / tag, all base64 — see lib/crypto).
    secretCiphertext: text("secret_ciphertext").notNull(),
    secretIv: text("secret_iv").notNull(),
    secretTag: text("secret_tag").notNull(),
    description: text("description"),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("workspace_secrets_ws_name_idx").on(
      table.workspaceId,
      table.name,
    ),
  ],
);

export type WorkflowDefinition = typeof workflowDefinitions.$inferSelect;
export type NewWorkflowDefinition = typeof workflowDefinitions.$inferInsert;
export type WorkflowDefinitionVersion =
  typeof workflowDefinitionVersions.$inferSelect;
export type NewWorkflowDefinitionVersion =
  typeof workflowDefinitionVersions.$inferInsert;
export type WorkflowWebhookEndpoint =
  typeof workflowWebhookEndpoints.$inferSelect;
export type NewWorkflowWebhookEndpoint =
  typeof workflowWebhookEndpoints.$inferInsert;
export type WorkflowWebhookReceipt =
  typeof workflowWebhookReceipts.$inferSelect;
export type NewWorkflowWebhookReceipt =
  typeof workflowWebhookReceipts.$inferInsert;
export type WorkflowDraft = typeof workflowDrafts.$inferSelect;
export type NewWorkflowDraft = typeof workflowDrafts.$inferInsert;
export type WorkflowRun = typeof workflowRuns.$inferSelect;
export type NewWorkflowRun = typeof workflowRuns.$inferInsert;
export type WorkflowNodeExecution = typeof workflowNodeExecutions.$inferSelect;
export type NewWorkflowNodeExecution =
  typeof workflowNodeExecutions.$inferInsert;
export type WorkflowNodeAttempt = typeof workflowNodeAttempts.$inferSelect;
export type NewWorkflowNodeAttempt = typeof workflowNodeAttempts.$inferInsert;
export type WorkflowApprovalVote = typeof workflowApprovalVotes.$inferSelect;
export type NewWorkflowApprovalVote = typeof workflowApprovalVotes.$inferInsert;
export type WorkflowRunStep = typeof workflowRunSteps.$inferSelect;
export type NewWorkflowRunStep = typeof workflowRunSteps.$inferInsert;
export type WorkflowActionEffect = typeof workflowActionEffects.$inferSelect;
export type NewWorkflowActionEffect = typeof workflowActionEffects.$inferInsert;
export type WorkspaceSecret = typeof workspaceSecrets.$inferSelect;
export type NewWorkspaceSecret = typeof workspaceSecrets.$inferInsert;

export type NewAiConversation = typeof aiConversations.$inferInsert;
export type AiMessage = typeof aiMessages.$inferSelect;
export type NewAiMessage = typeof aiMessages.$inferInsert;
export type AiActionReceipt = typeof aiActionReceipts.$inferSelect;
export type NewAiActionReceipt = typeof aiActionReceipts.$inferInsert;
export type AutomationAiJob = typeof automationAiJobs.$inferSelect;
export type NewAutomationAiJob = typeof automationAiJobs.$inferInsert;

// ── MCP OAuth authorization server ──────────────────────────────────────────
// Harly's MCP endpoint (`/mcp`) is an OAuth 2.1 resource server whose
// authorization server lives in the same app (apps/web/src/lib/mcp/oauth).
// Tokens are opaque; only SHA-256 hashes are stored.

/** Per-workspace MCP policy. Absent row = defaults (enabled, any client). */
export const workspaceMcpSettings = pgTable(
  "workspace_mcp_settings",
  {
    workspaceId: text("workspace_id")
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").default(true).notNull(),
    // "any" = any client passing CIMD/DCR validation, "known_only" = bundled
    // list of known MCP clients only.
    clientMode: text("client_mode").default("any").notNull(),
    allowDcr: boolean("allow_dcr").default(true).notNull(),
    // null = every scope in MCP_SCOPES may be granted.
    maxScopes: text("max_scopes").array(),
    updatedBy: text("updated_by").references(() => user.id, {
      onDelete: "set null",
    }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    check(
      "workspace_mcp_settings_client_mode_check",
      sql`${table.clientMode} in ('any', 'known_only')`,
    ),
  ],
);

/**
 * OAuth clients: registered via RFC 7591 (`source = 'dcr'`, `client_id` is a
 * generated opaque id) or discovered from a Client ID Metadata Document
 * (`source = 'cimd'`, `client_id` is the https URL; row is a metadata cache).
 */
export const mcpOauthClients = pgTable(
  "mcp_oauth_clients",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    clientId: text("client_id").notNull(),
    source: text("source").notNull(),
    name: text("name").notNull(),
    redirectUris: text("redirect_uris").array().notNull(),
    logoUri: text("logo_uri"),
    clientUri: text("client_uri"),
    // DCR rows expire if never used; CIMD rows are re-fetched after this.
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    // Set by an operator to refuse the client everywhere.
    blockedAt: timestamp("blocked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("mcp_oauth_clients_client_id_idx").on(table.clientId),
    index("mcp_oauth_clients_expires_idx").on(table.expiresAt),
    check(
      "mcp_oauth_clients_source_check",
      sql`${table.source} in ('dcr', 'cimd')`,
    ),
  ],
);

/** A user's approval of one client in one workspace. Revoking it kills every token. */
export const mcpGrants = pgTable(
  "mcp_grants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    clientId: text("client_id").notNull(),
    clientName: text("client_name").notNull(),
    clientHost: text("client_host"),
    scopes: text("scopes").array().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    // Absolute cap (90 days from consent).
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: text("revoked_by").references(() => user.id, {
      onDelete: "set null",
    }),
    revokeReason: text("revoke_reason"),
  },
  (table) => [
    index("mcp_grants_workspace_idx").on(table.workspaceId, table.createdAt),
    index("mcp_grants_user_idx").on(table.userId, table.workspaceId),
  ],
);

/** Single-use authorization codes (60 s). */
export const mcpAuthorizationCodes = pgTable(
  "mcp_authorization_codes",
  {
    codeHash: text("code_hash").primaryKey(),
    grantId: uuid("grant_id")
      .notNull()
      .references(() => mcpGrants.id, { onDelete: "cascade" }),
    clientId: text("client_id").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    codeChallenge: text("code_challenge").notNull(),
    resource: text("resource").notNull(),
    scopes: text("scopes").array().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("mcp_authorization_codes_expires_idx").on(table.expiresAt)],
);

/** Access (15 min) and refresh (rotated, idle 30 d) token hashes. */
export const mcpTokens = pgTable(
  "mcp_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tokenHash: text("token_hash").notNull(),
    // "access" | "refresh"
    kind: text("kind").notNull(),
    grantId: uuid("grant_id")
      .notNull()
      .references(() => mcpGrants.id, { onDelete: "cascade" }),
    resource: text("resource").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // Refresh tokens: set when rotated. Presenting a used one again = reuse.
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("mcp_tokens_hash_idx").on(table.tokenHash),
    index("mcp_tokens_grant_idx").on(table.grantId),
    index("mcp_tokens_expires_idx").on(table.expiresAt),
    check("mcp_tokens_kind_check", sql`${table.kind} in ('access', 'refresh')`),
  ],
);

// ---------------------------------------------------------------------------
// Team notifications (0.7.0)
// ---------------------------------------------------------------------------

/** A member's own preferences. No row means the workspace or built-in defaults. */
export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    categories: jsonb("categories")
      .$type<NotificationCategoryPreferences>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    // Minute of the local day the digest is due.
    digestMinute: integer("digest_minute").default(480).notNull(),
    // Allowed weekdays, 0 (Sunday) to 6. NULL = every day.
    digestDays: integer("digest_days").array(),
    quietStart: integer("quiet_start"),
    quietEnd: integer("quiet_end"),
    timezone: text("timezone"),
    ...timestamps(),
  },
  (table) => [
    primaryKey({
      name: "notification_preferences_pk",
      columns: [table.workspaceId, table.userId],
    }),
    check(
      "notification_preferences_digest_minute_check",
      sql`${table.digestMinute} between 0 and 1439`,
    ),
    check(
      "notification_preferences_digest_days_check",
      sql`${table.digestDays} <@ array[0, 1, 2, 3, 4, 5, 6]`,
    ),
    check(
      "notification_preferences_quiet_check",
      sql`num_nulls(${table.quietStart}, ${table.quietEnd}) in (0, 2) and ${table.quietStart} between 0 and 1439 and ${table.quietEnd} between 0 and 1439`,
    ),
  ],
);

/** Follow or mute one job or one candidate. */
export const subscriptions = pgTable(
  "subscriptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id").references(() => candidates.id, {
      onDelete: "cascade",
    }),
    state: text("state").$type<"following" | "muted">().notNull(),
    ...timestamps(),
  },
  (table) => [
    check(
      "subscriptions_target_check",
      sql`num_nonnulls(${table.jobId}, ${table.candidateId}) = 1`,
    ),
    check(
      "subscriptions_state_check",
      sql`${table.state} in ('following', 'muted')`,
    ),
    // NULLs are distinct, so each index only constrains its own target.
    uniqueIndex("subscriptions_user_job_uidx").on(
      table.workspaceId,
      table.userId,
      table.jobId,
    ),
    uniqueIndex("subscriptions_user_candidate_uidx").on(
      table.workspaceId,
      table.userId,
      table.candidateId,
    ),
    index("subscriptions_job_idx").on(table.jobId),
    index("subscriptions_candidate_idx").on(table.candidateId),
  ],
);

/** Team emails waiting to be batched. Holds ids and enum values, never text. */
export const teamEmailQueue = pgTable(
  "team_email_queue",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    category: text("category").notNull(),
    type: text("type").notNull(),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id").references(() => candidates.id, {
      onDelete: "cascade",
    }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "cascade",
    }),
    params: jsonb("params")
      .$type<Record<string, string | number | boolean | null>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    mode: text("mode").$type<"batch" | "digest" | "deferred">().notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    // Set when claimed. Cascade: a purged outbox row must not make its items
    // look unclaimed and be sent again.
    outboxId: uuid("outbox_id").references(() => emailOutbox.id, {
      onDelete: "cascade",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "team_email_queue_mode_check",
      sql`${table.mode} in ('batch', 'digest', 'deferred')`,
    ),
    uniqueIndex("team_email_queue_dedupe_uidx").on(
      table.workspaceId,
      table.userId,
      table.dedupeKey,
    ),
    // Cross-workspace scan of the flush job.
    index("team_email_queue_due_idx")
      .on(table.dueAt)
      .where(sql`${table.outboxId} is null`),
    index("team_email_queue_outbox_idx").on(table.outboxId),
    index("team_email_queue_candidate_idx").on(table.candidateId),
  ],
);

export type NotificationPreference = typeof notificationPreferences.$inferSelect;
export type Subscription = typeof subscriptions.$inferSelect;
export type TeamEmailQueueRow = typeof teamEmailQueue.$inferSelect;

// ---------------------------------------------------------------------------
// Interview scheduling (0.7.0). Staff data except where noted.
// ---------------------------------------------------------------------------

/** Versioned booking rules; the full shape is validated by the application. */
export type InterviewBookingRules = { v: 1 } & Record<string, unknown>;
export type TimeSlot = { start: string; end: string };

/** One row per member who changed something. No row means everything inherited. */
export const interviewerAvailability = pgTable(
  "interviewer_availability",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    timeZone: text("time_zone"),
    weekly: jsonb("weekly").$type<WeeklyAvailability>(),
    // NULL = 4.
    maxPerDay: integer("max_per_day"),
    maxPerWeek: integer("max_per_week"),
    checkExternal: boolean("check_external").default(true).notNull(),
    // NULL = the member's own email.
    externalCalendarEmail: text("external_calendar_email"),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("interviewer_availability_user_uidx").on(
      table.workspaceId,
      table.userId,
    ),
    check(
      "interviewer_availability_limits_check",
      sql`${table.maxPerDay} > 0 and ${table.maxPerWeek} > 0`,
    ),
  ],
);

/** Days off and extra hours, in the interviewer's own time zone. */
export const interviewerAvailabilityExceptions = pgTable(
  "interviewer_availability_exceptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    dateFrom: date("date_from").notNull(),
    dateTo: date("date_to").notNull(),
    kind: text("kind").$type<"off" | "extra">().notNull(),
    // Both NULL = the whole day (only for `off`).
    startMinute: integer("start_minute"),
    endMinute: integer("end_minute"),
    note: text("note"),
    ...timestamps(),
  },
  (table) => [
    index("interviewer_availability_exceptions_user_idx").on(
      table.workspaceId,
      table.userId,
      table.dateTo,
    ),
    check(
      "interviewer_availability_exceptions_kind_check",
      sql`${table.kind} in ('off', 'extra')`,
    ),
    check(
      "interviewer_availability_exceptions_dates_check",
      sql`${table.dateTo} >= ${table.dateFrom}`,
    ),
    check(
      "interviewer_availability_exceptions_minutes_check",
      sql`num_nulls(${table.startMinute}, ${table.endMinute}) in (0, 2) and ${table.startMinute} >= 0 and ${table.endMinute} <= 1440 and ${table.endMinute} > ${table.startMinute} and (${table.kind} = 'off' or ${table.startMinute} is not null)`,
    ),
  ],
);

export const interviewTemplates = pgTable(
  "interview_templates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    publicName: text("public_name"),
    rules: jsonb("rules").$type<InterviewBookingRules>().notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (table) => [
    index("interview_templates_workspace_idx").on(
      table.workspaceId,
      table.archivedAt,
    ),
  ],
);

/** An invitation to book. Holds candidate data: note and time zone. */
export const interviewInvitations = pgTable(
  "interview_invitations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id").notNull(),
    candidateId: uuid("candidate_id").notNull(),
    jobId: uuid("job_id").notNull(),
    templateId: uuid("template_id").references(() => interviewTemplates.id, {
      onDelete: "set null",
    }),
    // Snapshot at send time: editing the template never changes a live link.
    rules: jsonb("rules").$type<InterviewBookingRules>().notNull(),
    status: text("status")
      .$type<"open" | "booked" | "expired" | "revoked">()
      .default("open")
      .notNull(),
    offeredSlots: jsonb("offered_slots").$type<TimeSlot[]>(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // Bumping it invalidates every link already sent.
    tokenVersion: integer("token_version").default(1).notNull(),
    interviewId: uuid("interview_id").references(() => interviews.id, {
      onDelete: "set null",
    }),
    candidateTimeZone: text("candidate_time_zone"),
    candidateNote: text("candidate_note"),
    noteAt: timestamp("note_at", { withTimezone: true }),
    rescheduleCount: integer("reschedule_count").default(0).notNull(),
    reminderCount: integer("reminder_count").default(0).notNull(),
    lastRemindedAt: timestamp("last_reminded_at", { withTimezone: true }),
    effectsCompletedAt: timestamp("effects_completed_at", {
      withTimezone: true,
    }),
    closeReason: text("close_reason").$type<
      "application_closed" | "manual" | "booked_manually"
    >(),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (table) => [
    // Keeps workspace, candidate and job equal to the application's. ON UPDATE
    // CASCADE so moving an application (candidate merge) carries its
    // invitations: never re-point `candidate_id` here directly.
    foreignKey({
      name: "interview_invitations_application_context_fk",
      columns: [
        table.workspaceId,
        table.applicationId,
        table.candidateId,
        table.jobId,
      ],
      foreignColumns: [
        applications.workspaceId,
        applications.id,
        applications.candidateId,
        applications.jobId,
      ],
    })
      .onDelete("cascade")
      .onUpdate("cascade"),
    check(
      "interview_invitations_status_check",
      sql`${table.status} in ('open', 'booked', 'expired', 'revoked')`,
    ),
    check(
      "interview_invitations_close_reason_check",
      sql`${table.closeReason} in ('application_closed', 'manual', 'booked_manually')`,
    ),
    unique("interview_invitations_workspace_id_uq").on(
      table.workspaceId,
      table.id,
    ),
    uniqueIndex("interview_invitations_interview_uidx").on(table.interviewId),
    uniqueIndex("interview_invitations_open_uidx")
      .on(table.applicationId, table.templateId)
      .where(sql`${table.status} = 'open'`),
    index("interview_invitations_workspace_status_idx").on(
      table.workspaceId,
      table.status,
      table.expiresAt,
    ),
    index("interview_invitations_application_idx").on(table.applicationId),
    index("interview_invitations_candidate_idx").on(table.candidateId),
    // Booked invitations whose side effects still have to run.
    index("interview_invitations_effects_idx")
      .on(table.updatedAt)
      .where(
        sql`${table.status} = 'booked' and ${table.effectsCompletedAt} is null`,
      ),
  ],
);

/** Slots reserved by an open invitation. Deleted on book, revoke and expiry. */
export const interviewHolds = pgTable(
  "interview_holds",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    invitationId: uuid("invitation_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      name: "interview_holds_invitation_fk",
      columns: [table.workspaceId, table.invitationId],
      foreignColumns: [
        interviewInvitations.workspaceId,
        interviewInvitations.id,
      ],
    }).onDelete("cascade"),
    check(
      "interview_holds_range_check",
      sql`${table.endsAt} > ${table.startsAt}`,
    ),
    index("interview_holds_user_idx").on(
      table.workspaceId,
      table.userId,
      table.startsAt,
    ),
    index("interview_holds_invitation_idx").on(table.invitationId),
  ],
);

/** Busy blocks read from external calendars, start and end only. */
export const calendarBusyCache = pgTable(
  "calendar_busy_cache",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    provider: text("provider")
      .$type<"google" | "outlook" | "ics_feed">()
      .notNull(),
    rangeStart: timestamp("range_start", { withTimezone: true }).notNull(),
    rangeEnd: timestamp("range_end", { withTimezone: true }).notNull(),
    busy: jsonb("busy")
      .$type<TimeSlot[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
    lastOkAt: timestamp("last_ok_at", { withTimezone: true }),
    lastErrorCode: text("last_error_code"),
  },
  (table) => [
    check(
      "calendar_busy_cache_provider_check",
      sql`${table.provider} in ('google', 'outlook', 'ics_feed')`,
    ),
    uniqueIndex("calendar_busy_cache_user_provider_uidx").on(
      table.workspaceId,
      table.userId,
      table.provider,
    ),
    index("calendar_busy_cache_fetched_idx").on(table.fetchedAt),
  ],
);

export type InterviewerAvailability =
  typeof interviewerAvailability.$inferSelect;
export type InterviewTemplate = typeof interviewTemplates.$inferSelect;
export type InterviewInvitation = typeof interviewInvitations.$inferSelect;
export type InterviewHold = typeof interviewHolds.$inferSelect;
export type CalendarBusyCacheRow = typeof calendarBusyCache.$inferSelect;

// ---------------------------------------------------------------------------
// Bulk operations (0.7.0). `params` can hold message text: purge after 90 days.
// ---------------------------------------------------------------------------

export const bulkOperations = pgTable(
  "bulk_operations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // NULL once the member is deleted: a pending operation then has no actor
    // and must not run.
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    action: text("action").notNull(),
    params: jsonb("params")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    status: text("status")
      .$type<"queued" | "running" | "done" | "failed" | "canceled">()
      .default("queued")
      .notNull(),
    total: integer("total").default(0).notNull(),
    succeeded: integer("succeeded").default(0).notNull(),
    failed: integer("failed").default(0).notNull(),
    skipped: integer("skipped").default(0).notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedBy: text("locked_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "bulk_operations_status_check",
      sql`${table.status} in ('queued', 'running', 'done', 'failed', 'canceled')`,
    ),
    unique("bulk_operations_workspace_id_uq").on(table.workspaceId, table.id),
    uniqueIndex("bulk_operations_idempotency_uidx").on(
      table.workspaceId,
      table.createdById,
      table.idempotencyKey,
    ),
    index("bulk_operations_creator_idx").on(
      table.workspaceId,
      table.createdById,
      table.createdAt,
    ),
    // Cross-workspace claim by the runner.
    index("bulk_operations_due_idx").on(table.status, table.lockedAt),
  ],
);

export const bulkOperationItems = pgTable(
  "bulk_operation_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    operationId: uuid("operation_id").notNull(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "cascade",
    }),
    status: text("status")
      .$type<"pending" | "done" | "failed" | "skipped" | "undone">()
      .default("pending")
      .notNull(),
    reasonCode: text("reason_code"),
    // State before the change, for undo. Ids and enum values only.
    previous: jsonb("previous").$type<{ stageId?: string; status?: string }>(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "bulk_operation_items_operation_fk",
      columns: [table.workspaceId, table.operationId],
      foreignColumns: [bulkOperations.workspaceId, bulkOperations.id],
    }).onDelete("cascade"),
    check(
      "bulk_operation_items_status_check",
      sql`${table.status} in ('pending', 'done', 'failed', 'skipped', 'undone')`,
    ),
    uniqueIndex("bulk_operation_items_target_uidx").on(
      table.operationId,
      table.candidateId,
      sql`coalesce(${table.applicationId}::text, '')`,
    ),
    index("bulk_operation_items_status_idx").on(
      table.operationId,
      table.status,
      table.id,
    ),
    index("bulk_operation_items_candidate_idx").on(table.candidateId),
  ],
);

export type BulkOperation = typeof bulkOperations.$inferSelect;
export type BulkOperationItem = typeof bulkOperationItems.$inferSelect;

// ---------------------------------------------------------------------------
// Candidate self-service (0.7.0)
// ---------------------------------------------------------------------------

export type CandidateLinkPurpose =
  | "first_entry"
  | "withdraw"
  | "talent_consent"
  | "survey"
  | "resume_draft"
  | "job_alert"
  | "email_change";

/**
 * Single-action links sent by email. Only the SHA-256 of the 256-bit token is
 * stored. Consume with one conditional update: `used_at` and `revoked_at` null
 * and not expired. Revoke all of a candidate's links on email change, merge,
 * anonymization and password set.
 */
export const candidateLinks = pgTable(
  "candidate_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id").references(() => candidates.id, {
      onDelete: "cascade",
    }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "cascade",
    }),
    purpose: text("purpose").$type<CandidateLinkPurpose>().notNull(),
    tokenHash: text("token_hash").notNull(),
    // Ids of the subject when it is not a candidate or application.
    data: jsonb("data")
      .$type<Record<string, string>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "candidate_links_purpose_check",
      sql`${table.purpose} in ('first_entry', 'withdraw', 'talent_consent', 'survey', 'resume_draft', 'job_alert', 'email_change')`,
    ),
    check(
      "candidate_links_token_hash_check",
      sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`,
    ),
    uniqueIndex("candidate_links_token_hash_uidx").on(table.tokenHash),
    index("candidate_links_candidate_idx").on(
      table.workspaceId,
      table.candidateId,
      table.purpose,
    ),
    index("candidate_links_expires_idx").on(table.expiresAt),
  ],
);

/** Opt-in server draft of an application. Purged, with its file, at expiry. */
export const applicationDrafts = pgTable(
  "application_drafts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    emailHash: text("email_hash").notNull(),
    data: jsonb("data")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    resumeKey: text("resume_key"),
    locale: text("locale"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("application_drafts_job_email_uidx").on(
      table.workspaceId,
      table.jobId,
      table.emailHash,
    ),
    index("application_drafts_expires_idx").on(table.expiresAt),
  ],
);

/** Candidate requests about an offer. The candidate is the application's. */
export const candidateRequests = pgTable(
  "candidate_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    offerId: uuid("offer_id")
      .notNull()
      .references(() => offers.id, { onDelete: "cascade" }),
    kind: text("kind")
      .$type<"deadline_extension" | "offer_counter" | "offer_accept_intent">()
      .notNull(),
    status: text("status")
      .$type<"open" | "approved" | "declined" | "closed">()
      .default("open")
      .notNull(),
    payload: jsonb("payload")
      .$type<{
        requestedExpiresAt?: string;
        note?: string;
        typedName?: string;
      }>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    answerNote: text("answer_note"),
    decidedById: text("decided_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    check(
      "candidate_requests_kind_check",
      sql`${table.kind} in ('deadline_extension', 'offer_counter', 'offer_accept_intent')`,
    ),
    check(
      "candidate_requests_status_check",
      sql`${table.status} in ('open', 'approved', 'declined', 'closed')`,
    ),
    uniqueIndex("candidate_requests_open_uidx")
      .on(table.workspaceId, table.offerId, table.kind)
      .where(sql`${table.status} = 'open'`),
    index("candidate_requests_workspace_status_idx").on(
      table.workspaceId,
      table.status,
      table.createdAt,
    ),
    index("candidate_requests_application_idx").on(table.applicationId),
  ],
);

/**
 * One row per grant of a talent pool consent. A live grant (neither withdrawn
 * nor superseded) moves only the automatic retention date; it never blocks
 * erasure or manual anonymization. Renewal supersedes and inserts.
 */
export const talentConsents = pgTable(
  "talent_consents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    // The proof, with the text as shown.
    consentRecordId: uuid("consent_record_id").references(
      () => consentRecords.id,
      { onDelete: "set null" },
    ),
    purpose: text("purpose").$type<"talent_pool">().notNull(),
    textVersion: text("text_version").notNull(),
    textHash: text("text_hash").notNull(),
    locale: text("locale").notNull(),
    source: text("source")
      .$type<"application_form" | "portal" | "email_link">()
      .notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    remindedAt: timestamp("reminded_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "talent_consents_purpose_check",
      sql`${table.purpose} in ('talent_pool')`,
    ),
    check(
      "talent_consents_source_check",
      sql`${table.source} in ('application_form', 'portal', 'email_link')`,
    ),
    check(
      "talent_consents_expiry_check",
      sql`${table.expiresAt} > ${table.grantedAt}`,
    ),
    uniqueIndex("talent_consents_live_uidx")
      .on(table.workspaceId, table.candidateId, table.purpose)
      .where(
        sql`${table.withdrawnAt} is null and ${table.supersededAt} is null`,
      ),
    index("talent_consents_candidate_idx").on(table.candidateId),
    index("talent_consents_expires_idx")
      .on(table.expiresAt)
      .where(
        sql`${table.withdrawnAt} is null and ${table.supersededAt} is null`,
      ),
  ],
);

export const candidateSurveyInvites = pgTable(
  "candidate_survey_invites",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    sendAfter: timestamp("send_after", { withTimezone: true }).notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("candidate_survey_invites_application_uidx").on(
      table.applicationId,
    ),
    index("candidate_survey_invites_due_idx")
      .on(table.sendAfter)
      .where(sql`${table.sentAt} is null`),
  ],
);

/**
 * Anonymous answers. Deliberately no candidate, application, invite or
 * timestamp: nothing may link a row to a person.
 */
export const candidateSurveyResponses = pgTable(
  "candidate_survey_responses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    outcome: text("outcome")
      .$type<"rejected" | "withdrawn" | "hired">()
      .notNull(),
    rating: integer("rating").notNull(),
    clarity: text("clarity").$type<"yes" | "partly" | "no">(),
    comment: text("comment"),
    // First day of the month, the only time kept.
    month: date("month").notNull(),
  },
  (table) => [
    check(
      "candidate_survey_responses_outcome_check",
      sql`${table.outcome} in ('rejected', 'withdrawn', 'hired')`,
    ),
    check(
      "candidate_survey_responses_rating_check",
      sql`${table.rating} between 1 and 5`,
    ),
    check(
      "candidate_survey_responses_clarity_check",
      sql`${table.clarity} in ('yes', 'partly', 'no')`,
    ),
    check(
      "candidate_survey_responses_comment_check",
      sql`char_length(${table.comment}) <= 1000`,
    ),
    check(
      "candidate_survey_responses_month_check",
      sql`extract(day from ${table.month}) = 1`,
    ),
    index("candidate_survey_responses_job_month_idx").on(
      table.workspaceId,
      table.jobId,
      table.month,
    ),
  ],
);

/** Double opt-in: nothing is sent until confirmed. Unsubscribe deletes. */
export const jobAlertSubscriptions = pgTable(
  "job_alert_subscriptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    emailHash: text("email_hash").notNull(),
    filters: jsonb("filters")
      .$type<{ departments?: string[]; locations?: string[] }>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    // Never the same job twice to the same person.
    sentJobIds: jsonb("sent_job_ids").$type<string[]>().default(sql`'[]'::jsonb`).notNull(),
    locale: text("locale"),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("job_alert_subscriptions_email_uidx").on(
      table.workspaceId,
      table.emailHash,
    ),
    index("job_alert_subscriptions_due_idx").on(
      table.confirmedAt,
      table.lastSentAt,
    ),
  ],
);

export type CandidateLink = typeof candidateLinks.$inferSelect;
export type ApplicationDraft = typeof applicationDrafts.$inferSelect;
export type CandidateRequest = typeof candidateRequests.$inferSelect;
export type TalentConsent = typeof talentConsents.$inferSelect;
export type CandidateSurveyInvite = typeof candidateSurveyInvites.$inferSelect;
export type CandidateSurveyResponse =
  typeof candidateSurveyResponses.$inferSelect;
export type JobAlertSubscription = typeof jobAlertSubscriptions.$inferSelect;

// ---------------------------------------------------------------------------
// Human evaluation (0.7.0)
// ---------------------------------------------------------------------------

/**
 * Append-only. The effective verdict is the latest row per application and
 * criterion key. Anonymization clears `note` and keeps the rest.
 */
export const evaluationReviews = pgTable(
  "evaluation_reviews",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    // Set null, not cascade: a review survives its evaluation being removed.
    evaluationId: uuid("evaluation_id").references(() => aiEvaluations.id, {
      onDelete: "set null",
    }),
    criterionKey: text("criterion_key").notNull(),
    action: text("action").$type<"confirm" | "override">().notNull(),
    fromStatus: text("from_status").$type<CriterionVerdict>(),
    toStatus: text("to_status").$type<CriterionVerdict>().notNull(),
    note: text("note"),
    reviewerId: text("reviewer_id").references(() => user.id, {
      onDelete: "set null",
    }),
    rubricId: uuid("rubric_id").references(() => evaluationRubrics.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "evaluation_reviews_action_check",
      sql`${table.action} in ('confirm', 'override')`,
    ),
    check(
      "evaluation_reviews_status_check",
      sql`${table.fromStatus} in (${sql.raw(criterionVerdicts.map((v) => `'${v}'`).join(", "))}) and ${table.toStatus} in (${sql.raw(criterionVerdicts.map((v) => `'${v}'`).join(", "))})`,
    ),
    index("evaluation_reviews_application_idx").on(
      table.workspaceId,
      table.applicationId,
      table.criterionKey,
      table.createdAt,
    ),
    index("evaluation_reviews_evaluation_idx").on(table.evaluationId),
  ],
);

export const interviewKits = pgTable(
  "interview_kits",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    // NULL = the job's default kit. Cascade: set null would collide with it.
    stageId: uuid("stage_id").references(() => jobStages.id, {
      onDelete: "cascade",
    }),
    name: text("name").notNull(),
    intro: text("intro"),
    items: jsonb("items")
      .$type<{ criterionKey: string; questions: string[] }[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    updatedById: text("updated_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("interview_kits_job_stage_uidx").on(
      table.workspaceId,
      table.jobId,
      sql`coalesce(${table.stageId}::text, '')`,
    ),
  ],
);

/**
 * Append-only decision record. The candidate is the application's.
 * Anonymization clears `rationale` and `snapshot` and keeps outcome and date.
 */
export const hiringDecisions = pgTable(
  "hiring_decisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    outcome: text("outcome")
      .$type<"advance" | "hold" | "do_not_proceed" | "hire">()
      .notNull(),
    rationale: text("rationale"),
    rejectionReasonCode: text("rejection_reason_code"),
    rubricId: uuid("rubric_id").references(() => evaluationRubrics.id, {
      onDelete: "set null",
    }),
    // The comparison matrix as it was when deciding.
    snapshot: jsonb("snapshot").$type<Record<string, unknown>>(),
    decidedById: text("decided_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "hiring_decisions_outcome_check",
      sql`${table.outcome} in ('advance', 'hold', 'do_not_proceed', 'hire')`,
    ),
    index("hiring_decisions_application_idx").on(
      table.workspaceId,
      table.applicationId,
      table.createdAt,
    ),
  ],
);

/** Re-evaluation of a job's applications against one rubric version. */
export const evaluationRuns = pgTable(
  "evaluation_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    rubricId: uuid("rubric_id")
      .notNull()
      .references(() => evaluationRubrics.id, { onDelete: "cascade" }),
    engine: text("engine").$type<"rules" | "ai">().notNull(),
    provider: text("provider"),
    modelId: text("model_id"),
    includeClosed: boolean("include_closed").default(false).notNull(),
    status: text("status")
      .$type<"queued" | "running" | "completed" | "canceled">()
      .default("queued")
      .notNull(),
    total: integer("total").default(0).notNull(),
    done: integer("done").default(0).notNull(),
    failed: integer("failed").default(0).notNull(),
    fellBack: integer("fell_back").default(0).notNull(),
    estimatedTokens: bigint("estimated_tokens", { mode: "number" }),
    usedTokens: bigint("used_tokens", { mode: "number" }).default(0).notNull(),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (table) => [
    check(
      "evaluation_runs_engine_check",
      sql`${table.engine} in ('rules', 'ai')`,
    ),
    check(
      "evaluation_runs_status_check",
      sql`${table.status} in ('queued', 'running', 'completed', 'canceled')`,
    ),
    unique("evaluation_runs_workspace_id_uq").on(table.workspaceId, table.id),
    uniqueIndex("evaluation_runs_active_job_uidx")
      .on(table.workspaceId, table.jobId)
      .where(sql`${table.status} in ('queued', 'running')`),
    index("evaluation_runs_job_idx").on(
      table.workspaceId,
      table.jobId,
      table.createdAt,
    ),
  ],
);

export type EvaluationReview = typeof evaluationReviews.$inferSelect;
export type InterviewKit = typeof interviewKits.$inferSelect;
export type HiringDecision = typeof hiringDecisions.$inferSelect;
export type EvaluationRun = typeof evaluationRuns.$inferSelect;

// ---------------------------------------------------------------------------
// Automation trigger log and rotation (0.7.0)
// ---------------------------------------------------------------------------

/** Why an automation did not run. Ids only; pruned after 30 days. */
export const workflowTriggerLog = pgTable(
  "workflow_trigger_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflowDefinitions.id, { onDelete: "cascade" }),
    triggerEvent: text("trigger_event").notNull(),
    reason: text("reason")
      .$type<
        | "filter_mismatch"
        | "loop_guard"
        | "depth_limit"
        | "reentry"
        | "deferred_quota"
        | "action_held"
          | "workspace_paused"
          | "before_activation"
      >()
      .notNull(),
    filterKey: text("filter_key"),
    applicationId: uuid("application_id"),
    candidateId: uuid("candidate_id"),
    sourceEventId: text("source_event_id"),
    occurredOn: date("occurred_on").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "workflow_trigger_log_reason_check",
      sql`${table.reason} in ('filter_mismatch', 'loop_guard', 'depth_limit', 'reentry', 'deferred_quota', 'action_held', 'workspace_paused', 'before_activation')`,
    ),
    // One row per workflow, record, reason and day.
    uniqueIndex("workflow_trigger_log_daily_uidx").on(
      table.workspaceId,
      table.workflowId,
      sql`coalesce(${table.applicationId}, ${table.candidateId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      table.reason,
      table.occurredOn,
    ),
    index("workflow_trigger_log_candidate_idx").on(
      table.workspaceId,
      table.candidateId,
    ),
    index("workflow_trigger_log_created_idx").on(table.createdAt),
  ],
);

/** Last member picked by a rotation step. Member ids only. */
export const workflowRotationCursors = pgTable(
  "workflow_rotation_cursors",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflowDefinitions.id, { onDelete: "cascade" }),
    nodeId: text("node_id").notNull(),
    lastUserId: text("last_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    primaryKey({
      name: "workflow_rotation_cursors_pk",
      columns: [table.workspaceId, table.workflowId, table.nodeId],
    }),
  ],
);

export type WorkflowTriggerLogRow = typeof workflowTriggerLog.$inferSelect;
export type WorkflowRotationCursor =
  typeof workflowRotationCursors.$inferSelect;

// ---------------------------------------------------------------------------
// Imports and calendar feeds (0.7.0)
// ---------------------------------------------------------------------------

export type ImportRunStatus =
  | "draft"
  | "connected"
  | "mapping"
  | "fetching"
  | "ready"
  | "committing"
  | "files"
  | "completed"
  | "completed_with_errors"
  | "paused"
  | "needs_auth"
  | "failed"
  | "cancelled"
  | "undoing"
  | "undone";

export const importRuns = pgTable(
  "import_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    source: text("source").notNull(),
    status: text("status").$type<ImportRunStatus>().default("draft").notNull(),
    phase: text("phase"),
    createdById: text("created_by_id").references(() => user.id, {
      onDelete: "set null",
    }),
    // Never credentials, and no personal data in `counts`.
    options: jsonb("options")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    mapping: jsonb("mapping")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    cursor: jsonb("cursor").$type<Record<string, unknown>>(),
    counts: jsonb("counts")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    triggerAutomations: boolean("trigger_automations").default(false).notNull(),
    // Encrypted source credential, held for 72 hours at most. All four are
    // cleared in the transaction that finishes, fails or cancels the run, on
    // "Forget now" and on expiry; readers treat an expired one as absent.
    credentialsCiphertext: text("credentials_ciphertext"),
    credentialsIv: text("credentials_iv"),
    credentialsTag: text("credentials_tag"),
    credentialsExpireAt: timestamp("credentials_expire_at", {
      withTimezone: true,
    }),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedBy: text("locked_by"),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    lastError: text("last_error"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    check(
      "import_runs_status_check",
      sql`${table.status} in ('draft', 'connected', 'mapping', 'fetching', 'ready', 'committing', 'files', 'completed', 'completed_with_errors', 'paused', 'needs_auth', 'failed', 'cancelled', 'undoing', 'undone')`,
    ),
    check(
      "import_runs_credentials_check",
      sql`num_nulls(${table.credentialsCiphertext}, ${table.credentialsIv}, ${table.credentialsTag}, ${table.credentialsExpireAt}) in (0, 4)`,
    ),
    check(
      "import_runs_last_error_check",
      sql`char_length(${table.lastError}) <= 300`,
    ),
    unique("import_runs_workspace_id_uq").on(table.workspaceId, table.id),
    // One active run per workspace and source.
    uniqueIndex("import_runs_active_source_uidx")
      .on(table.workspaceId, table.source)
      .where(
        sql`${table.status} not in ('completed', 'completed_with_errors', 'failed', 'cancelled', 'undone')`,
      ),
    index("import_runs_workspace_created_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    index("import_runs_due_idx").on(table.status, table.nextRunAt),
  ],
);

/**
 * Staged and committed records of a run. `data` and `candidate_email` are
 * personal data: cleared 7 days after the run ends and on erasure.
 */
export const importItems = pgTable(
  "import_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    runId: uuid("run_id").notNull(),
    entity: text("entity").notNull(),
    externalId: text("external_id").notNull(),
    parentExternalId: text("parent_external_id"),
    candidateEmail: text("candidate_email"),
    data: jsonb("data").$type<Record<string, unknown>>(),
    // What committing does: create, link, update or skip.
    action: text("action").$type<"create" | "link" | "update" | "skip">(),
    decision: jsonb("decision").$type<Record<string, unknown>>(),
    status: text("status").default("pending").notNull(),
    errorCode: text("error_code"),
    // The Harly record, of the type `entity` maps to. No foreign key.
    recordId: uuid("record_id"),
    // The record as imported, to tell whether someone touched it since.
    recordFingerprint: jsonb("record_fingerprint").$type<
      Record<string, unknown>
    >(),
    // Undo: what the preview announced, then what happened, and why.
    undoAction: text("undo_action").$type<"delete" | "unlink" | "keep">(),
    undoReasonCode: text("undo_reason_code"),
    undoFingerprint: jsonb("undo_fingerprint").$type<
      Record<string, unknown>
    >(),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    foreignKey({
      name: "import_items_run_fk",
      columns: [table.workspaceId, table.runId],
      foreignColumns: [importRuns.workspaceId, importRuns.id],
    }).onDelete("cascade"),
    check(
      "import_items_action_check",
      sql`${table.action} in ('create', 'link', 'update', 'skip')`,
    ),
    check(
      "import_items_undo_action_check",
      sql`${table.undoAction} in ('delete', 'unlink', 'keep')`,
    ),
    uniqueIndex("import_items_external_uidx").on(
      table.workspaceId,
      table.runId,
      table.entity,
      table.externalId,
    ),
    index("import_items_status_idx").on(
      table.workspaceId,
      table.runId,
      table.status,
    ),
    index("import_items_email_idx").on(
      table.workspaceId,
      table.candidateEmail,
    ),
    index("import_items_record_idx")
      .on(table.workspaceId, table.recordId)
      .where(sql`${table.recordId} is not null`),
  ],
);

/** Which Harly record came from which record of a source. Outlives runs. */
export const externalRefs = pgTable(
  "external_refs",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    source: text("source").notNull(),
    entity: text("entity").notNull(),
    externalId: text("external_id").notNull(),
    recordType: text("record_type").notNull(),
    // Polymorphic: removed by the code that deletes the record.
    recordId: uuid("record_id").notNull(),
    runId: uuid("run_id").references(() => importRuns.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      name: "external_refs_pk",
      columns: [
        table.workspaceId,
        table.source,
        table.entity,
        table.externalId,
      ],
    }),
    index("external_refs_record_idx").on(
      table.workspaceId,
      table.recordType,
      table.recordId,
    ),
    index("external_refs_run_idx").on(table.runId),
  ],
);

/** A member's read-only ICS busy feed. The URL is a secret. */
export const calendarFeeds = pgTable(
  "calendar_feeds",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    urlCiphertext: text("url_ciphertext").notNull(),
    urlIv: text("url_iv").notNull(),
    urlTag: text("url_tag").notNull(),
    lastOkAt: timestamp("last_ok_at", { withTimezone: true }),
    lastError: text("last_error"),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex("calendar_feeds_user_uidx").on(table.workspaceId, table.userId),
    check(
      "calendar_feeds_last_error_check",
      sql`char_length(${table.lastError}) <= 300`,
    ),
  ],
);

export type ImportRun = typeof importRuns.$inferSelect;
export type ImportItem = typeof importItems.$inferSelect;
export type ExternalRef = typeof externalRefs.$inferSelect;
export type CalendarFeed = typeof calendarFeeds.$inferSelect;
