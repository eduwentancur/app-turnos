-- Formulario de reserva de WhatsApp Flows
ALTER TABLE "barbershops" ADD COLUMN "bookingFlowEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "whatsapp_accounts" ADD COLUMN "bookingFlowId" TEXT;
