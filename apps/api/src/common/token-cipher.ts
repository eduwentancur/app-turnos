import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';

/**
 * Cifra secretos que se guardan en la base (tokens de WhatsApp de cada negocio) con AES-256-GCM.
 * La clave sale de ENCRYPTION_KEY (64 caracteres hex). Si no está, se deriva de JWT_ACCESS_SECRET:
 * funciona, pero entonces cambiar el secreto JWT obliga a volver a cargar los tokens.
 */
@Injectable()
export class TokenCipher {
  private readonly key: Buffer;

  constructor(config: ConfigService<Env, true>) {
    const explicit = config.get('ENCRYPTION_KEY', { infer: true });
    this.key = explicit
      ? Buffer.from(explicit, 'hex')
      : createHash('sha256').update(`turnito:tokens:${config.get('JWT_ACCESS_SECRET', { infer: true })}`).digest();
  }

  /** Devuelve "v1:<iv>:<tag>:<datos>" en base64url. */
  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return ['v1', iv, cipher.getAuthTag(), data].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join(':');
  }

  decrypt(sealed: string): string {
    const [version, iv, tag, data] = sealed.split(':');
    if (version !== 'v1' || !iv || !tag || !data) throw new Error('Secreto cifrado con formato desconocido');
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
  }
}
