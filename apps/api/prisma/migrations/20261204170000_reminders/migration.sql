-- AlterTable
ALTER TABLE "appointments" ADD COLUMN     "confirmedByCustomerAt" TIMESTAMPTZ(3),
ADD COLUMN     "reminderFirstSentAt" TIMESTAMPTZ(3),
ADD COLUMN     "reminderSecondSentAt" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "barbershops" ADD COLUMN     "reminderFirstEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "reminderFirstHours" INTEGER NOT NULL DEFAULT 24,
ADD COLUMN     "reminderSecondEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "reminderSecondHours" INTEGER NOT NULL DEFAULT 2;

-- CreateIndex
CREATE INDEX "appointments_status_startsAt_idx" ON "appointments"("status", "startsAt");
