import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller.js';
import { TenantAccessGuard } from './guards/tenant-access.guard.js';
import { TenantStatusCache } from './tenant-status.cache.js';
import { AuthService } from './auth.service.js';
import { PasswordService } from './password.service.js';
import { RefreshTokenService } from './refresh-token.service.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { RolesGuard } from './guards/roles.guard.js';
import type { Env } from '../../config/env.validation.js';

@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        secret: config.get('JWT_ACCESS_SECRET', { infer: true }),
        signOptions: { algorithm: 'HS256', issuer: 'app-turnos' },
        verifyOptions: { algorithms: ['HS256'], issuer: 'app-turnos' },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    PasswordService,
    RefreshTokenService,
    TenantStatusCache,
    // Orden: primero autenticación, después autorización por rol
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    // Negocios suspendidos y rutas de superadmin
    { provide: APP_GUARD, useClass: TenantAccessGuard },
  ],
  exports: [PasswordService, TenantStatusCache],
})
export class AuthModule {}
