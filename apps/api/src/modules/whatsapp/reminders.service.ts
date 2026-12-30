import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import type { Env } from '../../config/env.validation.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { utcToLocal } from '../../common/time.js';
import { vocabularyFor } from '../../common/business-type.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { CloudApiClient } from './cloud-api.client.js';
import { WhatsappAccountResolver, type WhatsappAccount } from './whatsapp-account.resolver.js';
import { buttons, type OutgoingMessage } from './bot/messages.js';
import { firstName, relativeDay } from './bot/bot.presenter.js';
import { prefixed } from './bot/bot.types.js';
import { WhatsappUsageService } from '../../common/whatsapp-usage.js';

const HOUR = 3_600_000;
const CHECK_EVERY_MS = 5 * 60_000;

export type ReminderKind = 'first' | 'second';

/** Un recordatorio listo para enviar (también lo usa el simulador para mostrarlo). */
export interface ReminderMessage {
  appointmentId: string;
  phone: string;
  kind: ReminderKind;
  /** Parámetros de la plantilla de Meta: nombre, barbería, servicio, día, hora */
  params: [string, string, string, string, string];
  /** Mismo contenido como mensaje con botones (cuando no hay plantilla configurada) */
  fallback: OutgoingMessage;
}

const include = {
  customer: { select: { name: true, phone: true } },
  service: { select: { name: true } },
  barbershop: {
    select: {
      name: true,
      timezone: true,
      businessType: true,
      reminderFirstEnabled: true,
      reminderFirstHours: true,
      reminderSecondEnabled: true,
      reminderSecondHours: true,
    },
  },
} satisfies Prisma.AppointmentInclude;

/** Ventana máxima de búsqueda: el primer recordatorio se puede configurar hasta 72 h antes. */
const MAX_HOURS = 72;

/**
 * Recordatorios automáticos con botones "Confirmo" y "Cancelar turno". Corre cada 5 minutos.
 * Cada barbería configura dos: el primero (ej. 24 h antes) y el segundo (ej. 2 h antes),
 * y puede desactivar cualquiera.
 *
 * Reglas:
 * - Solo turnos activos (no cancelados) que todavía no empezaron.
 * - No se manda un recordatorio si el turno se reservó con menos anticipación que ese
 *   recordatorio (acaba de recibir la confirmación).
 * - Si ya es momento del segundo, el primero atrasado no se manda.
 * - En una reserva para varias personas se manda uno solo (al que reservó).
 * - Cada recordatorio se marca antes de enviarse: nunca sale dos veces.
 */
@Injectable()
export class RemindersService {
  private readonly logger = new Logger(RemindersService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly accounts: WhatsappAccountResolver,
    private readonly client: CloudApiClient,
    private readonly usage: WhatsappUsageService,
  ) {}

  @Interval('whatsapp-reminders', CHECK_EVERY_MS)
  async tick(): Promise<void> {
    if (!this.config.get('REMINDERS_ENABLED', { infer: true }) || process.env.NODE_ENV === 'test') return;
    if (this.running) return;
    this.running = true;
    try {
      const sent = await this.sendDue(new Date());
      if (sent > 0) this.logger.log(`Recordatorios enviados: ${sent}`);
    } catch (error) {
      this.logger.error('Error enviando recordatorios', error instanceof Error ? error.stack : String(error));
    } finally {
      this.running = false;
    }
  }

  /** Busca los recordatorios pendientes, los marca y los envía. Devuelve cuántos salieron. */
  async sendDue(now: Date, barbershopId?: string): Promise<number> {
    let sent = 0;
    for (const reminder of await this.claimDue(now, barbershopId)) {
      const account = await this.accounts.forBarbershop(reminder.barbershopId);
      if (!account) continue;
      if (await this.deliver(account, reminder)) sent++;
    }
    return sent;
  }

