import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AvailabilityService } from '../../availability/availability.service.js';
import { AppointmentsService } from '../../appointments/appointments.service.js';
import { ServicesService } from '../../services/services.service.js';
import { buttons, flow, list, prependNotice, text, LIMITS, type ListRow, type OutgoingMessage } from './messages.js';
import { normalizePhone } from '../../../common/phone.js';
import type { AppointmentResponse } from '../../appointments/appointments.types.js';
import { FlowTokenService } from '../flows/flow-token.js';
import { capitalize } from '../../../common/business-type.js';
import { duration, firstName, longDate, price, shortDate, paymentText } from './bot.presenter.js';
import { IDS, prefixed, type BotContext, type FlowResult, type Turn } from './bot.types.js';
import type { Interpretation } from './interpreter.js';

const DAYS_TO_SEARCH = 21;
const MAX_NAME = 60;

/**
 * Flujo de reserva y de reprogramación:
 * nombre (si es cliente nuevo) → servicio → barbero (si hay más de uno) → día → horario → confirmar.
 * Reprogramar reutiliza día → horario → confirmar con ctx.mode = 'reschedule'.
 */
@Injectable()
export class BookingFlow {
  constructor(
    private readonly prisma: PrismaService,
    private readonly services: ServicesService,
    private readonly availability: AvailabilityService,
    private readonly appointments: AppointmentsService,
    private readonly flowTokens: FlowTokenService,
  ) {}

  /** Punto de entrada de "Reservar turno" (con lo que haya entendido de un texto o audio). */
  async start(turn: Turn, wish: Interpretation = {}): Promise<FlowResult> {
    const ctx: BotContext = {
      mode: 'book',
      ...(wish.serviceId ? { serviceId: wish.serviceId } : {}),
      ...(wish.partySize ? { partySize: wish.partySize, guests: [] } : {}),
      ...(wish.date || wish.time || wish.period ? { pref: { date: wish.date, time: wish.time, period: wish.period } } : {}),
    };
    if (turn.customer) return this.advance(turn, { ...ctx, customerName: turn.customer.name });

    const body = '¡De una! ¿A nombre de quién te anoto?\nPasame tu nombre y apellido.';
    const replies: OutgoingMessage[] = turn.profileName
      ? [buttons(body, [{ id: IDS.useProfileName, title: `Usar "${firstName(turn.profileName)}"` }])]
      : [text(body)];
    return { state: 'ASK_NAME', ctx, replies };
  }

  async onName(turn: Turn, input: { text?: string; useProfile?: boolean }): Promise<FlowResult> {
    const raw = input.useProfile ? turn.profileName : input.text;
    const name = raw?.trim().replace(/\s+/g, ' ');
    if (!name || name.length < 2 || name.length > MAX_NAME || !/\p{L}/u.test(name)) {
      return { state: 'ASK_NAME', ctx: turn.ctx, replies: [text('No te caché el nombre 🤔 Mandámelo de nuevo, tipo: Juan Pérez')] };
    }
    return this.advance(turn, { ...turn.ctx, customerName: name });
  }

  /**
   * Avanza al primer dato que falta: servicio → barbero → día → horario → confirmar.
   * Usa lo que el cliente ya dijo (ctx.serviceId, ctx.pref) para saltear pasos.
   */
  async advance(turn: Turn, ctx: BotContext): Promise<FlowResult> {
    if (!ctx.serviceId) return this.askService(turn, ctx);
    if (ctx.mode === 'book') {
      // Si ya pidió día/hora en texto o audio sin mencionar a nadie más, se asume que es para él
      if (ctx.partySize === undefined && ctx.pref?.date) ctx = { ...ctx, partySize: 1, guests: [] };
      if (ctx.partySize === undefined) return this.askParty(ctx);
      const guests = ctx.guests ?? [];
      const missing = guests.findIndex((g) => !g.serviceId);
      if (missing !== -1) return this.askGuestService(turn, ctx, missing);
      if (guests.length < ctx.partySize - 1) return this.askGuestName(ctx);
    }
    if (ctx.barberId === undefined) return this.onService(turn, ctx.serviceId!, ctx);
    return this.afterBarber(turn, ctx);
  }

