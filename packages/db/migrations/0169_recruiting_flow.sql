CREATE TYPE "public"."interview_feedback_request_status" AS ENUM('pending', 'submitted', 'waived');--> statement-breakpoint
ALTER TYPE "public"."interview_status" ADD VALUE 'no_show';--> statement-breakpoint
ALTER TYPE "public"."interview_sync_status" ADD VALUE 'abandoned';--> statement-breakpoint
ALTER TYPE "public"."offer_status" ADD VALUE 'expired';--> statement-breakpoint
CREATE TABLE "candidate_duplicate_dismissals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"candidate_a_id" uuid NOT NULL,
	"candidate_b_id" uuid NOT NULL,
	"dismissed_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidate_duplicate_dismissals_order_check" CHECK ("candidate_duplicate_dismissals"."candidate_a_id" < "candidate_duplicate_dismissals"."candidate_b_id")
);
--> statement-breakpoint
CREATE TABLE "email_suppressions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"email" text NOT NULL,
	"reason" text NOT NULL,
	"detail" text,
	"outbox_id" uuid,
	"created_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "email_template_variants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"template_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "email_template_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"template_id" uuid NOT NULL,
	"locale" text,
	"name" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"saved_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "interview_feedback_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"interview_id" uuid,
	"application_id" uuid,
	"user_id" text NOT NULL,
	"requested_by_id" text,
	"note" text,
	"due_at" timestamp with time zone NOT NULL,
	"status" "interview_feedback_request_status" DEFAULT 'pending' NOT NULL,
	"scorecard_id" uuid,
	"reminded_at" timestamp with time zone,
	"reminder_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "interview_feedback_requests_target_check" CHECK ("interview_feedback_requests"."interview_id" is not null or "interview_feedback_requests"."application_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "interview_participants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"interview_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"role" text DEFAULT 'interviewer' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "offer_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"offer_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_by_id" text,
	"request_note" text,
	"decided_by_id" text,
	"decision_comment" text,
	"decided_at" timestamp with time zone,
	"terms_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "offer_approvals_status_check" CHECK ("offer_approvals"."status" in ('pending', 'approved', 'rejected', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "saved_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"surface" text NOT NULL,
	"name" text NOT NULL,
	"query" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "scorecards_workspace_application_author_stage_uidx";--> statement-breakpoint
