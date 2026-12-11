-- Ratings split into four parts (quality, friendliness, price, punctuality).
-- Hand-written because it drops a column. There are no real ratings yet
-- (decided 2026-12-10), so existing rows are deleted rather than converted:
-- a single star count cannot honestly be split into four answers.
DELETE FROM "designer_ratings";
ALTER TABLE "designer_ratings" DROP COLUMN "stars",
  ADD COLUMN "quality" INTEGER NOT NULL,
  ADD COLUMN "friendliness" INTEGER NOT NULL,
  ADD COLUMN "price" INTEGER NOT NULL,
  ADD COLUMN "punctuality" INTEGER NOT NULL;

-- Review requests on for every business, from now: no backlog of past visits is emailed.
ALTER TABLE "salons" ADD COLUMN "reviewRequestsFrom" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP;

CREATE TABLE "review_requests" (
    "id" UUID NOT NULL,
    "salonId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "designerId" UUID NOT NULL,
    "appointmentId" UUID NOT NULL,
    "attempt" INTEGER NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "sentAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "review_requests_appointmentId_key" ON "review_requests"("appointmentId");
CREATE UNIQUE INDEX "review_requests_tokenHash_key" ON "review_requests"("tokenHash");
CREATE UNIQUE INDEX "review_requests_customerId_designerId_attempt_key" ON "review_requests"("customerId", "designerId", "attempt");

ALTER TABLE "review_requests" ADD CONSTRAINT "review_requests_salonId_fkey" FOREIGN KEY ("salonId") REFERENCES "salons"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "review_requests" ADD CONSTRAINT "review_requests_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "review_requests" ADD CONSTRAINT "review_requests_designerId_fkey" FOREIGN KEY ("designerId") REFERENCES "salon_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "review_requests" ADD CONSTRAINT "review_requests_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