  // ---------- Varias personas ----------

  askParty(ctx: BotContext): FlowResult {
    return {
      state: 'ASK_PARTY',
      ctx,
      replies: [
        buttons('¿El turno es solo para vos o para más personas? (ej. vos y tu hijo, uno después del otro)', [
          { id: prefixed('PARTY', 1), title: 'Solo yo' },
          { id: prefixed('PARTY', 2), title: '2 personas' },
          { id: prefixed('PARTY', 3), title: '3 personas' },
        ]),
      ],
    };
  }

  async onParty(turn: Turn, size: number): Promise<FlowResult> {
    const partySize = Math.min(Math.max(Math.trunc(size) || 1, 1), 3);
    return this.advance(turn, { ...turn.ctx, partySize, guests: [] });
  }

  askGuestName(ctx: BotContext): FlowResult {
    const n = (ctx.guests?.length ?? 0) + 2;
    return { state: 'ASK_GUEST_NAME', ctx, replies: [text(`¿Cómo se llama la persona ${n}? (ej. Tomás)`)] };
  }

  async onGuestName(turn: Turn, raw: string): Promise<FlowResult> {
    const name = raw.trim().replace(/\s+/g, ' ');
    if (name.length < 2 || name.length > MAX_NAME || !/\p{L}/u.test(name)) {
      return { state: 'ASK_GUEST_NAME', ctx: turn.ctx, replies: [text('No entendí el nombre 🤔 Escribilo de nuevo, por ejemplo: Tomás')] };
    }
    const guests = [...(turn.ctx.guests ?? []), { name }];
    return this.askGuestService(turn, { ...turn.ctx, guests }, guests.length - 1);
  }

  async askGuestService(turn: Turn, ctx: BotContext, index: number): Promise<FlowResult> {
    const active = await this.services.list(turn.barbershopId, { includeInactive: false });
    const rows: ListRow[] = active.slice(0, LIMITS.rowsPerList).map((s) => ({
      id: prefixed('SVC', s.id),
      title: s.name,
      description: `${price(s.price)} · ${duration(s.durationMinutes)}`,
    }));
    const name = ctx.guests?.[index]?.name ?? 'la otra persona';
    return { state: 'ASK_GUEST_SERVICE', ctx, replies: [list(`¿Qué servicio para ${name}?`, 'Ver servicios', [{ rows }])] };
  }

  async onGuestService(turn: Turn, serviceId: string): Promise<FlowResult> {
    const active = await this.services.list(turn.barbershopId, { includeInactive: false });
    const guests = [...(turn.ctx.guests ?? [])];
    const index = guests.findIndex((g) => !g.serviceId);
    if (index === -1 || !active.some((s) => s.id === serviceId)) return this.advance(turn, turn.ctx);
    guests[index] = { ...guests[index], serviceId };
    return this.advance(turn, { ...turn.ctx, guests, barberId: undefined });
  }

  /** Servicios que van después del primero (acompañantes), para calcular horarios donde entran todos. */
  private extraServices(ctx: BotContext): string[] {
    return (ctx.guests ?? []).map((g) => g.serviceId).filter((id): id is string => Boolean(id));
  }

