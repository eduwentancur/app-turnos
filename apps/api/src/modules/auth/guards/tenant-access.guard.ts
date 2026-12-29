import { ForbiddenException, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { TenantStatusCache } from '../tenant-status.cache.js';
import type { AuthUser } from '../auth.types.js';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';
import { ALLOW_SUSPENDED_KEY, IS_PLATFORM_ADMIN_KEY } from '../decorators/platform.decorator.js';

/**
 * Después de autenticar:
 * - Rutas @PlatformAdmin(): solo administradores de Turnito.
 * - Negocio suspendido (dejó de pagar): todo lo demás responde 403, salvo @AllowSuspended().
 * El estado sale de la base (con caché corta que se invalida al suspender o reactivar),
 * así tiene efecto enseguida sin esperar a que venza el token.
 */
@Injectable()
export class TenantAccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly status: TenantStatusCache,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;
    const user = context.switchToHttp().getRequest<Request & { user?: AuthUser }>().user;
    if (!user) return true; // lo resuelve JwtAuthGuard

    const access = await this.status.forUser(user.userId);
    if (this.reflector.getAllAndOverride<boolean>(IS_PLATFORM_ADMIN_KEY, targets)) {
      if (!access.isPlatformAdmin) throw new ForbiddenException('Solo para administradores de Turnito');
      return true;
    }
    if (access.suspended && !this.reflector.getAllAndOverride<boolean>(ALLOW_SUSPENDED_KEY, targets)) {
      throw new ForbiddenException('La cuenta de este negocio está suspendida. Contactá a Turnito para reactivarla.');
    }
    return true;
  }
}
