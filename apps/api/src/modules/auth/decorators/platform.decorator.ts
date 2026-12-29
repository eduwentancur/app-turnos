import { SetMetadata } from '@nestjs/common';

export const IS_PLATFORM_ADMIN_KEY = 'isPlatformAdmin';
export const ALLOW_SUSPENDED_KEY = 'allowSuspended';

/** Solo para administradores de Turnito (panel de superadmin). */
export const PlatformAdmin = () => SetMetadata(IS_PLATFORM_ADMIN_KEY, true);

/** Accesible aunque el negocio esté suspendido (sesión, ver la cuenta, cambiar contraseña). */
export const AllowSuspended = () => SetMetadata(ALLOW_SUSPENDED_KEY, true);
