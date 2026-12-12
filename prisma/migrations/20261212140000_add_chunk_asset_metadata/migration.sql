-- AlterTable: add cropped figure/table/formula storage key and structured metadata to document_chunks
ALTER TABLE "document_chunks"
  ADD COLUMN IF NOT EXISTS "image_storage_key" TEXT,
  ADD COLUMN IF NOT EXISTS "metadata" JSONB;