  /** Con servicio y barbero definidos: aplica el día / hora pedidos o pregunta. */
  private async afterBarber(turn: Turn, ctx: BotContext): Promise<FlowResult> {
    const { pref, ...rest } = ctx;
    if (!pref?.date) return this.askDay(turn, rest);

    const withDate: BotContext = { ...rest, date: pref.date, page: 0 };
    const day = await this.dayAvailability(turn.barbershopId, withDate);
    if (!day || day.totalSlots === 0) {
      return this.withNotice(`El ${shortDate(pref.date)} no hay horarios disponibles 😕 Elegí otro día:`, await this.askDay(turn, rest));
    }
    if (pref.time) {
      const slot = day.periods.flatMap((p) => p.slots).find((s) => s.localTime === pref.time);
      if (slot) return this.onSlot(turn, slot.start, withDate);
      return this.withNotice(
        `A las ${pref.time} no hay lugar el ${shortDate(pref.date)}. Estos son los horarios libres más cercanos:`,
        await this.askSlot(turn, withDate, { time: pref.time }),
      );
    }
    if (pref.period) {
      const has = day.periods.some((p) => p.key === pref.period);
      const label = { MORNING: 'a la mañana', AFTERNOON: 'a la tarde', EVENING: 'a la noche' }[pref.period];
      const result = await this.askSlot(turn, withDate, { period: pref.period });
      return has ? result : this.withNotice(`El ${shortDate(pref.date)} no quedan horarios ${label}. Te muestro los del día:`, result);
    }
    return this.askSlot(turn, withDate);
  }

  async askService(turn: Turn, ctx: BotContext): Promise<FlowResult> {
    const active = await this.services.list(turn.barbershopId, { includeInactive: false });
    if (active.length === 0) {
      return { state: 'IDLE', ctx: {}, replies: [this.backToMenu('Por ahora no hay servicios disponibles para reservar 😕')] };
    }
    const rows: ListRow[] = active.slice(0, LIMITS.rowsPerList).map((s) => ({
      id: prefixed('SVC', s.id),
      title: s.name,
      description: `${price(s.price)} · ${duration(s.durationMinutes)}`,
    }));
    const greeting = ctx.partySize && ctx.partySize > 1
      ? 'Dale, primero vos. '
      : ctx.customerName ? `Joya, ${firstName(ctx.customerName)}. ` : '';
    // "¿Son más?" va dentro de la misma lista en vez de una pregunta aparte (un mensaje menos por turno)
    const partyRows: ListRow[] = [
      { id: prefixed('PARTY', 2), title: '👥 Somos 2', description: 'Ej. vos y tu hijo, uno después del otro' },
      { id: prefixed('PARTY', 3), title: '👥 Somos 3', description: 'Turnos seguidos para los tres' },
    ];
    const withParty = ctx.mode === 'book' && ctx.partySize === undefined && rows.length + partyRows.length <= LIMITS.rowsPerList;
    return {
      state: 'PICK_SERVICE',
      ctx: withParty ? { ...ctx, partyInList: true } : ctx,
      replies: [
        list(
          `${greeting}¿Qué te hacemos?`,
          'Ver servicios',
          withParty ? [{ title: 'Servicios', rows }, { title: '¿Vienen más?', rows: partyRows }] : [{ rows }],
        ),
      ],
    };
  }

  async onService(turn: Turn, serviceId: string, base: BotContext = turn.ctx): Promise<FlowResult> {
    const active = await this.services.list(turn.barbershopId, { includeInactive: false });
    if (!active.some((s) => s.id === serviceId)) {
      return this.withNotice('Ese servicio ya no está disponible.', await this.askService(turn, { ...base, serviceId: undefined }));
    }
    let ctx: BotContext = { ...base, serviceId, barberId: null };
    if (ctx.mode === 'book' && ctx.partySize === undefined && ctx.partyInList) ctx = { ...ctx, partySize: 1, guests: [] };
    // Eligió "Somos 2/3" en la lista y después su servicio: faltan los datos de los acompañantes
    if (ctx.mode === 'book' && ctx.partySize !== undefined && (ctx.guests?.length ?? 0) < ctx.partySize - 1) {
      return this.advance(turn, { ...ctx, barberId: undefined });
    }
    if (ctx.mode === 'book' && ctx.partySize === undefined) return this.askParty({ ...ctx, barberId: undefined });
    const barbers = await this.barbersFor(turn.barbershopId, [serviceId, ...this.extraServices(ctx)]);
    if (barbers.length <= 1) return this.afterBarber(turn, ctx);

    const rows: ListRow[] = [
      { id: IDS.anyBarber, title: 'Cualquiera', description: 'El primero disponible' },
      ...barbers.slice(0, LIMITS.rowsPerList - 1).map((b) => ({ id: prefixed('BRB', b.id), title: b.name })),
    ];
    return {
      state: 'PICK_BARBER',
      ctx: { ...ctx, barberId: undefined },
      replies: [list('¿Con quién te querés atender?', `Ver ${turn.vocab.professionals}`.slice(0, 20), [{ rows }])],
    };
  }

