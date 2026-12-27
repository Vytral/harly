ALTER TYPE "public"."ai_recommendation" ADD VALUE 'needs_information';--> statement-breakpoint
CREATE TABLE "evaluation_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"application_id" uuid NOT NULL,
	"evaluation_id" uuid,
	"criterion_key" text NOT NULL,
	"action" text NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"note" text,
	"reviewer_id" text,
	"rubric_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "evaluation_reviews_action_check" CHECK ("evaluation_reviews"."action" in ('confirm', 'override')),
	CONSTRAINT "evaluation_reviews_status_check" CHECK ("evaluation_reviews"."from_status" in ('met', 'partial', 'not_met', 'insufficient_evidence', 'not_applicable') and "evaluation_reviews"."to_status" in ('met', 'partial', 'not_met', 'insufficient_evidence', 'not_applicable'))
);
--> statement-breakpoint
CREATE TABLE "evaluation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"job_id" uuid NOT NULL,
	"rubric_id" uuid NOT NULL,
	"engine" text NOT NULL,
	"provider" text,
	"model_id" text,
	"include_closed" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"done" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"fell_back" integer DEFAULT 0 NOT NULL,
	"estimated_tokens" bigint,
	"used_tokens" bigint DEFAULT 0 NOT NULL,
	"created_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "evaluation_runs_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "evaluation_runs_engine_check" CHECK ("evaluation_runs"."engine" in ('rules', 'ai')),
	CONSTRAINT "evaluation_runs_status_check" CHECK ("evaluation_runs"."status" in ('queued', 'running', 'completed', 'canceled'))
);
--> statement-breakpoint
CREATE TABLE "hiring_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"application_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"rationale" text,
	"rejection_reason_code" text,
	"rubric_id" uuid,
	"snapshot" jsonb,
	"decided_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hiring_decisions_outcome_check" CHECK ("hiring_decisions"."outcome" in ('advance', 'hold', 'do_not_proceed', 'hire'))
);
--> statement-breakpoint
CREATE TABLE "interview_kits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"job_id" uuid NOT NULL,
	"stage_id" uuid,
	"name" text NOT NULL,
	"intro" text,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_evaluations" ALTER COLUMN "score" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_evaluations" ADD COLUMN "input_warnings" jsonb;--> statement-breakpoint
