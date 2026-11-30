-- Tell a business a week before its discounted price ends. Additive.

ALTER TABLE "salons" ADD COLUMN "discountEndsAt" TIMESTAMPTZ(6);
ALTER TABLE "salons" ADD COLUMN "priceNoticeSentAt" TIMESTAMPTZ(6);
