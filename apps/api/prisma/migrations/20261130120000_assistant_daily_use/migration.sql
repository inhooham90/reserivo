-- Mona: messages per person per business per UTC day, for the daily limit. Additive.

CREATE TABLE "assistant_daily_use" (
    "salonId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "day" TEXT NOT NULL,
    "messages" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "assistant_daily_use_pkey" PRIMARY KEY ("salonId", "userId", "day")
);

ALTER TABLE "assistant_daily_use" ADD CONSTRAINT "assistant_daily_use_salonId_fkey" FOREIGN KEY ("salonId") REFERENCES "salons"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "assistant_daily_use" ADD CONSTRAINT "assistant_daily_use_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
