import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { vocabularyFor } from '../../../common/business-type.js';
import { AvailabilityService } from '../../availability/availability.service.js';
import { AppointmentsService } from '../../appointments/appointments.service.js';
import { CustomersService } from '../../customers/customers.service.js';
import { price, shortDate } from '../bot/bot.presenter.js';
import { ServicesService } from '../../services/services.service.js';
import { FLOW_SCREENS } from './booking-flow.definition.js';
import { FlowEndpointError } from './flow-crypto.js';
import { FlowTokenService, type FlowTokenPayload } from './flow-token.js';

/** Pedido ya descifrado que manda WhatsApp al endpoint del formulario. */
export interface FlowRequest {
  version?: string;
  /** ping · INIT · BACK · data_exchange */
  action: string;
  screen?: string;
  data?: Record<string, unknown>;
  flow_token?: string;
}

export interface FlowResponse {
  screen?: string;
  data: Record<string, unknown>;
}

/** Error para mostrarle al cliente dentro de WhatsApp (HTTP 427 cierra el formulario con ese texto). */
export class FlowClosedError extends FlowEndpointError {
  constructor(readonly userMessage: string) {
    super(427, userMessage);
  }
}

const DAYS_TO_SEARCH = 21;
const MAX_DAYS = 14;
const ANY = 'ANY';
/** Títulos de las opciones de un Dropdown: hasta 30 caracteres */
const title = (s: string) => (s.length <= 30 ? s : `${s.slice(0, 29)}…`);

interface Selection {
  service?: string;
  barber?: string;
  date?: string;
  slot?: string;
  name?: string;
}

/**
 * Lógica del formulario de reserva (WhatsApp Flows). Cada elección del cliente llega acá
 * y se responde con las opciones siguientes, calculadas con la disponibilidad real.
 * La reserva se crea con las mismas reglas que el bot y el panel (AppointmentsService).
 */
@Injectable()
export class BookingFlowService {
  private readonly logger = new Logger(BookingFlowService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: FlowTokenService,
    private readonly availability: AvailabilityService,
    private readonly appointments: AppointmentsService,
    private readonly customers: CustomersService,
    private readonly services: ServicesService,
  ) {}

  async handle(request: FlowRequest): Promise<FlowResponse> {
    // Chequeo de salud de Meta (al configurar el endpoint y periódicamente)
    if (request.action === 'ping') return { data: { status: 'active' } };
    // Aviso de que una respuesta nuestra anterior tenía un error
    if (request.data?.error) {
      this.logger.warn(`El formulario de WhatsApp informó un error: ${JSON.stringify(request.data).slice(0, 300)}`);
      return { data: { acknowledged: true } };
    }

    const session = this.tokens.verify(request.flow_token);
    if (!session) throw new FlowClosedError('Este formulario venció. Escribinos "turno" y te mandamos uno nuevo.');
    await this.assertActive(session.barbershopId);

    const data = (request.data ?? {}) as Selection & { trigger?: string };
    if (request.action === 'INIT' || request.action === 'BACK') return this.bookingScreen(session, {});
    if (request.action !== 'data_exchange') throw new FlowEndpointError(400, `Acción desconocida: ${request.action}`);

    switch (data.trigger) {
      case 'service':
        return this.bookingScreen(session, { service: data.service });
      case 'barber':
        return this.bookingScreen(session, { service: data.service, barber: data.barber });
      case 'date':
        return this.bookingScreen(session, { service: data.service, barber: data.barber, date: data.date });
      case 'continue':
        return this.confirmScreen(session, data);
      case 'confirm':
        return this.book(session, request.flow_token!, data);
      default:
        throw new FlowEndpointError(400, `Paso desconocido: ${String(data.trigger)}`);
    }
  }

  /** Pantalla principal con las opciones que corresponden a lo elegido hasta ahora. */
  private async bookingScreen(session: FlowTokenPayload, pick: Selection, errorMessage?: string): Promise<FlowResponse> {
    const { barbershopId } = session;
    const [shop, services, customer] = await Promise.all([
      this.prisma.barbershop.findUniqueOrThrow({ where: { id: barbershopId }, select: { name: true, businessType: true } }),
      this.services.list(barbershopId, { includeInactive: false }),
      this.customers.findByPhone(barbershopId, session.phone),
    ]);
    const vocab = vocabularyFor(shop.businessType);
    const service = services.find((s) => s.id === pick.service);

    const barbers = service ? await this.barbersFor(barbershopId, service.id) : [];
    const barber = barbers.find((b) => b.id === pick.barber);
    const dates = service ? await this.dates(barbershopId, service.id, barber?.id) : [];
    const date = dates.find((d) => d.id === pick.date)?.id;
    const slots = service && date ? await this.slots(barbershopId, service.id, date, barber?.id) : [];

    return {
      screen: FLOW_SCREENS.booking,
      data: {
        intro:
          service && dates.length === 0
            ? `😕 No hay horarios libres para ${service.name} en las próximas semanas. Probá con otro servicio.`
            : `${shop.name} ${vocab.emoji}\nElegí servicio, día y horario. Solo ves horarios libres.`,
        services: services.map((s) => ({ id: s.id, title: title(`${s.name} · ${price(Number(s.price))}`) })),
        professional_label: vocab.professional.charAt(0).toUpperCase() + vocab.professional.slice(1),
        barbers: barbers.length > 1 ? [{ id: ANY, title: 'Cualquiera' }, ...barbers.map((b) => ({ id: b.id, title: title(b.name) }))] : [],
        show_barbers: barbers.length > 1,
        dates,
        dates_enabled: dates.length > 0,
        slots,
        slots_enabled: slots.length > 0,
        customer_name: customer?.name ?? '',
        ...(errorMessage ? { error_message: errorMessage } : {}),
      },
    };
  }

