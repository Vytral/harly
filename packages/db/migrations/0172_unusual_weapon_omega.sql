CREATE TYPE "public"."job_visibility" AS ENUM('public', 'internal');--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "visibility" "job_visibility" DEFAULT 'public' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "default_job_visibility" "job_visibility" DEFAULT 'public' NOT NULL;