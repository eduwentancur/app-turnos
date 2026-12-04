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
