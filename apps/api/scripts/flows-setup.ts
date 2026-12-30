/**
 * Sube el formulario de reserva (WhatsApp Flows) a la cuenta de WhatsApp de un negocio.
 *
 *   pnpm --filter api flows:setup --waba <WABA_ID> --endpoint https://app.tudominio.com/api/whatsapp/flows
 *   pnpm --filter api flows:setup --business barberia-bf --waba <WABA_ID> --endpoint <URL> --publish
 *   pnpm --filter api flows:setup --flow-id <FLOW_ID> --endpoint <URL>          (actualiza uno existente)
 *
 * Sin --business usa el número del .env (WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN).
 * Con --business usa el número que cargaste en el superadmin y guarda ahí el ID del formulario.
 *
 * Pasos: 1) sube la clave pública al número  2) crea o actualiza el formulario con la URL del endpoint
 *        3) sube el Flow JSON (muestra errores de validación)  4) --publish lo publica (no se puede despublicar).
 * Sin --publish queda en borrador: solo lo abren los números de prueba y hay que poner WHATSAPP_FLOW_DRAFT=true.
 */
import 'dotenv/config';
import { createPublicKey } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { TokenCipher } from '../src/common/token-cipher.js';
import { loadPrivateKey } from '../src/modules/whatsapp/flows/flow-crypto.js';
import { BOOKING_FLOW_JSON } from '../src/modules/whatsapp/flows/booking-flow.definition.js';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};
const has = (name: string) => args.includes(`--${name}`);

const graph = `https://graph.facebook.com/${process.env.WHATSAPP_GRAPH_VERSION || 'v25.0'}`;
const fail = (msg: string): never => {
  console.error(`✖ ${msg}`);
  process.exit(1);
};

const endpoint = flag('endpoint');
const waba = flag('waba');
let flowId = flag('flow-id');
const slug = flag('business');
if (!endpoint?.startsWith('https://')) fail('Falta --endpoint https://<tu-dominio>/api/whatsapp/flows (tiene que ser HTTPS)');
if (!flowId && !waba) fail('Falta --waba <ID de la cuenta de WhatsApp Business> (o --flow-id para actualizar uno existente)');

const rawKey = process.env.WHATSAPP_FLOWS_PRIVATE_KEY;
if (!rawKey) fail('Falta WHATSAPP_FLOWS_PRIVATE_KEY en el .env. Generala con: pnpm --filter api flows:keys');
const publicKey = createPublicKey(loadPrivateKey(rawKey!, process.env.WHATSAPP_FLOWS_KEY_PASSPHRASE || undefined))
  .export({ type: 'spki', format: 'pem' })
  .toString();

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

async function account(): Promise<{ phoneNumberId: string; token: string; barbershopId?: string }> {
  if (!slug) {
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    const token = process.env.WHATSAPP_ACCESS_TOKEN;
    if (!phoneNumberId || !token) fail('Faltan WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN en el .env (o usá --business <slug>)');
    return { phoneNumberId: phoneNumberId!, token: token! };
  }
  const shop = await prisma.barbershop.findUnique({ where: { slug }, include: { whatsappAccount: true } });
  if (!shop) fail(`No hay ningún negocio con slug "${slug}"`);
  if (!shop!.whatsappAccount) fail(`"${slug}" no tiene WhatsApp conectado: cargalo primero en el superadmin`);
  const cipher = new TokenCipher({ get: (k: string) => process.env[k] || undefined } as never);
  return { phoneNumberId: shop!.whatsappAccount!.phoneNumberId, token: cipher.decrypt(shop!.whatsappAccount!.accessTokenEncrypted), barbershopId: shop!.id };
}

async function call(path: string, token: string, body?: FormData | Record<string, unknown>, method = 'POST') {
  const res = await fetch(`${graph}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { message?: string } };
  if (!res.ok) fail(`Meta respondió ${res.status} en ${path}: ${json.error?.message ?? JSON.stringify(json)}`);
  return json;
}

try {
  const { phoneNumberId, token, barbershopId } = await account();

  console.log('1/4 Subiendo la clave pública al número…');
  const keyForm = new FormData();
  keyForm.set('business_public_key', publicKey);
  await call(`${phoneNumberId}/whatsapp_business_encryption`, token, keyForm);

  if (flowId) {
    console.log(`2/4 Actualizando el formulario ${flowId}…`);
    const meta = new FormData();
    meta.set('endpoint_uri', endpoint!);
    await call(flowId, token, meta);
  } else {
    console.log('2/4 Creando el formulario en la cuenta de WhatsApp…');
    const create = new FormData();
    create.set('name', flag('name') ?? 'turnito_reservar_turno');
    create.set('categories', JSON.stringify(['APPOINTMENT_BOOKING']));
    create.set('endpoint_uri', endpoint!);
    flowId = String((await call(`${waba}/flows`, token, create)).id);
  }

  console.log('3/4 Subiendo las pantallas (Flow JSON)…');
  const asset = new FormData();
  asset.set('name', 'flow.json');
  asset.set('asset_type', 'FLOW_JSON');
  asset.set('file', new Blob([JSON.stringify(BOOKING_FLOW_JSON)], { type: 'application/json' }), 'flow.json');
  const uploaded = (await call(`${flowId}/assets`, token, asset)) as { validation_errors?: { error: string; message: string }[] };
  if (uploaded.validation_errors?.length) {
    console.error('✖ Meta encontró errores en el formulario:');
    for (const e of uploaded.validation_errors) console.error(`   - ${e.error}: ${e.message}`);
    process.exit(1);
  }

  if (has('publish')) {
    console.log('4/4 Publicando…');
    await call(`${flowId}/publish`, token);
  } else {
    console.log('4/4 Queda en BORRADOR (agregá --publish cuando esté probado).');
  }

  const info = await call(`${flowId}?fields=name,status,health_status`, token, undefined, 'GET');
  console.log(`\n[OK] Formulario ${flowId} · estado: ${String(info.status)}`);

  if (barbershopId) {
    await prisma.whatsappAccount.update({ where: { barbershopId }, data: { bookingFlowId: flowId } });
    console.log(`Guardado en el negocio "${slug}": el bot ya lo ofrece al tocar "Reservar turno".`);
  } else {
    console.log(`Poné en el .env:  WHATSAPP_BOOKING_FLOW_ID=${flowId}`);
  }
  if (!has('publish')) console.log('Mientras esté en borrador:  WHATSAPP_FLOW_DRAFT=true');
} finally {
  await prisma.$disconnect();
}