  async onBarber(turn: Turn, barberId: string | null): Promise<FlowResult> {
    if (barberId) {
      const ok = (await this.barbersFor(turn.barbershopId, [turn.ctx.serviceId!, ...this.extraServices(turn.ctx)])).some(
        (b) => b.id === barberId,
      );
      if (!ok) return this.withNotice(`Ese ${turn.vocab.professional} no está disponible.`, await this.onService(turn, turn.ctx.serviceId!));
    }
    return this.afterBarber(turn, { ...turn.ctx, barberId });
  }

  async askDay(turn: Turn, ctx: BotContext): Promise<FlowResult> {
    const summary = await this.availability.getDays(turn.barbershopId, {
      serviceId: ctx.serviceId!,
      days: DAYS_TO_SEARCH,
      barberId: ctx.barberId ?? undefined,
      extraServiceIds: this.extraServices(ctx),
      ignoreAppointmentIds: ctx.ignoreIds,
    });
    const days = summary.days.filter((d) => d.availableSlots > 0).slice(0, LIMITS.rowsPerList);
    if (days.length === 0) {
      return {
        state: 'IDLE',
        ctx: {},
        replies: [
          this.backToMenu(
            ctx.guests?.length
              ? 'No encontré horarios en los próximos días donde entren todos seguidos 😕'
              : `No hay horarios disponibles para ${summary.service.name} en los próximos días 😕`,
          ),
        ],
      };
    }
    const rows = days.map((d) => ({
      id: prefixed('DAY', d.date),
      title: shortDate(d.date),
      description: `${d.availableSlots} horario${d.availableSlots === 1 ? '' : 's'} libre${d.availableSlots === 1 ? '' : 's'}`,
    }));
    const intro =
      ctx.mode === 'reschedule'
        ? `¿Para qué día querés cambiar ${ctx.scope === 'all' ? 'los turnos' : 'el turno'}?`
        : ctx.guests?.length
          ? `Busco horarios para ${ctx.guests.length + 1} personas seguidas.\n¿Qué día les queda bien?`
          : `${summary.service.name} (${duration(summary.service.durationMinutes)}, ${price(summary.service.price)}).\n¿Qué día te viene bien?`;
    return { state: 'PICK_DAY', ctx: { ...ctx, date: undefined, page: 0 }, replies: [list(intro, 'Ver días', [{ rows }])] };
  }

  async onDay(turn: Turn, date: string): Promise<FlowResult> {
    return this.askSlot(turn, { ...turn.ctx, date, page: 0 });
  }

