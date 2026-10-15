CREATE TABLE "usage_counters" (
	"subject" text NOT NULL,
	"metric" text NOT NULL,
	"day" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "usage_counters_subject_metric_day_pk" PRIMARY KEY("subject","metric","day")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "is_guest" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "users_guest_activity_idx" ON "users" USING btree ("is_guest","last_login_at");