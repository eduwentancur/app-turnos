/** Estado del pago: al día, vence en ≤ 7 días, vencido o sin fecha cargada. */
export type PaymentState = 'PAID' | 'DUE_SOON' | 'OVERDUE' | 'UNKNOWN';

export interface BusinessSummary {
  id: string;
  name: string;
  slug: string;
  businessType: string;
  status: 'ACTIVE' | 'SUSPENDED';
  suspendedAt: string | null;
  paidUntil: string | null;
  paymentState: PaymentState;
  /** Días hasta el vencimiento (negativo = días de atraso) */
  daysToDue: number | null;
  monthlyFeeUsd: number | null;
  owner: { name: string; email: string } | null;
  whatsapp: { connected: boolean; displayPhone: string | null; viaEnv: boolean };
  stats: { customers: number; appointmentsLast30Days: number };
  createdAt: string;
}

export interface BusinessDetail extends BusinessSummary {
  address: string | null;
  platformNotes: string | null;
  users: { id: string; name: string; email: string; role: string; isActive: boolean }[];
  payments: { id: string; amountUsd: number | null; months: number; paidUntil: string; note: string | null; createdAt: string }[];
}

export interface PlatformSummary {
  total: number;
  active: number;
  suspended: number;
  overdue: number;
  dueSoon: number;
  /** Ingreso mensual esperado de los negocios activos */
  monthlyRevenueUsd: number;
}
