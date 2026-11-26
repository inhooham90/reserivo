-- Protection against booking abuse, and invitation-only booking. Additive.
--
-- Existing businesses get the same defaults as new ones: open booking
-- (PUBLIC) and at most 2 upcoming online bookings per client. The cap is the
-- protection itself, so it applies from deploy; a manager can raise or remove
-- it under Settings -> Online booking.
CREATE TYPE "BookingMode" AS ENUM ('PUBLIC', 'INVITE_ONLY');
CREATE TYPE "BookingInviteKind" AS ENUM ('PERSONAL', 'LINK');

ALTER TABLE "salons"
  ADD COLUMN "bookingMode" "BookingMode" NOT NULL DEFAULT 'PUBLIC',
  ADD COLUMN "maxUpcomingPerClient" INTEGER DEFAULT 2;

ALTER TABLE "customers" ADD COLUMN "blockedAt" TIMESTAMPTZ(6);

CREATE TABLE "booking_invites" (
    "id" UUID NOT NULL,
    "salonId" UUID NOT NULL,
    "kind" "BookingInviteKind" NOT NULL,
    "token" TEXT NOT NULL,
    "label" TEXT,
    "email" TEXT,
    "name" TEXT,
    "maxUses" INTEGER,
    "useCount" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMPTZ(6),
    "revokedAt" TIMESTAMPTZ(6),
    "createdByUserId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "booking_invites_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "booking_invites_token_key" ON "booking_invites"("token");
CREATE INDEX "booking_invites_salonId_createdAt_idx" ON "booking_invites"("salonId", "createdAt");
ALTER TABLE "booking_invites" ADD CONSTRAINT "booking_invites_salonId_fkey" FOREIGN KEY ("salonId") REFERENCES "salons"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "booking_invites" ADD CONSTRAINT "booking_invites_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "appointments"
  ADD COLUMN "confirmTokenHash" TEXT,
  ADD COLUMN "confirmBy" TIMESTAMPTZ(6),
  ADD COLUMN "bookingInviteId" UUID;
CREATE UNIQUE INDEX "appointments_confirmTokenHash_key" ON "appointments"("confirmTokenHash");
CREATE INDEX "appointments_status_confirmBy_idx" ON "appointments"("status", "confirmBy");
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_bookingInviteId_fkey" FOREIGN KEY ("bookingInviteId") REFERENCES "booking_invites"("id") ON DELETE SET NULL ON UPDATE CASCADE;
