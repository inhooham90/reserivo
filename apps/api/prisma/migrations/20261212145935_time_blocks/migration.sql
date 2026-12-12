-- CreateTable
CREATE TABLE "time_blocks" (
    "id" UUID NOT NULL,
    "salonId" UUID NOT NULL,
    "designerId" UUID NOT NULL,
    "startAt" TIMESTAMPTZ(6) NOT NULL,
    "endAt" TIMESTAMPTZ(6) NOT NULL,
    "note" TEXT,
    "createdByUserId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "time_blocks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "time_blocks_designerId_startAt_idx" ON "time_blocks"("designerId", "startAt");

-- CreateIndex
CREATE INDEX "time_blocks_salonId_startAt_idx" ON "time_blocks"("salonId", "startAt");

-- AddForeignKey
ALTER TABLE "time_blocks" ADD CONSTRAINT "time_blocks_designerId_fkey" FOREIGN KEY ("designerId") REFERENCES "salon_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;
