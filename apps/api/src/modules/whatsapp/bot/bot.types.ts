import type { IncomingMessage, OutgoingMessage } from './messages.js';
import type { DayPeriod } from './interpreter.js';
import type { Vocabulary } from '../../../common/business-type.js';

export type BotState =
  | 'IDLE'
  | 'ASK_NAME'
  | 'PICK_SERVICE'
  | 'PICK_BARBER'
  | 'PICK_DAY'
  | 'PICK_SLOT'
  | 'CONFIRM'
  | 'PICK_APPOINTMENT'
  | 'CONFIRM_CANCEL'
  | 'ASK_PARTY'
  | 'ASK_GUEST_NAME'
  | 'ASK_GUEST_SERVICE'
  | 'CONFIRM_SCOPE'
  /** Se le mandó un recordatorio: "dale" confirma, "me bajo" cancela ese turno */
  | 'REMINDER'
  /** Se le mandó el formulario de reserva (WhatsApp Flows); si no lo puede abrir, sigue por chat */
  | 'FLOW_SENT';

export interface BotContext {
  /** book = reserva nueva · reschedule = cambiar un turno · cancel = cancelar uno */
  mode?: 'book' | 'reschedule' | 'cancel';
  customerName?: string;
  serviceId?: string;
  /** null = cualquier barbero */
  barberId?: string | null;
  date?: string;
  page?: number;
  slotStart?: string;
  /** Hora local del horario elegido ("16:30") */
  slotTime?: string;
  slotBarberId?: string;
  appointmentId?: string;
  /** Cantidad de personas del turno (1 = solo quien escribe) */
  partySize?: number;
  /** La lista de servicios ofreció "Somos 2 / Somos 3": elegir un servicio ahí ya significa "solo yo" */
  partyInList?: boolean;
  /** Acompañantes: nombre y servicio de cada uno (turnos seguidos) */
  guests?: { name: string; serviceId?: string }[];
  /** Al cambiar / cancelar: grupo de turnos y si aplica a todos o a uno */
  groupId?: string;
  scope?: 'all' | 'one';
  /** Turnos propios que no cuentan como ocupados al reprogramar */
  ignoreIds?: string[];
  /** Lo que el cliente pidió en texto libre o audio y todavía no se aplicó */
  pref?: { date?: string; time?: string; period?: DayPeriod };
}

/** Todo lo que el bot sabe en cada mensaje. */
export interface Turn {
  barbershopId: string;
  phone: string;
  profileName?: string;
  customer: { id: string; name: string } | null;
  state: BotState;
  ctx: BotContext;
  /** Palabras y emojis según el rubro (barbero / estilista / manicurista…) */
  vocab: Vocabulary;
  bookingFlow?: { id: string; draft: boolean } | null;
}

export interface FlowResult {
  state: BotState;
  ctx: BotContext;
  replies: OutgoingMessage[];
}

export interface InboundEnvelope {
  /** ID único del mensaje (wamid de WhatsApp) para descartar duplicados */
  messageId: string;
  phone: string;
  profileName?: string;
  message: IncomingMessage;
  /** Formulario de reserva de WhatsApp Flows disponible (solo por la Cloud API, no en el simulador) */
  bookingFlow?: { id: string; draft: boolean } | null;
}

/** IDs de respuesta de botones y listas. */
export const IDS = {
  menu: {
    BOOK: 'MENU:BOOK',
    MINE: 'MENU:MINE',
    RESCHEDULE: 'MENU:RESCHEDULE',
    CANCEL: 'MENU:CANCEL',
    SERVICES: 'MENU:SERVICES',
    INFO: 'MENU:INFO',
    PAY: 'MENU:PAY',
    HOME: 'MENU:HOME',
  },
  useProfileName: 'NAME:PROFILE',
  anyBarber: 'BRB:ANY',
  confirm: 'CONFIRM',
  changeSlot: 'CHANGE_SLOT',
  abort: 'ABORT',
  cancelYes: 'CANCEL_YES',
  cancelNo: 'CANCEL_NO',
  scopeAll: 'SCOPE:ALL',
  scopeOne: 'SCOPE:ONE',
} as const;

export const prefixed = (
  prefix: 'SVC' | 'BRB' | 'DAY' | 'SLOT' | 'MORE' | 'APPT' | 'PARTY' | 'REMIND_OK' | 'REMIND_CANCEL' | 'FLOW_DONE',
  value: string | number,
) =>
  `${prefix}:${value}`;

export function parseReply(id: string): { prefix: string; value: string } {
  const i = id.indexOf(':');
  return i === -1 ? { prefix: id, value: '' } : { prefix: id.slice(0, i), value: id.slice(i + 1) };
}
