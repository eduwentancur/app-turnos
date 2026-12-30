import { constants, createCipheriv, createDecipheriv, publicEncrypt, randomBytes, type KeyObject } from 'node:crypto';

/** Hace de "WhatsApp" en los tests: cifra un pedido como lo hace Meta y descifra nuestra respuesta. */
export function encryptAsWhatsapp(body: unknown, publicKey: KeyObject | string) {
  const aesKey = randomBytes(16);
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-128-gcm', aesKey, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(body), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return {
    request: {
      encrypted_flow_data: data.toString('base64'),
      encrypted_aes_key: publicEncrypt({ key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, aesKey).toString('base64'),
      initial_vector: iv.toString('base64'),
    },
    decryptResponse<T = Record<string, unknown>>(base64: string): T {
      const raw = Buffer.from(base64, 'base64');
      const flipped = Buffer.from(iv.map((b) => ~b & 0xff));
      const decipher = createDecipheriv('aes-128-gcm', aesKey, flipped);
      decipher.setAuthTag(raw.subarray(-16));
      return JSON.parse(Buffer.concat([decipher.update(raw.subarray(0, -16)), decipher.final()]).toString('utf8')) as T;
    },
  };
}
