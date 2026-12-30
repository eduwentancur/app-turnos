import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * Tarifas de Meta para destinatarios de Argentina, en USD por mensaje entregado
 * (vigentes desde el 1/10/2026). Son orientativas: Meta las cambia cada trimestre
 * y baja el precio de las plantillas con volumen. La factura real es la de Meta.
 */
export const META_PRICING = {
  market: 'Argentina',
  effectiveFrom: '2026-10-01',
  /** Respuestas del bot dentro de la conversación */
  serviceUsd: 0.026,
  /** Plantillas de utilidad (recordatorios) */
  templateUsd: 0.0299,
  /** Respuestas de servicio gratis por mes */
  freeServicePerMonth: 1000,
} as const;

export interface UsageMonth {
  /** "2026-12" */
  month: string;
  serviceMessages: number;
  templateMessages: number;
  /** Respuestas gratis que quedan este mes */
  freeServiceLeft: number;
  estimatedUsd: number;
}

export interface UsageReport {
  pricing: typeof META_PRICING;
  current: UsageMonth;
  /** Meses anteriores, del más reciente al más viejo */
  history: UsageMonth[];
}

/** Primer día del mes en UTC (Meta factura por mes calendario UTC). */
export function monthStart(at: Date = new Date()): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
}

export function estimateUsd(serviceMessages: number, templateMessages: number): number {
  const paidService = Math.max(0, serviceMessages - META_PRICING.freeServicePerMonth);
  const usd = paidService * META_PRICING.serviceUsd + templateMessages * META_PRICING.templateUsd;
  return Math.round(usd * 100) / 100;
}

export function toUsageMonth(month: Date, serviceMessages: number, templateMessages: number): UsageMonth {
  return {
    month: month.toISOString().slice(0, 7),
    serviceMessages,
    templateMessages,
    freeServiceLeft: Math.max(0, META_PRICING.freeServicePerMonth - serviceMessages),
    estimatedUsd: estimateUsd(serviceMessages, templateMessages),
  };
}

/** Cuenta los mensajes que manda el bot por negocio y mes, para estimar lo que cobra Meta. */
@Injectable()
export class WhatsappUsageService {
  private readonly logger = new Logger(WhatsappUsageService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Nunca falla: si no se puede contar, el mensaje ya se mandó igual. */
  async record(barbershopId: string, kind: 'service' | 'template', count = 1): Promise<void> {
    if (count <= 0) return;
    const field = kind === 'service' ? 'serviceMessages' : 'templateMessages';
    try {
      await this.prisma.whatsappUsage.upsert({
        where: { barbershopId_month: { barbershopId, month: monthStart() } },
        create: { barbershopId, month: monthStart(), [field]: count },
        update: { [field]: { increment: count } },
      });
    } catch (error) {
      this.logger.warn(`No se pudo contar el uso de WhatsApp de ${barbershopId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async report(barbershopId: string, months = 6): Promise<UsageReport> {
    const current = monthStart();
    const from = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() - (months - 1), 1));
    const rows = await this.prisma.whatsappUsage.findMany({
      where: { barbershopId, month: { gte: from } },
      orderBy: { month: 'desc' },
    });
    const now = rows.find((r) => r.month.getTime() === current.getTime());
    return {
      pricing: META_PRICING,
      current: toUsageMonth(current, now?.serviceMessages ?? 0, now?.templateMessages ?? 0),
      history: rows
        .filter((r) => r.month.getTime() !== current.getTime())
        .map((r) => toUsageMonth(r.month, r.serviceMessages, r.templateMessages)),
    };
  }

  /** Uso del mes actual de varios negocios (para el panel de superadmin). */
  async currentMonth(barbershopIds: string[]): Promise<Map<string, UsageMonth>> {
    const month = monthStart();
    const rows = barbershopIds.length
      ? await this.prisma.whatsappUsage.findMany({ where: { barbershopId: { in: barbershopIds }, month } })
      : [];
    const byId = new Map(rows.map((r) => [r.barbershopId, r]));
    return new Map(
      barbershopIds.map((id) => [id, toUsageMonth(month, byId.get(id)?.serviceMessages ?? 0, byId.get(id)?.templateMessages ?? 0)]),
    );
  }
}
