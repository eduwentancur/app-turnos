import { z } from 'zod';
import { BUSINESS_TYPES } from '../../common/business-type.js';

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

export const updateBarbershopSchema = z
  .object({
    name: z.string().trim().min(2, 'Ingresá el nombre del negocio').max(80).optional(),
    businessType: z.enum(BUSINESS_TYPES, 'Rubro inválido').optional(),
    address: optionalText(160),
    phone: optionalText(25),
    /** Alias de Mercado Pago o del banco, ej. "barberia.bf.mp" */
    paymentAlias: z
      .string()
      .trim()
      .max(40)
      .regex(/^$|^[a-zA-Z0-9.-]{6,40}$/, 'El alias tiene entre 6 y 40 caracteres: letras, números, punto o guion')
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional(),
    paymentHolder: optionalText(80),
    botPaused: z.boolean().optional(),
    bookingFlowEnabled: z.boolean().optional(),
    reminderFirstEnabled: z.boolean().optional(),
    reminderFirstHours: z.number().int().min(3, 'El primer recordatorio va entre 3 y 72 h antes').max(72, 'El primer recordatorio va entre 3 y 72 h antes').optional(),
    reminderSecondEnabled: z.boolean().optional(),
    reminderSecondHours: z.number().int().min(1, 'El segundo recordatorio va entre 1 y 12 h antes').max(12, 'El segundo recordatorio va entre 1 y 12 h antes').optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'No hay cambios para guardar' });
export type UpdateBarbershopInput = z.infer<typeof updateBarbershopSchema>;

export const mutePhoneSchema = z.object({
  phone: z.string().trim().min(8, 'Ingresá un teléfono válido').max(25),
  label: z.string().trim().max(60).optional(),
});
export type MutePhoneInput = z.infer<typeof mutePhoneSchema>;
