-- CreateEnum
CREATE TYPE "FlagVerificationStatus" AS ENUM ('PENDING', 'VERIFYING', 'ACCEPTED_FIXED', 'REJECTED_VALID', 'FAILED');

-- CreateEnum
CREATE TYPE "QuestionVerificationStatus" AS ENUM ('NONE', 'VERIFIED_REVISED', 'VERIFIED_CONFIRMED');

-- AlterTable
ALTER TABLE "quiz_questions"
  ADD COLUMN "verification_status" "QuestionVerificationStatus" NOT NULL DEFAULT 'NONE',
  ADD COLUMN "verified_at" TIMESTAMPTZ(6),
  ADD COLUMN "verification_summary" TEXT,
  ADD COLUMN "verification_sources" JSONB,
  ADD COLUMN "verification_count" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "question_flags"
  ADD COLUMN "verification_status" "FlagVerificationStatus" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN "verdict_summary" TEXT,
  ADD COLUMN "verification_sources" JSONB,
  ADD COLUMN "previous_snapshot" JSONB,
  ADD COLUMN "revised_snapshot" JSONB,
  ADD COLUMN "attempt_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "verified_at" TIMESTAMPTZ(6),
  ADD COLUMN "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateIndex
CREATE INDEX "question_flags_verification_status_idx" ON "question_flags"("verification_status");