  /**
   * Toma los turnos a los que les toca recordatorio y los marca como enviados.
   * Separado del envío para poder probarlo sin WhatsApp (simulador y tests).
   */
  async claimDue(now: Date, barbershopId?: string): Promise<(ReminderMessage & { barbershopId: string })[]> {
    const result: (ReminderMessage & { barbershopId: string })[] = [];
    for (const kind of ['first', 'second'] as const) {
      const sentField = kind === 'first' ? 'reminderFirstSentAt' : 'reminderSecondSentAt';
      const enabledField = kind === 'first' ? 'reminderFirstEnabled' : 'reminderSecondEnabled';
      const rows = await this.prisma.appointment.findMany({
        where: {
          ...(barbershopId ? { barbershopId } : {}),
          status: { in: ['PENDING', 'CONFIRMED'] },
          startsAt: { gt: now, lte: new Date(now.getTime() + MAX_HOURS * HOUR) },
          [sentField]: null,
          barbershop: { [enabledField]: true, status: 'ACTIVE' },
        },
        include,
        orderBy: { startsAt: 'asc' },
        take: 500,
      });

      const seenGroups = new Set<string>();
      for (const a of rows) {
        const shop = a.barbershop;
        const hours = kind === 'first' ? shop.reminderFirstHours : shop.reminderSecondHours;
        const untilStart = a.startsAt.getTime() - now.getTime();
        if (untilStart > hours * HOUR) continue; // todavía no es momento
        if (a.groupId) {
          if (seenGroups.has(a.groupId)) continue;
          seenGroups.add(a.groupId);
        }
        const where = a.groupId ? { groupId: a.groupId, [sentField]: null } : { id: a.id, [sentField]: null };
        // Reservado con poca anticipación: ya recibió la confirmación, no hace falta recordarle
        const bookedLate = a.startsAt.getTime() - a.createdAt.getTime() < hours * HOUR;
        // Si ya es momento del segundo, el primero atrasado no tiene sentido
        const superseded = kind === 'first' && shop.reminderSecondEnabled && untilStart <= shop.reminderSecondHours * HOUR;
        // Se marca aunque no se envíe, para no volver a evaluarlo
        const claimed = await this.prisma.appointment.updateMany({ where, data: { [sentField]: now } });
        if (claimed.count === 0 || bookedLate || superseded) continue;
        result.push({ ...this.compose(a, kind, now), barbershopId: a.barbershopId });
      }
    }
    return result;
  }

  /**
   * Recordatorio manual desde el panel ("Enviar recordatorio"). No cuenta como el de 24 h / 2 h.
   * Devuelve el mensaje para poder mostrarlo (o probarlo en el simulador).
   */
  async sendNow(barbershopId: string, appointmentId: string, opts: { deliver: boolean }): Promise<{ delivered: boolean; message: OutgoingMessage }> {
    const a = await this.prisma.appointment.findFirst({ where: { id: appointmentId, barbershopId }, include });
    if (!a) throw new NotFoundException('Turno no encontrado');
    if (a.status !== 'PENDING' && a.status !== 'CONFIRMED') throw new ConflictException('El turno no está activo');
    if (a.startsAt <= new Date()) throw new BadRequestException('El turno ya pasó');

    const now = new Date();
    const soon = a.startsAt.getTime() - now.getTime() <= a.barbershop.reminderSecondHours * HOUR;
    const reminder = { ...this.compose(a, soon ? 'second' : 'first', now), barbershopId };
    if (!opts.deliver) {
      await this.rememberReminder(reminder);
      return { delivered: false, message: reminder.fallback };
    }
    const account = await this.accounts.forBarbershop(barbershopId);
    if (!account) throw new ServiceUnavailableException('WhatsApp no está configurado para este negocio');
    const delivered = await this.deliver(account, reminder);
    if (!delivered) {
      throw new ServiceUnavailableException(
        this.config.get('WHATSAPP_REMINDER_TEMPLATE', { infer: true })
          ? 'WhatsApp rechazó el envío. Revisá que la plantilla esté aprobada.'
          : 'No se pudo enviar: sin plantilla aprobada, WhatsApp solo deja escribirle a clientes que mandaron un mensaje en las últimas 24 h.',
      );
    }
    return { delivered, message: reminder.fallback };
  }

