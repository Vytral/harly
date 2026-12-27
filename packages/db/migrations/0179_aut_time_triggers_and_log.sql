CREATE TABLE "workflow_rotation_cursors" (
	"workspace_id" text NOT NULL,
	"workflow_id" uuid NOT NULL,
	"node_id" text NOT NULL,
	"last_user_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflow_rotation_cursors_pk" PRIMARY KEY("workspace_id","workflow_id","node_id")
);
--> statement-breakpoint
CREATE TABLE "workflow_trigger_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"workflow_id" uuid NOT NULL,
	"trigger_event" text NOT NULL,
	"reason" text NOT NULL,
	"filter_key" text,
	"application_id" uuid,
	"candidate_id" uuid,
	"source_event_id" text,
	"occurred_on" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflow_trigger_log_reason_check" CHECK ("workflow_trigger_log"."reason" in ('filter_mismatch', 'loop_guard', 'depth_limit', 'reentry', 'deferred_quota', 'action_held'))
);
--> statement-breakpoint
ALTER TABLE "workflow_definitions" ADD COLUMN "reentry_policy" jsonb;--> statement-breakpoint
ALTER TABLE "workflow_definitions" ADD COLUMN "time_activated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workflow_definitions" ADD COLUMN "next_scan_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workflow_definitions" ADD COLUMN "last_alerted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "application_id" uuid;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "candidate_id" uuid;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "acknowledged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "acknowledged_by_id" text;--> statement-breakpoint
ALTER TABLE "workflow_rotation_cursors" ADD CONSTRAINT "workflow_rotation_cursors_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_rotation_cursors" ADD CONSTRAINT "workflow_rotation_cursors_workflow_id_workflow_definitions_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflow_definitions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_rotation_cursors" ADD CONSTRAINT "workflow_rotation_cursors_last_user_id_user_id_fk" FOREIGN KEY ("last_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_trigger_log" ADD CONSTRAINT "workflow_trigger_log_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_trigger_log" ADD CONSTRAINT "workflow_trigger_log_workflow_id_workflow_definitions_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflow_definitions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_trigger_log_daily_uidx" ON "workflow_trigger_log" USING btree ("workspace_id","workflow_id",coalesce("application_id", "candidate_id", '00000000-0000-0000-0000-000000000000'::uuid),"reason","occurred_on");--> statement-breakpoint
CREATE INDEX "workflow_trigger_log_candidate_idx" ON "workflow_trigger_log" USING btree ("workspace_id","candidate_id");--> statement-breakpoint
CREATE INDEX "workflow_trigger_log_created_idx" ON "workflow_trigger_log" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_acknowledged_by_id_user_id_fk" FOREIGN KEY ("acknowledged_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workflow_definitions_scan_idx" ON "workflow_definitions" USING btree ("next_scan_at") WHERE "workflow_definitions"."next_scan_at" is not null;--> statement-breakpoint
CREATE INDEX "workflow_runs_candidate_idx" ON "workflow_runs" USING btree ("workspace_id","candidate_id","started_at") WHERE "workflow_runs"."candidate_id" is not null;--> statement-breakpoint
CREATE INDEX "workflow_runs_application_idx" ON "workflow_runs" USING btree ("workspace_id","workflow_id","application_id") WHERE "workflow_runs"."application_id" is not null;--> statement-breakpoint
CREATE INDEX "workflow_runs_attention_idx" ON "workflow_runs" USING btree ("workspace_id","started_at") WHERE "workflow_runs"."logical_status" in ('failed', 'uncertain') and "workflow_runs"."acknowledged_at" is null;