  /** Revisa lo elegido y muestra el resumen para confirmar. */
  private async confirmScreen(session: FlowTokenPayload, pick: Selection): Promise<FlowResponse> {
    const checked = await this.check(session, pick);
    if ('error' in checked) return this.bookingScreen(session, pick, checked.error);
    const { service, barberName, date, time, name } = checked;
    return {
      screen: FLOW_SCREENS.confirm,
      data: {
        summary:
          `👤 ${name}\n✂️ ${service.name} (${price(Number(service.price))})\n📅 ${shortDate(date)} a las ${time}` +
          (barberName ? `\n💈 Con ${barberName}` : ''),
        service: service.id,
        barber: pick.barber && pick.barber !== ANY ? pick.barber : ANY,
        slot: pick.slot!,
        name,
      },
    };
  }

  /** Crea el turno y cierra el formulario. El bot manda la confirmación al recibir la respuesta. */
  private async book(session: FlowTokenPayload, flowToken: string, pick: Selection): Promise<FlowResponse> {
    const checked = await this.check(session, pick);
    if ('error' in checked) return this.bookingScreen(session, pick, checked.error);
    try {
      const created = await this.appointments.create(
        session.barbershopId,
        {
          serviceId: checked.service.id,
          startsAt: new Date(pick.slot!),
          ...(pick.barber && pick.barber !== ANY ? { barberId: pick.barber } : {}),
          customer: { name: checked.name, phone: session.phone },
        },
        { canOverrideSchedule: false, source: 'WHATSAPP' },
      );
      return {
        screen: 'SUCCESS',
        data: { extension_message_response: { params: { flow_token: flowToken, appointment_id: created.id } } },
      };
    } catch (error) {
      if (error instanceof ConflictException || error instanceof BadRequestException || error instanceof NotFoundException) {
        return this.bookingScreen(session, { service: pick.service, barber: pick.barber, date: pick.date }, 'Uh, justo te ganaron ese horario 😕 Elegí otro.');
      }
      throw error;
    }
  }

  /** Valida servicio, profesional, horario (sigue libre) y nombre. */
  private async check(session: FlowTokenPayload, pick: Selection) {
    const { barbershopId } = session;
    const name = pick.name?.trim().replace(/\s+/g, ' ') ?? '';
    if (name.length < 2 || name.length > 80 || !/\p{L}/u.test(name)) return { error: 'Escribí tu nombre y apellido.' };
    const service = pick.service
      ? await this.prisma.service.findFirst({ where: { id: pick.service, barbershopId, isActive: true } })
      : null;
    if (!service) return { error: 'Elegí un servicio.' };
    const barberId = pick.barber && pick.barber !== ANY ? pick.barber : undefined;
    const barbers = await this.barbersFor(barbershopId, service.id);
    if (barberId && !barbers.some((b) => b.id === barberId)) return { error: 'Ese profesional ya no está disponible.' };
    if (!pick.slot || !pick.date) return { error: 'Elegí día y horario.' };

    const day = await this.availability
      .getDay(barbershopId, { serviceId: service.id, date: pick.date, barberId })
      .catch(() => null);
    const slot = day?.periods.flatMap((p) => p.slots).find((s) => s.start === pick.slot);
    if (!slot) return { error: 'Ese horario ya no está libre 😕 Elegí otro.' };
    const assigned = barberId ?? (barbers.length > 1 ? undefined : slot.barberIds[0]);
    const barberName = barbers.length > 1 && assigned ? barbers.find((b) => b.id === assigned)?.name : undefined;
    return { service, barberName, date: pick.date, time: slot.localTime, name };
  }

  private async dates(barbershopId: string, serviceId: string, barberId?: string) {
    const summary = await this.availability
      .getDays(barbershopId, { serviceId, days: DAYS_TO_SEARCH, barberId })
      .catch(() => null);
    return (summary?.days ?? [])
      .filter((d) => d.availableSlots > 0)
      .slice(0, MAX_DAYS)
      .map((d) => ({ id: d.date, title: title(`${shortDate(d.date)} · ${d.availableSlots} libre${d.availableSlots === 1 ? '' : 's'}`) }));
  }

  private async slots(barbershopId: string, serviceId: string, date: string, barberId?: string) {
    const day = await this.availability.getDay(barbershopId, { serviceId, date, barberId }).catch(() => null);
    return (day?.periods ?? []).flatMap((p) => p.slots.map((s) => ({ id: s.start, title: `${s.localTime} · ${p.label}` })));
  }

  private barbersFor(barbershopId: string, serviceId: string) {
    return this.prisma.barber.findMany({
      where: { barbershopId, isActive: true, services: { some: { serviceId } } },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
  }

  private async assertActive(barbershopId: string): Promise<void> {
    const shop = await this.prisma.barbershop.findUnique({ where: { id: barbershopId }, select: { status: true, botPaused: true } });
    if (!shop || shop.status !== 'ACTIVE' || shop.botPaused) {
      throw new FlowClosedError('Por ahora no se pueden reservar turnos por acá. Escribinos y te respondemos.');
    }
  }
}

