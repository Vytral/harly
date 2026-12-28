CREATE INDEX "applications_job_stage_order_idx" ON "applications" USING btree ("job_id","current_stage_id","pipeline_order","applied_at" DESC NULLS FIRST,"id");--> statement-breakpoint
CREATE INDEX "applications_stage_tail_idx" ON "applications" USING btree ("current_stage_id","pipeline_order");--> statement-breakpoint
CREATE INDEX "applications_workspace_created_idx" ON "applications" USING btree ("workspace_id","created_at","id");--> statement-breakpoint
CREATE INDEX "notifications_user_recent_idx" ON "notifications" USING btree ("workspace_id","user_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "workflow_runs_workspace_started_idx" ON "workflow_runs" USING btree ("workspace_id","started_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);