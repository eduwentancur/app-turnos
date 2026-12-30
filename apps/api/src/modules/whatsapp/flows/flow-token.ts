import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../../config/env.validation.js';

export interface FlowTokenPayload {
  barbershopId: string;
  /** Teléfono del cliente normalizado (+549…) */
  phone: string;
  issuedAt: number;
}

/** Un formulario enviado se puede usar durante 24 h. */
export const FLOW_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * flow_token firmado: viaja en el mensaje del formulario y vuelve en cada pedido al endpoint.
 * Dice a qué negocio y a qué cliente pertenece sin guardar nada en la base, y no se puede falsificar.
 */
@Injectable()
export class FlowTokenService {
  private readonly key: Buffer;

  constructor(config: ConfigService<Env, true>) {
    const secret = config.get('ENCRYPTION_KEY', { infer: true }) ?? config.get('JWT_ACCESS_SECRET', { infer: true });
    this.key = createHash('sha256').update(`turnito:flow-token:${secret}`).digest();
  }

  sign(barbershopId: string, phone: string, now = Date.now()): string {
    const payload = Buffer.from(JSON.stringify({ b: barbershopId, p: phone, t: now })).toString('base64url');
    return `${payload}.${this.mac(payload)}`;
  }

  /** null si la firma no coincide o venció. */
  verify(token: unknown, now = Date.now()): FlowTokenPayload | null {
    if (typeof token !== 'string') return null;
    const [payload, mac] = token.split('.');
    if (!payload || !mac) return null;
    const expected = Buffer.from(this.mac(payload));
    const given = Buffer.from(mac);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    try {
      const { b, p, t } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { b: string; p: string; t: number };
      if (typeof b !== 'string' || typeof p !== 'string' || typeof t !== 'number') return null;
      if (now - t > FLOW_TOKEN_TTL_MS || t > now + 60_000) return null;
      return { barbershopId: b, phone: p, issuedAt: t };
    } catch {
      return null;
    }
  }

  private mac(payload: string): string {
    return createHmac('sha256', this.key).update(payload).digest('base64url');
  }
}
