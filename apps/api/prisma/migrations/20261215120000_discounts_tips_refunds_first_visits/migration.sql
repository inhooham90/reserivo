-- Prepaid visits as a way of paying.
ALTER TYPE "PaymentMethod" ADD VALUE 'PACKAGE' BEFORE 'OTHER';

CREATE TYPE "DiscountReason" AS ENUM ('CASH', 'PROMOTION', 'OTHER');
CREATE TYPE "TipMethod" AS ENUM ('CARD', 'CASH');

ALTER TABLE "appointments"
  ADD COLUMN "discountCents" INTEGER,
  ADD COLUMN "discountReason" "DiscountReason",
  ADD COLUMN "tipMethod" "TipMethod",
  ADD COLUMN "tipShares" JSONB,
  ADD COLUMN "refundCents" INTEGER,
  ADD COLUMN "refundReason" TEXT,
  ADD COLUMN "refundedAt" TIMESTAMPTZ(6),
  ADD COLUMN "refundedByUserId" UUID,
  ADD COLUMN "firstVisit" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "appointments" ADD CONSTRAINT "appointments_refundedByUserId_fkey"
  FOREIGN KEY ("refundedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Appointments already on record: each client's earliest one that was not
-- canceled or missed is their first visit, the rule new bookings follow.
UPDATE "appointments" a SET "firstVisit" = true
FROM (
  SELECT DISTINCT ON ("customerId") "id"
  FROM "appointments"
  WHERE "status" IN ('PENDING', 'CONFIRMED', 'COMPLETED')
  ORDER BY "customerId", "startAt", "id"
) f
WHERE a."id" = f."id";
