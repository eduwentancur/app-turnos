/**
 * Intérprete por reglas de pedidos escritos o dictados en español rioplatense.
 * Ej: "quiero un corte para mañana tipo 5 de la tarde" →
 *     { intent: 'book', serviceId: <corte>, date: <mañana>, time: '17:00' }
 *
 * Es una función pura (sin base de datos): recibe los servicios y la fecha de hoy.
 * Nunca reserva por sí sola: lo que entiende se usa para saltear pasos y siempre
 * se termina en un resumen con botón de confirmar.
 */

export type Intent = 'book' | 'mine' | 'reschedule' | 'cancel' | 'services' | 'info' | 'pay' | 'greeting';
export type DayPeriod = 'MORNING' | 'AFTERNOON' | 'EVENING';

export interface Interpretation {
  intent?: Intent;
  serviceId?: string;
  /** "YYYY-MM-DD" */
  date?: string;
  /** "HH:mm" */
  time?: string;
  /** Franja si dijo "a la tarde" sin hora */
  period?: DayPeriod;
  /** Cantidad de personas si dijo "para mí y mi hijo", "somos 3", "dos cortes" */
  partySize?: number;
}

export interface InterpreterContext {
  /** Hoy en la zona horaria de la barbería, "YYYY-MM-DD" */
  today: string;
  services: { id: string; name: string }[];
}

const WEEKDAYS: Record<string, number> = {
  domingo: 0,
  lunes: 1,
  martes: 2,
  miercoles: 3,
  jueves: 4,
  viernes: 5,
  sabado: 6,
};

const MONTHS: Record<string, number> = {
  enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7,
  agosto: 8, septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12,
};

const NUMBER_WORDS: Record<string, number> = {
  una: 1, uno: 1, un: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8,
  nueve: 9, diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16,
  diecisiete: 17, dieciocho: 18, diecinueve: 19, veinte: 20, veintiuno: 21, veintidos: 22, veintitres: 23,
  treinta: 30, cuarenta: 40, cuarentaicinco: 45,
};

