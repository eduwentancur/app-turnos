export interface UsageMonth {
  month: string;
  serviceMessages: number;
  templateMessages: number;
  freeServiceLeft: number;
  estimatedUsd: number;
}

export interface UsageReport {
  pricing: { market: string; effectiveFrom: string; serviceUsd: number; templateUsd: number; freeServicePerMonth: number };
  current: UsageMonth;
  history: UsageMonth[];
}

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** "2026-12" → "diciembre 2026" */
export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

export const usd = (value: number) => `US$ ${value.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Las mismas tarifas que usa la API (apps/api/src/common/whatsapp-usage.ts). */
export const USAGE_PRICING: UsageReport["pricing"] = {
  market: "Argentina",
  effectiveFrom: "2026-10-01",
  serviceUsd: 0.026,
  templateUsd: 0.0299,
  freeServicePerMonth: 1000,
};
