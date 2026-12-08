-- The business menu. Until now every team member owned a free-standing copy of
-- each service; from here a manager-owned menu item is the service, and each
-- member's row is their offering of it (own price, duration, buffer). Existing
-- copies are grouped by name, case and spacing ignored (serviceNameKey), the
-- same rule the booking page already merged them by. Nothing is deleted.

CREATE TABLE "menu_items" (
    "id" UUID NOT NULL,
    "salonId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "category" TEXT,
    "description" TEXT,
    "defaultPriceCents" INTEGER NOT NULL,
    "defaultDurationMin" INTEGER NOT NULL,
    "allowsDoubleBooking" BOOLEAN NOT NULL DEFAULT false,
    "depositType" "DepositType" NOT NULL DEFAULT 'NONE',
    "depositValue" INTEGER,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "menu_items_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "menu_items_salonId_nameKey_key" ON "menu_items"("salonId", "nameKey");

ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_salonId_fkey" FOREIGN KEY ("salonId") REFERENCES "salons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One item per business and name. Its name, defaults and order come from the
-- oldest copy; category and description from the oldest copy that has one.
-- Double booking stays on only where every copy already allowed it, so the
-- merge can never let in an overlap that was refused before.
WITH keyed AS (
  SELECT s.*, lower(regexp_replace(btrim(s."name"), '\s+', ' ', 'g')) AS k FROM "services" s
), firsts AS (
  SELECT DISTINCT ON ("salonId", k) * FROM keyed ORDER BY "salonId", k, "createdAt", "id"
)
INSERT INTO "menu_items" (
  "id", "salonId", "name", "nameKey", "category", "description",
  "defaultPriceCents", "defaultDurationMin", "allowsDoubleBooking", "sortOrder", "createdAt", "updatedAt"
)
SELECT
  gen_random_uuid(), f."salonId", btrim(f."name"), f.k,
  (SELECT c."category" FROM keyed c WHERE c."salonId" = f."salonId" AND c.k = f.k AND c."category" IS NOT NULL ORDER BY c."createdAt" LIMIT 1),
  (SELECT d."description" FROM keyed d WHERE d."salonId" = f."salonId" AND d.k = f.k AND d."description" IS NOT NULL ORDER BY d."createdAt" LIMIT 1),
  f."priceCents", f."durationMin",
  (SELECT bool_and(a."allowsDoubleBooking") FROM keyed a WHERE a."salonId" = f."salonId" AND a.k = f.k),
  f."sortOrder", f."createdAt", CURRENT_TIMESTAMP
FROM firsts f;

-- A deposit is the item's now. The oldest copy's deposit is kept only if it
-- fits every copy (a fixed amount within the cheapest price, a percentage that
-- still reaches Stripe's 50-cent minimum); otherwise the item has none.
WITH keyed AS (
  SELECT s.*, lower(regexp_replace(btrim(s."name"), '\s+', ' ', 'g')) AS k FROM "services" s
), deposits AS (
  SELECT DISTINCT ON ("salonId", k) "salonId", k, "depositType", "depositValue"
  FROM keyed WHERE "depositType" <> 'NONE' AND "depositValue" IS NOT NULL
  ORDER BY "salonId", k, "createdAt", "id"
), cheapest AS (
  SELECT "salonId", k, min("priceCents") AS price FROM keyed GROUP BY "salonId", k
)
UPDATE "menu_items" m
SET "depositType" = d."depositType", "depositValue" = d."depositValue"
FROM deposits d JOIN cheapest c ON c."salonId" = d."salonId" AND c.k = d.k
WHERE m."salonId" = d."salonId" AND m."nameKey" = d.k
  AND (
    (d."depositType" = 'FIXED' AND d."depositValue" >= 50 AND d."depositValue" <= c.price)
    OR (d."depositType" = 'PERCENT' AND round(c.price * d."depositValue" / 100.0) >= 50)
  );

-- Link every copy to its item, then make the item's fields the copy's.
ALTER TABLE "services" ADD COLUMN "menuItemId" UUID;

UPDATE "services" s SET "menuItemId" = m."id"
FROM "menu_items" m
WHERE m."salonId" = s."salonId" AND m."nameKey" = lower(regexp_replace(btrim(s."name"), '\s+', ' ', 'g'));

UPDATE "services" s SET
  "name" = m."name",
  "category" = m."category",
  "description" = m."description",
  "depositType" = m."depositType",
  "depositValue" = m."depositValue",
  "allowsDoubleBooking" = m."allowsDoubleBooking" AND s."durationMin" > 35
FROM "menu_items" m
WHERE m."id" = s."menuItemId";

ALTER TABLE "services" ALTER COLUMN "menuItemId" SET NOT NULL;

CREATE INDEX "services_menuItemId_idx" ON "services"("menuItemId");

ALTER TABLE "services" ADD CONSTRAINT "services_menuItemId_fkey" FOREIGN KEY ("menuItemId") REFERENCES "menu_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;