// Palabras que no ayudan a identificar un servicio
const STOPWORDS = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'y', 'con', 'para', 'un', 'una', 'mas', 'a', 'al', 'en']);

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[¡!¿?,;"«»()]/g, ' ')
    // El punto solo se conserva entre números ("18.30")
    .replace(/(?<!\d)\.|\.(?!\d)/g, ' ')
    .replace(/\+/g, ' y ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Reemplaza números escritos con letras ("cinco y media" → "5 y media"). */
function wordsToDigits(text: string): string {
  return text
    .split(' ')
    .map((w) => (w in NUMBER_WORDS ? String(NUMBER_WORDS[w]) : w))
    .join(' ');
}

const pad = (n: number) => String(n).padStart(2, '0');

function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function weekdayOf(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

// Cómo avisa la gente que no va: "che me bajo", "no llego", "se me complicó", "suspendelo"…
const CANCEL_RE = new RegExp(
  [
    'cancel\\w*', 'anul\\w*', 'suspend\\w*', 'desagend\\w*',
    'me bajo', 'me bajo del turno', 'bajame', 'bajalo', 'dame de baja', 'dar de baja',
    'no llego', 'no voy a llegar', 'no voy a poder', 'no puedo ir', 'no voy a ir', 'no voy', 'no puedo', 'no podre',
    'no me esperes', 'no me esperen', 'no cuentes conmigo', 'no cuenten conmigo',
    'se me complico', 'se me complica', 'me surgio', 'surgio algo', 'tuve un imprevisto', 'tengo un imprevisto',
    'sacame el turno', 'sacalo', 'borrame', 'borralo', 'libera el turno', 'liberalo', 'al final no',
  ].join('|'),
);

// "pasalo para el viernes", "correlo una hora", "dejalo para otro día"
// Verbos que por sí solos ya hablan de un turno existente
const RESCHEDULE_STRONG_RE = /\b(cambialo|cambiamelo|cambiame|movelo|moveme|pasalo|pasarlo|pasamelo|correlo|correrlo|correme|corremelo|reprogram\w*|posterg\w*|dejalo para|dejamelo para)\b/;
// Verbos genéricos ("cambiar", "pasar"): solo si habla del turno u horario ("quiero pasar el viernes" es reservar)
const RESCHEDULE_WEAK_RE = /\b(cambi\w*|mover|adelant\w*)\b/;

// Palabras que por sí solas hablan de un turno ("quiero" o "necesito" solos no: "quiero ir al fútbol")
const BOOK_RE = new RegExp(
  `\\b(${[
    'turnos?', 'reserv\\w*', 'agend\\w*', 'hay lugar', 'tenes lugar', 'tenes un lugar', 'tenes hueco', 'disponible', 'disponibilidad',
    'atendes', 'atienden', 'cortarme', 'cortar el pelo', 'me corto', 'pelarme', 'rapar\\w*',
    // Otros rubros: peluquería, uñas, estética, depilación
    'hacerme (?:el|la|los|las|un|una|unas)', 'peinad\\w*', 'peinarme', 'unas', 'manicur\\w*', 'pedicur\\w*', 'esmaltad\\w*',
    'semipermanente', 'kapping', 'depil\\w*', 'tintur\\w*', 'tenirme', 'alisad\\w*', 'mechas', 'keratina', 'cejas', 'pestanas',
    'limpieza facial', 'masaje\\w*',
  ].join('|')})\\b`,
);

function detectIntent(t: string): Intent | undefined {
  // "no llego, pasalo para más tarde" es cambiar, no cancelar
  if (RESCHEDULE_STRONG_RE.test(t)) return 'reschedule';
  if ((RESCHEDULE_WEAK_RE.test(t) || /\bpasar\b/.test(t)) && /\b(turno|horario)\b|\bde dia\b|\bel dia\b|\bla hora\b/.test(t)) {
    return 'reschedule';
  }
  if (new RegExp(`\\b(${CANCEL_RE.source})\\b`).test(t)) {
    // "no puedo/no llego … otro día" = quiere cambiarlo
    if (/\botro (dia|horario)\b|\bmas (tarde|temprano)\b/.test(t)) return 'reschedule';
    return 'cancel';
  }
  if (/\b(mis turnos|mi turno|que turno tengo|tengo turno|cuando tengo)\b/.test(t)) return 'mine';
  if (/\b(alias|cbu|cvu|transfer\w*|sena|senar|senia|pagar|pago|pagarte|abonar|mercado ?pago)\b/.test(t)) return 'pay';
  if (/\b(precio|precios|cuanto (sale|cuesta|esta|cobran)|servicios|que hacen)\b/.test(t)) return 'services';
  if (/\b(donde|direccion|ubicacion|ubicados|como llego|horario de atencion|horarios de atencion|a que hora abren|hasta que hora)\b/.test(t)) {
    return 'info';
  }
  if (BOOK_RE.test(t)) {
    return 'book';
  }
  if (/^(hola|buenas|buen dia|buenos dias|buenas tardes|buenas noches|hey|que tal)\b/.test(t)) return 'greeting';
  return undefined;
}

function detectService(t: string, services: InterpreterContext['services']): string | undefined {
  const words = t.split(' ');
  // Acepta plurales: "cortes", "barbas"
  const has = (w: string) => words.some((x) => x === w || x === `${w}s` || x === `${w}es`);

  const scored = services
    .map((s) => {
      const tokens = normalize(s.name).split(' ').filter((w) => w.length > 1 && !STOPWORDS.has(w));
      const matched = tokens.filter(has).length;
      return { id: s.id, score: tokens.length ? matched / tokens.length : 0, length: tokens.length };
    })
    .filter((s) => s.score > 0)
    // Mejor puntaje primero; a igual puntaje, el más específico (más palabras)
    .sort((a, b) => b.score - a.score || b.length - a.length);

  const [best, second] = scored;
  if (!best) return undefined;
  if (best.score === 1) return best.id;
  // Coincidencia parcial ("corte" para "Corte de cabello"): solo si no es ambigua
  if (best.score >= 0.5 && !(second && second.score === best.score)) return best.id;
  return undefined;
}

function detectDate(t: string, today: string): string | undefined {
  // "a la mañana" es una franja, no el día siguiente
  const d = t.replace(/\b(de|por|a) la manana\b/g, ' ');
  if (/\bpasado manana\b/.test(d)) return addDays(today, 2);
  if (/\bmanana\b/.test(d)) return addDays(today, 1);
  if (/\bhoy\b/.test(d)) return today;

  // "28/11", "28-11", "28/11/2026"
  const numeric = t.match(/\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b/);
  if (numeric) return resolveDayMonth(Number(numeric[1]), Number(numeric[2]), today, numeric[3]);

  // "28 de noviembre"
  const named = t.match(/\b(\d{1,2}) de (enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\b/);
  if (named) return resolveDayMonth(Number(named[1]), MONTHS[named[2]], today);

  // "el viernes", "este sabado", "el lunes que viene"
  const wd = t.match(/\b(domingo|lunes|martes|miercoles|jueves|viernes|sabado)\b/);
  if (wd) {
    const target = WEEKDAYS[wd[1]];
    let diff = (target - weekdayOf(today) + 7) % 7;
    if (/\b(que viene|proximo|siguiente)\b/.test(t) && diff === 0) diff = 7;
    return addDays(today, diff);
  }

  // "el 28" (día del mes)
  const dayOnly = t.match(/\b(?:el|para el|dia) (\d{1,2})\b(?! ?(?:hs|horas|h\b|:|y media|y cuarto))/);
  if (dayOnly) {
    // Día del mes: si ya pasó en este mes, es el del mes siguiente
    const [y, m] = today.split('-').map(Number);
    const day = Number(dayOnly[1]);
    const thisMonth = resolveDayMonth(day, m, today, String(y));
    if (thisMonth && thisMonth >= today) return thisMonth;
    return m === 12 ? resolveDayMonth(day, 1, today, String(y + 1)) : resolveDayMonth(day, m + 1, today, String(y));
  }
  return undefined;
}

function resolveDayMonth(day: number, month: number, today: string, yearText?: string): string | undefined {
  if (day < 1 || day > 31 || month < 1 || month > 12) return undefined;
  const [ty] = today.split('-').map(Number);
  let year = yearText ? Number(yearText.length === 2 ? `20${yearText}` : yearText) : ty;
  let candidate = `${year}-${pad(month)}-${pad(day)}`;
  if (!yearText && candidate < today) {
    year += 1;
    candidate = `${year}-${pad(month)}-${pad(day)}`;
  }
  // Fecha inexistente (ej. 31/11)
  const check = new Date(`${candidate}T00:00:00Z`);
  return check.getUTCDate() === day ? candidate : undefined;
}

function detectPeriod(t: string): DayPeriod | undefined {
  if (/\b(a la|por la|de la) noche\b/.test(t)) return 'EVENING';
  if (/\b(a la|por la|de la) tarde\b|\bmediodia\b/.test(t)) return 'AFTERNOON';
  // "a la mañana" / "de la mañana" (no confundir con "mañana" = día siguiente)
  if (/\b(a la|por la|de la) manana\b/.test(t)) return 'MORNING';
  return undefined;
}

function detectTime(t: string, period?: DayPeriod): string | undefined {
  if (/\bmediodia\b/.test(t) && !/\b(a las|las|tipo) \d/.test(t)) return '12:00';

  const minutesFrom = (suffix?: string, digits?: string): { add: number; minute: number } => {
    if (digits) return { add: 0, minute: Number(digits) };
    if (suffix === 'y media') return { add: 0, minute: 30 };
    if (suffix === 'y cuarto') return { add: 0, minute: 15 };
    if (suffix === 'menos cuarto') return { add: -1, minute: 45 };
    return { add: 0, minute: 0 };
  };

  let hour: number | undefined;
  let minute = 0;
  const patterns: RegExp[] = [
    // 17:30 · 17.30
    /\b(\d{1,2})[:.](\d{2})\b/,
    // a las 5 · tipo 6 y media · para las 17 y 30 · a la 1
    /\b(?:a las|las|tipo|tipo a las|para las|eso de las|por las|a la)\s(\d{1,2})(?:\s(y media|y cuarto|menos cuarto)|\sy\s(\d{2}))?\b/,
    // 17hs · 17 horas · 5h
    /\b(\d{1,2})\s?(?:hs|horas|h)\b/,
    // 5 y media · 5 de la tarde
    /\b(\d{1,2})\s(y media|y cuarto|menos cuarto)\b/,
    /\b(\d{1,2})\sde la (?:tarde|manana|noche)\b/,
  ];
  for (const [index, re] of patterns.entries()) {
    const m = t.match(re);
    if (!m) continue;
    hour = Number(m[1]);
    if (index === 0) minute = Number(m[2]);
    else if (index === 1 || index === 3) {
      const extra = minutesFrom(m[2], index === 1 ? m[3] : undefined);
      hour += extra.add;
      minute = extra.minute;
    }
    break;
  }
  if (hour === undefined || hour < 0 || hour > 23 || minute > 59) return undefined;

  // Horas de 1 a 8 sin aclaración: en una barbería casi siempre es de tarde
  if (hour < 12 && (period === 'AFTERNOON' || period === 'EVENING')) hour += 12;
  else if (hour >= 1 && hour <= 8 && period !== 'MORNING') hour += 12;
  return `${pad(hour)}:${pad(minute)}`;
}

const COMPANIONS = 'hijo|hija|hijos|papa|viejo|vieja|mama|hermano|hermana|amigo|amiga|novio|novia|pareja|esposo|esposa|marido|mujer|sobrino|sobrina|primo|prima|nene|nena|abuelo|tio|cunado|companero';

function detectPartySize(t: string): number | undefined {
  const explicit = t.match(/\b(?:somos|para|seriamos|vamos) (\d)\b(?! ?(?:hs|horas|h\b|:|y media|y cuarto))|\b(\d) (?:cortes|turnos|personas|barbas)\b/);
  if (explicit) {
    const n = Number(explicit[1] ?? explicit[2]);
    if (n >= 1 && n <= 5) return n;
  }
  const mentions = t.match(new RegExp(`\\bmis? (?:${COMPANIONS})\\b`, 'g'))?.length ?? 0;
  // "para mí y mi hijo", "mi hijo y yo", "a mí y a mi papá"
  // "para mí" cuenta solo si no sigue un acompañante ("para mi hijo" = una sola persona)
  const self = new RegExp(`\\b(?:para|a) mi\\b(?! (?:${COMPANIONS})\\b)|\\byo\\b|\\bme (?:lo )?corto\\b|\\by otro para\\b`);
  if (mentions > 0 && self.test(t)) return 1 + mentions;
  if (/\bmis hijos\b/.test(t)) return 3;
  return undefined;
}


// Palabras que pueden acompañar un día/hora en un pedido de turno ("y para mañana tipo 5?")
const WHEN_WORDS = new Set([
  ...STOPWORDS, ...Object.keys(WEEKDAYS), ...Object.keys(MONTHS),
  'hoy', 'manana', 'pasado', 'tarde', 'noche', 'mediodia', 'las', 'tipo', 'eso', 'por', 'hs', 'horas', 'h', 'media',
  'cuarto', 'menos', 'que', 'viene', 'proximo', 'siguiente', 'este', 'esta', 'dia', 'puede', 'puedo', 'podes', 'podria',
  'tenes', 'tienen', 'hay', 'algo', 'mejor', 'si', 'ok', 'dale', 'bueno', 'porfa', 'favor', 'me', 'te', 'lo', 'le',
  'hola', 'buenas', 'buen', 'temprano', 'despues', 'antes', 'primera', 'ultima', 'hora', 'o', 'sino', 'ahora',
]);

/** ¿El texto habla solo de cuándo (día, hora, franja), sin otro tema? Tolera una palabra extra. */
function onlyAboutWhen(t: string): boolean {
  const other = t.split(' ').filter((w) => w && !WHEN_WORDS.has(w) && !/^\d/.test(w) && !/^\d{1,2}[:./-]\d{1,2}/.test(w));
  return other.length <= 1;
}

export function interpret(text: string, ctx: InterpreterContext): Interpretation {
  const t = wordsToDigits(normalize(text));
  const result: Interpretation = {};

  const intent = detectIntent(t);
  const serviceId = detectService(t, ctx.services);
  const date = detectDate(t, ctx.today);
  const period = detectPeriod(t);
  const time = detectTime(t, period);

  const partySize = detectPartySize(t);
  if (serviceId) result.serviceId = serviceId;
  if (partySize && partySize > 1) result.partySize = partySize;
  if (date) result.date = date;
  if (time) result.time = time;
  if (period && !time) result.period = period;

  // Si menciona un servicio sin otra intención, es un pedido de turno.
  // Un día u hora sueltos ("mañana a las 5") también, pero solo si el mensaje no habla de otra cosa:
  // "vamos a jugar al fútbol hoy" no es un pedido de turno.
  if (intent && intent !== 'greeting') result.intent = intent;
  else if (serviceId || result.partySize || ((date || time || period) && onlyAboutWhen(t))) result.intent = 'book';
  else if (intent) result.intent = intent;
  return result;
}
