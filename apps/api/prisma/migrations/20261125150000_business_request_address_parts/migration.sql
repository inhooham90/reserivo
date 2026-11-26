-- A business request's address in four parts, like salons.
-- Hand-written so nothing is lost: an existing free-text address becomes the
-- street line (formatAddress() still prints it as typed), and the new parts
-- start empty for those rows. The defaults exist only to fill existing rows
-- and are dropped at the end; new rows must supply every part.
ALTER TABLE "business_requests"
  ADD COLUMN "addressLine" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "addressCity" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "addressState" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "addressZip" TEXT NOT NULL DEFAULT '';

UPDATE "business_requests" SET "addressLine" = "address";

ALTER TABLE "business_requests"
  ALTER COLUMN "addressLine" DROP DEFAULT,
  ALTER COLUMN "addressCity" DROP DEFAULT,
  ALTER COLUMN "addressState" DROP DEFAULT,
  ALTER COLUMN "addressZip" DROP DEFAULT,
  DROP COLUMN "address";