  async askSlot(
    turn: Turn,
    ctx: BotContext,
    focus?: { time?: string; period?: 'MORNING' | 'AFTERNOON' | 'EVENING' },
  ): Promise<FlowResult> {
    const day = await this.dayAvailability(turn.barbershopId, ctx);
    if (!day || day.totalSlots === 0) {
      return this.withNotice('Ese día ya no quedan horarios. Elegí otro 🙏', await this.askDay(turn, ctx));
    }

    // Paginado como exige WhatsApp: 10 filas como máximo; si hay más, 9 + "Ver más horarios"
    const flat = day.periods.flatMap((p) => p.slots.map((s) => ({ period: p.label, slot: s })));
    const perPage = flat.length <= LIMITS.rowsPerList ? LIMITS.rowsPerList : LIMITS.rowsPerList - 1;
    const pages = Math.ceil(flat.length / perPage);
    let page = Math.min(ctx.page ?? 0, pages - 1);
    if (focus) {
      // Página donde está el horario más cercano al pedido (o el primero de la franja)
      const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
      let index = 0;
      if (focus.time) {
        const target = toMin(focus.time);
        index = flat.reduce((best, x, i) => (Math.abs(toMin(x.slot.localTime) - target) < Math.abs(toMin(flat[best].slot.localTime) - target) ? i : best), 0);
      } else if (focus.period) {
        const key = day.periods.find((p) => p.key === focus.period)?.label;
        index = Math.max(0, flat.findIndex((x) => x.period === key));
      }
      page = Math.floor(index / perPage);
    }
    const items = flat.slice(page * perPage, page * perPage + perPage);

    const sections: { title: string; rows: ListRow[] }[] = [];
    for (const { period, slot } of items) {
      if (sections.at(-1)?.title !== period) sections.push({ title: period, rows: [] });
      sections.at(-1)!.rows.push({ id: prefixed('SLOT', slot.start), title: slot.localTime });
    }
    if (page < pages - 1) {
      sections.at(-1)!.rows.push({ id: prefixed('MORE', page + 1), title: 'Ver más horarios ›' });
    }

    const body = `Elegí la hora para el ${shortDate(day.date)} ${turn.vocab.emoji}`;
    return {
      state: 'PICK_SLOT',
      ctx: { ...ctx, page },
      replies: [list(body, 'Ver horarios', sections, pages > 1 ? `Página ${page + 1} de ${pages}` : undefined)],
    };
  }

  async onMore(turn: Turn, page: number): Promise<FlowResult> {
    return this.askSlot(turn, { ...turn.ctx, page });
  }

  async onSlot(turn: Turn, slotStart: string, base: BotContext = turn.ctx): Promise<FlowResult> {
    const day = await this.dayAvailability(turn.barbershopId, base);
    const slot = day?.periods.flatMap((p) => p.slots).find((s) => s.start === slotStart);
    if (!slot) {
      return this.withNotice('Ese horario ya no está disponible 😕', await this.askSlot(turn, base));
    }
    return this.askConfirm(turn, {
      ...base,
      slotStart,
      slotTime: slot.localTime,
      slotBarberId: base.barberId ?? slot.barberIds[0],
    });
  }

  async askConfirm(turn: Turn, ctx: BotContext): Promise<FlowResult> {
    if (ctx.guests?.length) return this.askGroupConfirm(turn, ctx);
    const [service, barber] = await Promise.all([
      this.prisma.service.findUnique({ where: { id: ctx.serviceId! }, select: { name: true, price: true } }),
      ctx.slotBarberId
        ? this.prisma.barber.findUnique({ where: { id: ctx.slotBarberId }, select: { name: true } })
        : null,
    ]);
    const time = ctx.slotTime;

    if (ctx.mode === 'reschedule') {
      const current = await this.appointments.findOne(turn.barbershopId, ctx.appointmentId!);
      const body =
        `Vas a cambiar tu turno de ${service?.name}:\n\n` +
        `Antes: ${shortDate(current.localDate)} ${current.localStart}\n` +
        `Ahora: ${shortDate(ctx.date!)} ${time}`;
      return {
        state: 'CONFIRM',
        ctx,
        replies: [
          buttons(body, [
            { id: IDS.confirm, title: '✅ Confirmar cambio' },
            { id: IDS.changeSlot, title: '🔄 Otro horario' },
            { id: IDS.abort, title: '✖ Dejarlo como está' },
          ]),
        ],
      };
    }

    const body =
      `Fijate si está todo bien 👇\n\n` +
      `Servicio: ${service?.name}\n` +
      `Fecha: ${longDate(ctx.date!)}\n` +
      `Hora: ${time}\n` +
      (barber ? `${capitalize(turn.vocab.professional)}: ${barber.name}\n` : '') +
      `Precio: ${price(Number(service?.price ?? 0))}`;
    return {
      state: 'CONFIRM',
      ctx,
      replies: [
        buttons(body, [
          { id: IDS.confirm, title: '✅ Confirmar' },
          { id: IDS.changeSlot, title: '🔄 Cambiar horario' },
          { id: IDS.abort, title: '✖ Cancelar' },
        ]),
      ],
    };
  }

