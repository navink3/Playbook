CREATE TABLE "automation_goals" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"automation_id" text NOT NULL,
	"step_id" text NOT NULL,
	"direction" text NOT NULL,
	"target" double precision NOT NULL,
	"unit" text,
	"starting_value" double precision,
	"due_on" date,
	"set_by_kind" "actor_kind" NOT NULL,
	"set_by_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_goals_direction_check" CHECK (direction in ('higher', 'lower'))
);
--> statement-breakpoint
ALTER TABLE "automation_goals" ADD CONSTRAINT "automation_goals_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_goals" ADD CONSTRAINT "automation_goals_automation_id_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "automation_goals_automation_idx" ON "automation_goals" USING btree ("automation_id");