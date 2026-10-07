CREATE TABLE "cache_entries" (
	"key" text PRIMARY KEY NOT NULL,
	"value" json,
	"ts" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "canvas_revisions" (
	"session_id" text NOT NULL,
	"position" integer NOT NULL,
	"data_hash" text NOT NULL,
	"data" json NOT NULL,
	CONSTRAINT "canvas_revisions_session_id_position_pk" PRIMARY KEY("session_id","position")
);
--> statement-breakpoint
CREATE TABLE "chat_job_events" (
	"job_id" text NOT NULL,
	"seq" integer NOT NULL,
	"event" text NOT NULL,
	CONSTRAINT "chat_job_events_job_id_seq_pk" PRIMARY KEY("job_id","seq")
);
--> statement-breakpoint
CREATE TABLE "chat_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"status" text NOT NULL,
	"created_at" bigint NOT NULL,
	"finished_at" bigint,
	"context" json
);
--> statement-breakpoint
CREATE TABLE "chat_messages" (
	"session_id" text NOT NULL,
	"position" integer NOT NULL,
	"data_hash" text NOT NULL,
	"data" json NOT NULL,
	CONSTRAINT "chat_messages_session_id_position_pk" PRIMARY KEY("session_id","position")
);
--> statement-breakpoint
CREATE TABLE "document_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"seq" bigserial NOT NULL,
	"session_id" text NOT NULL,
	"timestamp" bigint NOT NULL,
	"message_snippet" text NOT NULL,
	"block_count" integer NOT NULL,
	"checksum" text NOT NULL,
	"blocks" json NOT NULL
);
--> statement-breakpoint
CREATE TABLE "images" (
	"hash" text PRIMARY KEY NOT NULL,
	"mime_type" text NOT NULL,
	"size" integer NOT NULL,
	"data" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media_attachments" (
	"id" text PRIMARY KEY NOT NULL,
	"size" bigint NOT NULL,
	"attachment" json NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"updated_at" text NOT NULL,
	"job" json NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session_checkpoints" (
	"session_id" text NOT NULL,
	"position" integer NOT NULL,
	"data_hash" text NOT NULL,
	"data" json NOT NULL,
	CONSTRAINT "session_checkpoints_session_id_position_pk" PRIMARY KEY("session_id","position")
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text,
	"doc_title" text,
	"created_at" bigint,
	"updated_at" bigint,
	"last_message_at" bigint,
	"sort_time" bigint DEFAULT 0 NOT NULL,
	"favorite" boolean,
	"is_renamed" boolean,
	"total_cost" double precision,
	"message_count" integer DEFAULT 0 NOT NULL,
	"header_hash" text NOT NULL,
	"header" json NOT NULL,
	"collections" text[] DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "canvas_revisions" ADD CONSTRAINT "canvas_revisions_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_job_events" ADD CONSTRAINT "chat_job_events_job_id_chat_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."chat_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_checkpoints" ADD CONSTRAINT "session_checkpoints_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cache_entries_ts_idx" ON "cache_entries" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "chat_jobs_finished_idx" ON "chat_jobs" USING btree ("finished_at");--> statement-breakpoint
CREATE INDEX "document_versions_session_idx" ON "document_versions" USING btree ("session_id","seq");--> statement-breakpoint
CREATE INDEX "sessions_sort_time_idx" ON "sessions" USING btree ("sort_time" DESC NULLS LAST);