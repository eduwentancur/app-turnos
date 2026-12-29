"use client";

import { useEffect, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth/auth-context";
import { FullScreenLoader } from "@/components/ui";
import { NewBookingAlert } from "@/components/new-booking-alert";

const NAV = [
  { href: "/", label: "Inicio", ready: true },
  { href: "/turnos", label: "Turnos", ready: true },
  { href: "/servicios", label: "Servicios", ready: true },
  { href: "/horarios", label: "Horarios", ready: true },
  { href: "/profesionales", label: "Profesionales", ready: true },
  { href: "/clientes", label: "Clientes", ready: true },
  { href: "/negocio", label: "Negocio y bot", ready: true },
  { href: "/simulador", label: "Simulador WhatsApp", ready: true, ownerOnly: true },
  { href: "/cuenta", label: "Mi cuenta", ready: true },
];

export default function PanelLayout({ children }: { children: ReactNode }) {
  const { status, user, logout } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (status === "unauthenticated") router.replace("/login");
  }, [status, router]);

  if (status !== "authenticated" || !user) return <FullScreenLoader />;

  const inAdmin = pathname.startsWith("/admin");
  // Negocio suspendido: solo el aviso (el superadmin igual puede entrar a su panel de plataforma)
  if (user.barbershop.suspended && !(user.isPlatformAdmin && inAdmin)) {
    return <SuspendedScreen name={user.barbershop.name} isPlatformAdmin={user.isPlatformAdmin} onLogout={() => void logout()} />;
  }

  return (
    <div className="flex flex-1 flex-col md:flex-row">
      <aside className="flex shrink-0 flex-col border-b border-stone-200 bg-white md:w-60 md:border-b-0 md:border-r">
        <div className="flex items-center gap-2.5 px-5 py-5">
          <span className="flex size-8 items-center justify-center rounded-lg bg-stone-900 text-white">✂</span>
          <span className="font-semibold">{user.barbershop.name}</span>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-3 pb-3 md:flex-col md:pb-0">
          {NAV.filter((item) => !("ownerOnly" in item && item.ownerOnly) || user?.role === "OWNER").map((item) =>
            item.ready ? (
              <Link
                key={item.href}
                href={item.href}
                className={`whitespace-nowrap rounded-lg px-3 py-2 text-sm transition ${
                  (item.href === "/" ? pathname === "/" : pathname.startsWith(item.href))
                    ? "bg-stone-100 font-medium text-stone-900"
                    : "text-stone-600 hover:bg-stone-50 hover:text-stone-900"
                }`}
              >
                {item.label}
              </Link>
            ) : (
              <span
                key={item.href}
                className="flex cursor-not-allowed items-center justify-between gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-sm text-stone-400"
              >
                {item.label}
                <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[10px] uppercase tracking-wide">
                  Pronto
                </span>
              </span>
            ),
          )}
          {user.isPlatformAdmin && (
            <Link
              href="/admin"
              className={`whitespace-nowrap rounded-lg px-3 py-2 text-sm transition md:mt-2 md:border-t md:border-stone-100 md:pt-3 ${
                inAdmin ? "bg-amber-50 font-medium text-amber-900" : "text-amber-800 hover:bg-amber-50"
              }`}
            >
              👑 Turnito (superadmin)
            </Link>
          )}
          <NewBookingAlert />
        </nav>
        <div className="mt-auto hidden border-t border-stone-200 p-4 md:block">
          <p className="truncate text-sm font-medium">{user.name}</p>
          <p className="truncate text-xs text-stone-500">{user.email}</p>
          <button
            onClick={() => void logout()}
            className="mt-3 text-sm text-stone-600 underline-offset-4 hover:text-stone-900 hover:underline"
          >
            Cerrar sesión
          </button>
        </div>
      </aside>
      <main className="flex-1 p-5 md:p-8">{children}</main>
    </div>
  );
}

function SuspendedScreen({ name, isPlatformAdmin, onLogout }: { name: string; isPlatformAdmin: boolean; onLogout: () => void }) {
  return (
    <main className="flex flex-1 items-center justify-center p-6">
      <div className="max-w-md rounded-2xl border border-amber-200 bg-white p-8 text-center shadow-sm">
        <p className="text-4xl">⏸</p>
        <h1 className="mt-3 text-xl font-semibold">Cuenta suspendida</h1>
        <p className="mt-2 text-sm text-stone-600">
          La cuenta de <strong>{name}</strong> en Turnito está suspendida, así que el panel y el bot de WhatsApp están en pausa. Tus datos
          (turnos, clientes, servicios) están guardados y vuelven apenas se reactive.
        </p>
        <p className="mt-3 text-sm text-stone-600">Para reactivarla, comunicate con Turnito.</p>
        <div className="mt-6 flex justify-center gap-3">
          {isPlatformAdmin && (
            <Link href="/admin" className="rounded-lg bg-stone-900 px-4 py-2 text-sm font-medium text-white">
              Ir al panel de Turnito
            </Link>
          )}
          <button onClick={onLogout} className="rounded-lg border border-stone-300 px-4 py-2 text-sm">
            Cerrar sesión
          </button>
        </div>
      </div>
    </main>
  );
}
