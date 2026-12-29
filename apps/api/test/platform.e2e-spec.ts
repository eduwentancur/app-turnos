import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { WhatsappAccountResolver } from '../src/modules/whatsapp/whatsapp-account.resolver.js';
import { utcToLocal } from '../src/common/time.js';
import { createTestApp } from './utils/create-test-app.js';
import { createTenant, deleteBarbershop, type TestTenant } from './utils/fixtures.js';

const today = () => utcToLocal(new Date(), 'America/Argentina/Buenos_Aires').date;

describe('Superadmin de Turnito (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let platformShop: TestTenant;
  let admin: string;
  let notAdmin: string;
  let businessId: string;
  let ownerEmail: string;
  let ownerPassword: string;

  const api = (token: string) => ({
    get: (url: string) => request(app.getHttpServer()).get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) => request(app.getHttpServer()).post(url).set('Authorization', `Bearer ${token}`).send(body),
    patch: (url: string, body: object) => request(app.getHttpServer()).patch(url).set('Authorization', `Bearer ${token}`).send(body),
    put: (url: string, body: object) => request(app.getHttpServer()).put(url).set('Authorization', `Bearer ${token}`).send(body),
    delete: (url: string) => request(app.getHttpServer()).delete(url).set('Authorization', `Bearer ${token}`),
  });
  const login = async (email: string, password: string) =>
    (await request(app.getHttpServer()).post('/api/auth/login').send({ email, password }).expect(200)).body as {
      accessToken: string;
      user: { isPlatformAdmin: boolean; barbershop: { suspended: boolean } };
    };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    platformShop = await createTenant(app);
    notAdmin = await platformShop.tokenFor('OWNER');
    admin = await platformShop.tokenFor('OWNER');
    // El segundo dueño es superadmin
    const adminUser = await prisma.user.findFirstOrThrow({ where: { barbershopId: platformShop.barbershopId }, orderBy: { createdAt: 'desc' } });
    await prisma.user.update({ where: { id: adminUser.id }, data: { isPlatformAdmin: true } });
    ownerEmail = `dueno-${Date.now()}@test.local`;
  });

  afterAll(async () => {
    if (businessId) await deleteBarbershop(prisma, businessId);
    await platformShop.cleanup();
    await app.close();
  });

  it('solo el superadmin entra al panel de plataforma', async () => {
    await api(notAdmin).get('/api/platform/summary').expect(403);
    const res = await api(admin).get('/api/platform/summary').expect(200);
    expect(res.body).toMatchObject({ total: expect.any(Number), active: expect.any(Number) });
  });

  it('da de alta un negocio nuevo con su dueño, profesional y horario', async () => {
    const res = await api(admin)
      .post('/api/platform/businesses', {
        name: 'Uñas Sofi',
        businessType: 'NAILS',
        ownerName: 'Sofía López',
        ownerEmail,
        monthlyFeeUsd: 15,
      })
      .expect(201);
    businessId = res.body.business.id;
    ownerPassword = res.body.ownerPassword;
    expect(ownerPassword).toHaveLength(14);
    expect(res.body.business.slug).toMatch(/^unas-sofi/);
    expect(res.body.business).toMatchObject({ name: 'Uñas Sofi', status: 'ACTIVE', paymentState: 'UNKNOWN', monthlyFeeUsd: 15 });
    expect(res.body.business.owner.email).toBe(ownerEmail);

    await api(admin).post('/api/platform/businesses', { name: 'Otro', ownerName: 'Otro', ownerEmail }).expect(409);

    const owner = await login(ownerEmail, ownerPassword);
    expect(owner.user).toMatchObject({ isPlatformAdmin: false, barbershop: { suspended: false } });
    const pros = await api(owner.accessToken).get('/api/barbers').expect(200);
    expect(pros.body).toHaveLength(1);
    const hours = await api(owner.accessToken).get('/api/schedule/working-hours').expect(200);
    expect(hours.body.days.filter((d: { ranges: unknown[] }) => d.ranges.length > 0)).toHaveLength(6);
    // El dueño no ve el panel de plataforma
    await api(owner.accessToken).get('/api/platform/businesses').expect(403);
  });

  it('suspender bloquea el panel del negocio (salvo la sesión) y apaga su WhatsApp', async () => {
    await api(admin)
      .put(`/api/platform/businesses/${businessId}/whatsapp`, { phoneNumberId: '998877665544', accessToken: 'EAAtoken-de-prueba-1234567890', displayPhone: '+54 9 376 400-0000' })
      .expect(200);
    const resolver = app.get(WhatsappAccountResolver);
    expect(await resolver.resolve('998877665544')).toMatchObject({ barbershopId: businessId, accessToken: 'EAAtoken-de-prueba-1234567890' });
    const stored = await prisma.whatsappAccount.findUniqueOrThrow({ where: { barbershopId: businessId } });
    expect(stored.accessTokenEncrypted).not.toContain('EAAtoken');

    const suspended = await api(admin).post(`/api/platform/businesses/${businessId}/suspend`).expect(200);
    expect(suspended.body.status).toBe('SUSPENDED');

    const owner = await login(ownerEmail, ownerPassword);
    expect(owner.user.barbershop.suspended).toBe(true);
    const blocked = await api(owner.accessToken).get('/api/services').expect(403);
    expect(blocked.body.message).toContain('suspendida');
    await api(owner.accessToken).get('/api/auth/me').expect(200);
    expect(await resolver.resolve('998877665544')).toBeNull();
    expect(await resolver.forBarbershop(businessId)).toBeNull();
  });

  it('registrar un pago extiende el vencimiento y reactiva', async () => {
    const res = await api(admin).post(`/api/platform/businesses/${businessId}/payments`, { months: 1, note: 'Transferencia' }).expect(201);
    expect(res.body.status).toBe('ACTIVE');
    expect(res.body.paymentState).toBe('PAID');
    expect(res.body.paidUntil > today()).toBe(true);
    expect(res.body.payments[0]).toMatchObject({ months: 1, amountUsd: 15, note: 'Transferencia' });

    // Otro pago suma desde el vencimiento, no desde hoy
    const again = await api(admin).post(`/api/platform/businesses/${businessId}/payments`, { months: 2 }).expect(201);
    expect(again.body.daysToDue).toBeGreaterThan(80);

    // Vencido
    const overdue = await api(admin).patch(`/api/platform/businesses/${businessId}`, { paidUntil: '2026-01-10' }).expect(200);
    expect(overdue.body.paymentState).toBe('OVERDUE');
    const list = await api(admin).get('/api/platform/businesses').expect(200);
    expect(list.body.find((b: { id: string }) => b.id === businessId).paymentState).toBe('OVERDUE');
  });

  it('número ya usado por otro negocio y reseteo de contraseña del dueño', async () => {
    await api(admin)
      .put(`/api/platform/businesses/${platformShop.barbershopId}/whatsapp`, { phoneNumberId: '998877665544', accessToken: 'EAAotro-token-1234567890' })
      .expect(409);
    const reset = await api(admin).post(`/api/platform/businesses/${businessId}/owner/reset-password`).expect(200);
    expect(reset.body.email).toBe(ownerEmail);
    await request(app.getHttpServer()).post('/api/auth/login').send({ email: ownerEmail, password: ownerPassword }).expect(401);
    await login(ownerEmail, reset.body.password);
    await api(admin).delete(`/api/platform/businesses/${businessId}/whatsapp`).expect(200);
  });
});
