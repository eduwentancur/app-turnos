import { ConfigService } from '@nestjs/config';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';

interface TestAppOptions {
  /** Desactiva el rate limiting (por defecto true) para que los tests no choquen con el límite. */
  disableThrottling?: boolean;
  /** Permite reemplazar providers (ej. el cliente de la API de WhatsApp). */
  customize?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
  /**
   * Variables de entorno para este test (ej. secretos de WhatsApp). Se aplican sobre la
   * configuración ya cargada, así no dependen del .env de cada máquina.
   */
  env?: Record<string, unknown>;
}

export async function createTestApp({
  disableThrottling = true,
  customize,
  env,
}: TestAppOptions = {}): Promise<NestExpressApplication> {
  if (env) {
    const original = Reflect.get(ConfigService.prototype, 'get') as (this: ConfigService, ...args: unknown[]) => unknown;
    vi.spyOn(ConfigService.prototype, 'get').mockImplementation(function (this: ConfigService, key: string, ...rest: unknown[]) {
      return key in env ? env[key] : original.call(this, key, ...rest);
    } as ConfigService['get']);
  }
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (disableThrottling) {
    builder = builder.overrideProvider(ThrottlerGuard).useValue({ canActivate: () => true });
  }
  if (customize) builder = customize(builder);
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true });
  configureApp(app);
  await app.init();
  return app;
}