  private compose(a: Prisma.AppointmentGetPayload<{ include: typeof include }>, kind: ReminderKind, now: Date): ReminderMessage {
    const tz = a.barbershop.timezone;
    const local = utcToLocal(a.startsAt, tz);
    const today = utcToLocal(now, tz).date;
    const name = firstName(a.customer.name);
    const day = relativeDay(local.date, today);
    const params: ReminderMessage['params'] = [name, a.barbershop.name, a.service.name, day, local.time];
    const soon = a.startsAt.getTime() - now.getTime() <= 3 * HOUR;
    const intro =
      kind === 'second' && soon
        ? `¡${name}, te esperamos en un rato en ${a.barbershop.name}!`
        : `¡Hola, ${name}! Te recordamos tu turno en ${a.barbershop.name}`;
    const vocab = vocabularyFor(a.barbershop.businessType);
    const body = `${intro} ${vocab.emoji}\n\n${vocab.serviceEmoji} ${a.service.name}\n📅 ${day} a las ${local.time}\n\nSi no podés venir, avisanos con el botón de abajo.`;
    return {
      appointmentId: a.id,
      phone: a.customer.phone,
      kind,
      params,
      fallback: buttons(body, [
        { id: prefixed('REMIND_OK', a.id), title: 'Confirmo ✅' },
        { id: prefixed('REMIND_CANCEL', a.id), title: 'Cancelar turno' },
      ]),
    };
  }

  private async deliver(account: WhatsappAccount, r: ReminderMessage & { barbershopId: string }): Promise<boolean> {
    const template = this.config.get('WHATSAPP_REMINDER_TEMPLATE', { infer: true });
    try {
      if (template) {
        await this.client.sendTemplate(account, r.phone, {
          name: template,
          language: this.config.get('WHATSAPP_TEMPLATE_LANGUAGE', { infer: true }),
          bodyParams: [...r.params],
          buttonPayloads: [prefixed('REMIND_OK', r.appointmentId), prefixed('REMIND_CANCEL', r.appointmentId)],
        });
      } else {
        // Sin plantilla solo llega si el cliente escribió en las últimas 24 h (regla de Meta)
        await this.client.sendAll(account, r.phone, [r.fallback]);
      }
      await this.usage.record(r.barbershopId, template ? 'template' : 'service');
      await this.rememberReminder(r);
      const groupId = await this.groupOf(r.appointmentId);
      await this.prisma.appointment.updateMany({
        where: groupId ? { groupId } : { id: r.appointmentId },
        data: { lastReminderAt: new Date() },
      });
      return true;
    } catch (error) {
      this.logger.warn(
        `No se pudo enviar el recordatorio (${r.kind === 'first' ? 'primero' : 'segundo'}) del turno ${r.appointmentId}` +
          (template ? '' : ' (falta WHATSAPP_REMINDER_TEMPLATE: sin plantilla solo llega si el cliente escribió en las últimas 24 h)') +
          `: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  private async groupOf(id: string): Promise<string | null> {
    const a = await this.prisma.appointment.findUnique({ where: { id }, select: { groupId: true } });
    return a?.groupId ?? null;
  }

  /** Deja la conversación esperando respuesta al recordatorio ("dale" confirma, "me bajo" cancela). */
  async rememberReminder(r: ReminderMessage & { barbershopId: string }): Promise<void> {
    const context = { appointmentId: r.appointmentId } as Prisma.InputJsonValue;
    await this.prisma.whatsappConversation.upsert({
      where: { barbershopId_phone: { barbershopId: r.barbershopId, phone: r.phone } },
      update: { state: 'REMINDER', context, lastMessageAt: new Date() },
      create: { barbershopId: r.barbershopId, phone: r.phone, state: 'REMINDER', context },
    });
  }
}
