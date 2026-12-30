import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { normalizePhone } from '../../../common/phone.js';
import { vocabularyFor } from '../../../common/business-type.js';
import { isUniqueViolation } from '../../../common/prisma-errors.js';
import { BarbershopService } from '../../barbershop/barbershop.service.js';
import { CustomersService } from '../../customers/customers.service.js';
import { ServicesService } from '../../services/services.service.js';
import { ScheduleService } from '../../schedule/schedule.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { BookingFlow } from './booking.flow.js';
import { interpret, type Interpretation } from './interpreter.js';
import { utcToLocal } from '../../../common/time.js';
import { ManageFlow } from './manage.flow.js';
import { buttons, list, prependNotice, text, type IncomingMessage, type OutgoingMessage } from './messages.js';
import { duration, firstName, mapsLink, paymentText, price, weeklyHours } from './bot.presenter.js';
import {
  IDS,
  parseReply,
  type BotContext,
  type BotState,
  type FlowResult,
  type InboundEnvelope,
  type Turn,
} from './bot.types.js';

/** Pasados 30 minutos sin respuesta, el flujo en curso se descarta. */
export /** "por chat", "no se abre", "no me anda": pidió seguir sin el formulario */
const FLOW_FALLBACK_RE = /\b(por (aca|chat|mensaje)|no (se )?(me )?(abre|anda|funciona|carga|puedo|aparece|sale)|no lo veo)\b/;

const SESSION_TIMEOUT_MS = 30 * 60_000;

const GREETINGS = new Set(['hola', 'buenas', 'buen dia', 'buenos dias', 'buenas tardes', 'buenas noches', 'menu', 'inicio', 'hi', 'hello', 'volver', '0']);
const MENU_BY_NUMBER: Record<string, string> = {
  '1': IDS.menu.BOOK,
  '2': IDS.menu.MINE,
  '3': IDS.menu.RESCHEDULE,
  '4': IDS.menu.CANCEL,
  '5': IDS.menu.SERVICES,
  '6': IDS.menu.INFO,
};

/** "si", "dale", "de una", "confirmo" → yes · "no", "nop", "dejalo" → no. Solo frases cortas. */
export function yesOrNo(t: string): 'yes' | 'no' | undefined {
  if (t.split(' ').length > 6) return undefined;
  if (/^(no|nop|nope|nah|no gracias|mejor no|dejalo|dejalo asi|no no|para nada|mantener|mantenelo)\b/.test(t)) return 'no';
  if (/^(si|sii+|sip|dale|de una|ok|oka|okey|okay|listo|perfecto|confirmo|confirmar|confirmado|va|vamos|obvio|claro|joya|genial|bueno|bueno dale|si dale|si porfa|si por favor)\b/.test(t)) {
    return 'yes';
  }
  return undefined;
}

const normalizeText = (t: string) =>
  t.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[!¡?¿.,]/g, '').replace(/\s+/g, ' ');

/**
 * Cerebro del bot: descarta duplicados, recupera la conversación, decide qué hacer
 * con cada mensaje según el paso en que está el cliente y guarda el nuevo estado.
 * No sabe nada del transporte: recibe un mensaje y devuelve las respuestas.
 */
@Injectable()
export class BotService {
  private readonly logger = new Logger(BotService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly customers: CustomersService,
    private readonly barbershop: BarbershopService,
    private readonly services: ServicesService,
    private readonly schedule: ScheduleService,
    private readonly booking: BookingFlow,
    private readonly manage: ManageFlow,
  ) {}

