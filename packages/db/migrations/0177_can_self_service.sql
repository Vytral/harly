ALTER TYPE "public"."consent_type" ADD VALUE 'talent_pool';--> statement-breakpoint
ALTER TYPE "public"."consent_type" ADD VALUE 'job_alerts';--> statement-breakpoint
CREATE TABLE "application_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"job_id" uuid NOT NULL,
	"email" text NOT NULL,
	"email_hash" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"resume_key" text,
	"locale" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "candidate_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"candidate_id" uuid,
	"application_id" uuid,
	"purpose" text NOT NULL,
	"token_hash" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidate_links_purpose_check" CHECK ("candidate_links"."purpose" in ('first_entry', 'withdraw', 'talent_consent', 'survey', 'resume_draft', 'job_alert', 'email_change')),
	CONSTRAINT "candidate_links_token_hash_check" CHECK ("candidate_links"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "candidate_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"application_id" uuid NOT NULL,
	"offer_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"answer_note" text,
	"decided_by_id" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidate_requests_kind_check" CHECK ("candidate_requests"."kind" in ('deadline_extension', 'offer_counter', 'offer_accept_intent')),
	CONSTRAINT "candidate_requests_status_check" CHECK ("candidate_requests"."status" in ('open', 'approved', 'declined', 'closed'))
);
--> statement-breakpoint
CREATE TABLE "candidate_survey_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"application_id" uuid NOT NULL,
	"send_after" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone,
	"answered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "candidate_survey_responses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"job_id" uuid,
	"outcome" text NOT NULL,
	"rating" integer NOT NULL,
	"clarity" text,
	"comment" text,
	"month" date NOT NULL,
	CONSTRAINT "candidate_survey_responses_outcome_check" CHECK ("candidate_survey_responses"."outcome" in ('rejected', 'withdrawn', 'hired')),
	CONSTRAINT "candidate_survey_responses_rating_check" CHECK ("candidate_survey_responses"."rating" between 1 and 5),
	CONSTRAINT "candidate_survey_responses_clarity_check" CHECK ("candidate_survey_responses"."clarity" in ('yes', 'partly', 'no')),
	CONSTRAINT "candidate_survey_responses_comment_check" CHECK (char_length("candidate_survey_responses"."comment") <= 1000),
	CONSTRAINT "candidate_survey_responses_month_check" CHECK (extract(day from "candidate_survey_responses"."month") = 1)
);
--> statement-breakpoint
CREATE TABLE "job_alert_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"email" text NOT NULL,
	"email_hash" text NOT NULL,
	"filters" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"locale" text,
	"confirmed_at" timestamp with time zone,
	"last_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "talent_consents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"candidate_id" uuid NOT NULL,
	"consent_record_id" uuid,
	"purpose" text NOT NULL,
	"text_version" text NOT NULL,
	"text_hash" text NOT NULL,
	"locale" text NOT NULL,
	"source" text NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"superseded_at" timestamp with time zone,
	"reminded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "talent_consents_purpose_check" CHECK ("talent_consents"."purpose" in ('talent_pool')),
	CONSTRAINT "talent_consents_source_check" CHECK ("talent_consents"."source" in ('application_form', 'portal', 'email_link')),
	CONSTRAINT "talent_consents_expiry_check" CHECK ("talent_consents"."expires_at" > "talent_consents"."granted_at")
);
--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "earliest_start_date" date;--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "notice_period" text;--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "interview_availability" text;--> statement-breakpoint
ALTER TABLE "mail_threads" ADD COLUMN "portal_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "application_drafts" ADD CONSTRAINT "application_drafts_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_drafts" ADD CONSTRAINT "application_drafts_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_links" ADD CONSTRAINT "candidate_links_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_links" ADD CONSTRAINT "candidate_links_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_links" ADD CONSTRAINT "candidate_links_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_requests" ADD CONSTRAINT "candidate_requests_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_requests" ADD CONSTRAINT "candidate_requests_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_requests" ADD CONSTRAINT "candidate_requests_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_requests" ADD CONSTRAINT "candidate_requests_decided_by_id_user_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_survey_invites" ADD CONSTRAINT "candidate_survey_invites_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_survey_invites" ADD CONSTRAINT "candidate_survey_invites_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_survey_responses" ADD CONSTRAINT "candidate_survey_responses_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_survey_responses" ADD CONSTRAINT "candidate_survey_responses_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_alert_subscriptions" ADD CONSTRAINT "job_alert_subscriptions_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent_consents" ADD CONSTRAINT "talent_consents_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent_consents" ADD CONSTRAINT "talent_consents_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent_consents" ADD CONSTRAINT "talent_consents_consent_record_id_consent_records_id_fk" FOREIGN KEY ("consent_record_id") REFERENCES "public"."consent_records"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "application_drafts_job_email_uidx" ON "application_drafts" USING btree ("workspace_id","job_id","email_hash");--> statement-breakpoint
CREATE INDEX "application_drafts_expires_idx" ON "application_drafts" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "candidate_links_token_hash_uidx" ON "candidate_links" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "candidate_links_candidate_idx" ON "candidate_links" USING btree ("workspace_id","candidate_id","purpose");--> statement-breakpoint
CREATE INDEX "candidate_links_expires_idx" ON "candidate_links" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "candidate_requests_open_uidx" ON "candidate_requests" USING btree ("workspace_id","offer_id","kind") WHERE "candidate_requests"."status" = 'open';--> statement-breakpoint
CREATE INDEX "candidate_requests_workspace_status_idx" ON "candidate_requests" USING btree ("workspace_id","status","created_at");--> statement-breakpoint
CREATE INDEX "candidate_requests_application_idx" ON "candidate_requests" USING btree ("application_id");--> statement-breakpoint
CREATE UNIQUE INDEX "candidate_survey_invites_application_uidx" ON "candidate_survey_invites" USING btree ("application_id");--> statement-breakpoint
CREATE INDEX "candidate_survey_invites_due_idx" ON "candidate_survey_invites" USING btree ("send_after") WHERE "candidate_survey_invites"."sent_at" is null;--> statement-breakpoint
CREATE INDEX "candidate_survey_responses_job_month_idx" ON "candidate_survey_responses" USING btree ("workspace_id","job_id","month");--> statement-breakpoint
CREATE UNIQUE INDEX "job_alert_subscriptions_email_uidx" ON "job_alert_subscriptions" USING btree ("workspace_id","email_hash");--> statement-breakpoint
CREATE INDEX "job_alert_subscriptions_due_idx" ON "job_alert_subscriptions" USING btree ("confirmed_at","last_sent_at");--> statement-breakpoint
CREATE UNIQUE INDEX "talent_consents_live_uidx" ON "talent_consents" USING btree ("workspace_id","candidate_id","purpose") WHERE "talent_consents"."withdrawn_at" is null and "talent_consents"."superseded_at" is null;--> statement-breakpoint
CREATE INDEX "talent_consents_candidate_idx" ON "talent_consents" USING btree ("candidate_id");--> statement-breakpoint
CREATE INDEX "talent_consents_expires_idx" ON "talent_consents" USING btree ("expires_at") WHERE "talent_consents"."withdrawn_at" is null and "talent_consents"."superseded_at" is null;