import { z } from 'zod';
import { BUSINESS_TYPES } from '../../common/business-type.js';
import { DATE_REGEX } from '../../common/time.js';

const fee = z.number().int().min(0, 'La cuota no puede ser negativa').max(100_000);
const date = z.string().regex(DATE_REGEX, 'Fecha inválida (AAAA-MM-DD)');

export const createBusinessSchema = z.object({
  name: z.string().trim().min(2, 'Ingresá el nombre del negocio').max(80),
  businessType: z.enum(BUSINESS_TYPES).default('BARBERSHOP'),
  address: z.string().trim().max(160).optional(),
  ownerName: z.string().trim().min(2, 'Ingresá el nombre del dueño').max(80),
  ownerEmail: z.email('Email inválido').transform((v) => v.trim().toLowerCase()),
  /** Si no se indica, se genera una y se devuelve una sola vez */
  ownerPassword: z.string().min(8, 'La contraseña debe tener al menos 8 caracteres').max(128).optional(),
  /** Primer profesional (por defecto, el dueño) */
  professionalName: z.string().trim().min(2).max(60).optional(),
  monthlyFeeUsd: fee.optional(),
  /** Hasta cuándo está pago (ej. el mes de prueba) */
  paidUntil: date.optional(),
});
export type CreateBusinessInput = z.infer<typeof createBusinessSchema>;

export const updateBusinessSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    monthlyFeeUsd: fee.nullable().optional(),
    paidUntil: date.nullable().optional(),
    platformNotes: z.string().trim().max(2000).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'No hay cambios para guardar' });
export type UpdateBusinessInput = z.infer<typeof updateBusinessSchema>;

export const registerPaymentSchema = z.object({
  months: z.number().int().min(1).max(24).default(1),
  amountUsd: fee.optional(),
  note: z.string().trim().max(300).optional(),
});
export type RegisterPaymentInput = z.infer<typeof registerPaymentSchema>;

export const connectWhatsappSchema = z.object({
  phoneNumberId: z.string().trim().regex(/^\d{6,25}$/, 'El Phone Number ID son solo números (está en Meta → WhatsApp → Configuración de la API)'),
  accessToken: z.string().trim().min(20, 'El token parece incompleto').max(1000),
  displayPhone: z.string().trim().max(30).optional(),
});
export type ConnectWhatsappInput = z.infer<typeof connectWhatsappSchema>;

export const bookingFlowSchema = z.object({
  /** ID del formulario publicado en la cuenta de WhatsApp del negocio (null = reservar por chat) */
  bookingFlowId: z.string().trim().regex(/^\d{6,25}$/, 'El ID del formulario son solo números (lo muestra flows:setup)').nullable(),
});
export type BookingFlowInput = z.infer<typeof bookingFlowSchema>;