ALTER TABLE "application_answers" ADD COLUMN "question_label" text;--> statement-breakpoint
ALTER TABLE "application_answers" ADD COLUMN "question_type" text;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "owner_id" text;--> statement-breakpoint
ALTER TABLE "candidate_portal_notifications" ADD COLUMN "params" jsonb;--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "timezone" text;--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "merged_into_id" uuid;--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "merged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "document_requests" ADD COLUMN "last_reminder_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "email_outbox" ADD COLUMN "send_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "interviews" ADD COLUMN "candidate_message" text;--> statement-breakpoint
ALTER TABLE "interviews" ADD COLUMN "reminder_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "interviews" ADD COLUMN "candidate_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "interviews" ADD COLUMN "reschedule_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "interviews" ADD COLUMN "reschedule_request_note" text;--> statement-breakpoint
ALTER TABLE "job_stages" ADD COLUMN "public_name" text;--> statement-breakpoint
ALTER TABLE "job_stages" ADD COLUMN "sla_days" integer;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "openings" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "closed_reason" text;--> statement-breakpoint
ALTER TABLE "mail_messages" ADD COLUMN "delivery_status" text;--> statement-breakpoint
ALTER TABLE "mail_messages" ADD COLUMN "delivery_detail" text;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "decision_source" text;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "decline_reason_code" text;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "decline_reason" text;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "supersedes_offer_id" uuid;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "letter_template_id" uuid;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "letter_terms_hash" text;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "approved_by_id" text;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "approved_terms_hash" text;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "last_reminder_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "reminder_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "expiry_warning_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "scorecards" ADD COLUMN "interview_id" uuid;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "blind_feedback_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "cal_webhook_secret_ciphertext" text;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "cal_webhook_secret_iv" text;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "cal_webhook_secret_tag" text;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "email_inbound_webhook_secret_ciphertext" text;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "email_inbound_webhook_secret_iv" text;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "email_inbound_webhook_secret_tag" text;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "docuseal_webhook_secret_ciphertext" text;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "docuseal_webhook_secret_iv" text;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "docuseal_webhook_secret_tag" text;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "offers_require_approval" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "candidate_duplicate_dismissals" ADD CONSTRAINT "candidate_duplicate_dismissals_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_duplicate_dismissals" ADD CONSTRAINT "candidate_duplicate_dismissals_candidate_a_id_candidates_id_fk" FOREIGN KEY ("candidate_a_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_duplicate_dismissals" ADD CONSTRAINT "candidate_duplicate_dismissals_candidate_b_id_candidates_id_fk" FOREIGN KEY ("candidate_b_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_duplicate_dismissals" ADD CONSTRAINT "candidate_duplicate_dismissals_dismissed_by_id_user_id_fk" FOREIGN KEY ("dismissed_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_suppressions" ADD CONSTRAINT "email_suppressions_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_suppressions" ADD CONSTRAINT "email_suppressions_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_template_variants" ADD CONSTRAINT "email_template_variants_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_template_variants" ADD CONSTRAINT "email_template_variants_template_id_email_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."email_templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_template_versions" ADD CONSTRAINT "email_template_versions_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_template_versions" ADD CONSTRAINT "email_template_versions_template_id_email_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."email_templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_template_versions" ADD CONSTRAINT "email_template_versions_saved_by_id_user_id_fk" FOREIGN KEY ("saved_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_feedback_requests" ADD CONSTRAINT "interview_feedback_requests_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_feedback_requests" ADD CONSTRAINT "interview_feedback_requests_interview_id_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."interviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_feedback_requests" ADD CONSTRAINT "interview_feedback_requests_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_feedback_requests" ADD CONSTRAINT "interview_feedback_requests_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_feedback_requests" ADD CONSTRAINT "interview_feedback_requests_requested_by_id_user_id_fk" FOREIGN KEY ("requested_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_feedback_requests" ADD CONSTRAINT "interview_feedback_requests_scorecard_id_scorecards_id_fk" FOREIGN KEY ("scorecard_id") REFERENCES "public"."scorecards"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_participants" ADD CONSTRAINT "interview_participants_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_participants" ADD CONSTRAINT "interview_participants_interview_id_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."interviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_participants" ADD CONSTRAINT "interview_participants_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_approvals" ADD CONSTRAINT "offer_approvals_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_approvals" ADD CONSTRAINT "offer_approvals_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_approvals" ADD CONSTRAINT "offer_approvals_requested_by_id_user_id_fk" FOREIGN KEY ("requested_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_approvals" ADD CONSTRAINT "offer_approvals_decided_by_id_user_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_views" ADD CONSTRAINT "saved_views_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_views" ADD CONSTRAINT "saved_views_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "candidate_duplicate_dismissals_pair_uidx" ON "candidate_duplicate_dismissals" USING btree ("workspace_id","candidate_a_id","candidate_b_id");--> statement-breakpoint
CREATE INDEX "candidate_duplicate_dismissals_b_idx" ON "candidate_duplicate_dismissals" USING btree ("workspace_id","candidate_b_id");--> statement-breakpoint
CREATE UNIQUE INDEX "email_suppressions_workspace_email_idx" ON "email_suppressions" USING btree ("workspace_id","email");--> statement-breakpoint
CREATE UNIQUE INDEX "email_template_variants_template_locale_idx" ON "email_template_variants" USING btree ("template_id","locale");--> statement-breakpoint
CREATE INDEX "email_template_variants_workspace_idx" ON "email_template_variants" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "email_template_versions_template_created_idx" ON "email_template_versions" USING btree ("template_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "interview_feedback_requests_interview_user_uidx" ON "interview_feedback_requests" USING btree ("interview_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "interview_feedback_requests_application_user_open_uidx" ON "interview_feedback_requests" USING btree ("application_id","user_id") WHERE "interview_feedback_requests"."interview_id" is null and "interview_feedback_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "interview_feedback_requests_application_idx" ON "interview_feedback_requests" USING btree ("application_id");--> statement-breakpoint
CREATE INDEX "interview_feedback_requests_user_status_idx" ON "interview_feedback_requests" USING btree ("workspace_id","user_id","status");--> statement-breakpoint
CREATE INDEX "interview_feedback_requests_due_idx" ON "interview_feedback_requests" USING btree ("status","due_at");--> statement-breakpoint
CREATE UNIQUE INDEX "interview_participants_interview_user_uidx" ON "interview_participants" USING btree ("interview_id","user_id");--> statement-breakpoint
CREATE INDEX "interview_participants_user_idx" ON "interview_participants" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE INDEX "offer_approvals_offer_idx" ON "offer_approvals" USING btree ("offer_id","created_at");--> statement-breakpoint
CREATE INDEX "offer_approvals_workspace_status_idx" ON "offer_approvals" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "offer_approvals_offer_pending_uidx" ON "offer_approvals" USING btree ("offer_id") WHERE "offer_approvals"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "saved_views_user_surface_name_uidx" ON "saved_views" USING btree ("workspace_id","user_id","surface",lower("name"));--> statement-breakpoint
CREATE INDEX "saved_views_user_idx" ON "saved_views" USING btree ("workspace_id","user_id","surface");--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidates" ADD CONSTRAINT "candidates_merged_into_id_candidates_id_fk" FOREIGN KEY ("merged_into_id") REFERENCES "public"."candidates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_supersedes_offer_id_offers_id_fk" FOREIGN KEY ("supersedes_offer_id") REFERENCES "public"."offers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_letter_template_id_workflow_document_templates_id_fk" FOREIGN KEY ("letter_template_id") REFERENCES "public"."workflow_document_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_approved_by_id_user_id_fk" FOREIGN KEY ("approved_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorecards" ADD CONSTRAINT "scorecards_interview_id_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."interviews"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "applications_workspace_owner_idx" ON "applications" USING btree ("workspace_id","owner_id");--> statement-breakpoint
CREATE INDEX "candidates_merged_into_idx" ON "candidates" USING btree ("merged_into_id");--> statement-breakpoint
-- Older versions checked for a pending approval request and inserted in two
-- steps, so concurrent requests could leave two pending rows for one job. Keep
-- the newest pending request per job and close the others before the unique
-- index below is created, or the upgrade would fail on those databases.
WITH ranked_pending_approvals AS (
  SELECT
    "id",
    row_number() OVER (
      PARTITION BY "job_id"
      ORDER BY "created_at" DESC, "id" DESC
    ) AS "rank"
  FROM "job_approval_requests"
  WHERE "status" = 'pending'
)
UPDATE "job_approval_requests"
SET "status" = 'cancelled', "decided_at" = now()
FROM ranked_pending_approvals
WHERE "job_approval_requests"."id" = ranked_pending_approvals."id"
  AND ranked_pending_approvals."rank" > 1;--> statement-breakpoint
CREATE UNIQUE INDEX "job_approval_requests_pending_job_idx" ON "job_approval_requests" USING btree ("job_id") WHERE "job_approval_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "offers_supersedes_idx" ON "offers" USING btree ("supersedes_offer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scorecards_workspace_application_author_interview_uidx" ON "scorecards" USING btree ("workspace_id","application_id","author_id","interview_id") WHERE "scorecards"."application_id" is not null and "scorecards"."interview_id" is not null;--> statement-breakpoint
CREATE INDEX "scorecards_interview_idx" ON "scorecards" USING btree ("interview_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scorecards_workspace_application_author_stage_uidx" ON "scorecards" USING btree ("workspace_id","application_id","author_id",coalesce("stage_id"::text, '')) WHERE "scorecards"."application_id" is not null and "scorecards"."interview_id" is null;--> statement-breakpoint
ALTER TABLE "job_stages" ADD CONSTRAINT "job_stages_sla_days_check" CHECK ("job_stages"."sla_days" is null or ("job_stages"."sla_days" >= 1 and "job_stages"."sla_days" <= 365));