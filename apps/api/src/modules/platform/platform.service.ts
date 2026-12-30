import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { addMonths, differenceInCalendarDays, parseISO } from 'date-fns';
import type { Env } from '../../config/env.validation.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { TokenCipher } from '../../common/token-cipher.js';
import { WhatsappUsageService, type UsageMonth } from '../../common/whatsapp-usage.js';
import { utcToLocal } from '../../common/time.js';
import { isUniqueViolation } from '../../common/prisma-errors.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PasswordService } from '../auth/password.service.js';
import { TenantStatusCache } from '../auth/tenant-status.cache.js';
import type {
  BookingFlowInput,
  ConnectWhatsappInput,
  CreateBusinessInput,
  RegisterPaymentInput,
  UpdateBusinessInput,
} from './platform.schemas.js';
import type { BusinessDetail, BusinessSummary, PaymentState, PlatformSummary } from './platform.types.js';

const TZ = 'America/Argentina/Buenos_Aires';
const DAY = 86_400_000;

const summaryInclude = {
  users: { where: { role: 'OWNER' }, orderBy: { createdAt: 'asc' }, take: 1, select: { name: true, email: true } },
  whatsappAccount: { select: { displayPhone: true, bookingFlowId: true } },
  _count: { select: { customers: true } },
} satisfies Prisma.BarbershopInclude;

type ShopRow = Prisma.BarbershopGetPayload<{ include: typeof summaryInclude }>;

/** Fecha "YYYY-MM-DD" de hoy en Argentina. */
const today = () => utcToLocal(new Date(), TZ).date;
const toDate = (d: string) => new Date(`${d}T00:00:00Z`);
const fromDate = (d: Date) => d.toISOString().slice(0, 10);

function paymentState(paidUntil: Date | null): { state: PaymentState; daysToDue: number | null } {
  if (!paidUntil) return { state: 'UNKNOWN', daysToDue: null };
  const days = differenceInCalendarDays(parseISO(fromDate(paidUntil)), parseISO(today()));
  return { state: days < 0 ? 'OVERDUE' : days <= 7 ? 'DUE_SOON' : 'PAID', daysToDue: days };
}

function generatePassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  return Array.from(randomBytes(14), (b) => alphabet[b % alphabet.length]).join('');
}

function slugify(name: string): string {
  return (
    name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'negocio'
  );
}

/**
 * Panel de superadmin de Turnito: los negocios que usan la app, su suscripción,
 * suspensión por falta de pago y conexión de su número de WhatsApp.
 */
