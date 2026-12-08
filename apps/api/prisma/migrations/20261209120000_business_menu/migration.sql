-- The business menu. A manager-owned menu item is the service; each team
-- member's row is their offering of it (own price, duration, buffer).
--
-- There are no real businesses yet, so the services that team members created
-- on their own are removed rather than merged, and every menu starts empty.
-- Appointments keep their own snapshot of name, price and duration; their
-- serviceId is set to null by the existing ON DELETE SET NULL.
DELETE FROM "services";

CREATE TABLE "menu_items" (
    "id" UUID NOT NULL,
    "salonId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "category" TEXT,
    "description" TEXT,
    "defaultPriceCents" INTEGER NOT NULL,
    "defaultDurationMin" INTEGER NOT NULL,
    "defaultBufferMin" INTEGER NOT NULL DEFAULT 0,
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

ALTER TABLE "services" ADD COLUMN "menuItemId" UUID NOT NULL;

CREATE UNIQUE INDEX "services_designerId_menuItemId_key" ON "services"("designerId", "menuItemId");

CREATE INDEX "services_menuItemId_idx" ON "services"("menuItemId");

ALTER TABLE "services" ADD CONSTRAINT "services_menuItemId_fkey" FOREIGN KEY ("menuItemId") REFERENCES "menu_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;
