-- Un solo recordatorio por defecto en los negocios nuevos (cada plantilla la cobra Meta).
-- Los negocios existentes conservan lo que tenían configurado.
ALTER TABLE "barbershops" ALTER COLUMN "reminderSecondEnabled" SET DEFAULT false;

-- CreateTable
CREATE TABLE "whatsapp_usage" (
    "barbershopId" UUID NOT NULL,
    "month" DATE NOT NULL,
    "serviceMessages" INTEGER NOT NULL DEFAULT 0,
    "templateMessages" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "whatsapp_usage_pkey" PRIMARY KEY ("barbershopId","month")
);

-- AddForeignKey
ALTER TABLE "whatsapp_usage" ADD CONSTRAINT "whatsapp_usage_barbershopId_fkey" FOREIGN KEY ("barbershopId") REFERENCES "barbershops"("id") ON DELETE CASCADE ON UPDATE CASCADE;
