CREATE TABLE "notification_preferences" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"categories" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"digest_minute" integer DEFAULT 480 NOT NULL,
	"digest_days" integer[],
	"quiet_start" integer,
	"quiet_end" integer,
	"timezone" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_preferences_pk" PRIMARY KEY("workspace_id","user_id"),
	CONSTRAINT "notification_preferences_digest_minute_check" CHECK ("notification_preferences"."digest_minute" between 0 and 1439),
	CONSTRAINT "notification_preferences_digest_days_check" CHECK ("notification_preferences"."digest_days" <@ array[0, 1, 2, 3, 4, 5, 6]),
	CONSTRAINT "notification_preferences_quiet_check" CHECK (num_nulls("notification_preferences"."quiet_start", "notification_preferences"."quiet_end") in (0, 2) and "notification_preferences"."quiet_start" between 0 and 1439 and "notification_preferences"."quiet_end" between 0 and 1439)
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"job_id" uuid,
	"candidate_id" uuid,
	"state" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscriptions_target_check" CHECK (num_nonnulls("subscriptions"."job_id", "subscriptions"."candidate_id") = 1),
	CONSTRAINT "subscriptions_state_check" CHECK ("subscriptions"."state" in ('following', 'muted'))
);
--> statement-breakpoint
CREATE TABLE "team_email_queue" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "team_email_queue_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"category" text NOT NULL,
	"type" text NOT NULL,
	"job_id" uuid,
	"candidate_id" uuid,
	"application_id" uuid,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"mode" text NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"dedupe_key" text NOT NULL,
	"outbox_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_email_queue_mode_check" CHECK ("team_email_queue"."mode" in ('batch', 'digest', 'deferred'))
);
--> statement-breakpoint
ALTER TABLE "email_outbox" ADD COLUMN "candidate_id" uuid;--> statement-breakpoint
ALTER TABLE "email_outbox" ADD COLUMN "application_id" uuid;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_email_queue" ADD CONSTRAINT "team_email_queue_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_email_queue" ADD CONSTRAINT "team_email_queue_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_email_queue" ADD CONSTRAINT "team_email_queue_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_email_queue" ADD CONSTRAINT "team_email_queue_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_email_queue" ADD CONSTRAINT "team_email_queue_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_email_queue" ADD CONSTRAINT "team_email_queue_outbox_id_email_outbox_id_fk" FOREIGN KEY ("outbox_id") REFERENCES "public"."email_outbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_user_job_uidx" ON "subscriptions" USING btree ("workspace_id","user_id","job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_user_candidate_uidx" ON "subscriptions" USING btree ("workspace_id","user_id","candidate_id");--> statement-breakpoint
CREATE INDEX "subscriptions_job_idx" ON "subscriptions" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "subscriptions_candidate_idx" ON "subscriptions" USING btree ("candidate_id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_email_queue_dedupe_uidx" ON "team_email_queue" USING btree ("workspace_id","user_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "team_email_queue_due_idx" ON "team_email_queue" USING btree ("due_at") WHERE "team_email_queue"."outbox_id" is null;--> statement-breakpoint
CREATE INDEX "team_email_queue_outbox_idx" ON "team_email_queue" USING btree ("outbox_id");--> statement-breakpoint
CREATE INDEX "team_email_queue_candidate_idx" ON "team_email_queue" USING btree ("candidate_id");--> statement-breakpoint
CREATE INDEX "email_outbox_candidate_idx" ON "email_outbox" USING btree ("workspace_id","candidate_id","created_at") WHERE "email_outbox"."candidate_id" is not null;