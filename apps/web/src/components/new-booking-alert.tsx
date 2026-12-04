"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/lib/auth/auth-context";
import { formatDate } from "@/lib/format";
import type { Appointment } from "@/lib/appointments/types";

const POLL_MS = 15_000;
const SOUND_KEY = "turnito:sound";

/** Campanita con Web Audio: no necesita archivos de sonido. */
function playChime(ctx: AudioContext) {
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
}

function readSoundPref(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) === "on";
  } catch {
    return false;
  }
}

function describe(fresh: Appointment[]): string {
  const a = fresh[0];
  const who = a.guestName ? `${a.guestName} (reservó ${a.customer.name})` : a.customer.name;
  return fresh.length === 1
    ? `${who} · ${a.service.name} · ${formatDate(a.localDate)} ${a.localStart}`
    : `Entraron ${fresh.length} turnos nuevos por WhatsApp`;
}

/**
 * Avisa en todo el panel (con sonido, si está activado) cuando alguien reserva
 * por WhatsApp. Pensado para dejar el panel abierto en una tablet en el local.
 */
export function NewBookingAlert() {
  const { apiFetch } = useAuth();
  const [soundOn, setSoundOn] = useState(readSoundPref);
  const [alert, setAlert] = useState<string | null>(null);
  const audio = useRef<AudioContext | null>(null);
  const cursor = useRef<string | null>(null);
  const known = useRef(new Set<string>());

  // El navegador solo deja reproducir sonido después de un toque del usuario:
  // la preferencia se recuerda, pero el audio se "despierta" con el primer clic.
  useEffect(() => {
    if (!readSoundPref()) return;
    const unlock = () => {
      audio.current ??= new AudioContext();
      void audio.current.resume();
    };
    window.addEventListener("pointerdown", unlock, { once: true });
    return () => window.removeEventListener("pointerdown", unlock);
  }, []);

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    try {
      localStorage.setItem(SOUND_KEY, next ? "on" : "off");
    } catch {
      // sin almacenamiento: queda activo solo en esta sesión
    }
    if (next) {
      audio.current ??= new AudioContext();
      void audio.current.resume().then(() => audio.current && playChime(audio.current));
      if ("Notification" in window && Notification.permission === "default") void Notification.requestPermission();
    }
  };

  const check = useCallback(async () => {
    // Primera vez: arranca desde hace 2 minutos y toma como "ya vistos" los que haya
    const first = cursor.current === null;
    const since = cursor.current ?? new Date(Date.now() - 120_000).toISOString();
    const res = await apiFetch(`/api/appointments/recent?since=${encodeURIComponent(since)}`);
    if (!res.ok) return;
    const rows = (await res.json()) as Appointment[];
    const fresh = rows.filter((a) => !known.current.has(a.id));
    rows.forEach((a) => known.current.add(a.id));
    // El cursor sale de la hora del servidor, así no depende del reloj de la tablet
    if (rows.length) cursor.current = rows[0].createdAt;
    else if (first) cursor.current = since;
    if (first || fresh.length === 0) return;

    const message = describe(fresh);
    setAlert(message);
    if (readSoundPref() && audio.current) playChime(audio.current);
    if (document.visibilityState !== "visible" && "Notification" in window && Notification.permission === "granted") {
      new Notification("📲 Nuevo turno por WhatsApp", { body: message });
    }
  }, [apiFetch]);

  useEffect(() => {
    void check().catch(() => undefined);
    const id = setInterval(() => void check().catch(() => undefined), POLL_MS);
    return () => clearInterval(id);
  }, [check]);

  return (
    <>
      <button
        onClick={toggleSound}
        title={soundOn ? "Sonido de turnos nuevos activado" : "Activar sonido cuando entra un turno"}
        className={`whitespace-nowrap rounded-lg px-3 py-2 text-left text-sm transition ${
          soundOn ? "text-emerald-700 hover:bg-emerald-50" : "text-stone-500 hover:bg-stone-50"
        }`}
      >
        {soundOn ? "🔔 Sonido activado" : "🔕 Activar sonido"}
      </button>

      {alert && (
        <div
          role="status"
          className="fixed right-4 top-4 z-50 w-[min(22rem,calc(100vw-2rem))] rounded-xl border border-emerald-200 bg-white p-4 shadow-lg"
        >
          <div className="flex items-start gap-3">
            <span className="text-2xl">📲</span>
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-stone-900">Nuevo turno por WhatsApp</p>
              <p className="mt-0.5 text-sm text-stone-600">{alert}</p>
              <Link
                href="/turnos"
                onClick={() => setAlert(null)}
                className="mt-2 inline-block text-sm font-medium text-emerald-700 hover:underline"
              >
                Ver en Turnos →
              </Link>
            </div>
            <button onClick={() => setAlert(null)} aria-label="Cerrar" className="text-stone-400 hover:text-stone-700">
              ✕
            </button>
          </div>
        </div>
      )}
    </>
  );
}