@Injectable()
export class PlatformService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly cipher: TokenCipher,
    private readonly config: ConfigService<Env, true>,
    private readonly tenantStatus: TenantStatusCache,
    private readonly usage: WhatsappUsageService,
  ) {}

  async summary(): Promise<PlatformSummary> {
    const shops = await this.prisma.barbershop.findMany({ select: { status: true, paidUntil: true, monthlyFeeUsd: true } });
    const active = shops.filter((s) => s.status === 'ACTIVE');
    return {
      total: shops.length,
      active: active.length,
      suspended: shops.length - active.length,
      overdue: active.filter((s) => paymentState(s.paidUntil).state === 'OVERDUE').length,
      dueSoon: active.filter((s) => paymentState(s.paidUntil).state === 'DUE_SOON').length,
      monthlyRevenueUsd: active.reduce((sum, s) => sum + (s.monthlyFeeUsd ?? 0), 0),
    };
  }

  async list(): Promise<BusinessSummary[]> {
    const shops = await this.prisma.barbershop.findMany({ include: summaryInclude, orderBy: { createdAt: 'asc' } });
    const ids = shops.map((s) => s.id);
    const [recent, usage] = await Promise.all([this.recentAppointments(ids), this.usage.currentMonth(ids)]);
    return shops.map((s) => this.toSummary(s, recent.get(s.id) ?? 0, usage.get(s.id)!));
  }

  async detail(id: string): Promise<BusinessDetail> {
    const shop = await this.prisma.barbershop.findUnique({ where: { id }, include: summaryInclude });
    if (!shop) throw new NotFoundException('Negocio no encontrado');
    const [users, payments, recent, usage] = await Promise.all([
      this.prisma.user.findMany({
        where: { barbershopId: id },
        orderBy: { createdAt: 'asc' },
        select: { id: true, name: true, email: true, role: true, isActive: true },
      }),
      this.prisma.platformPayment.findMany({ where: { barbershopId: id }, orderBy: { createdAt: 'desc' }, take: 50 }),
      this.recentAppointments([id]),
      this.usage.report(id),
    ]);
    return {
      ...this.toSummary(shop, recent.get(id) ?? 0, usage.current),
      whatsappUsageHistory: usage.history,
      address: shop.address,
      platformNotes: shop.platformNotes,
      users,
      payments: payments.map((p) => ({
        id: p.id,
        amountUsd: p.amountUsd,
        months: p.months,
        paidUntil: fromDate(p.paidUntil),
        note: p.note,
        createdAt: p.createdAt.toISOString(),
      })),
    };
  }

  /** Alta de un negocio nuevo con su dueño, un profesional y un horario inicial (lun a sáb, 9 a 20). */
  async create(input: CreateBusinessInput): Promise<{ business: BusinessDetail; ownerPassword: string | null }> {
    if (await this.prisma.user.findUnique({ where: { email: input.ownerEmail } })) {
      throw new ConflictException('Ya hay un usuario con ese email');
    }
    const password = input.ownerPassword ?? generatePassword();
    const passwordHash = await this.passwords.hash(password);
    const slug = await this.uniqueSlug(input.name);

    try {
      const shop = await this.prisma.$transaction(async (tx) => {
        const created = await tx.barbershop.create({
          data: {
            name: input.name,
            slug,
            businessType: input.businessType,
            address: input.address || null,
            monthlyFeeUsd: input.monthlyFeeUsd ?? null,
            paidUntil: input.paidUntil ? toDate(input.paidUntil) : null,
          },
        });
        await tx.user.create({
          data: { barbershopId: created.id, email: input.ownerEmail, name: input.ownerName, role: 'OWNER', passwordHash },
        });
        await tx.barber.create({ data: { barbershopId: created.id, name: input.professionalName ?? input.ownerName.split(' ')[0] } });
        await tx.workingHours.createMany({
          data: [1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({ barbershopId: created.id, dayOfWeek, startTime: '09:00', endTime: '20:00' })),
        });
        return created;
      });
      return { business: await this.detail(shop.id), ownerPassword: input.ownerPassword ? null : password };
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('Ya hay un usuario con ese email');
      throw error;
    }
  }

  async update(id: string, input: UpdateBusinessInput): Promise<BusinessDetail> {
    await this.getOwned(id);
    await this.prisma.barbershop.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.monthlyFeeUsd !== undefined ? { monthlyFeeUsd: input.monthlyFeeUsd } : {}),
        ...(input.paidUntil !== undefined ? { paidUntil: input.paidUntil ? toDate(input.paidUntil) : null } : {}),
        ...(input.platformNotes !== undefined ? { platformNotes: input.platformNotes || null } : {}),
      },
    });
    return this.detail(id);
  }

  /** Suspende: el panel del negocio queda bloqueado y el bot y los recordatorios se apagan. Los datos no se tocan. */
  async suspend(id: string): Promise<BusinessDetail> {
    await this.getOwned(id);
    await this.prisma.barbershop.update({ where: { id }, data: { status: 'SUSPENDED', suspendedAt: new Date() } });
    this.tenantStatus.invalidateBarbershop(id);
    return this.detail(id);
  }

  async activate(id: string): Promise<BusinessDetail> {
    await this.getOwned(id);
    await this.prisma.barbershop.update({ where: { id }, data: { status: 'ACTIVE', suspendedAt: null } });
    this.tenantStatus.invalidateBarbershop(id);
    return this.detail(id);
  }

  /**
   * Registra un pago: extiende "pagado hasta" N meses desde el vencimiento (o desde hoy si ya
   * venció) y, si estaba suspendido, lo reactiva.
   */
  async registerPayment(id: string, input: RegisterPaymentInput): Promise<BusinessDetail> {
    const shop = await this.getOwned(id);
    const now = today();
    const current = shop.paidUntil ? fromDate(shop.paidUntil) : null;
    const base = current && current >= now ? current : now;
    const paidUntil = fromDate(addMonths(toDate(base), input.months));
    await this.prisma.$transaction([
      this.prisma.platformPayment.create({
        data: { barbershopId: id, months: input.months, amountUsd: input.amountUsd ?? shop.monthlyFeeUsd, paidUntil: toDate(paidUntil), note: input.note || null },
      }),
      this.prisma.barbershop.update({
        where: { id },
        data: { paidUntil: toDate(paidUntil), status: 'ACTIVE', suspendedAt: null },
      }),
    ]);
    this.tenantStatus.invalidateBarbershop(id);
    return this.detail(id);
  }

  async connectWhatsapp(id: string, input: ConnectWhatsappInput): Promise<BusinessDetail> {
    await this.getOwned(id);
    const data = {
      phoneNumberId: input.phoneNumberId,
      displayPhone: input.displayPhone || null,
      accessTokenEncrypted: this.cipher.encrypt(input.accessToken),
    };
    try {
      await this.prisma.whatsappAccount.upsert({ where: { barbershopId: id }, create: { barbershopId: id, ...data }, update: data });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('Ese número ya está conectado a otro negocio');
      throw error;
    }
    return this.detail(id);
  }

  async setBookingFlow(id: string, input: BookingFlowInput): Promise<BusinessDetail> {
    await this.getOwned(id);
    const updated = await this.prisma.whatsappAccount.updateMany({ where: { barbershopId: id }, data: { bookingFlowId: input.bookingFlowId } });
    if (updated.count === 0) throw new BadRequestException('Primero conectá el número de WhatsApp');
    return this.detail(id);
  }

  async disconnectWhatsapp(id: string): Promise<BusinessDetail> {
    await this.getOwned(id);
    await this.prisma.whatsappAccount.deleteMany({ where: { barbershopId: id } });
    return this.detail(id);
  }

  /** Nueva contraseña temporal para el dueño (soporte: "me olvidé la contraseña"). */
  async resetOwnerPassword(id: string): Promise<{ email: string; password: string }> {
    await this.getOwned(id);
    const owner = await this.prisma.user.findFirst({ where: { barbershopId: id, role: 'OWNER' }, orderBy: { createdAt: 'asc' } });
    if (!owner) throw new NotFoundException('El negocio no tiene dueño cargado');
    const password = generatePassword();
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: owner.id }, data: { passwordHash: await this.passwords.hash(password), isActive: true } }),
      // Cierra las sesiones abiertas
      this.prisma.refreshToken.deleteMany({ where: { userId: owner.id } }),
    ]);
    return { email: owner.email, password };
  }

  private toSummary(s: ShopRow, appointmentsLast30Days: number, whatsappUsage: UsageMonth): BusinessSummary {
    const { state, daysToDue } = paymentState(s.paidUntil);
    const envSlug = this.config.get('WHATSAPP_BARBERSHOP_SLUG', { infer: true });
    const viaEnv = !s.whatsappAccount && Boolean(this.config.get('WHATSAPP_PHONE_NUMBER_ID', { infer: true })) && envSlug === s.slug;
    return {
      id: s.id,
      name: s.name,
      slug: s.slug,
      businessType: s.businessType,
      status: s.status === 'ACTIVE' ? 'ACTIVE' : 'SUSPENDED',
      suspendedAt: s.suspendedAt?.toISOString() ?? null,
      paidUntil: s.paidUntil ? fromDate(s.paidUntil) : null,
      paymentState: state,
      daysToDue,
      monthlyFeeUsd: s.monthlyFeeUsd,
      owner: s.users[0] ?? null,
      whatsapp: {
        connected: Boolean(s.whatsappAccount) || viaEnv,
        displayPhone: s.whatsappAccount?.displayPhone ?? null,
        viaEnv,
        bookingFlowId: s.whatsappAccount?.bookingFlowId ?? (viaEnv ? (this.config.get('WHATSAPP_BOOKING_FLOW_ID', { infer: true }) ?? null) : null),
      },
      stats: { customers: s._count.customers, appointmentsLast30Days },
      whatsappUsage,
      createdAt: s.createdAt.toISOString(),
    };
  }

  private async recentAppointments(ids: string[]): Promise<Map<string, number>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.appointment.groupBy({
      by: ['barbershopId'],
      where: { barbershopId: { in: ids }, createdAt: { gte: new Date(Date.now() - 30 * DAY) }, status: { not: 'CANCELLED' } },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.barbershopId, r._count._all]));
  }

  private async getOwned(id: string) {
    const shop = await this.prisma.barbershop.findUnique({ where: { id } });
    if (!shop) throw new NotFoundException('Negocio no encontrado');
    return shop;
  }

  private async uniqueSlug(name: string): Promise<string> {
    const base = slugify(name);
    for (let i = 0; i < 50; i++) {
      const slug = i === 0 ? base : `${base}-${i + 1}`;
      if (!(await this.prisma.barbershop.findUnique({ where: { slug }, select: { id: true } }))) return slug;
    }
    return `${base}-${randomBytes(3).toString('hex')}`;
  }
}
