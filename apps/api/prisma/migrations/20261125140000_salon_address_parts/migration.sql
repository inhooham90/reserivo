-- A business's address in four parts (street, city, state, ZIP).
-- The existing free-text address is kept, not dropped: the column is renamed
-- to the street line, and formatAddress() still prints it as it was typed
-- until a manager re-enters it in parts. Hand-written so no address is lost.
ALTER TABLE "salons" RENAME COLUMN "address" TO "addressLine";
ALTER TABLE "salons" ADD COLUMN "addressCity" TEXT, ADD COLUMN "addressState" TEXT, ADD COLUMN "addressZip" TEXT;
