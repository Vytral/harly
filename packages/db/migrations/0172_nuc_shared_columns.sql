ALTER TABLE "job_stages" ADD COLUMN "email_mode" text;--> statement-breakpoint
ALTER TABLE "job_stages" ADD COLUMN "team_notice" jsonb;--> statement-breakpoint
ALTER TABLE "job_stages" ADD COLUMN "candidate_next_step" text;--> statement-breakpoint
ALTER TABLE "job_stages" ADD COLUMN "candidate_response_days" integer;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "stage_email_mode" text;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "stage_email_policy" text;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "stage_email_delay_minutes" integer;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "application_received_email" boolean;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "candidate_sender_mode" text;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "candidate_sender_name" text;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "team_notification_defaults" jsonb;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "scheduling_default_hours" jsonb;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "review_rejection_hold_minutes" integer;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "candidate_response_days" integer;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "candidate_withdraw_enabled" boolean;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "candidate_messages_enabled" boolean;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "candidate_survey_enabled" boolean;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "talent_consent_months" integer;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "career_page_draft" jsonb;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "accommodation_contact_text" text;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "accommodation_contact_channel" text;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "accommodation_contact_value" text;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "candidate_portal_prompt_answered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "ai_monthly_token_limit" bigint;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "ai_concurrency" integer;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "blind_feedback_strict" boolean;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "job_feed_enabled" boolean;--> statement-breakpoint
ALTER TABLE "job_stages" ADD CONSTRAINT "job_stages_email_mode_check" CHECK ("job_stages"."email_mode" in ('never', 'ask', 'automatic'));--> statement-breakpoint
ALTER TABLE "job_stages" ADD CONSTRAINT "job_stages_candidate_response_days_check" CHECK ("job_stages"."candidate_response_days" between 1 and 365);--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_stage_email_mode_check" CHECK ("jobs"."stage_email_mode" in ('never', 'ask', 'automatic'));--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD CONSTRAINT "workspace_settings_stage_email_policy_check" CHECK ("workspace_settings"."stage_email_policy" in ('never', 'ask', 'automatic'));--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD CONSTRAINT "workspace_settings_stage_email_delay_check" CHECK ("workspace_settings"."stage_email_delay_minutes" between 0 and 1440);--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD CONSTRAINT "workspace_settings_candidate_sender_mode_check" CHECK ("workspace_settings"."candidate_sender_mode" in ('member', 'workspace'));--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD CONSTRAINT "workspace_settings_review_rejection_hold_check" CHECK ("workspace_settings"."review_rejection_hold_minutes" between 0 and 1440);--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD CONSTRAINT "workspace_settings_candidate_response_days_check" CHECK ("workspace_settings"."candidate_response_days" between 1 and 365);--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD CONSTRAINT "workspace_settings_talent_consent_months_check" CHECK ("workspace_settings"."talent_consent_months" between 1 and 120);--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD CONSTRAINT "workspace_settings_accommodation_channel_check" CHECK ("workspace_settings"."accommodation_contact_channel" in ('email', 'phone', 'url'));--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD CONSTRAINT "workspace_settings_accommodation_value_check" CHECK (("workspace_settings"."accommodation_contact_channel" is null) = ("workspace_settings"."accommodation_contact_value" is null));--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD CONSTRAINT "workspace_settings_ai_monthly_token_limit_check" CHECK ("workspace_settings"."ai_monthly_token_limit" > 0);--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD CONSTRAINT "workspace_settings_ai_concurrency_check" CHECK ("workspace_settings"."ai_concurrency" between 1 and 64);