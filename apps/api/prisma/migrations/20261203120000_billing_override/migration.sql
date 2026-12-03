-- A site admin's override of billing for one business: FREE (never charged,
-- always bookable) or TRIAL (booking page off until it subscribes). Additive.

ALTER TABLE "salons" ADD COLUMN "billingOverride" TEXT;
