ALTER TABLE "workflow_trigger_log" DROP CONSTRAINT "workflow_trigger_log_reason_check";--> statement-breakpoint
ALTER TABLE "document_legal_holds" ALTER COLUMN "document_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "document_legal_holds" ADD COLUMN "retention_resumed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "document_legal_holds" ADD COLUMN "retention_resumed_by_id" text;--> statement-breakpoint
ALTER TABLE "document_legal_holds" ADD CONSTRAINT "document_legal_holds_retention_resumed_by_id_user_id_fk" FOREIGN KEY ("retention_resumed_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_trigger_log" ADD CONSTRAINT "workflow_trigger_log_reason_check" CHECK ("workflow_trigger_log"."reason" in ('filter_mismatch', 'loop_guard', 'depth_limit', 'reentry', 'deferred_quota', 'action_held', 'workspace_paused', 'before_activation'));