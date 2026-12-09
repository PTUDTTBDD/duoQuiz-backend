-- R3/R7/R8/R9 hardening columns (all additive and backwards-compatible)

ALTER TABLE "users"
  ADD COLUMN "reminder_opted_out_at" TIMESTAMPTZ(6);

ALTER TABLE "quiz_sets"
  ADD COLUMN "difficulty" TEXT NOT NULL DEFAULT 'mixed',
  ADD COLUMN "coalesced_request_count" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "processing_jobs"
  ADD COLUMN "expected_etag" TEXT,
  ADD COLUMN "snapshot_key" TEXT;

ALTER TABLE "source_open_events"
  ADD COLUMN "review_event_id" UUID;

CREATE INDEX "source_open_events_review_event_id_idx" ON "source_open_events"("review_event_id");

ALTER TABLE "source_open_events"
  ADD CONSTRAINT "source_open_events_review_event_id_fkey"
  FOREIGN KEY ("review_event_id") REFERENCES "review_events"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
