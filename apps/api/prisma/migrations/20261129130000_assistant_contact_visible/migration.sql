-- A Mona conversation remembers whether the person could see client contact
-- details when it began, so it is not continued after they lose that access.

ALTER TABLE "assistant_conversations" ADD COLUMN "contactVisible" BOOLEAN NOT NULL DEFAULT false;
