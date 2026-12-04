import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { OutgoingMessage } from '../src/modules/whatsapp/bot/messages.js';
import { createTestApp } from './utils/create-test-app.js';
import { createTenant, type TestTenant } from './utils/fixtures.js';

const PHONE = '5493764777000';
const bodyOf = (r: OutgoingMessage) => (r.type === 'text' ? r.text : r.body);
const rowIds = (r: OutgoingMessage) => (r.type === 'list' ? r.sections.flatMap((s) => s.rows.map((x) => x.id)) : []);

describe('Barbería: datos, alias de pago y silencio del bot (e2e)', () => {
  let app: NestExpressApplication;
  let tenant: TestTenant;
  let owner: string;
  let staff: string;

  const as = (token: string) => ({
    get: (url: string) => request(app.getHttpServer()).get(url).set('Authorization', `Bearer ${token}`),
    patch: (url: string, body: object) => request(app.getHttpServer()).patch(url).set('Authorization', `Bearer ${token}`).send(body),
    post: (url: string, body: object) => request(app.getHttpServer()).post(url).set('Authorization', `Bearer ${token}`).send(body),
    delete: (url: string) => request(app.getHttpServer()).delete(url).set('Authorization', `Bearer ${token}`),
  });
  const say = async (text: string, phone = PHONE) =>
    (await as(owner).post('/api/whatsapp/simulator/messages', { phone, profileName: 'Pedro', message: { type: 'text', text } }).expect(200))
      .body as { muted?: boolean; replies: OutgoingMessage[] };

  beforeAll(async () => {
    app = await createTestApp();
    tenant = await createTenant(app);
    owner = await tenant.tokenFor('OWNER');
    staff = await tenant.tokenFor('STAFF');
  });

  afterAll(async () => {
    await tenant.cleanup();
    await app.close();
  });

  it('el dueño edita los datos y el alias; el staff solo puede verlos', async () => {
    const res = await as(owner)
      .patch('/api/barbershop', { address: 'Carlos Paz 5798, Posadas', paymentAlias: 'barberia.bf.mp', paymentHolder: 'Bruno F.' })
      .expect(200);
    expect(res.body).toMatchObject({ address: 'Carlos Paz 5798, Posadas', paymentAlias: 'barberia.bf.mp', botPaused: false });

    await as(staff).get('/api/barbershop').expect(200);
    await as(staff).patch('/api/barbershop', { paymentAlias: 'otro.alias' }).expect(403);
    await as(owner).patch('/api/barbershop', { paymentAlias: 'a b' }).expect(400);
    await as(owner).patch('/api/barbershop', {}).expect(400);
  });

  it('el bot comparte el alias cuando se lo piden y lo ofrece en el menú', async () => {
    let r = await say('hola');
    expect(rowIds(r.replies[r.replies.length - 1])).toContain('MENU:PAY');

    r = await say('pasame el alias para la seña');
    expect(bodyOf(r.replies[0])).toContain('Alias: barberia.bf.mp');
    expect(bodyOf(r.replies[0])).toContain('Titular: Bruno F.');
  });

  it('a un número silenciado el bot no le contesta', async () => {
    const muted = await as(owner).post('/api/barbershop/muted-phones', { phone: '3764 777000', label: 'Pedro (fútbol)' }).expect(201);
    expect(muted.body.phone).toBe('+5493764777000');
    await as(owner).post('/api/barbershop/muted-phones', { phone: '+54 9 3764 777000' }).expect(409);
    await as(staff).post('/api/barbershop/muted-phones', { phone: '3764 111111' }).expect(403);

    let r = await say('che, ¿vamos al fútbol?');
    expect(r).toMatchObject({ muted: true, replies: [] });
    // Otro número sí recibe respuesta
    r = await say('hola', '5493764888000');
    expect(r.replies.length).toBeGreaterThan(0);

    await as(owner).delete(`/api/barbershop/muted-phones/${muted.body.id}`).expect(204);
    r = await say('hola');
    expect(r.replies.length).toBeGreaterThan(0);
  });

  it('con el bot en pausa no contesta a nadie', async () => {
    await as(owner).patch('/api/barbershop', { botPaused: true }).expect(200);
    expect((await say('hola', '5493764888000')).replies).toEqual([]);
    await as(owner).patch('/api/barbershop', { botPaused: false }).expect(200);
    expect((await say('hola', '5493764888000')).replies.length).toBeGreaterThan(0);
  });

  it('el rubro cambia las palabras y emojis del bot', async () => {
    await as(owner).patch('/api/barbershop', { businessType: 'NAILS' }).expect(200);
    const r = await say('hola', '5493764888000');
    expect(bodyOf(r.replies[r.replies.length - 1])).toContain('💅');
    await as(owner).patch('/api/barbershop', { businessType: 'PANADERIA' }).expect(400);
    await as(owner).patch('/api/barbershop', { businessType: 'BARBERSHOP' }).expect(200);
  });
});
