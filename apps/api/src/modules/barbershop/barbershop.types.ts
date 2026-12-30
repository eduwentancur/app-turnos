export interface BarbershopSettings {
  id: string;
  name: string;
  slug: string;
  businessType: string;
  address: string | null;
  phone: string | null;
  paymentAlias: string | null;
  paymentHolder: string | null;
  botPaused: boolean;
  /** Reservar con el formulario de WhatsApp en vez de por chat */
  bookingFlowEnabled: boolean;
  /** El número tiene un formulario de reserva configurado (si no, el interruptor no hace nada) */
  bookingFlowAvailable: boolean;
  reminderFirstEnabled: boolean;
  reminderFirstHours: number;
  reminderSecondEnabled: boolean;
  reminderSecondHours: number;
}

export interface MutedPhone {
  id: string;
  phone: string;
  label: string | null;
  createdAt: string;
}
