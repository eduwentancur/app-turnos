import { generateKeyPairSync } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { addDaysToDate, utcToLocal } from '../src/common/time.js';
import { CloudApiClient } from '../src/modules/whatsapp/cloud-api.client.js';
import { WhatsappAccountResolver, type WhatsappAccount } from '../src/modules/whatsapp/whatsapp-account.resolver.js';
import { FlowTokenService } from '../src/modules/whatsapp/flows/flow-token.js';
import { sign } from '../src/modules/whatsapp/webhook-signature.js';
import type { OutgoingMessage } from '../src/modules/whatsapp/bot/messages.js';
import { createTestApp } from './utils/create-test-app.js';
import { createTenant, type TestTenant } from './utils/fixtures.js';
import { encryptAsWhatsapp } from './utils/flow-client.js';

const SECRET = 'app-secret-de-prueba-123456';
const PHONE_NUMBER_ID = '1234567890';
const FLOW_ID = '998877665544';
const CUSTOMER = '5493764777000';
const TZ = 'America/Argentina/Buenos_Aires';

type Options = { id: string; title: string }[];
interface ScreenResponse {
  screen: string;
  data: Record<string, unknown> & { services?: Options; dates?: Options; slots?: Options; barbers?: Options };
}

describe('Formulario de reserva de WhatsApp Flows (e2e)', () => {
  const keys = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let tenant: TestTenant;
  let token: string;
  let owner: string;
  let serviceId: string;
  const target = addDaysToDate(utcToLocal(new Date(), TZ).date, 2);

  const sent: { to: string; messages: OutgoingMessage[] }[] = [];
  const client = {
    sendAll: vi.fn(async (_a: WhatsappAccount, to: string, messages: OutgoingMessage[]) => {
      sent.push({ to, messages });
    }),
    markAsRead: vi.fn(async () => undefined),
    downloadMedia: vi.fn(),
  };
  let account: WhatsappAccount | null = null;
  const resolver = { resolve: async (id: string) => (id === PHONE_NUMBER_ID ? account : null) };

  /** Manda un pedido al endpoint como lo haría WhatsApp y devuelve la respuesta descifrada. */
  const flowCall = async (body: object, opts: { status?: number; signature?: string } = {}) => {
    const meta = encryptAsWhatsapp({ version: '3.0', ...body }, keys.publicKey);
    const raw = JSON.stringify(meta.request);
    const res = await request(app.getHttpServer())
      .post('/api/whatsapp/flows')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', opts.signature ?? sign(raw, SECRET))
      .send(raw)
      .expect(opts.status ?? 200);
    return res.text ? meta.decryptResponse<ScreenResponse & { error_msg?: string }>(res.text) : null;
  };
  const exchange = (data: object) => flowCall({ action: 'data_exchange', screen: 'BOOKING', flow_token: token, data });

  const webhook = (message: object) => {
    const raw = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'WABA',
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: PHONE_NUMBER_ID },
                contacts: [{ wa_id: CUSTOMER, profile: { name: 'Lucas Romero' } }],
                messages: [{ from: CUSTOMER, timestamp: '1795700000', ...message }],
              },
            },
          ],
        },
      ],
    });
    return request(app.getHttpServer())
      .post('/api/whatsapp/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw, SECRET))
      .send(raw)
      .expect(200);
  };
  const waitForSent = async (n: number) => {
    for (let i = 0; i < 60 && sent.length < n; i++) await new Promise((r) => setTimeout(r, 50));
    expect(sent).toHaveLength(n);
    return sent[n - 1].messages;
  };

  beforeAll(async () => {
    app = await createTestApp({
      env: {
        WHATSAPP_APP_SECRET: SECRET,
        WHATSAPP_VERIFY_TOKEN: 'verify-token-de-prueba',
        WHATSAPP_FLOWS_PRIVATE_KEY: Buffer.from(keys.privateKey).toString('base64'),
        WHATSAPP_FLOW_DRAFT: true,
      },
      customize: (b) => b.overrideProvider(CloudApiClient).useValue(client).overrideProvider(WhatsappAccountResolver).useValue(resolver),
    });
    prisma = app.get(PrismaService);
    tenant = await createTenant(app);
    account = { barbershopId: tenant.barbershopId, phoneNumberId: PHONE_NUMBER_ID, accessToken: 'x', bookingFlowId: FLOW_ID };
    owner = await tenant.tokenFor('OWNER');
    await prisma.barbershop.update({ where: { id: tenant.barbershopId }, data: { name: 'Barbería B.F' } });
    serviceId = (
      await request(app.getHttpServer())
        .post('/api/services')
        .set('Authorization', `Bearer ${owner}`)
        .send({ name: 'Corte de cabello', durationMinutes: 30, price: 8000 })
        .expect(201)
    ).body.id;
    await request(app.getHttpServer())
      .put('/api/schedule/working-hours')
      .set('Authorization', `Bearer ${owner}`)
      .send({ days: Array.from({ length: 7 }, (_, dayOfWeek) => ({ dayOfWeek, ranges: [{ startTime: '16:00', endTime: '18:00' }] })) })
      .expect(200);
    token = app.get(FlowTokenService).sign(tenant.barbershopId, `+${CUSTOMER}`);
  });

  afterAll(async () => {
    await tenant.cleanup();
    await app.close();
  });

  it('"Reservar turno" manda un solo mensaje con el botón del formulario', async () => {
    await webhook({ id: 'wamid.F1', type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'MENU:BOOK', title: 'Reservar turno' } } });
    const [message] = await waitForSent(1);
    expect(sent[0].messages).toHaveLength(1);
    expect(message).toMatchObject({ type: 'flow', flowId: FLOW_ID, cta: 'Elegir turno', draft: true });
    expect(message.type === 'flow' && app.get(FlowTokenService).verify(message.flowToken)).toMatchObject({
      barbershopId: tenant.barbershopId,
      phone: `+${CUSTOMER}`,
    });
  });

  it('responde el chequeo de salud de Meta', async () => {
    expect(await flowCall({ action: 'ping' })).toEqual({ data: { status: 'active' } });
  });

  it('rechaza firmas inválidas (432) y pedidos cifrados con otra clave (421)', async () => {
    await flowCall({ action: 'ping' }, { status: 432, signature: 'sha256=00' });
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey;
    const meta = encryptAsWhatsapp({ action: 'ping' }, other);
    const raw = JSON.stringify(meta.request);
    await request(app.getHttpServer())
      .post('/api/whatsapp/flows')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw, SECRET))
      .send(raw)
      .expect(421);
  });

  it('un formulario vencido o falsificado se cierra con un mensaje (427)', async () => {
    const res = await flowCall({ action: 'INIT', flow_token: 'falso.token' }, { status: 427 });
    expect(res?.error_msg).toContain('venció');
  });

  let slot: { id: string; title: string };

  it('servicio → día → horario: solo muestra opciones libres', async () => {
    const init = await flowCall({ action: 'INIT', flow_token: token });
    expect(init).toMatchObject({ screen: 'BOOKING', data: { dates_enabled: false, slots_enabled: false, show_barbers: false, customer_name: '' } });
    expect(init!.data.services).toEqual([{ id: serviceId, title: 'Corte de cabello · $ 8.000' }]);

    const withDates = await exchange({ trigger: 'service', service: serviceId });
    expect(withDates!.data.dates_enabled).toBe(true);
    const day = withDates!.data.dates!.find((d) => d.id === target)!;
    expect(day.title).toMatch(/· 4 libres$/);

    // Un turno ya tomado no aparece
    const busy = await exchange({ trigger: 'date', service: serviceId, date: target });
    const firstSlot = busy!.data.slots![0];
    expect(busy!.data.slots_enabled).toBe(true);
    expect(busy!.data.slots!.map((s) => s.title)).toEqual(['16:00 · Tarde', '16:30 · Tarde', '17:00 · Tarde', '17:30 · Tarde']);
    await request(app.getHttpServer())
      .post('/api/appointments')
      .set('Authorization', `Bearer ${owner}`)
      .send({ serviceId, startsAt: firstSlot.id, customer: { name: 'Otro', phone: '3764 000111' } })
      .expect(201);
    const free = await exchange({ trigger: 'date', service: serviceId, date: target });
    expect(free!.data.slots!.map((s) => s.title)).not.toContain('16:00 · Tarde');
    slot = free!.data.slots![0];
  });

  it('pide el nombre y muestra el resumen para confirmar', async () => {
    const noName = await exchange({ trigger: 'continue', service: serviceId, date: target, slot: slot.id, name: ' ' });
    expect(noName).toMatchObject({ screen: 'BOOKING', data: { error_message: 'Escribí tu nombre y apellido.' } });

    const confirm = await exchange({ trigger: 'continue', service: serviceId, date: target, slot: slot.id, name: 'Lucas  Romero' });
    expect(confirm!.screen).toBe('CONFIRM');
    expect(confirm!.data.summary).toContain('👤 Lucas Romero');
    expect(confirm!.data.summary).toContain(`a las ${slot.title.slice(0, 5)}`);
    expect(confirm!.data).toMatchObject({ service: serviceId, slot: slot.id, name: 'Lucas Romero', barber: 'ANY' });
  });

  let appointmentId: string;

  it('"Confirmar turno" crea el turno y cierra el formulario', async () => {
    const res = await flowCall({
      action: 'data_exchange',
      screen: 'CONFIRM',
      flow_token: token,
      data: { trigger: 'confirm', service: serviceId, barber: 'ANY', slot: slot.id, name: 'Lucas Romero', date: target },
    });
    expect(res!.screen).toBe('SUCCESS');
    const params = (res!.data.extension_message_response as { params: { flow_token: string; appointment_id: string } }).params;
    expect(params.flow_token).toBe(token);
    appointmentId = params.appointment_id;
    const saved = await prisma.appointment.findUniqueOrThrow({ where: { id: appointmentId }, include: { customer: true } });
    expect(saved).toMatchObject({ source: 'WHATSAPP', status: 'CONFIRMED', customer: { name: 'Lucas Romero', phone: `+${CUSTOMER}` } });

    // El mismo horario ya no se puede volver a reservar
    const again = await flowCall({
      action: 'data_exchange',
      screen: 'CONFIRM',
      flow_token: token,
      data: { trigger: 'confirm', service: serviceId, barber: 'ANY', slot: slot.id, name: 'Lucas Romero', date: target },
    });
    expect(again).toMatchObject({ screen: 'BOOKING', data: { error_message: expect.stringContaining('horario') } });
  });

  it('al terminar el formulario, el bot manda la confirmación por chat', async () => {
    await webhook({
      id: 'wamid.F2',
      type: 'interactive',
      interactive: { type: 'nfm_reply', nfm_reply: { name: 'flow', body: 'Sent', response_json: JSON.stringify({ flow_token: token, appointment_id: appointmentId }) } },
    });
    const [message] = await waitForSent(2);
    expect(message.type === 'buttons' && message.body).toContain('¡Hola, Lucas! Tu turno quedó confirmado.');
    expect(message.type === 'buttons' && message.body).toContain(`Hora: ${slot.title.slice(0, 5)}.`);
  });

  it('el cliente que ya existe ve su nombre cargado', async () => {
    const init = await flowCall({ action: 'INIT', flow_token: token });
    expect(init!.data.customer_name).toBe('Lucas Romero');
  });

  it('si no puede abrir el formulario, "por chat" sigue con las listas de siempre', async () => {
    await webhook({ id: 'wamid.F3', type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'MENU:BOOK', title: 'Reservar turno' } } });
    expect((await waitForSent(3))[0].type).toBe('flow');
    await webhook({ id: 'wamid.F4', type: 'text', text: { body: 'no se me abre, por chat' } });
    const [list] = await waitForSent(4);
    expect(list.type === 'list' && list.body).toContain('¿Qué te hacemos?');
  });

  it('si el dueño lo apaga, se reserva por chat', async () => {
    await prisma.barbershop.update({ where: { id: tenant.barbershopId }, data: { bookingFlowEnabled: false } });
    await webhook({ id: 'wamid.F5', type: 'text', text: { body: 'hola, quiero sacar un turno' } });
    const [list] = await waitForSent(5);
    expect(list.type).toBe('list');
  });
});
