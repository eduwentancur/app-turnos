-- AlterTable
ALTER TABLE "barbershops" ADD COLUMN     "botPaused" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "paymentAlias" TEXT,
ADD COLUMN     "paymentHolder" TEXT;

-- CreateTable
CREATE TABLE "bot_muted_phones" (
    "id" UUID NOT NULL,
    "barbershopId" UUID NOT NULL,
    "phone" TEXT NOT NULL,
    "label" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bot_muted_phones_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "bot_muted_phones_barbershopId_phone_key" ON "bot_muted_phones"("barbershopId", "phone");

-- AddForeignKey
ALTER TABLE "bot_muted_phones" ADD CONSTRAINT "bot_muted_phones_barbershopId_fkey" FOREIGN KEY ("barbershopId") REFERENCES "barbershops"("id") ON DELETE CASCADE ON UPDATE CASCADE;
