-- What a completed appointment actually cost, when it was not the listed
-- price (a "starting at" service, a discount). Null means the listed price.
ALTER TABLE "appointments" ADD COLUMN "finalPriceCents" INTEGER;
