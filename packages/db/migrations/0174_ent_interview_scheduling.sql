CREATE TABLE "calendar_busy_cache" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"range_start" timestamp with time zone NOT NULL,
	"range_end" timestamp with time zone NOT NULL,
	"busy" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"last_ok_at" timestamp with time zone,
	"last_error_code" text,
	CONSTRAINT "calendar_busy_cache_provider_check" CHECK ("calendar_busy_cache"."provider" in ('google', 'outlook', 'ics_feed'))
);
--> statement-breakpoint
CREATE TABLE "interview_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"invitation_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "interview_holds_range_check" CHECK ("interview_holds"."ends_at" > "interview_holds"."starts_at")
);
--> statement-breakpoint
CREATE TABLE "interview_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"application_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"template_id" uuid,
	"rules" jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"offered_slots" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"token_version" integer DEFAULT 1 NOT NULL,
	"interview_id" uuid,
	"candidate_time_zone" text,
	"candidate_note" text,
	"note_at" timestamp with time zone,
	"reschedule_count" integer DEFAULT 0 NOT NULL,
	"reminder_count" integer DEFAULT 0 NOT NULL,
	"last_reminded_at" timestamp with time zone,
	"effects_completed_at" timestamp with time zone,
	"close_reason" text,
	"created_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "interview_invitations_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "interview_invitations_status_check" CHECK ("interview_invitations"."status" in ('open', 'booked', 'expired', 'revoked')),
	CONSTRAINT "interview_invitations_close_reason_check" CHECK ("interview_invitations"."close_reason" in ('application_closed', 'manual', 'booked_manually'))
);
--> statement-breakpoint
CREATE TABLE "interview_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"public_name" text,
	"rules" jsonb NOT NULL,
	"archived_at" timestamp with time zone,
	"created_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "interviewer_availability" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"time_zone" text,
	"weekly" jsonb,
	"max_per_day" integer,
	"max_per_week" integer,
	"check_external" boolean DEFAULT true NOT NULL,
	"external_calendar_email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "interviewer_availability_limits_check" CHECK ("interviewer_availability"."max_per_day" > 0 and "interviewer_availability"."max_per_week" > 0)
);
--> statement-breakpoint
CREATE TABLE "interviewer_availability_exceptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"date_from" date NOT NULL,
	"date_to" date NOT NULL,
	"kind" text NOT NULL,
	"start_minute" integer,
	"end_minute" integer,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "interviewer_availability_exceptions_kind_check" CHECK ("interviewer_availability_exceptions"."kind" in ('off', 'extra')),
	CONSTRAINT "interviewer_availability_exceptions_dates_check" CHECK ("interviewer_availability_exceptions"."date_to" >= "interviewer_availability_exceptions"."date_from"),
	CONSTRAINT "interviewer_availability_exceptions_minutes_check" CHECK (num_nulls("interviewer_availability_exceptions"."start_minute", "interviewer_availability_exceptions"."end_minute") in (0, 2) and "interviewer_availability_exceptions"."start_minute" >= 0 and "interviewer_availability_exceptions"."end_minute" <= 1440 and "interviewer_availability_exceptions"."end_minute" > "interviewer_availability_exceptions"."start_minute" and ("interviewer_availability_exceptions"."kind" = 'off' or "interviewer_availability_exceptions"."start_minute" is not null))
);
--> statement-breakpoint
ALTER TABLE "interviews" ADD COLUMN "buffer_before_mins" integer;--> statement-breakpoint
ALTER TABLE "interviews" ADD COLUMN "buffer_after_mins" integer;--> statement-breakpoint
ALTER TABLE "job_stages" ADD COLUMN "interview_template_id" uuid;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "interview_template_id" uuid;--> statement-breakpoint
ALTER TABLE "calendar_busy_cache" ADD CONSTRAINT "calendar_busy_cache_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_busy_cache" ADD CONSTRAINT "calendar_busy_cache_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_holds" ADD CONSTRAINT "interview_holds_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_holds" ADD CONSTRAINT "interview_holds_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_holds" ADD CONSTRAINT "interview_holds_invitation_fk" FOREIGN KEY ("workspace_id","invitation_id") REFERENCES "public"."interview_invitations"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_invitations" ADD CONSTRAINT "interview_invitations_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_invitations" ADD CONSTRAINT "interview_invitations_template_id_interview_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."interview_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_invitations" ADD CONSTRAINT "interview_invitations_interview_id_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."interviews"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_invitations" ADD CONSTRAINT "interview_invitations_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_invitations" ADD CONSTRAINT "interview_invitations_application_context_fk" FOREIGN KEY ("workspace_id","application_id","candidate_id","job_id") REFERENCES "public"."applications"("workspace_id","id","candidate_id","job_id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "interview_templates" ADD CONSTRAINT "interview_templates_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_templates" ADD CONSTRAINT "interview_templates_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviewer_availability" ADD CONSTRAINT "interviewer_availability_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviewer_availability" ADD CONSTRAINT "interviewer_availability_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviewer_availability_exceptions" ADD CONSTRAINT "interviewer_availability_exceptions_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviewer_availability_exceptions" ADD CONSTRAINT "interviewer_availability_exceptions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_busy_cache_user_provider_uidx" ON "calendar_busy_cache" USING btree ("workspace_id","user_id","provider");--> statement-breakpoint
CREATE INDEX "calendar_busy_cache_fetched_idx" ON "calendar_busy_cache" USING btree ("fetched_at");--> statement-breakpoint
CREATE INDEX "interview_holds_user_idx" ON "interview_holds" USING btree ("workspace_id","user_id","starts_at");--> statement-breakpoint
CREATE INDEX "interview_holds_invitation_idx" ON "interview_holds" USING btree ("invitation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "interview_invitations_interview_uidx" ON "interview_invitations" USING btree ("interview_id");--> statement-breakpoint
CREATE UNIQUE INDEX "interview_invitations_open_uidx" ON "interview_invitations" USING btree ("application_id","template_id") WHERE "interview_invitations"."status" = 'open';--> statement-breakpoint
CREATE INDEX "interview_invitations_workspace_status_idx" ON "interview_invitations" USING btree ("workspace_id","status","expires_at");--> statement-breakpoint
CREATE INDEX "interview_invitations_application_idx" ON "interview_invitations" USING btree ("application_id");--> statement-breakpoint
CREATE INDEX "interview_invitations_candidate_idx" ON "interview_invitations" USING btree ("candidate_id");--> statement-breakpoint
CREATE INDEX "interview_invitations_effects_idx" ON "interview_invitations" USING btree ("updated_at") WHERE "interview_invitations"."status" = 'booked' and "interview_invitations"."effects_completed_at" is null;--> statement-breakpoint
CREATE INDEX "interview_templates_workspace_idx" ON "interview_templates" USING btree ("workspace_id","archived_at");--> statement-breakpoint
CREATE UNIQUE INDEX "interviewer_availability_user_uidx" ON "interviewer_availability" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE INDEX "interviewer_availability_exceptions_user_idx" ON "interviewer_availability_exceptions" USING btree ("workspace_id","user_id","date_to");--> statement-breakpoint
ALTER TABLE "job_stages" ADD CONSTRAINT "job_stages_interview_template_id_interview_templates_id_fk" FOREIGN KEY ("interview_template_id") REFERENCES "public"."interview_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_interview_template_id_interview_templates_id_fk" FOREIGN KEY ("interview_template_id") REFERENCES "public"."interview_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_buffer_mins_check" CHECK ("interviews"."buffer_before_mins" between 0 and 1440 and "interviews"."buffer_after_mins" between 0 and 1440);