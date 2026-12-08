-- Whether Stripe still wants something from the business before it can take
-- charges. False with charges still off means Stripe is verifying on its own,
-- and sending the manager back to onboarding would only show an empty form.
ALTER TABLE "salons" ADD COLUMN "stripeNeedsInfo" BOOLEAN NOT NULL DEFAULT true;
