ALTER TABLE "organization_settings" ADD COLUMN "automations_paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "automations_paused_by" text;--> statement-breakpoint
ALTER TABLE "automations" ADD COLUMN "paused_reason" text;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_automations_paused_by_user_id_fk" FOREIGN KEY ("automations_paused_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automations" ADD CONSTRAINT "automations_paused_reason_check" CHECK (paused_reason is null or paused_reason in ('by-person', 'actor-not-allowed', 'no-activator', 'organisation-paused'));