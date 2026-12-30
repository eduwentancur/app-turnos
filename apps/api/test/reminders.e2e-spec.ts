import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { CloudApiClient } from '../src/modules/whatsapp/cloud-api.client.js';
import { RemindersService } from '../src/modules/whatsapp/reminders.service.js';
import { WhatsappAccountResolver, type WhatsappAccount } from '../src/modules/whatsapp/whatsapp-account.resolver.js';
import type { OutgoingMessage } from '../src/modules/whatsapp/bot/messages.js';
import { createTestApp } from './utils/create-test-app.js';
import { createTenant, type TestTenant } from './utils/fixtures.js';

const HOUR = 3_600_000;
const bodyOf = (r: OutgoingMessage) => (r.type === 'text' ? r.text : r.body);
const last = <T,>(xs: T[]) => xs[xs.length - 1];

describe('Recordatorios automáticos (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let reminders: RemindersService;
  let tenant: TestTenant;
  let owner: string;
  let serviceId: string;
  let account: WhatsappAccount;

  const templates: { to: string; name: string; bodyParams: string[]; buttonPayloads?: string[] }[] = [];
  const client = {
    sendAll: vi.fn(async () => undefined),
    markAsRead: vi.fn(async () => undefined),
    downloadMedia: vi.fn(),
    sendTemplate: vi.fn(async (_a: WhatsappAccount, to: string, t: { name: string; bodyParams: string[]; buttonPayloads?: string[] }) => {
      templates.push({ to, ...t });
    }),
  };
  const resolver = {
    isConfigured: () => true,
    resolve: vi.fn(async () => account),
    forBarbershop: vi.fn(async (id: string) => (id === account.barbershopId ? account : null)),
  };

  /** Crea un turno directo en la base: empieza dentro de `inHours`, reservado hace `bookedHoursAgo`. */
  const appointment = async (phone: string, inHours: number, bookedHoursAgo: number, extra: object = {}) => {
    const now = Date.now();
    const customer = await prisma.customer.upsert({
      where: { barbershopId_phone: { barbershopId: tenant.barbershopId, phone } },
      update: {},
      create: { barbershopId: tenant.barbershopId, name: 'Juan Pérez', phone },
    });
    return prisma.appointment.create({
      data: {
        barbershopId: tenant.barbershopId,
        customerId: customer.id,
        barberId: tenant.barberId,
        serviceId,
        startsAt: new Date(now + inHours * HOUR),
        endsAt: new Date(now + inHours * HOUR + 30 * 60_000),
        priceAtBooking: 8000,
        source: 'WHATSAPP',
        createdAt: new Date(now - bookedHoursAgo * HOUR),
        ...extra,
      },
    });
  };

  const say = async (phone: string, message: object) =>
    (
      await request(app.getHttpServer())
        .post('/api/whatsapp/simulator/messages')
        .set('Authorization', `Bearer ${owner}`)
        .send({ phone, message })
        .expect(200)
    ).body as { replies: OutgoingMessage[] };

  beforeAll(async () => {
    app = await createTestApp({
      env: { WHATSAPP_REMINDER_TEMPLATE: 'recordatorio_turno' },
      customize: (b) => b.overrideProvider(CloudApiClient).useValue(client).overrideProvider(WhatsappAccountResolver).useValue(resolver),
    });
    prisma = app.get(PrismaService);
    reminders = app.get(RemindersService);
    tenant = await createTenant(app);
    owner = await tenant.tokenFor('OWNER');
    account = { barbershopId: tenant.barbershopId, phoneNumberId: '1', accessToken: 'x' };
    defaults = await prisma.barbershop.findUniqueOrThrow({
      where: { id: tenant.barbershopId },
      select: { reminderFirstEnabled: true, reminderSecondEnabled: true },
    });
    // Estos tests prueban los dos recordatorios
    await prisma.barbershop.update({ where: { id: tenant.barbershopId }, data: { name: 'Barbería B.F', reminderSecondEnabled: true } });
    serviceId = (await prisma.service.create({ data: { barbershopId: tenant.barbershopId, name: 'Corte', durationMinutes: 30, price: 8000 } })).id;
  });

  let defaults: { reminderFirstEnabled: boolean; reminderSecondEnabled: boolean };

  afterAll(async () => {
    await tenant.cleanup();
    await app.close();
  });

  it('un negocio nuevo arranca con un solo recordatorio (cada plantilla la cobra Meta)', () => {
    expect(defaults).toEqual({ reminderFirstEnabled: true, reminderSecondEnabled: false });
  });

  it('manda el primero (24 h) con la plantilla y botones Confirmo / Cancelar, una sola vez', async () => {
    const a = await appointment('+5493764100001', 23, 72);
    const sent = await reminders.sendDue(new Date(), tenant.barbershopId);
    expect(sent).toBe(1);
    expect(templates[0]).toMatchObject({
      to: '+5493764100001',
      name: 'recordatorio_turno',
      buttonPayloads: [`REMIND_OK:${a.id}`, `REMIND_CANCEL:${a.id}`],
    });
    expect(templates[0].bodyParams.slice(0, 3)).toEqual(['Juan', 'Barbería B.F', 'Corte']);
    expect(templates[0].bodyParams[3]).toMatch(/^(Hoy|Mañana) \d{2}\/\d{2}$/);

    expect(await reminders.sendDue(new Date(), tenant.barbershopId)).toBe(0);
    const stored = await prisma.appointment.findUniqueOrThrow({ where: { id: a.id } });
    expect(stored.reminderFirstSentAt).not.toBeNull();
    expect(stored.lastReminderAt).not.toBeNull();

    // Se cuenta como plantilla para estimar lo que cobra Meta
    const usage = await request(app.getHttpServer()).get('/api/whatsapp/usage').set('Authorization', `Bearer ${owner}`).expect(200);
    expect(usage.body.current).toMatchObject({ templateMessages: 1, estimatedUsd: 0.03 });
  });

  it('no recuerda turnos reservados a último momento ni cancelados', async () => {
    await appointment('+5493764100002', 20, 1); // reservado hace 1 h para dentro de 20 h
    await appointment('+5493764100003', 10, 48, { status: 'CANCELLED' });
    const due = await reminders.claimDue(new Date(), tenant.barbershopId);
    expect(due).toEqual([]);
  });

  it('a 2 h del turno manda el segundo y no el primero atrasado', async () => {
    const a = await appointment('+5493764100004', 1.5, 72);
    const due = await reminders.claimDue(new Date(), tenant.barbershopId);
    expect(due.map((d) => [d.appointmentId, d.kind])).toEqual([[a.id, 'second']]);
    expect(bodyOf(due[0].fallback)).toContain('te esperamos en un rato');
  });

  it('una reserva para varias personas recibe un solo recordatorio', async () => {
    const groupId = randomUUID();
    await appointment('+5493764100005', 13, 72, { groupId });
    await appointment('+5493764100005', 13.5, 72, { groupId, guestName: 'Tomás' });
    const due = await reminders.claimDue(new Date(), tenant.barbershopId);
    expect(due).toHaveLength(1);
  });

  it('si la barbería los desactiva, no se mandan', async () => {
    await prisma.barbershop.update({ where: { id: tenant.barbershopId }, data: { reminderFirstEnabled: false } });
    await appointment('+5493764100006', 21, 72);
    expect(await reminders.claimDue(new Date(), tenant.barbershopId)).toEqual([]);
    await prisma.barbershop.update({ where: { id: tenant.barbershopId }, data: { reminderFirstEnabled: true } });
  });

  it('el dueño configura las horas de cada recordatorio', async () => {
    await request(app.getHttpServer())
      .patch('/api/barbershop')
      .set('Authorization', `Bearer ${owner}`)
      .send({ reminderFirstHours: 12, reminderSecondHours: 1 })
      .expect(200);
    const a = await appointment('+5493764100010', 16, 72); // a 16 h: con 12 h todavía no toca
    expect((await reminders.claimDue(new Date(), tenant.barbershopId)).map((d) => d.appointmentId)).not.toContain(a.id);
    const later = new Date(Date.now() + 5 * HOUR); // 11 h antes del turno
    expect((await reminders.claimDue(later, tenant.barbershopId)).map((d) => d.appointmentId)).toContain(a.id);

    await request(app.getHttpServer())
      .patch('/api/barbershop')
      .set('Authorization', `Bearer ${owner}`)
      .send({ reminderSecondHours: 12 })
      .expect(400);
    await request(app.getHttpServer())
      .patch('/api/barbershop')
      .set('Authorization', `Bearer ${owner}`)
      .send({ reminderFirstHours: 24, reminderSecondHours: 2 })
      .expect(200);
  });

  it('el cliente confirma con el botón o escribiendo "dale"', async () => {
    const phone = '+5493764100007';
    const a = await appointment(phone, 19, 72);
    let r = await say(phone, { type: 'reply', id: `REMIND_OK:${a.id}` });
    expect(bodyOf(last(r.replies))).toContain('Te esperamos');
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: a.id } })).confirmedByCustomerAt).not.toBeNull();

    // Recordatorio desde el panel en modo simulación, y respuesta escrita
    const b = await appointment(phone, 30, 72);
    const res = await request(app.getHttpServer())
      .post(`/api/whatsapp/reminders/${b.id}?simulate=true`)
      .set('Authorization', `Bearer ${owner}`)
      .expect(200);
    expect(res.body.message.buttons.map((x: { id: string }) => x.id)).toEqual([`REMIND_OK:${b.id}`, `REMIND_CANCEL:${b.id}`]);
    r = await say(phone, { type: 'text', text: 'dale, ahí estoy' });
    expect(bodyOf(last(r.replies))).toContain('Te esperamos');
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: b.id } })).confirmedByCustomerAt).not.toBeNull();
  });

  it('"Cancelar turno" o "me bajo" después del recordatorio piden confirmar la cancelación', async () => {
    const phone = '+5493764100008';
    const a = await appointment(phone, 18, 72);
    let r = await say(phone, { type: 'reply', id: `REMIND_CANCEL:${a.id}` });
    expect(last(r.replies)).toMatchObject({ type: 'buttons', buttons: [{ id: 'CANCEL_YES' }, { id: 'CANCEL_NO' }] });
    r = await say(phone, { type: 'reply', id: 'CANCEL_YES' });
    expect(bodyOf(last(r.replies))).toContain('te bajé el turno');

    const b = await appointment(phone, 26, 72);
    await request(app.getHttpServer()).post(`/api/whatsapp/reminders/${b.id}?simulate=true`).set('Authorization', `Bearer ${owner}`).expect(200);
    r = await say(phone, { type: 'text', text: 'uh no llego, me bajo' });
    expect(bodyOf(last(r.replies))).toContain('¿Te bajo el turno?');
  });

  it('el recordatorio manual desde el panel se envía por WhatsApp', async () => {
    const a = await appointment('+5493764100009', 40, 72);
    const before = templates.length;
    await request(app.getHttpServer()).post(`/api/whatsapp/reminders/${a.id}`).set('Authorization', `Bearer ${owner}`).expect(200);
    expect(templates).toHaveLength(before + 1);
    await request(app.getHttpServer()).post(`/api/whatsapp/reminders/${randomUUID()}`).set('Authorization', `Bearer ${owner}`).expect(404);
  });

  it('semáforo: el local marca o desmarca la confirmación a mano', async () => {
    const a = await appointment('+5493764100011', 50, 72);
    const res = await request(app.getHttpServer())
      .patch(`/api/appointments/${a.id}/attendance`)
      .set('Authorization', `Bearer ${owner}`)
      .send({ confirmed: true })
      .expect(200);
    expect(res.body[0].confirmedByCustomerAt).not.toBeNull();
    const off = await request(app.getHttpServer())
      .patch(`/api/appointments/${a.id}/attendance`)
      .set('Authorization', `Bearer ${owner}`)
      .send({ confirmed: false })
      .expect(200);
    expect(off.body[0].confirmedByCustomerAt).toBeNull();
  });
});
