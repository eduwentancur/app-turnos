import { constants, createCipheriv, createDecipheriv, createPrivateKey, privateDecrypt, type KeyObject } from 'node:crypto';

/**
 * Cifrado de WhatsApp Flows (igual al ejemplo oficial de Meta):
 * - La clave AES-128 viene cifrada con nuestra clave pública RSA (OAEP + SHA-256).
 * - El pedido viene en AES-128-GCM (los últimos 16 bytes son el tag).
 * - La respuesta se cifra con la misma clave y el IV con todos los bits invertidos.
 */

export interface EncryptedFlowRequest {
  encrypted_flow_data: string;
  encrypted_aes_key: string;
  initial_vector: string;
}

export interface DecryptedFlowRequest<T = unknown> {
  body: T;
  aesKey: Buffer;
  iv: Buffer;
}

/** Errores con el código HTTP que espera Meta (421: no se pudo descifrar). */
export class FlowEndpointError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const TAG_LENGTH = 16;

/** Acepta el PEM tal cual, con "\n" literales (típico en un .env) o en base64. */
export function loadPrivateKey(raw: string, passphrase?: string): KeyObject {
  let pem = raw.trim();
  if (!pem.includes('-----BEGIN')) pem = Buffer.from(pem, 'base64').toString('utf8');
  pem = pem.replace(/\\n/g, '\n');
  return createPrivateKey({ key: pem, ...(passphrase ? { passphrase } : {}) });
}

export function isEncryptedFlowRequest(body: unknown): body is EncryptedFlowRequest {
  const b = body as Partial<EncryptedFlowRequest> | null;
  return Boolean(b && typeof b.encrypted_flow_data === 'string' && typeof b.encrypted_aes_key === 'string' && typeof b.initial_vector === 'string');
}

export function decryptFlowRequest<T = unknown>(request: EncryptedFlowRequest, privateKey: KeyObject): DecryptedFlowRequest<T> {
  let aesKey: Buffer;
  try {
    aesKey = privateDecrypt(
      { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      Buffer.from(request.encrypted_aes_key, 'base64'),
    );
  } catch {
    // 421 = WhatsApp vuelve a pedir nuestra clave pública y reintenta (ej. si se cambió la clave)
    throw new FlowEndpointError(421, 'No se pudo descifrar la clave AES: revisá la clave privada');
  }
  const data = Buffer.from(request.encrypted_flow_data, 'base64');
  const iv = Buffer.from(request.initial_vector, 'base64');
  try {
    const decipher = createDecipheriv('aes-128-gcm', aesKey, iv);
    decipher.setAuthTag(data.subarray(-TAG_LENGTH));
    const json = Buffer.concat([decipher.update(data.subarray(0, -TAG_LENGTH)), decipher.final()]).toString('utf8');
    return { body: JSON.parse(json) as T, aesKey, iv };
  } catch {
    throw new FlowEndpointError(421, 'No se pudo descifrar el pedido del formulario');
  }
}

export function encryptFlowResponse(response: unknown, aesKey: Buffer, iv: Buffer): string {
  const flipped = Buffer.from(iv.map((b) => ~b & 0xff));
  const cipher = createCipheriv('aes-128-gcm', aesKey, flipped);
  return Buffer.concat([cipher.update(JSON.stringify(response), 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64');
}
