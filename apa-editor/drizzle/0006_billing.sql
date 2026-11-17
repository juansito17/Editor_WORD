CREATE TABLE "billing_payments" (
	"reference" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"plan_id" text NOT NULL,
	"kind" text NOT NULL,
	"subscription_id" text,
	"amount_in_cents" bigint NOT NULL,
	"currency" text NOT NULL,
	"credits" integer NOT NULL,
	"days" integer NOT NULL,
	"status" text NOT NULL,
	"transaction_id" text,
	"payment_method_type" text,
	"granted_at" bigint,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "billing_subscriptions" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"plan_id" text NOT NULL,
	"status" text NOT NULL,
	"payment_source_id" text NOT NULL,
	"payment_method_type" text NOT NULL,
	"payment_method_label" text,
	"customer_email" text NOT NULL,
	"current_period_end" bigint,
	"period_count" integer DEFAULT 0 NOT NULL,
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" bigint,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	"canceled_at" bigint
);
--> statement-breakpoint
CREATE TABLE "credit_grants" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"source" text NOT NULL,
	"plan_id" text,
	"period_key" text NOT NULL,
	"starts_at" bigint NOT NULL,
	"ends_at" bigint NOT NULL,
	"credit_micros" bigint NOT NULL,
	"used_micros" bigint DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "credit_grants" ADD CONSTRAINT "credit_grants_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "billing_payments_owner_idx" ON "billing_payments" USING btree ("owner_id","created_at");--> statement-breakpoint
CREATE INDEX "billing_payments_subscription_idx" ON "billing_payments" USING btree ("subscription_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_payments_transaction_idx" ON "billing_payments" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "billing_subscriptions_owner_idx" ON "billing_subscriptions" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "billing_subscriptions_due_idx" ON "billing_subscriptions" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_subscriptions_live_owner_idx" ON "billing_subscriptions" USING btree ("owner_id") WHERE status in ('pending', 'active', 'past_due');--> statement-breakpoint
CREATE UNIQUE INDEX "credit_grants_owner_source_period_idx" ON "credit_grants" USING btree ("owner_id","source","period_key");--> statement-breakpoint
CREATE INDEX "credit_grants_owner_ends_idx" ON "credit_grants" USING btree ("owner_id","ends_at");