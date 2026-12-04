/**
 * Sonido del aviso de turno nuevo. Se guarda por navegador (cada tablet o PC elige el suyo).
 * - "chime": campanita
 * - "voice": una voz dice "Nuevo turno" y para quién es
 * - "both": campanita y después la voz
 * - "off": sin sonido (solo el cartel)
 */
export type BookingSound = "chime" | "voice" | "both" | "off";

export const BOOKING_SOUND_OPTIONS: { value: BookingSound; label: string }[] = [
  { value: "chime", label: "🔔 Campanita" },
  { value: "voice", label: "🗣️ Voz: \"Nuevo turno\"" },
  { value: "both", label: "🔔 + 🗣️ Campanita y voz" },
  { value: "off", label: "🔕 Sin sonido" },
];

const KEY = "turnito:sound";
const CHANGE_EVENT = "turnito:sound-change";

export function getBookingSound(): BookingSound {
  try {
    const v = localStorage.getItem(KEY);
    // "on" es el valor de la versión anterior (solo campanita)
    if (v === "on") return "chime";
    return v === "chime" || v === "voice" || v === "both" ? v : "off";
  } catch {
    return "off";
  }
}

export function setBookingSound(value: BookingSound): void {
  try {
    localStorage.setItem(KEY, value);
  } catch {
    // sin almacenamiento: vale solo para esta pestaña
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: value }));
}

/** Avisa cuando se cambia el sonido desde otra parte del panel. */
export function onBookingSoundChange(listener: (value: BookingSound) => void): () => void {
  const handler = (e: Event) => listener((e as CustomEvent<BookingSound>).detail);
  window.addEventListener(CHANGE_EVENT, handler);
  return () => window.removeEventListener(CHANGE_EVENT, handler);
}

let audio: AudioContext | null = null;

/**
 * Los navegadores solo dejan sonar después de un toque del usuario:
 * esto "despierta" el audio y la voz (se llama en el primer clic).
 */
export function unlockBookingSound(): void {
  audio ??= new AudioContext();
  void audio.resume();
  if ("speechSynthesis" in window) window.speechSynthesis.getVoices();
}

function playChime(): Promise<void> {
  audio ??= new AudioContext();
  const ctx = audio;
  const now = ctx.currentTime;
  [880, 1320].forEach((freq, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    const start = now + i * 0.18;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.35, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.6);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start);
    osc.stop(start + 0.65);
  });
  return new Promise((resolve) => setTimeout(resolve, 800));
}

function spanishVoice(): SpeechSynthesisVoice | undefined {
  const voices = window.speechSynthesis.getVoices();
  return (
    voices.find((v) => v.lang === "es-AR") ??
    voices.find((v) => v.lang.startsWith("es-") && /latin|419|mx|us/i.test(`${v.lang} ${v.name}`)) ??
    voices.find((v) => v.lang.startsWith("es"))
  );
}

function speak(text: string): void {
  if (!("speechSynthesis" in window)) return;
  const utterance = new SpeechSynthesisUtterance(text);
  const voice = spanishVoice();
  if (voice) utterance.voice = voice;
  utterance.lang = voice?.lang ?? "es-AR";
  utterance.rate = 1;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utterance);
}

/** Reproduce el aviso elegido. `detail` es lo que dice la voz después de "Nuevo turno". */
export async function playBookingSound(type: BookingSound, detail?: string): Promise<void> {
  if (type === "off") return;
  if (type === "chime" || type === "both") await playChime();
  if (type === "voice" || type === "both") speak(detail ? `Nuevo turno. ${detail}` : "Nuevo turno");
}
