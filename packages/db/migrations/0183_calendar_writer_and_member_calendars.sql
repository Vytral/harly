ALTER TABLE "workspace_settings" ADD COLUMN "calendar_writer" text;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "read_member_calendars" boolean;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD CONSTRAINT "workspace_settings_calendar_writer_check" CHECK ("workspace_settings"."calendar_writer" in ('google_calendar', 'outlook_calendar'));