ALTER TABLE "job_alert_subscriptions" ADD COLUMN "sent_job_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "job_alerts_enabled" boolean;