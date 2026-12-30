import type { UsageMonth } from "@/lib/whatsapp/usage";

export type PaymentState = "PAID" | "DUE_SOON" | "OVERDUE" | "UNKNOWN";

export interface BusinessSummary {
  id: string;
  name: string;
  slug: string;
  businessType: string;
  status: "ACTIVE" | "SUSPENDED";
  suspendedAt: string | null;
  paidUntil: string | null;
  paymentState: PaymentState;
  daysToDue: number | null;
  monthlyFeeUsd: number | null;
  owner: { name: string; email: string } | null;
  whatsapp: { connected: boolean; displayPhone: string | null; viaEnv: boolean; bookingFlowId: string | null };
  stats: { customers: number; appointmentsLast30Days: number };
  whatsappUsage: UsageMonth;
  createdAt: string;
}

export interface BusinessDetail extends BusinessSummary {
  address: string | null;
  platformNotes: string | null;
  users: { id: string; name: string; email: string; role: string; isActive: boolean }[];
  payments: { id: string; amountUsd: number | null; months: number; paidUntil: string; note: string | null; createdAt: string }[];
  whatsappUsageHistory: UsageMonth[];
}

export interface PlatformSummary {
  total: number;
  active: number;
  suspended: number;
  overdue: number;
  dueSoon: number;
  monthlyRevenueUsd: number;
}

export const BUSINESS_TYPE_LABEL: Record<string, string> = {
  BARBERSHOP: "💈 Barbería",
  HAIR_SALON: "💇‍♀️ Peluquería",
  NAILS: "💅 Uñas",
  BEAUTY: "✨ Estética",
  WAXING: "✨ Depilación",
  OTHER: "📅 Otro",
};

/** Texto y color del estado de pago. */
export function paymentBadge(b: Pick<BusinessSummary, "paymentState" | "daysToDue">): { label: string; style: string } {
  const d = b.daysToDue ?? 0;
  switch (b.paymentState) {
    case "OVERDUE":
      return { label: `Vencido hace ${-d} día${d === -1 ? "" : "s"}`, style: "bg-red-50 text-red-700 border-red-200" };
    case "DUE_SOON":
      return { label: d === 0 ? "Vence hoy" : `Vence en ${d} día${d === 1 ? "" : "s"}`, style: "bg-amber-50 text-amber-800 border-amber-200" };
    case "PAID":
      return { label: `Al día (${d} días)`, style: "bg-emerald-50 text-emerald-700 border-emerald-200" };
    default:
      return { label: "Sin fecha de pago", style: "bg-stone-50 text-stone-500 border-stone-200" };
  }
}

export const formatDay = (d: string) => {
  const [y, m, day] = d.split("-");
  return `${day}/${m}/${y}`;
};
