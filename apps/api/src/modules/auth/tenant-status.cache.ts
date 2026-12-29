import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';

const CACHE_MS = 10_000;

export interface UserAccess {
  suspended: boolean;
  isPlatformAdmin: boolean;
}

/**
 * Estado de acceso de cada usuario (negocio suspendido, superadmin), con una caché corta para no
 * consultar la base en cada request. Suspender o reactivar la invalida al instante.
 */
@Injectable()
export class TenantStatusCache {
  private readonly cache = new Map<string, UserAccess & { barbershopId: string; at: number }>();

  constructor(private readonly prisma: PrismaService) {}

  async forUser(userId: string): Promise<UserAccess> {
    const cached = this.cache.get(userId);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { barbershopId: true, isPlatformAdmin: true, barbershop: { select: { status: true } } },
    });
    const access = {
      barbershopId: user?.barbershopId ?? '',
      suspended: user?.barbershop.status !== 'ACTIVE',
      isPlatformAdmin: Boolean(user?.isPlatformAdmin),
      at: Date.now(),
    };
    if (this.cache.size > 5_000) this.cache.clear();
    this.cache.set(userId, access);
    return access;
  }

  /** Olvida lo guardado de un negocio (al suspenderlo o reactivarlo). */
  invalidateBarbershop(barbershopId: string): void {
    for (const [userId, access] of this.cache) if (access.barbershopId === barbershopId) this.cache.delete(userId);
  }
}
