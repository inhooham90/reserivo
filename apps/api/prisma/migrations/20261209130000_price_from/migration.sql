-- "Starting at" prices: the service's price is the least it costs (a perm on
-- long hair costs more). Set on the menu item, copied onto each team member's
-- service, and snapshotted onto each appointment like the price itself.
ALTER TABLE "menu_items" ADD COLUMN "priceFrom" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "services" ADD COLUMN "priceFrom" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "appointments" ADD COLUMN "priceFrom" BOOLEAN NOT NULL DEFAULT false;
