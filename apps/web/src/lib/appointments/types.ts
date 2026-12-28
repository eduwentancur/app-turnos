export type AppointmentStatus = "PENDING" | "CONFIRMED" | "CANCELLED" | "COMPLETED" | "NO_SHOW";

export interface Appointment {
  id: string;
  status: AppointmentStatus;
  source: "ADMIN" | "WHATSAPP";
  startsAt: string;
  endsAt: string;
  localDate: string;
  localStart: string;
  localEnd: string;
  service: { id: string; name: string; durationMinutes: number };
  barber: { id: string; name: string };
  customer: { id: string; name: string; phone: string; notes: string | null };
  price: number;
  notes: string | null;
  guestName: string | null;
  groupId: string | null;
  cancelledAt: string | null;
  confirmedByCustomerAt: string | null;
  lastReminderAt: string | null;
  createdAt: string;
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  notes: string | null;
}

export interface CreateAppointmentInput {
  serviceId: string;
  startsAt: string;
  customerId?: string;
  customer?: { name: string; phone: string };
  notes?: string;
  guestName?: string;
  allowOutsideSchedule?: boolean;
}

/** Nombre a mostrar: la persona que se atiende (si es otra) y quién reservó. */
export function attendeeLabel(a: { guestName: string | null; customer: { name: string } }): string {
  return a.guestName ? `${a.guestName} (de ${a.customer.name.split(" ")[0]})` : a.customer.name;
}

export const STATUS_LABEL: Record<AppointmentStatus, string> = {
  PENDING: "Pendiente",
  CONFIRMED: "Agendado",
  CANCELLED: "Cancelado",
  COMPLETED: "Atendido",
  NO_SHOW: "No vino",
};

export const STATUS_STYLE: Record<AppointmentStatus, string> = {
  PENDING: "border-amber-400 bg-amber-50 text-amber-900",
  CONFIRMED: "border-stone-800 bg-stone-900 text-white",
  CANCELLED: "border-stone-300 bg-stone-100 text-stone-400 line-through",
  COMPLETED: "border-sky-400 bg-sky-50 text-sky-900",
  NO_SHOW: "border-red-400 bg-red-50 text-red-800",
};

export type TrafficLight = "yellow" | "green";

/**
 * Semáforo de confirmación para turnos activos:
 * 🟡 amarillo = agendado (todavía no confirmó) · 🟢 verde = confirmó que viene.
 * Los turnos cancelados, atendidos o "no vino" no llevan semáforo.
 */
export function trafficLight(a: Pick<Appointment, "status" | "confirmedByCustomerAt" | "lastReminderAt">): {
  light: TrafficLight;
  label: string;
  style: string;
} | null {
  if (a.status !== "PENDING" && a.status !== "CONFIRMED") return null;
  if (a.confirmedByCustomerAt) {
    return { light: "green", label: "Confirmó que viene", style: "border-emerald-500 bg-emerald-50 text-emerald-900" };
  }
  return {
    light: "yellow",
    label: a.lastReminderAt ? "Recordatorio enviado, sin respuesta" : "Agendado, sin confirmar",
    style: "border-amber-400 bg-amber-50 text-amber-900",
  };
}

/** Estilo del bloque en el calendario: semáforo si está activo, si no el del estado. */
export const blockStyle = (a: Appointment) => trafficLight(a)?.style ?? STATUS_STYLE[a.status];

export const LIGHT_DOT: Record<TrafficLight, string> = { yellow: "bg-amber-400", green: "bg-emerald-500" };
