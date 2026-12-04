"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/lib/auth/auth-context";
import { formatDate, spokenDate, todayIn } from "@/lib/format";
import {
  BOOKING_SOUND_OPTIONS,
  getBookingSound,
  onBookingSoundChange,
  playBookingSound,
  setBookingSound,
  unlockBookingSound,
  type BookingSound,
} from "@/lib/booking-sound";
import type { Appointment } from "@/lib/appointments/types";

const POLL_MS = 15_000;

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
  const [sound, setSound] = useState<BookingSound>(getBookingSound);
  const [alert, setAlert] = useState<string | null>(null);
  // Hasta el primer toque el navegador no deja sonar: se avisa para que no pase desapercibido
  const [unlocked, setUnlocked] = useState(false);
  const cursor = useRef<string | null>(null);
  const known = useRef(new Set<string>());

  // El navegador solo deja sonar después de un toque: se "despierta" el audio con el primer clic
  useEffect(() => {
    const unlock = () => {
      unlockBookingSound();
      setUnlocked(true);
    };
    window.addEventListener("pointerdown", unlock, { once: true });
    const off = onBookingSoundChange(setSound);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      off();
    };
  }, []);

  const changeSound = (value: BookingSound) => {
    setBookingSound(value);
    unlockBookingSound();
    setUnlocked(true);
    void playBookingSound(value, "Juan, mañana a las 17:30");
    if (value !== "off" && "Notification" in window && Notification.permission === "default") void Notification.requestPermission();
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
    const a = fresh[0];
    const spoken =
      fresh.length === 1
        ? `${a.guestName ?? a.customer.name.split(" ")[0]}, ${spokenDate(a.localDate, todayIn(Intl.DateTimeFormat().resolvedOptions().timeZone))} a las ${a.localStart}`
        : `Entraron ${fresh.length} turnos`;
    void playBookingSound(getBookingSound(), spoken);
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
      <label className="flex items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-sm text-stone-600">
        <span className="sr-only md:not-sr-only">Aviso:</span>
        <select
          value={sound}
          onChange={(e) => changeSound(e.target.value as BookingSound)}
          title="Sonido cuando entra un turno por WhatsApp"
          className="min-w-0 flex-1 rounded-md border border-stone-200 bg-white px-2 py-1 text-sm outline-none focus:border-amber-600"
        >
          {BOOKING_SOUND_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {sound !== "off" && !unlocked && (
        <p className="whitespace-nowrap px-3 text-xs text-amber-700">👆 Tocá la pantalla para activar el sonido</p>
      )}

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
