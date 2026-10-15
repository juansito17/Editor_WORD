CREATE TABLE "auth_sessions" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"created_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"google_sub" text NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"picture" text,
	"created_at" bigint NOT NULL,
	"last_login_at" bigint NOT NULL
);
--> statement-breakpoint
DROP INDEX "document_versions_session_idx";--> statement-breakpoint
DROP INDEX "sessions_sort_time_idx";--> statement-breakpoint
ALTER TABLE "chat_jobs" ADD COLUMN "owner_id" text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE "document_versions" ADD COLUMN "owner_id" text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE "media_attachments" ADD COLUMN "owner_id" text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE "media_jobs" ADD COLUMN "owner_id" text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE "session_folders" ADD COLUMN "owner_id" text DEFAULT 'local' NOT NULL;--> statement-breakpoint
-- Folder ids come from the client, so they are only unique per owner. Postgres named the old key session_folders_pkey.
ALTER TABLE "session_folders" DROP CONSTRAINT "session_folders_pkey";--> statement-breakpoint
ALTER TABLE "session_folders" ADD CONSTRAINT "session_folders_owner_id_id_pk" PRIMARY KEY("owner_id","id");--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "owner_id" text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auth_sessions_user_idx" ON "auth_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_google_sub_idx" ON "users" USING btree ("google_sub");--> statement-breakpoint
CREATE INDEX "document_versions_owner_session_idx" ON "document_versions" USING btree ("owner_id","session_id","seq");--> statement-breakpoint
CREATE INDEX "media_attachments_owner_idx" ON "media_attachments" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "sessions_owner_sort_time_idx" ON "sessions" USING btree ("owner_id","sort_time" DESC NULLS LAST);