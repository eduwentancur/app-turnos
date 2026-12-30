import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { addDaysToDate, utcToLocal } from '../src/common/time.js';
import type { OutgoingMessage } from '../src/modules/whatsapp/bot/messages.js';
import { createTestApp } from './utils/create-test-app.js';
import { createTenant, type TestTenant } from './utils/fixtures.js';

const TZ = 'America/Argentina/Buenos_Aires';
const PHONE = '5493764555000'; // como lo entrega WhatsApp (sin +)

type Reply = OutgoingMessage;
const bodyOf = (r: Reply) => (r.type === 'text' ? r.text : r.body);
const rowsOf = (r: Reply) => (r.type === 'list' ? r.sections.flatMap((s) => s.rows) : []);
const last = (replies: Reply[]) => replies[replies.length - 1];

describe('WhatsApp bot (e2e, vía simulador)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let tenant: TestTenant;
  let owner: string;
  const target = addDaysToDate(utcToLocal(new Date(), TZ).date, 3);
  const [ty, tm, td] = target.split('-');
  const targetLong = `${td}/${tm}/${ty}`;

  const send = async (message: object, extra: object = {}) => {
    const res = await request(app.getHttpServer())
      .post('/api/whatsapp/simulator/messages')
      .set('Authorization', `Bearer ${owner}`)
      .send({ phone: PHONE, profileName: 'Juan Pérez', message, ...extra })
      .expect(200);
    return res.body as { duplicate: boolean; replies: Reply[] };
  };
  const say = (text: string) => send({ type: 'text', text });
  const tap = (id: string) => send({ type: 'reply', id });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    tenant = await createTenant(app);
    owner = await tenant.tokenFor('OWNER');
    await prisma.barbershop.update({ where: { id: tenant.barbershopId }, data: { address: 'Carlos Paz 5798, Posadas' } });
    await request(app.getHttpServer())
      .post('/api/services')
      .set('Authorization', `Bearer ${owner}`)
      .send({ name: 'Corte de cabello', durationMinutes: 30, price: 8000 })
      .expect(201);
    await request(app.getHttpServer())
      .put('/api/schedule/working-hours')
      .set('Authorization', `Bearer ${owner}`)
      .send({
        days: Array.from({ length: 7 }, (_, dayOfWeek) => ({
          dayOfWeek,
          ranges: [
            { startTime: '09:00', endTime: '12:00' },
            { startTime: '16:00', endTime: '20:00' },
          ],
        })),
      })
      .expect(200);
  });

  afterAll(async () => {
    await tenant.cleanup();
    await app.close();
  });

  it('saluda con el menú de 6 opciones', async () => {
    const { replies } = await say('Hola!');
    const menu = last(replies);
    expect(menu.type).toBe('list');
    expect(bodyOf(menu)).toContain('Juan');
    expect(rowsOf(menu).map((r) => r.id)).toEqual([
      'MENU:BOOK', 'MENU:MINE', 'MENU:RESCHEDULE', 'MENU:CANCEL', 'MENU:SERVICES', 'MENU:INFO',
    ]);
  });

  it('descarta mensajes duplicados', async () => {
    const first = await send({ type: 'text', text: 'hola' }, { messageId: 'wamid.DUP1' });
    expect(first.duplicate).toBe(false);
    const again = await send({ type: 'text', text: 'hola' }, { messageId: 'wamid.DUP1' });
    expect(again).toEqual({ duplicate: true, replies: [] });
  });

  let slotIds: string[] = [];

  it('reserva completa: nombre → servicio → día → horario (paginado) → confirmar', async () => {
    let r = await tap('MENU:BOOK');
    expect(last(r.replies)).toMatchObject({ type: 'buttons', buttons: [{ id: 'NAME:PROFILE', title: 'Usar "Juan"' }] });

    r = await tap('NAME:PROFILE');
    const services = rowsOf(last(r.replies));
    expect(services[0]).toMatchObject({ title: 'Corte de cabello', description: '$ 8.000 · 30 min' });

    // "¿Vienen más?" va en la misma lista: elegir un servicio ya es "solo yo" (un mensaje menos)
    expect(services.map((x) => x.id)).toEqual(expect.arrayContaining(['PARTY:2', 'PARTY:3']));
    expect(r.replies).toHaveLength(1);

    r = await tap(services[0].id);
    const days = rowsOf(last(r.replies));
    expect(days.length).toBeLessThanOrEqual(10);
    const day = days.find((d) => d.id === `DAY:${target}`)!;
    expect(day.description).toBe('14 horarios libres');

    // Escribir algo que no se entiende repite el paso
    r = await say('jaja dale');
    expect(bodyOf(r.replies[0])).toContain('no te caché');
    expect(last(r.replies).type).toBe('list');

    r = await tap(day.id);
    const page1 = last(r.replies);
    expect(page1.type === 'list' && page1.sections.map((s) => s.title)).toEqual(['Mañana', 'Tarde']);
    const rows1 = rowsOf(page1);
    expect(rows1).toHaveLength(10);
    expect(rows1.at(-1)).toMatchObject({ id: 'MORE:1', title: 'Ver más horarios ›' });

    r = await tap('MORE:1');
    const rows2 = rowsOf(last(r.replies));
    expect(rows2.map((x) => x.title)).toEqual(['17:30', '18:00', '18:30', '19:00', '19:30']);
    slotIds = rows2.map((x) => x.id);

    r = await tap(slotIds[0]);
    const confirm = last(r.replies);
    expect(confirm.type).toBe('buttons');
    expect(bodyOf(confirm)).toContain(`Fecha: ${targetLong}`);
    expect(bodyOf(confirm)).toContain('Hora: 17:30');
    expect(bodyOf(confirm)).toContain('Barbero: Barbero E2E');

    r = await tap('CONFIRM');
    expect(bodyOf(last(r.replies))).toBe(
      `¡Hola, Juan! Tu turno quedó confirmado.\n\nServicio: Corte de cabello.\nFecha: ${targetLong}.\nHora: 17:30.\nBarbero: Barbero E2E.\n\n¡Te esperamos!`,
    );

    const saved = await prisma.appointment.findFirst({
      where: { barbershopId: tenant.barbershopId },
      include: { customer: true },
    });
    expect(saved).toMatchObject({ source: 'WHATSAPP', status: 'CONFIRMED', customer: { name: 'Juan Pérez', phone: '+5493764555000' } });
  });

  it('una opción de un mensaje viejo no rompe el flujo', async () => {
    const r = await tap(slotIds[1]);
    expect(bodyOf(r.replies[0])).toContain('mensaje anterior');
    expect(rowsOf(last(r.replies))[0].id).toBe('MENU:BOOK');
  });

  it('cliente conocido: no se le vuelve a pedir el nombre; "Mis turnos" lista su turno', async () => {
    let r = await tap('MENU:BOOK');
    expect(last(r.replies).type).toBe('list');
    expect(bodyOf(last(r.replies))).toContain('¿Qué te hacemos?');

    r = await tap('MENU:MINE');
    expect(bodyOf(last(r.replies))).toContain('17:30 — Corte de cabello con Barbero E2E');
  });

  it('si el horario se ocupa antes de confirmar, ofrece los disponibles', async () => {
    let r = await tap('MENU:BOOK');
    r = await tap(rowsOf(last(r.replies))[0].id);
    r = await tap(`DAY:${target}`);
    const first = rowsOf(last(r.replies))[0]; // 09:00
    r = await tap(first.id);
    expect(last(r.replies).type).toBe('buttons');

    // Otro cliente toma ese horario desde el panel justo antes
    const service = await prisma.service.findFirstOrThrow({ where: { barbershopId: tenant.barbershopId } });
    await request(app.getHttpServer())
      .post('/api/appointments')
      .set('Authorization', `Bearer ${owner}`)
      .send({ serviceId: service.id, startsAt: first.id.slice('SLOT:'.length), customer: { name: 'Otro', phone: '3764 999888' } })
      .expect(201);

    r = await tap('CONFIRM');
    expect(bodyOf(r.replies[0])).toContain('te ganaron ese horario');
    expect(rowsOf(last(r.replies)).map((x) => x.title)).not.toContain('09:00');
  });

  it('cambiar un turno', async () => {
    let r = await tap('MENU:RESCHEDULE');
    // Tiene un solo turno: va directo a elegir el día
    expect(bodyOf(last(r.replies))).toContain('¿Para qué día querés cambiar el turno?');
    r = await tap(`DAY:${target}`);
    const slot = rowsOf(last(r.replies)).find((x) => x.title === '10:00')!;
    r = await tap(slot.id);
    expect(bodyOf(last(r.replies))).toContain('Ahora:');
    r = await tap('CONFIRM');
    expect(bodyOf(last(r.replies))).toContain('quedó para el');
    expect(bodyOf(last(r.replies))).toContain('10:00');
  });

  it('entiende "che, me bajo" y respuestas escritas de sí/no', async () => {
    let r = await say('che, me bajo');
    expect(bodyOf(last(r.replies))).toContain('¿Te bajo el turno?');
    expect(last(r.replies)).toMatchObject({ type: 'buttons', buttons: [{ id: 'CANCEL_YES' }, { id: 'CANCEL_NO' }] });
    r = await say('no, dejalo');
    expect(bodyOf(last(r.replies))).toContain('sigue en pie');

    r = await say('no llego, pasalo para más tarde');
    expect(bodyOf(last(r.replies))).toContain('¿Para qué día querés cambiar el turno?');
    r = await say('menu');
  });

  it('el panel puede consultar los turnos nuevos que entraron por WhatsApp', async () => {
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const res = await request(app.getHttpServer())
      .get(`/api/appointments/recent?since=${encodeURIComponent(hourAgo)}`)
      .set('Authorization', `Bearer ${owner}`)
      .expect(200);
    expect(res.body.length).toBeGreaterThan(0);
    expect(res.body.every((a: { source: string }) => a.source === 'WHATSAPP')).toBe(true);

    const future = new Date(Date.now() + 60_000).toISOString();
    const none = await request(app.getHttpServer())
      .get(`/api/appointments/recent?since=${encodeURIComponent(future)}`)
      .set('Authorization', `Bearer ${owner}`)
      .expect(200);
    expect(none.body).toEqual([]);
    await request(app.getHttpServer()).get('/api/appointments/recent?since=ayer').set('Authorization', `Bearer ${owner}`).expect(400);
  });

  it('cancelar un turno libera el horario', async () => {
    let r = await tap('MENU:CANCEL');
    expect(last(r.replies)).toMatchObject({ type: 'buttons', buttons: [{ id: 'CANCEL_YES' }, { id: 'CANCEL_NO' }] });
    r = await tap('CANCEL_YES');
    expect(bodyOf(last(r.replies))).toContain('te bajé el turno');
    const juan = await prisma.customer.findFirstOrThrow({ where: { barbershopId: tenant.barbershopId, phone: '+5493764555000' } });
    const active = await prisma.appointment.count({ where: { customerId: juan.id, status: 'CONFIRMED' } });
    expect(active).toBe(0);

    r = await tap('MENU:MINE');
    expect(bodyOf(last(r.replies))).toBe('No tenés turnos reservados.');
  });

  it('no contesta mensajes que no son de turnos (charla personal)', async () => {
    let r = await say('vamos a jugar al fútbol hoy');
    expect(r.replies).toEqual([]);
    r = await say('jajaja que golazo');
    expect(r.replies).toEqual([]);
    // Un saludo o un pedido de turno sí
    r = await say('hola');
    expect(r.replies.length).toBeGreaterThan(0);
  });

  it('servicios y ubicación con los números del menú', async () => {
    let r = await say('5');
    expect(bodyOf(last(r.replies))).toContain('• Corte de cabello — $ 8.000 (30 min)');
    r = await say('6');
    const info = bodyOf(r.replies[0]);
    expect(info).toContain('Carlos Paz 5798, Posadas');
    expect(info).toContain('https://maps.google.com/?q=');
    expect(info).toContain('Lun a Dom: 09:00 a 12:00 y 16:00 a 20:00');
  });

  describe('texto libre y audios', () => {
    const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
    const [y, m, d] = target.split('-').map(Number);
    const weekday = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    const OTHER = '5493764555111';
    const as = (message: object) =>
      request(app.getHttpServer())
        .post('/api/whatsapp/simulator/messages')
        .set('Authorization', `Bearer ${owner}`)
        .send({ phone: OTHER, profileName: 'Ana López', message })
        .expect(200)
        .then((res) => res.body as { replies: Reply[] });

    it('un pedido completo por audio va directo al resumen (después del nombre)', async () => {
      let r = await as({ type: 'text', text: `Hola, quiero un corte de cabello para el ${weekday} tipo 6 de la tarde`, fromAudio: true });
      expect(bodyOf(r.replies[0])).toContain('🎧 Entendí:');
      expect(last(r.replies)).toMatchObject({ type: 'buttons', buttons: [{ id: 'NAME:PROFILE' }] });

      r = await as({ type: 'text', text: 'Ana López' });
      const confirm = last(r.replies);
      expect(confirm.type).toBe('buttons');
      expect(bodyOf(confirm)).toContain('Servicio: Corte de cabello');
      expect(bodyOf(confirm)).toContain(`Fecha: ${targetLong}`);
      expect(bodyOf(confirm)).toContain('Hora: 18:00');

      r = await as({ type: 'reply', id: 'CONFIRM' });
      expect(bodyOf(last(r.replies))).toContain('Tu turno quedó confirmado');
    });

    it('si la hora pedida está ocupada ofrece las más cercanas', async () => {
      const r = await as({ type: 'text', text: `corte de cabello el ${weekday} a las 18` });
      expect(bodyOf(r.replies[0])).toContain('A las 18:00 no hay lugar');
      const times = rowsOf(last(r.replies)).map((x) => x.title);
      // Muestra la página donde está el horario libre más cercano
      expect(times).toContain('17:30');
      expect(times).not.toContain('18:00');
    });

    it('en medio del flujo entiende "mejor a la mañana"', async () => {
      const r = await as({ type: 'text', text: 'mejor a la mañana' });
      const list = last(r.replies);
      expect(list.type === 'list' && list.sections[0].title).toBe('Mañana');
    });

    it('intenciones por texto: precios y cancelar', async () => {
      let r = await as({ type: 'text', text: '¿cuánto sale?' });
      expect(bodyOf(last(r.replies))).toContain('Servicios y precios');
      r = await as({ type: 'text', text: 'quiero cancelar mi turno' });
      expect(last(r.replies)).toMatchObject({ type: 'buttons', buttons: [{ id: 'CANCEL_YES' }, { id: 'CANCEL_NO' }] });
    });
  });

  describe('turnos para varias personas', () => {
    const DAD = '5493764555222';
    const asDad = (message: object) =>
      request(app.getHttpServer())
        .post('/api/whatsapp/simulator/messages')
        .set('Authorization', `Bearer ${owner}`)
        .send({ phone: DAD, profileName: 'Carlos Ruiz', message })
        .expect(200)
        .then((res) => res.body as { replies: Reply[] });
    const group = addDaysToDate(target, 1);

    it('padre e hijo: dos turnos seguidos con un solo Confirmar', async () => {
      let r = await asDad({ type: 'reply', id: 'MENU:BOOK' });
      r = await asDad({ type: 'reply', id: 'NAME:PROFILE' });
      r = await asDad({ type: 'reply', id: 'PARTY:2' });
      expect(bodyOf(last(r.replies))).toContain('primero vos');
      const svc = rowsOf(last(r.replies))[0].id;
      expect(rowsOf(last(r.replies)).map((x) => x.id)).not.toContain('PARTY:2');
      r = await asDad({ type: 'reply', id: svc });
      expect(bodyOf(last(r.replies))).toContain('persona 2');
      r = await asDad({ type: 'text', text: 'Tomás' });
      expect(bodyOf(last(r.replies))).toContain('¿Qué servicio para Tomás?');
      r = await asDad({ type: 'reply', id: rowsOf(last(r.replies))[0].id });
      expect(bodyOf(last(r.replies))).toContain('2 personas seguidas');
      r = await asDad({ type: 'reply', id: `DAY:${group}` });
      // El último horario de cada franja no sirve: no entran los dos (11:30 y 19:30)
      const times = rowsOf(last(r.replies)).map((x) => x.title);
      expect(times).not.toContain('11:30');
      r = await asDad({ type: 'reply', id: rowsOf(last(r.replies)).find((x) => x.title === '10:00')!.id });
      const confirm = bodyOf(last(r.replies));
      expect(confirm).toContain('• 10:00 Carlos Ruiz — Corte de cabello');
      expect(confirm).toContain('• 10:30 Tomás — Corte de cabello');
      expect(confirm).toContain('Total: $ 16.000');

      r = await asDad({ type: 'reply', id: 'CONFIRM' });
      expect(bodyOf(last(r.replies))).toContain('Los turnos quedaron confirmados');
      const rows = await prisma.appointment.findMany({
        where: { barbershopId: tenant.barbershopId, groupId: { not: null }, status: 'CONFIRMED' },
        orderBy: { startsAt: 'asc' },
      });
      expect(rows).toHaveLength(2);
      expect(rows[0].groupId).toBe(rows[1].groupId);
      expect(rows.map((x) => x.guestName)).toEqual([null, 'Tomás']);
      expect(rows[1].startsAt.getTime()).toBe(rows[0].endsAt.getTime());
    });

    it('cancelar: pregunta si todos o uno, y cancela todos', async () => {
      let r = await asDad({ type: 'reply', id: 'MENU:CANCEL' });
      expect(last(r.replies)).toMatchObject({ buttons: [{ id: 'SCOPE:ALL' }, { id: 'SCOPE:ONE', title: 'Solo el mío' }, { id: 'CANCEL_NO' }] });
      r = await asDad({ type: 'reply', id: 'SCOPE:ALL' });
      expect(bodyOf(last(r.replies))).toContain('Tomás');
      r = await asDad({ type: 'reply', id: 'CANCEL_YES' });
      expect(bodyOf(last(r.replies))).toContain('se cancelaron 2 turnos');
    });

    it('por texto: "un corte para mí y otro para mi hijo" + día y hora', async () => {
      const [y, m, d] = group.split('-').map(Number);
      const weekday = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'][new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
      let r = await asDad({ type: 'text', text: `un corte de cabello para mí y otro para mi hijo el ${weekday} a las 17` });
      expect(bodyOf(last(r.replies))).toContain('persona 2');
      r = await asDad({ type: 'text', text: 'Tomás' });
      r = await asDad({ type: 'reply', id: rowsOf(last(r.replies))[0].id });
      const confirm = bodyOf(last(r.replies));
      expect(confirm).toContain('• 17:00 Carlos Ruiz');
      expect(confirm).toContain('• 17:30 Tomás');
    });

    it('todo o nada: si el segundo horario está ocupado no se reserva ninguno', async () => {
      const { AppointmentsService } = await import('../src/modules/appointments/appointments.service.js');
      const appointments = app.get(AppointmentsService);
      const service = await prisma.service.findFirstOrThrow({ where: { barbershopId: tenant.barbershopId } });
      const { localToUtc } = await import('../src/common/time.js');
      // Ocupado 16:30 → un grupo a las 16:00 no entra
      await appointments.create(
        tenant.barbershopId,
        { serviceId: service.id, startsAt: localToUtc(group, '16:30', TZ), customer: { name: 'Otro', phone: '3764 111000' } },
        { canOverrideSchedule: false, source: 'ADMIN' },
      );
      const before = await prisma.appointment.count({ where: { barbershopId: tenant.barbershopId } });
      await expect(
        appointments.createGroup(
          tenant.barbershopId,
          {
            startsAt: localToUtc(group, '16:00', TZ),
            customer: { name: 'Carlos', phone: DAD },
            people: [
              { serviceId: service.id, guestName: null },
              { serviceId: service.id, guestName: 'Tomás' },
            ],
          },
          { source: 'WHATSAPP' },
        ),
      ).rejects.toThrow('No hay lugar para todos');
      expect(await prisma.appointment.count({ where: { barbershopId: tenant.barbershopId } })).toBe(before);
    });
  });

  it('la conversación expira a los 30 minutos', async () => {
    await tap('MENU:BOOK');
    await prisma.whatsappConversation.updateMany({
      where: { barbershopId: tenant.barbershopId },
      data: { lastMessageAt: new Date(Date.now() - 31 * 60_000) },
    });
    const r = await tap('SVC:00000000-0000-0000-0000-000000000000');
    expect(bodyOf(r.replies[0])).toContain('expiró');
    expect(rowsOf(last(r.replies))[0].id).toBe('MENU:BOOK');
  });
});
