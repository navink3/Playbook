CREATE TABLE "playbook_review_moderation" (
	"review_id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"reason" text NOT NULL,
	"hidden_by" text NOT NULL,
	"hidden_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "playbook_review_replies" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"review_id" text NOT NULL,
	"body" text NOT NULL,
	"written_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "playbook_reviews" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"org_id" text NOT NULL,
	"repository_id" text NOT NULL,
	"fork_repository_id" text NOT NULL,
	"release_id" text NOT NULL,
	"rating" smallint NOT NULL,
	"body" text,
	"show_names" boolean DEFAULT true NOT NULL,
	"company_name" text,
	"writer_name" text,
	"industry_code" text,
	"written_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "playbook_reviews_rating_check" CHECK (rating between 1 and 5),
	CONSTRAINT "playbook_reviews_names_check" CHECK (show_names or (company_name is null and writer_name is null))
);
--> statement-breakpoint
ALTER TABLE "playbook_review_moderation" ADD CONSTRAINT "playbook_review_moderation_review_id_playbook_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."playbook_reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playbook_review_moderation" ADD CONSTRAINT "playbook_review_moderation_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playbook_review_moderation" ADD CONSTRAINT "playbook_review_moderation_hidden_by_user_id_fk" FOREIGN KEY ("hidden_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playbook_review_replies" ADD CONSTRAINT "playbook_review_replies_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playbook_review_replies" ADD CONSTRAINT "playbook_review_replies_review_id_playbook_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."playbook_reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playbook_review_replies" ADD CONSTRAINT "playbook_review_replies_written_by_user_id_fk" FOREIGN KEY ("written_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playbook_reviews" ADD CONSTRAINT "playbook_reviews_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playbook_reviews" ADD CONSTRAINT "playbook_reviews_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playbook_reviews" ADD CONSTRAINT "playbook_reviews_fork_repository_id_repositories_id_fk" FOREIGN KEY ("fork_repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playbook_reviews" ADD CONSTRAINT "playbook_reviews_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playbook_reviews" ADD CONSTRAINT "playbook_reviews_written_by_user_id_fk" FOREIGN KEY ("written_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "playbook_review_replies_review_idx" ON "playbook_review_replies" USING btree ("review_id");--> statement-breakpoint
CREATE UNIQUE INDEX "playbook_reviews_company_idx" ON "playbook_reviews" USING btree ("org_id","repository_id");--> statement-breakpoint
CREATE INDEX "playbook_reviews_repository_idx" ON "playbook_reviews" USING btree ("repository_id");