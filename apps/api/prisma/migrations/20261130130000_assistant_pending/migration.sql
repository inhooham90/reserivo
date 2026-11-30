-- Mona proposals that wait for the person to confirm them. Additive.

ALTER TABLE "assistant_conversations" ADD COLUMN "pending" JSONB;
