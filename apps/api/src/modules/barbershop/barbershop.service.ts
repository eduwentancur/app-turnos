import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { Env } from '../../config/env.validation.js';
import { normalizePhone } from '../../common/phone.js';
import { isRecordNotFound, isUniqueViolation } from '../../common/prisma-errors.js';
import type { MutePhoneInput, UpdateBarbershopInput } from './barbershop.schemas.js';
import type { BarbershopSettings, MutedPhone } from './barbershop.types.js';

const select = {
  id: true,
  name: true,
  slug: true,
  businessType: true,
  address: true,
  phone: true,
  paymentAlias: true,
  paymentHolder: true,
  botPaused: true,
  bookingFlowEnabled: true,
  reminderFirstEnabled: true,
  reminderFirstHours: true,
  reminderSecondEnabled: true,
  reminderSecondHours: true,
  whatsappAccount: { select: { bookingFlowId: true } },
} as const;

type ShopRow = { whatsappAccount: { bookingFlowId: string | null } | null; slug: string } & Omit<BarbershopSettings, 'bookingFlowAvailable'>;

/** Datos de la barbería y ajustes del bot (pausa, números silenciados, alias de pago). */
@Injectable()
export class BarbershopService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async get(barbershopId: string): Promise<BarbershopSettings> {
    const shop = await this.prisma.barbershop.findUnique({ where: { id: barbershopId }, select });
    if (!shop) throw new NotFoundException('Barbería no encontrada');
    return this.toSettings(shop);
  }

  private toSettings({ whatsappAccount, ...shop }: ShopRow): BarbershopSettings {
    const viaEnv =
      !whatsappAccount &&
      this.config.get('WHATSAPP_BARBERSHOP_SLUG', { infer: true }) === shop.slug &&
      Boolean(this.config.get('WHATSAPP_BOOKING_FLOW_ID', { infer: true }));
    const hasKey = Boolean(this.config.get('WHATSAPP_FLOWS_PRIVATE_KEY', { infer: true }));
    return { ...shop, bookingFlowAvailable: hasKey && (Boolean(whatsappAccount?.bookingFlowId) || viaEnv) };
  }

  async update(barbershopId: string, input: UpdateBarbershopInput): Promise<BarbershopSettings> {
    if (input.reminderFirstHours !== undefined || input.reminderSecondHours !== undefined) {
      const current = await this.get(barbershopId);
      const first = input.reminderFirstHours ?? current.reminderFirstHours;
      const second = input.reminderSecondHours ?? current.reminderSecondHours;
      if (second >= first) throw new BadRequestException('El segundo recordatorio tiene que ser más cerca del turno que el primero');
    }
    return this.toSettings(await this.prisma.barbershop.update({ where: { id: barbershopId }, data: input, select }));
  }

  async listMuted(barbershopId: string): Promise<MutedPhone[]> {
    const rows = await this.prisma.botMutedPhone.findMany({ where: { barbershopId }, orderBy: { createdAt: 'desc' } });
    return rows.map((r) => ({ id: r.id, phone: r.phone, label: r.label, createdAt: r.createdAt.toISOString() }));
  }

  async mute(barbershopId: string, input: MutePhoneInput): Promise<MutedPhone> {
    const phone = normalizePhone(input.phone);
    if (!phone) throw new BadRequestException('El teléfono no es válido');
    try {
      const r = await this.prisma.botMutedPhone.create({ data: { barbershopId, phone, label: input.label || null } });
      return { id: r.id, phone: r.phone, label: r.label, createdAt: r.createdAt.toISOString() };
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('Ese número ya está en la lista');
      throw error;
    }
  }

  async unmute(barbershopId: string, id: string): Promise<void> {
    try {
      await this.prisma.botMutedPhone.delete({ where: { id, barbershopId } });
    } catch (error) {
      if (isRecordNotFound(error)) throw new NotFoundException('Ese número no está en la lista');
      throw error;
    }
  }

  /** ¿El bot debe quedarse callado con este número? (pausa general o número silenciado) */
  async isBotMuted(barbershopId: string, rawPhone: string): Promise<boolean> {
    const phone = normalizePhone(rawPhone);
    const shop = await this.prisma.barbershop.findUnique({ where: { id: barbershopId }, select: { botPaused: true, status: true } });
    // Pausado por el dueño, o negocio suspendido por falta de pago
    if (!shop || shop.botPaused || shop.status !== 'ACTIVE') return true;
    if (!phone) return false;
    const muted = await this.prisma.botMutedPhone.findUnique({ where: { barbershopId_phone: { barbershopId, phone } } });
    return muted !== null;
  }
}
