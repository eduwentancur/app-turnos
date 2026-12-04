import { z } from 'zod';

const name = z.string().trim().min(2, 'Ingresá el nombre').max(60);
const serviceIds = z.array(z.uuid('Servicio inválido')).max(100);

export const createBarberSchema = z.object({
  name,
  /** Servicios que hace. Si no se indica, todos los servicios activos. */
  serviceIds: serviceIds.optional(),
});
export type CreateBarberInput = z.infer<typeof createBarberSchema>;

export const updateBarberSchema = z
  .object({ name: name.optional(), isActive: z.boolean().optional(), serviceIds: serviceIds.optional() })
  .refine((v) => Object.keys(v).length > 0, { message: 'No hay cambios para guardar' });
export type UpdateBarberInput = z.infer<typeof updateBarberSchema>;

export const listBarbersQuerySchema = z.object({
  includeInactive: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v !== 'false'),
});
export type ListBarbersQuery = z.infer<typeof listBarbersQuerySchema>;