  /** Resumen de un turno para varias personas: horario de cada uno, uno detrás del otro. */
  private async askGroupConfirm(turn: Turn, ctx: BotContext): Promise<FlowResult> {
    const people = [
      { name: ctx.customerName ?? turn.customer?.name ?? 'Vos', serviceId: ctx.serviceId! },
      ...(ctx.guests ?? []).map((g) => ({ name: g.name, serviceId: g.serviceId! })),
    ];
    const services = await this.prisma.service.findMany({
      where: { id: { in: people.map((p) => p.serviceId) } },
      select: { id: true, name: true, durationMinutes: true, price: true },
    });
    const byId = new Map(services.map((s) => [s.id, s]));
    const barber = ctx.slotBarberId
      ? await this.prisma.barber.findUnique({ where: { id: ctx.slotBarberId }, select: { name: true } })
      : null;

    let minutes = Number(ctx.slotTime!.slice(0, 2)) * 60 + Number(ctx.slotTime!.slice(3));
    let total = 0;
    const lines = people.map((p) => {
      const s = byId.get(p.serviceId)!;
      const hhmm = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
      minutes += s.durationMinutes;
      total += Number(s.price);
      return `• ${hhmm} ${p.name} — ${s.name}`;
    });

    const isReschedule = ctx.mode === 'reschedule';
    const body =
      `${isReschedule ? 'Nuevos horarios' : 'Revisá los turnos'} del ${longDate(ctx.date!)}:\n\n${lines.join('\n')}\n\n` +
      (barber ? `${capitalize(turn.vocab.professional)}: ${barber.name}\n` : '') +
      (isReschedule ? '' : `Total: ${price(total)}`);
    return {
      state: 'CONFIRM',
      ctx,
      replies: [
        buttons(body.trim(), [
          { id: IDS.confirm, title: isReschedule ? '✅ Confirmar cambio' : '✅ Confirmar todos' },
          { id: IDS.changeSlot, title: '🔄 Cambiar horario' },
          { id: IDS.abort, title: '✖ Cancelar' },
        ]),
      ],
    };
  }

