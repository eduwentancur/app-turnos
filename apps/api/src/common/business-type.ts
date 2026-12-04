/**
 * Rubros de negocio. El sistema es el mismo para todos; cambian las palabras y emojis
 * que ve el cliente en WhatsApp (barbero / estilista / manicurista…).
 */
export const BUSINESS_TYPES = ['BARBERSHOP', 'HAIR_SALON', 'NAILS', 'BEAUTY', 'WAXING', 'OTHER'] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

export interface Vocabulary {
  /** Nombre del rubro para el panel */
  label: string;
  /** Cómo se nombra el lugar: "la barbería", "el salón" */
  place: string;
  professional: string;
  professionals: string;
  /** Emoji del negocio y de los servicios */
  emoji: string;
  serviceEmoji: string;
}

const VOCABULARY: Record<BusinessType, Vocabulary> = {
  BARBERSHOP: { label: 'Barbería', place: 'la barbería', professional: 'barbero', professionals: 'barberos', emoji: '💈', serviceEmoji: '✂️' },
  HAIR_SALON: { label: 'Peluquería', place: 'la peluquería', professional: 'estilista', professionals: 'estilistas', emoji: '💇‍♀️', serviceEmoji: '✂️' },
  NAILS: { label: 'Uñas / Manicura', place: 'el salón', professional: 'manicurista', professionals: 'manicuristas', emoji: '💅', serviceEmoji: '💅' },
  BEAUTY: { label: 'Estética', place: 'el centro', professional: 'profesional', professionals: 'profesionales', emoji: '✨', serviceEmoji: '✨' },
  WAXING: { label: 'Depilación', place: 'el centro', professional: 'profesional', professionals: 'profesionales', emoji: '✨', serviceEmoji: '✨' },
  OTHER: { label: 'Otro', place: 'el local', professional: 'profesional', professionals: 'profesionales', emoji: '📅', serviceEmoji: '📌' },
};

export function vocabularyFor(type: string | null | undefined): Vocabulary {
  return VOCABULARY[(BUSINESS_TYPES as readonly string[]).includes(type ?? '') ? (type as BusinessType) : 'BARBERSHOP'];
}

export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
