-- Accounts asking to become business accounts. Additive.
CREATE TYPE "BusinessRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'DECLINED');

CREATE TABLE "business_requests" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "status" "BusinessRequestStatus" NOT NULL DEFAULT 'PENDING',
    "businessName" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "decidedAt" TIMESTAMPTZ(6),
    "decidedByUserId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "business_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "business_requests_status_createdAt_idx" ON "business_requests"("status", "createdAt");
CREATE INDEX "business_requests_userId_idx" ON "business_requests"("userId");

ALTER TABLE "business_requests" ADD CONSTRAINT "business_requests_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "business_requests" ADD CONSTRAINT "business_requests_decidedByUserId_fkey" FOREIGN KEY ("decidedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
