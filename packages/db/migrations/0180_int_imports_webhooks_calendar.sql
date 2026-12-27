ALTER TYPE "public"."interview_sync_provider" ADD VALUE 'outlook_calendar';--> statement-breakpoint
CREATE TABLE "calendar_feeds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"url_ciphertext" text NOT NULL,
	"url_iv" text NOT NULL,
	"url_tag" text NOT NULL,
	"last_ok_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_feeds_last_error_check" CHECK (char_length("calendar_feeds"."last_error") <= 300)
);
--> statement-breakpoint
CREATE TABLE "external_refs" (
	"workspace_id" text NOT NULL,
	"source" text NOT NULL,
	"entity" text NOT NULL,
	"external_id" text NOT NULL,
	"record_type" text NOT NULL,
	"record_id" uuid NOT NULL,
	"run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "external_refs_pk" PRIMARY KEY("workspace_id","source","entity","external_id")
);
--> statement-breakpoint
CREATE TABLE "import_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"run_id" uuid NOT NULL,
	"entity" text NOT NULL,
	"external_id" text NOT NULL,
	"parent_external_id" text,
	"candidate_email" text,
	"data" jsonb,
	"action" text,
	"decision" jsonb,
	"status" text DEFAULT 'pending' NOT NULL,
	"error_code" text,
	"record_id" uuid,
	"record_fingerprint" jsonb,
	"undo_action" text,
	"undo_reason_code" text,
	"undo_fingerprint" jsonb,
	"undone_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_items_action_check" CHECK ("import_items"."action" in ('create', 'link', 'update', 'skip')),
	CONSTRAINT "import_items_undo_action_check" CHECK ("import_items"."undo_action" in ('delete', 'unlink', 'keep'))
);
--> statement-breakpoint
CREATE TABLE "import_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"source" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"phase" text,
	"created_by_id" text,
	"options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"mapping" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cursor" jsonb,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"trigger_automations" boolean DEFAULT false NOT NULL,
	"credentials_ciphertext" text,
	"credentials_iv" text,
	"credentials_tag" text,
	"credentials_expire_at" timestamp with time zone,
	"locked_at" timestamp with time zone,
	"locked_by" text,
	"next_run_at" timestamp with time zone,
	"last_error" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"undone_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_runs_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "import_runs_status_check" CHECK ("import_runs"."status" in ('draft', 'connected', 'mapping', 'fetching', 'ready', 'committing', 'files', 'completed', 'completed_with_errors', 'paused', 'needs_auth', 'failed', 'cancelled', 'undoing', 'undone')),
	CONSTRAINT "import_runs_credentials_check" CHECK (num_nulls("import_runs"."credentials_ciphertext", "import_runs"."credentials_iv", "import_runs"."credentials_tag", "import_runs"."credentials_expire_at") in (0, 4)),
	CONSTRAINT "import_runs_last_error_check" CHECK (char_length("import_runs"."last_error") <= 300)
);
--> statement-breakpoint
ALTER TABLE "integration_health" ADD COLUMN "state_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "integration_health" ADD COLUMN "reminded_count" integer;--> statement-breakpoint
ALTER TABLE "interviews" ADD COLUMN "outlook_event_id" text;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD COLUMN "bulk_replay" boolean;--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD COLUMN "filters" jsonb;--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD COLUMN "paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD COLUMN "previous_secret_ciphertext" text;--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD COLUMN "previous_secret_iv" text;--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD COLUMN "previous_secret_tag" text;--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD COLUMN "secret_switch_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "calendar_feeds" ADD CONSTRAINT "calendar_feeds_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_feeds" ADD CONSTRAINT "calendar_feeds_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_refs" ADD CONSTRAINT "external_refs_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_refs" ADD CONSTRAINT "external_refs_run_id_import_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."import_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_items" ADD CONSTRAINT "import_items_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_items" ADD CONSTRAINT "import_items_run_fk" FOREIGN KEY ("workspace_id","run_id") REFERENCES "public"."import_runs"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_feeds_user_uidx" ON "calendar_feeds" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE INDEX "external_refs_record_idx" ON "external_refs" USING btree ("workspace_id","record_type","record_id");--> statement-breakpoint
CREATE INDEX "external_refs_run_idx" ON "external_refs" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "import_items_external_uidx" ON "import_items" USING btree ("workspace_id","run_id","entity","external_id");--> statement-breakpoint
CREATE INDEX "import_items_status_idx" ON "import_items" USING btree ("workspace_id","run_id","status");--> statement-breakpoint
CREATE INDEX "import_items_email_idx" ON "import_items" USING btree ("workspace_id","candidate_email");--> statement-breakpoint
CREATE INDEX "import_items_record_idx" ON "import_items" USING btree ("workspace_id","record_id") WHERE "import_items"."record_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "import_runs_active_source_uidx" ON "import_runs" USING btree ("workspace_id","source") WHERE "import_runs"."status" not in ('completed', 'completed_with_errors', 'failed', 'cancelled', 'undone');--> statement-breakpoint
CREATE INDEX "import_runs_workspace_created_idx" ON "import_runs" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "import_runs_due_idx" ON "import_runs" USING btree ("status","next_run_at");--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_deliveries_open_bulk_replay_uidx" ON "webhook_deliveries" USING btree ("replay_of_id") WHERE "webhook_deliveries"."bulk_replay" and "webhook_deliveries"."status" in ('pending', 'processing');--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_previous_secret_check" CHECK (num_nulls("webhook_endpoints"."previous_secret_ciphertext", "webhook_endpoints"."previous_secret_iv", "webhook_endpoints"."previous_secret_tag") in (0, 3));