  /** Guarda el turno. Si otro cliente ganó el horario, vuelve a mostrar los disponibles. */
  async onConfirm(turn: Turn): Promise<FlowResult> {
    const ctx = turn.ctx;
    try {
      if (ctx.mode === 'reschedule' && ctx.scope === 'all' && ctx.groupId) {
        const moved = await this.appointments.rescheduleGroup(turn.barbershopId, ctx.groupId, new Date(ctx.slotStart!));
        const lines = moved.map((a) => `• ${a.localStart} ${a.guestName ?? a.customer.name} — ${a.service.name}`);
        return {
          state: 'IDLE',
          ctx: {},
          replies: [this.backToMenu(`Listo ✅ Los turnos quedaron para el ${shortDate(moved[0].localDate)}:\n\n${lines.join('\n')}\n\n¡Los esperamos!`)],
        };
      }
      if (ctx.mode !== 'reschedule' && ctx.guests?.length) {
        const created = await this.appointments.createGroup(
          turn.barbershopId,
          {
            startsAt: new Date(ctx.slotStart!),
            ...(ctx.barberId ? { barberId: ctx.barberId } : {}),
            customer: { name: ctx.customerName ?? turn.customer?.name ?? 'Cliente', phone: turn.phone },
            people: [
              { serviceId: ctx.serviceId!, guestName: null },
              ...ctx.guests.map((g) => ({ serviceId: g.serviceId!, guestName: g.name })),
            ],
          },
          { source: 'WHATSAPP' },
        );
        const lines = created.map((a) => `• ${a.localStart} ${a.guestName ?? a.customer.name} — ${a.service.name}`);
        const message =
          `¡Hola, ${firstName(created[0].customer.name)}! Los turnos quedaron confirmados.\n\n` +
          `Fecha: ${longDate(created[0].localDate)}.\n${lines.join('\n')}\n` +
          `${capitalize(turn.vocab.professional)}: ${created[0].barber.name}.\n\n¡Los esperamos!` +
          (await this.paymentNote(turn.barbershopId));
        return { state: 'IDLE', ctx: {}, replies: [this.backToMenu(message)] };
      }
      if (ctx.mode === 'reschedule') {
        const updated = await this.appointments.reschedule(
          turn.barbershopId,
          ctx.appointmentId!,
          { startsAt: new Date(ctx.slotStart!), ...(ctx.barberId ? { barberId: ctx.barberId } : {}) },
          { canOverrideSchedule: false },
        );
        return {
          state: 'IDLE',
          ctx: {},
          replies: [
            this.backToMenu(
              `Listo ✅ Tu turno de ${updated.service.name} quedó para el ${shortDate(updated.localDate)} a las ${updated.localStart}.\n\n¡Te esperamos!`,
            ),
          ],
        };
      }

      const created = await this.appointments.create(
        turn.barbershopId,
        {
          serviceId: ctx.serviceId!,
          startsAt: new Date(ctx.slotStart!),
          ...(ctx.barberId ? { barberId: ctx.barberId } : {}),
          customer: { name: ctx.customerName ?? turn.customer?.name ?? 'Cliente', phone: turn.phone },
        },
        { canOverrideSchedule: false, source: 'WHATSAPP' },
      );
      return { state: 'IDLE', ctx: {}, replies: [this.backToMenu(await this.confirmationText(turn, created))] };
    } catch (error) {
      if (error instanceof ConflictException || error instanceof BadRequestException) {
        return this.withNotice(
          'Uh, justo te ganaron ese horario 😕 Elegí otro:',
          await this.askSlot(turn, { ...ctx, slotStart: undefined }),
        );
      }
      if (error instanceof NotFoundException) {
        return { state: 'IDLE', ctx: {}, replies: [this.backToMenu('No pude completar la reserva: el servicio ya no está disponible.')] };
      }
      throw error;
    }
  }

  async onChangeSlot(turn: Turn): Promise<FlowResult> {
    return this.askSlot(turn, { ...turn.ctx, slotStart: undefined, page: 0 });
  }

  onAbort(turn: Turn): FlowResult {
    const msg = turn.ctx.mode === 'reschedule' ? 'Perfecto, tu turno queda como estaba 👍' : 'Listo, no te anoté nada 👍 Cuando quieras, escribime.';
    return { state: 'IDLE', ctx: {}, replies: [this.backToMenu(msg)] };
  }

  /** Vuelve a mostrar el paso actual (cuando el cliente escribe en vez de tocar una opción). */
  async repeat(turn: Turn): Promise<FlowResult> {
    switch (turn.state) {
      case 'ASK_NAME':
        return this.start(turn);
      case 'PICK_SERVICE':
        return this.askService(turn, turn.ctx);
      case 'PICK_BARBER':
        return this.onService(turn, turn.ctx.serviceId!, turn.ctx);
      case 'PICK_DAY':
        return this.askDay(turn, turn.ctx);
      case 'PICK_SLOT':
        return this.askSlot(turn, turn.ctx);
      case 'CONFIRM':
        return this.askConfirm(turn, turn.ctx);
      case 'ASK_PARTY':
        return this.askParty(turn.ctx);
      case 'ASK_GUEST_NAME':
        return this.askGuestName(turn.ctx);
      case 'ASK_GUEST_SERVICE':
        return this.askGuestService(turn, turn.ctx, Math.max(0, (turn.ctx.guests ?? []).findIndex((g) => !g.serviceId)));
      default:
        throw new Error(`Estado sin repetición en BookingFlow: ${turn.state}`);
    }
  }

