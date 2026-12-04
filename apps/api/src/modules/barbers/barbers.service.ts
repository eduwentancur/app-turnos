import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { CreateBarberInput, ListBarbersQuery, UpdateBarberInput } from './barbers.schemas.js';

export interface BarberResponse {
  id: string;
  name: string;
  isActive: boolean;
  /** Servicios que hace este profesional */
  serviceIds: string[];
  /** true = tiene horario propio; false = usa el horario general del negocio */
  hasOwnHours: boolean;
}

const select = {
  id: true,
  name: true,
  isActive: true,
  services: { select: { serviceId: true } },
  _count: { select: { workingHours: true } },
} as const;

type Row = { id: string; name: string; isActive: boolean; services: { serviceId: string }[]; _count: { workingHours: number } };
const toResponse = (b: Row): BarberResponse => ({
  id: b.id,
  name: b.name,
  isActive: b.isActive,
  serviceIds: b.services.map((s) => s.serviceId),
  hasOwnHours: b._count.workingHours > 0,
});

/** Profesionales del negocio (barberos, estilistas, manicuristas…). */
@Injectable()
export class BarbersService {
  constructor(private readonly prisma: PrismaService) {}

  async list(barbershopId: string, { includeInactive }: ListBarbersQuery): Promise<BarberResponse[]> {
    const rows = await this.prisma.barber.findMany({
      where: { barbershopId, ...(includeInactive ? {} : { isActive: true }) },
      select,
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    });
    return rows.map(toResponse);
  }

  async create(barbershopId: string, input: CreateBarberInput): Promise<BarberResponse> {
    await this.assertNameAvailable(barbershopId, input.name);
    const serviceIds = input.serviceIds ?? (await this.activeServiceIds(barbershopId));
    await this.assertServices(barbershopId, serviceIds);
    const created = await this.prisma.barber.create({
      data: {
        barbershopId,
        name: input.name,
        services: { createMany: { data: serviceIds.map((serviceId) => ({ serviceId })) } },
      },
      select,
    });
    return toResponse(created);
  }

  async update(barbershopId: string, id: string, input: UpdateBarberInput): Promise<BarberResponse> {
    const current = await this.getOwned(barbershopId, id);
    if (input.name && input.name.toLowerCase() !== current.name.toLowerCase()) await this.assertNameAvailable(barbershopId, input.name);
    if (input.serviceIds) await this.assertServices(barbershopId, input.serviceIds);
    if (input.isActive === false && current.isActive) await this.assertCanDeactivate(barbershopId, id);

    const updated = await this.prisma.$transaction(async (tx) => {
      if (input.serviceIds) {
        await tx.barberService.deleteMany({ where: { barberId: id } });
        await tx.barberService.createMany({ data: input.serviceIds.map((serviceId) => ({ barberId: id, serviceId })) });
      }
      return tx.barber.update({
        where: { id },
        data: { ...(input.name ? { name: input.name } : {}), ...(input.isActive !== undefined ? { isActive: input.isActive } : {}) },
        select,
      });
    });
    return toResponse(updated);
  }

  /** Borra un profesional sin historial. Con turnos registrados, se desactiva en su lugar. */
  async remove(barbershopId: string, id: string): Promise<void> {
    const current = await this.getOwned(barbershopId, id);
    const appointments = await this.prisma.appointment.count({ where: { barberId: id } });
    if (appointments > 0) {
      throw new ConflictException('Tiene turnos en su historial: desactivalo en lugar de borrarlo');
    }
    if (current.isActive) await this.assertCanDeactivate(barbershopId, id);
    await this.prisma.barber.delete({ where: { id } });
  }

  private async assertCanDeactivate(barbershopId: string, id: string): Promise<void> {
    const others = await this.prisma.barber.count({ where: { barbershopId, isActive: true, id: { not: id } } });
    if (others === 0) throw new ConflictException('Tiene que quedar al menos un profesional activo');
    const upcoming = await this.prisma.appointment.count({
      where: { barberId: id, status: { in: ['PENDING', 'CONFIRMED'] }, startsAt: { gt: new Date() } },
    });
    if (upcoming > 0) {
      throw new ConflictException(
        `Tiene ${upcoming} turno${upcoming === 1 ? '' : 's'} por delante: reprogramalos o cancelalos antes de desactivarlo`,
      );
    }
  }

  private async getOwned(barbershopId: string, id: string) {
    const barber = await this.prisma.barber.findFirst({ where: { id, barbershopId } });
    if (!barber) throw new NotFoundException('Profesional no encontrado');
    return barber;
  }

  private async assertNameAvailable(barbershopId: string, name: string): Promise<void> {
    const taken = await this.prisma.barber.findFirst({ where: { barbershopId, name: { equals: name, mode: 'insensitive' } } });
    if (taken) throw new ConflictException(`Ya hay un profesional llamado "${taken.name}"`);
  }

  private async assertServices(barbershopId: string, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const found = await this.prisma.service.count({ where: { barbershopId, id: { in: ids } } });
    if (found !== new Set(ids).size) throw new BadRequestException('Alguno de los servicios no existe');
  }

  private async activeServiceIds(barbershopId: string): Promise<string[]> {
    const rows = await this.prisma.service.findMany({ where: { barbershopId, isActive: true }, select: { id: true } });
    return rows.map((r) => r.id);
  }
}