  async handleIncoming(
    barbershopId: string,
    envelope: InboundEnvelope,
  ): Promise<{ duplicate: boolean; muted?: boolean; replies: OutgoingMessage[] }> {
    const phone = normalizePhone(envelope.phone);
    if (!phone) throw new BadRequestException('Teléfono inválido');

    // Regla de negocio #5: Meta puede reenviar el mismo mensaje; se procesa una sola vez.
    try {
      await this.prisma.whatsappProcessedMessage.create({ data: { id: envelope.messageId, barbershopId } });
    } catch (error) {
      if (isUniqueViolation(error)) return { duplicate: true, replies: [] };
      throw error;
    }

    // Bot en pausa o número silenciado: no se contesta (lo atiende el dueño)
    if (await this.barbershop.isBotMuted(barbershopId, phone)) return { duplicate: false, muted: true, replies: [] };

    const conversation = await this.prisma.whatsappConversation.findUnique({
      where: { barbershopId_phone: { barbershopId, phone } },
    });
    const customer = await this.customers.findByPhone(barbershopId, phone);
    const shop = await this.prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { businessType: true, bookingFlowEnabled: true },
    });

    let state = (conversation?.state as BotState | undefined) ?? 'IDLE';
    let ctx = (conversation?.context as BotContext | undefined) ?? {};
    let expiredNotice = false;
    // La espera de respuesta a un recordatorio no vence a los 30 min (pueden contestar horas después)
    const expires = state !== 'IDLE' && state !== 'REMINDER';
    if (conversation && expires && Date.now() - conversation.lastMessageAt.getTime() > SESSION_TIMEOUT_MS) {
      state = 'IDLE';
      ctx = {};
      expiredNotice =
        envelope.message.type === 'reply' && !/^(MENU|FLOW_DONE|REMIND_OK|REMIND_CANCEL):/.test(envelope.message.id);
    }

    const turn: Turn = {
      barbershopId,
      phone,
      profileName: envelope.profileName?.trim() || undefined,
      customer: customer ? { id: customer.id, name: customer.name } : null,
      state,
      ctx,
      vocab: vocabularyFor(shop?.businessType),
      bookingFlow: shop?.bookingFlowEnabled ? (envelope.bookingFlow ?? null) : null,
    };

    let result: FlowResult;
    try {
      result = expiredNotice
        ? await this.withPrefix('La conversación anterior expiró. Empecemos de nuevo 👇', this.menu(turn))
        : await this.route(turn, envelope.message);
    } catch (error) {
      this.logger.error(`Error del bot (${phone})`, error instanceof Error ? error.stack : String(error));
      result = { state: 'IDLE', ctx: {}, replies: [this.booking.backToMenu('Ups, algo salió mal de nuestro lado 😓 Probá de nuevo en un momento.')] };
    }

    await this.prisma.whatsappConversation.upsert({
      where: { barbershopId_phone: { barbershopId, phone } },
      update: { state: result.state, context: result.ctx as Prisma.InputJsonValue, lastMessageAt: new Date() },
      create: { barbershopId, phone, state: result.state, context: result.ctx as Prisma.InputJsonValue },
    });
    return { duplicate: false, replies: result.replies };
  }

  /** Borra el estado de una conversación (útil en el simulador). */
  async reset(barbershopId: string, rawPhone: string): Promise<void> {
    const phone = normalizePhone(rawPhone);
    if (phone) await this.prisma.whatsappConversation.deleteMany({ where: { barbershopId, phone } });
  }

  private async route(turn: Turn, message: IncomingMessage): Promise<FlowResult> {
    // Texto libre (escrito o transcripto de un audio)
    if (message.type === 'text') {
      const result = await this.handleText(turn, message.text);
      const answered = result.replies.length > 0;
      return message.fromAudio && answered ? this.withPrefix(`🎧 Entendí: "${message.text.trim()}"`, Promise.resolve(result)) : result;
    }

    const { prefix, value } = parseReply(message.id);
    if (prefix === 'MENU') return this.menuOption(turn, message.id);
    // Botones de los recordatorios: valen siempre, aunque esté en otro paso
    if (prefix === 'REMIND_OK') return this.manage.confirmAttendance(turn, value);
    if (prefix === 'REMIND_CANCEL') return this.manage.cancelFromReminder(turn, value);
    // Terminó el formulario de reserva: el turno ya está creado, se manda la confirmación
    if (prefix === 'FLOW_DONE') return this.booking.onFlowDone(turn, value);

    const expected: Partial<Record<BotState, string[]>> = {
      ASK_NAME: [IDS.useProfileName],
      PICK_SERVICE: ['SVC', 'PARTY'],
      PICK_BARBER: ['BRB'],
      PICK_DAY: ['DAY'],
      PICK_SLOT: ['SLOT', 'MORE'],
      CONFIRM: [IDS.confirm, IDS.changeSlot, IDS.abort],
      PICK_APPOINTMENT: ['APPT'],
      CONFIRM_CANCEL: [IDS.cancelYes, IDS.cancelNo],
      ASK_PARTY: ['PARTY'],
      ASK_GUEST_SERVICE: ['SVC'],
      CONFIRM_SCOPE: [IDS.scopeAll, IDS.scopeOne, IDS.cancelNo],
    };
    // Los IDs fijos (ej. NAME:PROFILE) se comparan completos; los dinámicos (SVC:<id>) por prefijo
    const key = expected[turn.state]?.includes(message.id) ? message.id : prefix;
    if (!expected[turn.state]?.includes(key)) {
      // Respuesta a un mensaje viejo (otra lista, otro paso)
      const current = turn.state === 'IDLE' ? this.menu(turn) : this.repeat(turn);
      return this.withPrefix('Esa opción es de un mensaje anterior. Seguimos desde acá 👇', current);
    }

    switch (key) {
      case IDS.useProfileName:
        return this.booking.onName(turn, { useProfile: true });
      case 'SVC':
        return turn.state === 'ASK_GUEST_SERVICE' ? this.booking.onGuestService(turn, value) : this.booking.onService(turn, value);
      case 'PARTY':
        return this.booking.onParty(turn, Number(value));
      case IDS.scopeAll:
        return this.manage.onScope(turn, 'all');
      case IDS.scopeOne:
        return this.manage.onScope(turn, 'one');
      case 'BRB':
        return this.booking.onBarber(turn, value === 'ANY' ? null : value);
      case 'DAY':
        return this.booking.onDay(turn, value);
      case 'SLOT':
        return this.booking.onSlot(turn, value);
      case 'MORE':
        return this.booking.onMore(turn, Number(value));
      case IDS.confirm:
        return this.booking.onConfirm(turn);
      case IDS.changeSlot:
        return this.booking.onChangeSlot(turn);
      case IDS.abort:
        return this.booking.onAbort(turn);
      case 'APPT':
        return this.manage.onAppointment(turn, value);
      case IDS.cancelYes:
        return this.manage.onCancelYes(turn);
      default:
        return this.manage.onCancelNo();
    }
  }

  private async handleText(turn: Turn, raw: string): Promise<FlowResult> {
    const t = normalizeText(raw);

    // Respuesta escrita a un recordatorio: "dale", "confirmo", "ahí estoy" / "no", "me bajo"
    if (turn.state === 'REMINDER' && turn.ctx.appointmentId) {
      const id = turn.ctx.appointmentId;
      const answer = yesOrNo(t);
      if (answer === 'yes' || /^(si )?(voy|ahi (estoy|estare|voy)|alla voy|cuenten conmigo|confirm\w*)\b/.test(t)) {
        return this.manage.confirmAttendance(turn, id);
      }
      const wish = await this.understand(turn.barbershopId, raw);
      if (answer === 'no' || wish.intent === 'cancel') return this.manage.cancelFromReminder(turn, id);
      // Cualquier otra cosa se atiende como un mensaje normal
      turn = { ...turn, state: 'IDLE', ctx: {} };
    }
    if (GREETINGS.has(t)) return this.menu(turn);
    if (turn.state === 'IDLE' && MENU_BY_NUMBER[t]) return this.menuOption(turn, MENU_BY_NUMBER[t]);
    if (turn.state === 'ASK_NAME') return this.booking.onName(turn, { text: raw });
    if (turn.state === 'ASK_GUEST_NAME') return this.booking.onGuestName(turn, raw);
    if (turn.state === 'ASK_PARTY') {
      if (/^(1|uno|solo yo|solo para mi|solo mio|para mi|yo)$/.test(t)) return this.booking.onParty(turn, 1);
      const n = (await this.understand(turn.barbershopId, raw)).partySize ?? (/^[23]$/.test(t) ? Number(t) : undefined);
      if (n) return this.booking.onParty(turn, n);
    }

    // Respuestas escritas a una pregunta de sí/no ("dale", "sí, cancelalo", "no, dejalo")
    const answer = yesOrNo(t);
    if (turn.state === 'CONFIRM_CANCEL') {
      const confirmsCancel = answer === 'yes' || (!answer && /^(si )?(cancel|baja|sacal|borral|anul)\w*$/.test(t));
      if (confirmsCancel) return this.manage.onCancelYes(turn);
      if (answer === 'no') return this.manage.onCancelNo();
    }
    if (turn.state === 'CONFIRM' && answer === 'yes') return this.booking.onConfirm(turn);

    const wish = await this.understand(turn.barbershopId, raw);
    const hasDetails = Boolean(wish.serviceId || wish.date || wish.time || wish.period);
    const inBooking = ['PICK_SERVICE', 'PICK_BARBER', 'PICK_DAY', 'PICK_SLOT', 'CONFIRM', 'ASK_PARTY', 'ASK_GUEST_SERVICE'].includes(
      turn.state,
    );

    // "no puedo el viernes, mejor el sábado" en medio de una reserva es un ajuste, no una cancelación
    const adjusting = !wish.intent || wish.intent === 'book' || wish.intent === 'reschedule' || wish.intent === 'cancel';
    // En medio de una reserva: "mejor el viernes", "a las 6", "corte y barba"
    if (inBooking && hasDetails && adjusting) {
      const ctx = { ...turn.ctx };
      if (wish.partySize && ctx.mode === 'book' && !ctx.guests?.length) {
        ctx.partySize = wish.partySize;
        ctx.guests = [];
      }
      if (wish.serviceId && ctx.mode !== 'reschedule' && wish.serviceId !== ctx.serviceId) {
        ctx.serviceId = wish.serviceId;
        ctx.barberId = undefined;
      }
      const pref = {
        date: wish.date ?? (wish.time || wish.period ? ctx.date : undefined),
        time: wish.time,
        period: wish.period,
      };
      return this.booking.advance(turn, {
        ...ctx,
        slotStart: undefined,
        ...(pref.date ? { pref } : {}),
      });
    }

    // Mandó el formulario pero escribe: si no lo pudo abrir (WhatsApp Web, versión vieja) sigue por chat
    if (turn.state === 'FLOW_SENT' && (FLOW_FALLBACK_RE.test(t) || wish.intent === 'book' || hasDetails)) {
      return this.booking.start({ ...turn, state: 'IDLE', ctx: {}, bookingFlow: null }, wish);
    }

    switch (wish.intent) {
      case 'book':
        return this.bookOrOfferFlow(turn, wish);
      case 'reschedule':
        return this.manage.start({ ...turn, state: 'IDLE', ctx: {} }, 'reschedule', hasDetails ? { date: wish.date, time: wish.time, period: wish.period } : undefined);
      case 'cancel':
        // "cancelá" mientras arma una reserva = dejar esa reserva
        if (inBooking) return this.booking.onAbort(turn);
        // "me bajo del viernes": si tiene varios turnos, apunta al de ese día
        return this.manage.start({ ...turn, state: 'IDLE', ctx: {} }, 'cancel', wish.date ? { date: wish.date, time: wish.time } : undefined);
      case 'mine':
        return this.menuOption(turn, IDS.menu.MINE);
      case 'services':
        return this.menuOption(turn, IDS.menu.SERVICES);
      case 'info':
        return this.menuOption(turn, IDS.menu.INFO);
      case 'pay':
        return this.menuOption(turn, IDS.menu.PAY);
      case 'greeting':
        return this.menu(turn);
    }

    // Fuera de una reserva, un mensaje que no es de turnos ("vamos al fútbol hoy") no se contesta:
    // seguramente es una charla personal y la responde el dueño.
    if (turn.state === 'IDLE' || turn.state === 'FLOW_SENT') return { state: turn.state, ctx: turn.ctx, replies: [] };
    const hint =
      'Uh, no te caché 🤔 Tocá una opción, o escribime (o mandame un audio) algo tipo: "quiero un corte mañana a las 17".';
    return this.withPrefix(hint, this.repeat(turn));
  }

  private async understand(barbershopId: string, text: string): Promise<Interpretation> {
    const [shop, services] = await Promise.all([
      this.prisma.barbershop.findUnique({ where: { id: barbershopId }, select: { timezone: true } }),
      this.services.list(barbershopId, { includeInactive: false }),
    ]);
    const today = utcToLocal(new Date(), shop?.timezone ?? 'America/Argentina/Buenos_Aires').date;
    return interpret(text, { today, services });
  }

  /**
   * "Reservar turno": con formulario de WhatsApp (un mensaje y el cliente elige todo ahí) o por chat.
   * Si ya dijo qué quiere ("corte mañana a las 5") o para varias personas, sigue por chat, que lo resuelve directo.
   * Si ya se le mandó el formulario y vuelve a pedir turno, probablemente no lo pudo abrir: va por chat.
   */
  private bookOrOfferFlow(turn: Turn, wish: Interpretation): Promise<FlowResult> {
    const fresh: Turn = { ...turn, state: 'IDLE', ctx: {} };
    const hasDetails = Boolean(wish.serviceId || wish.date || wish.time || wish.period || (wish.partySize ?? 1) > 1);
    if (turn.bookingFlow && !hasDetails && turn.state !== 'FLOW_SENT') return Promise.resolve(this.booking.offerFlow(fresh));
    return this.booking.start(turn.state === 'FLOW_SENT' ? { ...fresh, bookingFlow: null } : fresh, wish);
  }

  private async menuOption(turn: Turn, id: string): Promise<FlowResult> {
    const fresh: Turn = { ...turn, state: 'IDLE', ctx: {} };
    switch (id) {
      case IDS.menu.BOOK:
        return this.bookOrOfferFlow(turn, {});
      case IDS.menu.MINE:
        return this.manage.myAppointments(fresh);
      case IDS.menu.RESCHEDULE:
        return this.manage.start(fresh, 'reschedule');
      case IDS.menu.CANCEL:
        return this.manage.start(fresh, 'cancel');
      case IDS.menu.SERVICES:
        return this.servicesInfo(fresh);
      case IDS.menu.INFO:
        return this.locationInfo(fresh);
      case IDS.menu.PAY:
        return this.paymentInfo(fresh);
      default:
        return this.menu(fresh);
    }
  }

  private async menu(turn: Turn): Promise<FlowResult> {
    const shop = await this.prisma.barbershop.findUnique({
      where: { id: turn.barbershopId },
      select: { name: true, paymentAlias: true },
    });
    const name = turn.customer?.name ?? turn.profileName;
    const body = `¡Buenas${name ? `, ${firstName(name)}` : ''}! 👋 Te habla el asistente de ${shop?.name ?? turn.vocab.place} ${turn.vocab.emoji}\n¿Qué andás necesitando?`;
    return {
      state: 'IDLE',
      ctx: {},
      replies: [
        list(
          body,
          'Ver opciones',
          [
            {
              rows: [
                { id: IDS.menu.BOOK, title: 'Reservar turno', description: 'Elegí servicio, día y horario' },
                { id: IDS.menu.MINE, title: 'Mis turnos', description: 'Consultá tus próximos turnos' },
                { id: IDS.menu.RESCHEDULE, title: 'Cambiar un turno', description: 'Pasalo a otro día u horario' },
                { id: IDS.menu.CANCEL, title: 'Cancelar un turno' },
                { id: IDS.menu.SERVICES, title: 'Servicios y precios' },
                { id: IDS.menu.INFO, title: 'Ubicación y horarios' },
                ...(shop?.paymentAlias ? [{ id: IDS.menu.PAY, title: 'Alias para pagar', description: 'Seña o pago por transferencia' }] : []),
              ],
            },
          ],
          'Escribí "menú" para volver acá',
        ),
      ],
    };
  }

  private async servicesInfo(turn: Turn): Promise<FlowResult> {
    const active = await this.services.list(turn.barbershopId, { includeInactive: false });
    const lines = active.map((s) => `• ${s.name} — ${price(s.price)} (${duration(s.durationMinutes)})`);
    const body = active.length ? `${turn.vocab.emoji} Servicios y precios:\n\n${lines.join('\n')}` : 'Todavía no hay servicios cargados.';
    return {
      state: 'IDLE',
      ctx: {},
      replies: [
        buttons(body, [
          { id: IDS.menu.BOOK, title: 'Reservar turno' },
          { id: IDS.menu.HOME, title: 'Menú principal' },
        ]),
      ],
    };
  }

  private async locationInfo(turn: Turn): Promise<FlowResult> {
    const [shop, week] = await Promise.all([
      this.prisma.barbershop.findUnique({ where: { id: turn.barbershopId }, select: { name: true, address: true, phone: true } }),
      this.schedule.getWeek(turn.barbershopId),
    ]);
    const parts = [`📍 ${shop?.name}`];
    if (shop?.address) parts.push(`${shop.address}\n${mapsLink(shop.address)}`);
    parts.push(`🕒 Horarios de atención:\n${weeklyHours(week.days)}`);
    return {
      state: 'IDLE',
      ctx: {},
      replies: [
        text(parts.join('\n\n')),
        buttons('¿Querés reservar?', [
          { id: IDS.menu.BOOK, title: 'Reservar turno' },
          { id: IDS.menu.HOME, title: 'Menú principal' },
        ]),
      ],
    };
  }

  private async paymentInfo(turn: Turn): Promise<FlowResult> {
    const shop = await this.prisma.barbershop.findUnique({
      where: { id: turn.barbershopId },
      select: { paymentAlias: true, paymentHolder: true },
    });
    const body = shop?.paymentAlias
      ? paymentText(shop.paymentAlias, shop.paymentHolder)
      : `El pago se hace en el local, después de la atención ${turn.vocab.emoji}`;
    return {
      state: 'IDLE',
      ctx: {},
      replies: [
        buttons(body, [
          { id: IDS.menu.BOOK, title: 'Reservar turno' },
          { id: IDS.menu.HOME, title: 'Menú principal' },
        ]),
      ],
    };
  }

  private repeat(turn: Turn): Promise<FlowResult> {
    if (turn.state === 'FLOW_SENT') return this.menu({ ...turn, state: 'IDLE', ctx: {} });
    return turn.state === 'PICK_APPOINTMENT' || turn.state === 'CONFIRM_CANCEL' || turn.state === 'CONFIRM_SCOPE'
      ? this.manage.repeat(turn)
      : this.booking.repeat(turn);
  }

  private async withPrefix(notice: string, result: Promise<FlowResult>): Promise<FlowResult> {
    const r = await result;
    return { ...r, replies: prependNotice(notice, r.replies) };
  }
}