  /** Mensaje de confirmación de una reserva (por chat o por el formulario). */
  private async confirmationText(turn: Turn, created: AppointmentResponse): Promise<string> {
    return (
      `¡Hola, ${firstName(created.customer.name)}! Tu turno quedó confirmado.\n\n` +
      `Servicio: ${created.service.name}.\n` +
      `Fecha: ${longDate(created.localDate)}.\n` +
      `Hora: ${created.localStart}.\n` +
      `${capitalize(turn.vocab.professional)}: ${created.barber.name}.\n\n` +
      `¡Te esperamos!` +
      (await this.paymentNote(turn.barbershopId))
    );
  }

  // ---------- Formulario de WhatsApp (Flows) ----------

  /** Un solo mensaje con el botón que abre el formulario: el cliente elige todo ahí adentro. */
  offerFlow(turn: Turn): FlowResult {
    const flowInfo = turn.bookingFlow!;
    const name = turn.customer?.name ?? turn.profileName;
    return {
      state: 'FLOW_SENT',
      ctx: { mode: 'book' },
      replies: [
        flow({
          body: `¡De una${name ? `, ${firstName(name)}` : ''}! ${turn.vocab.emoji} Tocá el botón y elegí servicio, día y horario. Solo vas a ver horarios libres.`,
          cta: 'Elegir turno',
          flowId: flowInfo.id,
          flowToken: this.flowTokens.sign(turn.barbershopId, turn.phone),
          draft: flowInfo.draft,
          footer: '¿No se abre? Escribí "por chat"',
        }),
      ],
    };
  }

  /** El formulario creó el turno: se confirma por chat (con el alias de pago si hay). */
  async onFlowDone(turn: Turn, appointmentId: string): Promise<FlowResult> {
    const appointment = await this.appointments.findOne(turn.barbershopId, appointmentId).catch(() => null);
    // Solo se confirma un turno de este cliente (la respuesta del formulario viene de su chat)
    if (!appointment || normalizePhone(appointment.customer.phone) !== turn.phone) {
      return { state: 'IDLE', ctx: {}, replies: [] };
    }
    return { state: 'IDLE', ctx: {}, replies: [this.backToMenu(await this.confirmationText(turn, appointment))] };
  }

  /** Alias de pago al final de la confirmación, si la barbería lo cargó. */
  private async paymentNote(barbershopId: string): Promise<string> {
    const shop = await this.prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { paymentAlias: true, paymentHolder: true },
    });
    return shop?.paymentAlias ? `\n\n${paymentText(shop.paymentAlias, shop.paymentHolder)}` : '';
  }

  backToMenu(body: string): OutgoingMessage {
    return buttons(body, [{ id: IDS.menu.HOME, title: 'Menú principal' }]);
  }

  withNotice(notice: string, result: FlowResult): FlowResult {
    return { ...result, replies: prependNotice(notice, result.replies) };
  }

  private dayAvailability(barbershopId: string, ctx: BotContext) {
    return this.availability
      .getDay(barbershopId, {
        serviceId: ctx.serviceId!,
        date: ctx.date!,
        barberId: ctx.barberId ?? undefined,
        extraServiceIds: this.extraServices(ctx),
        ignoreAppointmentIds: ctx.ignoreIds,
      })
      .catch((error: unknown) => {
        if (error instanceof BadRequestException || error instanceof NotFoundException) return null;
        throw error;
      });
  }

  private barbersFor(barbershopId: string, serviceIds: string[]) {
    return this.prisma.barber.findMany({
      where: {
        barbershopId,
        isActive: true,
        AND: [...new Set(serviceIds)].map((serviceId) => ({ services: { some: { serviceId } } })),
      },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
  }
}
