import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { addDaysToDate, utcToLocal } from '../src/common/time.js';
import { createTestApp } from './utils/create-test-app.js';
import { createTenant, type TestTenant } from './utils/fixtures.js';

const TZ = 'America/Argentina/Buenos_Aires';

describe('Profesionales (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let tenant: TestTenant;
  let owner: string;
  let staff: string;
  let corte: string;
  let unas: string;

  const as = (token: string) => ({
    get: (url: string) => request(app.getHttpServer()).get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object) => request(app.getHttpServer()).post(url).set('Authorization', `Bearer ${token}`).send(body),
    patch: (url: string, body: object) => request(app.getHttpServer()).patch(url).set('Authorization', `Bearer ${token}`).send(body),
    put: (url: string, body: object) => request(app.getHttpServer()).put(url).set('Authorization', `Bearer ${token}`).send(body),
    delete: (url: string) => request(app.getHttpServer()).delete(url).set('Authorization', `Bearer ${token}`),
  });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    tenant = await createTenant(app);
    owner = await tenant.tokenFor('OWNER');
    staff = await tenant.tokenFor('STAFF');
    corte = (await as(owner).post('/api/services', { name: 'Corte', durationMinutes: 30, price: 8000 }).expect(201)).body.id;
    unas = (await as(owner).post('/api/services', { name: 'Uñas semipermanente', durationMinutes: 60, price: 12000 }).expect(201)).body.id;
    await as(owner)
      .put('/api/schedule/working-hours', {
        days: Array.from({ length: 7 }, (_, dayOfWeek) => ({ dayOfWeek, ranges: [{ startTime: '09:00', endTime: '18:00' }] })),
      })
      .expect(200);
  });

  afterAll(async () => {
    await tenant.cleanup();
    await app.close();
  });

  it('el dueño agrega un profesional con los servicios que hace', async () => {
    const res = await as(owner).post('/api/barbers', { name: 'Camila', serviceIds: [unas] }).expect(201);
    expect(res.body).toMatchObject({ name: 'Camila', isActive: true, serviceIds: [unas], hasOwnHours: false });

    await as(owner).post('/api/barbers', { name: 'camila' }).expect(409);
    await as(staff).post('/api/barbers', { name: 'Otro' }).expect(403);

    const list = await as(staff).get('/api/barbers').expect(200);
    expect(list.body.map((b: { name: string }) => b.name)).toEqual(expect.arrayContaining(['Barbero E2E', 'Camila']));
  });

  it('la disponibilidad respeta qué servicios hace cada profesional', async () => {
    const date = addDaysToDate(utcToLocal(new Date(), TZ).date, 2);
    const camila = (await as(owner).get('/api/barbers').expect(200)).body.find((b: { name: string }) => b.name === 'Camila');
    // Camila no hace cortes
    await as(owner).get(`/api/availability?serviceId=${corte}&date=${date}&barberId=${camila.id}`).expect(404);
    const ok = await as(owner).get(`/api/availability?serviceId=${unas}&date=${date}&barberId=${camila.id}`).expect(200);
    expect(ok.body.periods.flatMap((p: { slots: unknown[] }) => p.slots).length).toBeGreaterThan(0);

    // Le sumo cortes
    const updated = await as(owner).patch(`/api/barbers/${camila.id}`, { serviceIds: [corte, unas] }).expect(200);
    expect(updated.body.serviceIds.sort()).toEqual([corte, unas].sort());
    await as(owner).get(`/api/availability?serviceId=${corte}&date=${date}&barberId=${camila.id}`).expect(200);
  });

  it('horario propio por profesional', async () => {
    const camila = (await as(owner).get('/api/barbers').expect(200)).body.find((b: { name: string }) => b.name === 'Camila');
    await as(owner)
      .put('/api/schedule/working-hours', {
        barberId: camila.id,
        days: [{ dayOfWeek: 1, ranges: [{ startTime: '14:00', endTime: '20:00' }] }],
      })
      .expect(200);
    const list = await as(owner).get('/api/barbers').expect(200);
    expect(list.body.find((b: { id: string }) => b.id === camila.id).hasOwnHours).toBe(true);
  });

  it('no deja desactivar al último activo ni a uno con turnos por delante; borra solo si no tiene historial', async () => {
    const camila = (await as(owner).get('/api/barbers').expect(200)).body.find((b: { name: string }) => b.name === 'Camila');

    // Turno futuro de Camila
    const customer = await prisma.customer.create({ data: { barbershopId: tenant.barbershopId, name: 'Ana', phone: '+5493764999111' } });
    const start = new Date(Date.now() + 48 * 3_600_000);
    const appt = await prisma.appointment.create({
      data: {
        barbershopId: tenant.barbershopId,
        customerId: customer.id,
        barberId: camila.id,
        serviceId: unas,
        startsAt: start,
        endsAt: new Date(start.getTime() + 3_600_000),
        priceAtBooking: 12000,
      },
    });
    const blocked = await as(owner).patch(`/api/barbers/${camila.id}`, { isActive: false }).expect(409);
    expect(blocked.body.message).toContain('turno');
    await as(owner).delete(`/api/barbers/${camila.id}`).expect(409);

    await prisma.appointment.update({ where: { id: appt.id }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
    await as(owner).patch(`/api/barbers/${camila.id}`, { isActive: false }).expect(200);
    await as(owner).patch(`/api/barbers/${tenant.barberId}`, { isActive: false }).expect(409); // sería el último activo

    // Sin historial se puede borrar
    const temp = (await as(owner).post('/api/barbers', { name: 'Temporal' }).expect(201)).body;
    await as(owner).delete(`/api/barbers/${temp.id}`).expect(204);
  });
});
