import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service.js';
import { TokenCipher } from '../../common/token-cipher.js';
import type { Env } from '../../config/env.validation.js';

export interface WhatsappAccount {
  barbershopId: string;
  phoneNumberId: string;
  accessToken: string;
  /** Formulario de reserva de WhatsApp Flows (null = se reserva por chat) */
  bookingFlowId?: string | null;
}

/**
 * Resuelve a qué negocio pertenece un número de WhatsApp Business (phone_number_id)
 * y con qué token se le responde.
 *
 * 1. Números cargados desde el panel de superadmin (tabla whatsapp_accounts, token cifrado).
 * 2. Respaldo: el número de las variables de entorno (WHATSAPP_PHONE_NUMBER_ID / _ACCESS_TOKEN /
 *    _BARBERSHOP_SLUG), para instalaciones de un solo negocio.
 *
 * Los negocios suspendidos no se resuelven: su bot y sus recordatorios quedan apagados.
 */
@Injectable()
export class WhatsappAccountResolver {
  private readonly logger = new Logger(WhatsappAccountResolver.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly cipher: TokenCipher,
  ) {}

  /** Cuenta de WhatsApp de un negocio (para escribirle primero al cliente, ej. recordatorios). */
  async forBarbershop(barbershopId: string): Promise<WhatsappAccount | null> {
    const stored = await this.prisma.whatsappAccount.findUnique({
      where: { barbershopId },
      include: { barbershop: { select: { status: true } } },
    });
    if (stored) return stored.barbershop.status === 'ACTIVE' ? this.fromStored(stored) : null;

    const env = await this.fromEnv();
    return env?.barbershopId === barbershopId ? env : null;
  }

  async resolve(phoneNumberId: string): Promise<WhatsappAccount | null> {
    const stored = await this.prisma.whatsappAccount.findUnique({
      where: { phoneNumberId },
      include: { barbershop: { select: { status: true } } },
    });
    if (stored) {
      if (stored.barbershop.status !== 'ACTIVE') {
        this.logger.warn(`Mensaje para un negocio suspendido (phone_number_id ${phoneNumberId}): no se responde`);
        return null;
      }
      return this.fromStored(stored);
    }

    const env = await this.fromEnv();
    return env?.phoneNumberId === phoneNumberId ? env : null;
  }

  private fromStored(a: {
    barbershopId: string;
    phoneNumberId: string;
    accessTokenEncrypted: string;
    bookingFlowId: string | null;
  }): WhatsappAccount | null {
    try {
      return {
        barbershopId: a.barbershopId,
        phoneNumberId: a.phoneNumberId,
        accessToken: this.cipher.decrypt(a.accessTokenEncrypted),
        bookingFlowId: a.bookingFlowId,
      };
    } catch {
      this.logger.error(`No se pudo descifrar el token del número ${a.phoneNumberId}: ¿cambió ENCRYPTION_KEY? Volvé a cargarlo`);
      return null;
    }
  }

  private async fromEnv(): Promise<WhatsappAccount | null> {
    const phoneNumberId = this.config.get('WHATSAPP_PHONE_NUMBER_ID', { infer: true });
    const accessToken = this.config.get('WHATSAPP_ACCESS_TOKEN', { infer: true });
    const slug = this.config.get('WHATSAPP_BARBERSHOP_SLUG', { infer: true });
    if (!phoneNumberId || !accessToken || !slug) return null;

    const shop = await this.prisma.barbershop.findUnique({ where: { slug }, select: { id: true, status: true } });
    if (!shop) {
      this.logger.error(`WHATSAPP_BARBERSHOP_SLUG="${slug}" no corresponde a ningún negocio`);
      return null;
    }
    if (shop.status !== 'ACTIVE') return null;
    return { barbershopId: shop.id, phoneNumberId, accessToken, bookingFlowId: this.config.get('WHATSAPP_BOOKING_FLOW_ID', { infer: true }) ?? null };
  }
}
