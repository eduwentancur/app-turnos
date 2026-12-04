export interface BarbershopSettings {
  id: string;
  name: string;
  slug: string;
  address: string | null;
  phone: string | null;
  paymentAlias: string | null;
  paymentHolder: string | null;
  botPaused: boolean;
}

export interface MutedPhone {
  id: string;
  phone: string;
  label: string | null;
  createdAt: string;
}
