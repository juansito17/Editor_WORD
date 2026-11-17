CREATE TABLE "conversion_events" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"type" text NOT NULL,
	"occurred_at" bigint NOT NULL,
	"amount_in_cents" bigint,
	"currency" text,
	"plan_id" text,
	"payment_kind" text,
	"attribution" json,
	"ads_status" text NOT NULL,
	"ads_attempts" integer DEFAULT 0 NOT NULL,
	"ads_error" text
);
--> statement-breakpoint
CREATE INDEX "conversion_events_type_time_idx" ON "conversion_events" USING btree ("type","occurred_at");--> statement-breakpoint
CREATE INDEX "conversion_events_owner_idx" ON "conversion_events" USING btree ("owner_id","type");--> statement-breakpoint
CREATE INDEX "conversion_events_ads_idx" ON "conversion_events" USING btree ("ads_status","occurred_at");