ALTER TABLE "Property" ADD COLUMN "contentUpdatedAt" TIMESTAMPTZ(3);
ALTER TABLE "Property" ADD COLUMN "aiReview" JSONB;
UPDATE "Property" SET "contentUpdatedAt" = "updatedAt";