ALTER TABLE "ai_evaluations" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ai_evaluations" ADD COLUMN "reviewed_by_id" text;--> statement-breakpoint
ALTER TABLE "ai_evaluations" ADD COLUMN "reviewed_score" integer;--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD COLUMN "job_id" uuid;--> statement-breakpoint
ALTER TABLE "evaluation_criteria" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "evaluation_criteria" ADD COLUMN "is_private" boolean;--> statement-breakpoint
ALTER TABLE "evaluation_criteria" ADD COLUMN "position" integer;--> statement-breakpoint
ALTER TABLE "evaluation_criteria" ADD COLUMN "assessed_in" text;--> statement-breakpoint
ALTER TABLE "evaluation_criteria" ADD COLUMN "anchors" jsonb;--> statement-breakpoint
ALTER TABLE "evaluation_criteria" ADD COLUMN "question_key" text;--> statement-breakpoint
ALTER TABLE "evaluation_criterion_results" ADD COLUMN "quote_verified" boolean;--> statement-breakpoint
ALTER TABLE "evaluation_jobs" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "evaluation_rubrics" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "evaluation_rubrics" ADD COLUMN "published_by_id" text;--> statement-breakpoint
ALTER TABLE "evaluation_rubrics" ADD COLUMN "based_on_id" uuid;--> statement-breakpoint
ALTER TABLE "evaluation_rubrics" ADD COLUMN "publish_criteria" boolean;--> statement-breakpoint
ALTER TABLE "scorecards" ADD COLUMN "rubric_id" uuid;--> statement-breakpoint
ALTER TABLE "evaluation_reviews" ADD CONSTRAINT "evaluation_reviews_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evaluation_reviews" ADD CONSTRAINT "evaluation_reviews_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evaluation_reviews" ADD CONSTRAINT "evaluation_reviews_evaluation_id_ai_evaluations_id_fk" FOREIGN KEY ("evaluation_id") REFERENCES "public"."ai_evaluations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evaluation_reviews" ADD CONSTRAINT "evaluation_reviews_reviewer_id_user_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evaluation_reviews" ADD CONSTRAINT "evaluation_reviews_rubric_id_evaluation_rubrics_id_fk" FOREIGN KEY ("rubric_id") REFERENCES "public"."evaluation_rubrics"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evaluation_runs" ADD CONSTRAINT "evaluation_runs_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evaluation_runs" ADD CONSTRAINT "evaluation_runs_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evaluation_runs" ADD CONSTRAINT "evaluation_runs_rubric_id_evaluation_rubrics_id_fk" FOREIGN KEY ("rubric_id") REFERENCES "public"."evaluation_rubrics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evaluation_runs" ADD CONSTRAINT "evaluation_runs_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hiring_decisions" ADD CONSTRAINT "hiring_decisions_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hiring_decisions" ADD CONSTRAINT "hiring_decisions_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hiring_decisions" ADD CONSTRAINT "hiring_decisions_rubric_id_evaluation_rubrics_id_fk" FOREIGN KEY ("rubric_id") REFERENCES "public"."evaluation_rubrics"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hiring_decisions" ADD CONSTRAINT "hiring_decisions_decided_by_id_user_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_kits" ADD CONSTRAINT "interview_kits_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_kits" ADD CONSTRAINT "interview_kits_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_kits" ADD CONSTRAINT "interview_kits_stage_id_job_stages_id_fk" FOREIGN KEY ("stage_id") REFERENCES "public"."job_stages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_kits" ADD CONSTRAINT "interview_kits_updated_by_id_user_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "evaluation_reviews_application_idx" ON "evaluation_reviews" USING btree ("workspace_id","application_id","criterion_key","created_at");--> statement-breakpoint
CREATE INDEX "evaluation_reviews_evaluation_idx" ON "evaluation_reviews" USING btree ("evaluation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "evaluation_runs_active_job_uidx" ON "evaluation_runs" USING btree ("workspace_id","job_id") WHERE "evaluation_runs"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "evaluation_runs_job_idx" ON "evaluation_runs" USING btree ("workspace_id","job_id","created_at");--> statement-breakpoint
CREATE INDEX "hiring_decisions_application_idx" ON "hiring_decisions" USING btree ("workspace_id","application_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "interview_kits_job_stage_uidx" ON "interview_kits" USING btree ("workspace_id","job_id",coalesce("stage_id"::text, ''));--> statement-breakpoint
ALTER TABLE "ai_evaluations" ADD CONSTRAINT "ai_evaluations_reviewed_by_id_user_id_fk" FOREIGN KEY ("reviewed_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evaluation_jobs" ADD CONSTRAINT "evaluation_jobs_run_fk" FOREIGN KEY ("workspace_id","run_id") REFERENCES "public"."evaluation_runs"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evaluation_rubrics" ADD CONSTRAINT "evaluation_rubrics_published_by_id_user_id_fk" FOREIGN KEY ("published_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evaluation_rubrics" ADD CONSTRAINT "evaluation_rubrics_based_on_id_evaluation_rubrics_id_fk" FOREIGN KEY ("based_on_id") REFERENCES "public"."evaluation_rubrics"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorecards" ADD CONSTRAINT "scorecards_rubric_id_evaluation_rubrics_id_fk" FOREIGN KEY ("rubric_id") REFERENCES "public"."evaluation_rubrics"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "evaluation_jobs_run_idx" ON "evaluation_jobs" USING btree ("run_id","status") WHERE "evaluation_jobs"."run_id" is not null;--> statement-breakpoint
ALTER TABLE "ai_evaluations" ADD CONSTRAINT "ai_evaluations_reviewed_score_check" CHECK ("ai_evaluations"."reviewed_score" between 0 and 100);--> statement-breakpoint
ALTER TABLE "evaluation_criteria" ADD CONSTRAINT "evaluation_criteria_assessed_in_check" CHECK ("evaluation_criteria"."assessed_in" in ('application', 'interview', 'both'));