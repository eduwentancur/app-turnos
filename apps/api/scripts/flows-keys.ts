/**
 * Genera la clave RSA del formulario de reserva (WhatsApp Flows) y la agrega al .env.
 * Se hace una sola vez: la misma clave sirve para todos los números/negocios.
 *
 *   pnpm --filter api flows:keys                 → la agrega a apps/api/.env
 *   pnpm --filter api flows:keys ../../deploy/.env
 *
 * La clave privada nunca se muestra en pantalla ni se sube a GitHub (el .env está ignorado).
 */
import { generateKeyPairSync } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const file = resolve(process.argv[2] ?? '.env');
if (!existsSync(file)) {
  console.error(`No existe ${file}. Pasá la ruta del .env, ej: pnpm --filter api flows:keys ../../deploy/.env`);
  process.exit(1);
}
if (/^WHATSAPP_FLOWS_PRIVATE_KEY=.+/m.test(readFileSync(file, 'utf8'))) {
  console.error(`${file} ya tiene WHATSAPP_FLOWS_PRIVATE_KEY. No la piso: si la cambiás, hay que volver a correr flows:setup en cada número.`);
  process.exit(1);
}

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const oneLine = Buffer.from(privateKey).toString('base64');
appendFileSync(file, `\n# Clave del formulario de reserva de WhatsApp (Flows). No compartir.\nWHATSAPP_FLOWS_PRIVATE_KEY=${oneLine}\n`);
console.log(`[OK] Clave generada y guardada en ${file}`);
console.log('Siguiente paso: pnpm --filter api flows:setup --waba <WABA_ID> --endpoint https://<tu-dominio>/api/whatsapp/flows');
