-- CreateEnum
CREATE TYPE "DepositType" AS ENUM ('NONE', 'FIXED', 'PERCENT');

-- CreateEnum
CREATE TYPE "DepositStatus" AS ENUM ('AWAITING', 'REQUESTED', 'PAID', 'REFUNDED');

-- AlterTable
ALTER TABLE "appointments" ADD COLUMN     "depositCents" INTEGER,
ADD COLUMN     "depositCheckoutSessionId" TEXT,
ADD COLUMN     "depositPaidAt" TIMESTAMPTZ(6),
ADD COLUMN     "depositPaymentIntentId" TEXT,
ADD COLUMN     "depositRefundedAt" TIMESTAMPTZ(6),
ADD COLUMN     "depositRequestTokenHash" TEXT,
ADD COLUMN     "depositStatus" "DepositStatus";

-- AlterTable
ALTER TABLE "salons" ADD COLUMN     "depositPolicy" TEXT,
ADD COLUMN     "depositsEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "stripeAccountId" TEXT,
ADD COLUMN     "stripeChargesEnabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "services" ADD COLUMN     "depositType" "DepositType" NOT NULL DEFAULT 'NONE',
ADD COLUMN     "depositValue" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "appointments_depositCheckoutSessionId_key" ON "appointments"("depositCheckoutSessionId");

-- CreateIndex
CREATE UNIQUE INDEX "appointments_depositPaymentIntentId_key" ON "appointments"("depositPaymentIntentId");

-- CreateIndex
CREATE UNIQUE INDEX "appointments_depositRequestTokenHash_key" ON "appointments"("depositRequestTokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "salons_stripeAccountId_key" ON "salons"("stripeAccountId");

