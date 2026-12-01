-- Plans by team size: which plan a subscription is on, and the notice sent
-- before a legacy $29 subscription moves to one. Additive.

ALTER TABLE "salons" ADD COLUMN "subscriptionPlan" TEXT;
ALTER TABLE "salons" ADD COLUMN "planMigrationNoticeAt" TIMESTAMPTZ(6);
