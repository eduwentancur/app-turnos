import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createTestApp } from './utils/create-test-app.js';
import { createTenant, type TestTenant } from './utils/fixtures.js';

const message = { phone: '5493764555000', message: { type: 'text', text: 'hola' } };

describe('Simulador: acceso (e2e)', () => {
  describe('habilitado', () => {
    let app: NestExpressApplication;
    let tenant: TestTenant;
    beforeAll(async () => {
      app = await createTestApp();
      tenant = await createTenant(app);
    });
    afterAll(async () => {
      await tenant.cleanup();
      await app.close();
    });

    it('solo el dueño lo puede usar', async () => {
      const staff = await tenant.tokenFor('STAFF');
      const owner = await tenant.tokenFor('OWNER');
      await request(app.getHttpServer()).post('/api/whatsapp/simulator/messages').set('Authorization', `Bearer ${staff}`).send(message).expect(403);
      await request(app.getHttpServer()).post('/api/whatsapp/simulator/messages').set('Authorization', `Bearer ${owner}`).send(message).expect(200);
    });
  });

  describe('desactivado en producción', () => {
    let app: NestExpressApplication;
    let tenant: TestTenant;
    beforeAll(async () => {
      app = await createTestApp({ env: { SIMULATOR_ENABLED: false } });
      tenant = await createTenant(app);
    });
    afterAll(async () => {
      await tenant.cleanup();
      await app.close();
    });

    it('responde 404', async () => {
      const owner = await tenant.tokenFor('OWNER');
      await request(app.getHttpServer()).post('/api/whatsapp/simulator/messages').set('Authorization', `Bearer ${owner}`).send(message).expect(404);
    });
  });
});
