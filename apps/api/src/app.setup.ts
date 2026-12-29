import { StandardSchemaValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import type { Env } from './config/env.validation.js';

/** Configuración HTTP compartida entre main.ts y los tests e2e. */
export function configureApp(app: NestExpressApplication): void {
  const config = app.get<ConfigService<Env, true>>(ConfigService);

  // Local: el panel llega a través del proxy de Next.js (loopback).
  // Producción: llega por Caddy dentro de la red de Docker (TRUST_PROXY=uniquelocal).
  // Sirve para que el límite de intentos de login use la IP real del cliente.
  app.set('trust proxy', config.get('TRUST_PROXY', { infer: true }));
  app.use(cookieParser());
  // Las notas de voz del simulador viajan en el body (hasta ~90 s de audio)
  app.useBodyParser('json', { limit: '5mb' });
  app.setGlobalPrefix('api');
  app.enableCors({
    origin: config.get('WEB_ORIGIN', { infer: true }),
    credentials: true,
  });
  // Validación con schemas Zod declarados en cada endpoint: @Body({ schema })
  app.useGlobalPipes(new StandardSchemaValidationPipe({ transform: true }));
  app.useGlobalFilters(new AllExceptionsFilter());
}
