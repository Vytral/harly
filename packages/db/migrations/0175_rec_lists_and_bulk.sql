CREATE TABLE "bulk_operation_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"operation_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"application_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason_code" text,
	"previous" jsonb,
	"processed_at" timestamp with time zone,
	CONSTRAINT "bulk_operation_items_status_check" CHECK ("bulk_operation_items"."status" in ('pending', 'done', 'failed', 'skipped', 'undone'))
);
--> statement-breakpoint
CREATE TABLE "bulk_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"created_by_id" text,
	"action" text NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"succeeded" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"idempotency_key" text NOT NULL,
	"cancel_requested_at" timestamp with time zone,
	"locked_at" timestamp with time zone,
	"locked_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "bulk_operations_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "bulk_operations_status_check" CHECK ("bulk_operations"."status" in ('queued', 'running', 'done', 'failed', 'canceled'))
);
--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "last_activity_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "search_text" text;--> statement-breakpoint
ALTER TABLE "saved_views" ADD COLUMN "visibility" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "kind" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "wake_on" text;--> statement-breakpoint
ALTER TABLE "bulk_operation_items" ADD CONSTRAINT "bulk_operation_items_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bulk_operation_items" ADD CONSTRAINT "bulk_operation_items_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bulk_operation_items" ADD CONSTRAINT "bulk_operation_items_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bulk_operation_items" ADD CONSTRAINT "bulk_operation_items_operation_fk" FOREIGN KEY ("workspace_id","operation_id") REFERENCES "public"."bulk_operations"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bulk_operations" ADD CONSTRAINT "bulk_operations_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bulk_operations" ADD CONSTRAINT "bulk_operations_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bulk_operation_items_target_uidx" ON "bulk_operation_items" USING btree ("operation_id","candidate_id",coalesce("application_id"::text, ''));--> statement-breakpoint
CREATE INDEX "bulk_operation_items_status_idx" ON "bulk_operation_items" USING btree ("operation_id","status","id");--> statement-breakpoint
CREATE INDEX "bulk_operation_items_candidate_idx" ON "bulk_operation_items" USING btree ("candidate_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bulk_operations_idempotency_uidx" ON "bulk_operations" USING btree ("workspace_id","created_by_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "bulk_operations_creator_idx" ON "bulk_operations" USING btree ("workspace_id","created_by_id","created_at");--> statement-breakpoint
CREATE INDEX "bulk_operations_due_idx" ON "bulk_operations" USING btree ("status","locked_at");--> statement-breakpoint
CREATE INDEX "candidates_workspace_activity_idx" ON "candidates" USING btree ("workspace_id","last_activity_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "candidates"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "tasks_owner_due_idx" ON "tasks" USING btree ("workspace_id","owner_id","status","due_date") WHERE "tasks"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "tasks_follow_up_application_idx" ON "tasks" USING btree ("workspace_id","application_id") WHERE "tasks"."kind" = 'follow_up' and "tasks"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "saved_views" ADD CONSTRAINT "saved_views_visibility_check" CHECK ("saved_views"."visibility" in ('private', 'workspace'));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_kind_check" CHECK ("tasks"."kind" in ('task', 'follow_up'));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_wake_on_check" CHECK ("tasks"."wake_on" in ('candidate_reply'));