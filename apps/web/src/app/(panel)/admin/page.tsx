"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/lib/auth/auth-context";
import { errorMessage, parseApiError } from "@/lib/api-client";
import { Alert, FullScreenLoader } from "@/components/ui";
import { BUSINESS_TYPE_LABEL, formatDay, paymentBadge, type BusinessSummary, type PlatformSummary } from "@/lib/platform/types";
import { usd } from "@/lib/whatsapp/usage";

type Filter = "all" | "attention" | "suspended";

export default function PlatformPage() {
  const { user, apiFetch } = useAuth();
  const [summary, setSummary] = useState<PlatformSummary | null>(null);
  const [businesses, setBusinesses] = useState<BusinessSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");

  useEffect(() => {
    let cancelled = false;
    const get = async <T,>(path: string) => {
      const res = await apiFetch(path);
      if (!res.ok) throw await parseApiError(res);
      return (await res.json()) as T;
    };
    Promise.all([get<PlatformSummary>("/api/platform/summary"), get<BusinessSummary[]>("/api/platform/businesses")])
      .then(([s, b]) => {
        if (cancelled) return;
        setSummary(s);
        setBusinesses(b);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [apiFetch]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (businesses ?? [])
      .filter((b) =>
        filter === "suspended"
          ? b.status === "SUSPENDED"
          : filter === "attention"
            ? b.status === "ACTIVE" && (b.paymentState === "OVERDUE" || b.paymentState === "DUE_SOON")
            : true,
      )
      .filter((b) => !q || `${b.name} ${b.owner?.name ?? ""} ${b.owner?.email ?? ""}`.toLowerCase().includes(q));
  }, [businesses, filter, query]);

  if (!user?.isPlatformAdmin) return <Alert>Esta sección es solo para administradores de Turnito.</Alert>;
  if (error) return <Alert>{error}</Alert>;
  if (!summary || !businesses) return <FullScreenLoader />;

  const cards = [
    { label: "Negocios activos", value: summary.active, hint: `${summary.total} en total` },
    { label: "Ingreso mensual", value: `US$ ${summary.monthlyRevenueUsd}`, hint: "cuotas de los activos" },
    { label: "Pagos vencidos", value: summary.overdue, hint: `${summary.dueSoon} vencen esta semana`, alert: summary.overdue > 0 },
    { label: "Suspendidos", value: summary.suspended, hint: "panel y bot apagados" },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">👑 Turnito</h1>
          <p className="mt-1 text-sm text-stone-500">Tus clientes: suscripción, pagos y WhatsApp de cada negocio.</p>
        </div>
        <Link href="/admin/nuevo" className="rounded-lg bg-stone-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-stone-800">
          + Nuevo negocio
        </Link>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((c) => (
          <div key={c.label} className={`rounded-2xl border bg-white p-4 shadow-sm ${c.alert ? "border-red-200" : "border-stone-200"}`}>
            <p className="text-xs font-medium uppercase tracking-wide text-stone-500">{c.label}</p>
            <p className={`mt-1 text-2xl font-semibold ${c.alert ? "text-red-700" : ""}`}>{c.value}</p>
            <p className="mt-0.5 text-xs text-stone-400">{c.hint}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            ["all", "Todos"],
            ["attention", "Para cobrar"],
            ["suspended", "Suspendidos"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            onClick={() => setFilter(value)}
            className={`rounded-full border px-3 py-1 text-sm ${filter === value ? "border-stone-900 bg-stone-900 text-white" : "border-stone-300 text-stone-600"}`}
          >
            {label}
          </button>
        ))}
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar negocio o dueño…"
          className="ml-auto w-full rounded-lg border border-stone-300 px-3 py-1.5 text-sm outline-none focus:border-amber-600 sm:w-64"
        />
      </div>

      <div className="overflow-x-auto rounded-2xl border border-stone-200 bg-white shadow-sm">
        <table className="w-full min-w-[760px] text-sm">
          <thead className="border-b border-stone-200 text-left text-xs uppercase tracking-wide text-stone-500">
            <tr>
              <th className="px-4 py-3 font-medium">Negocio</th>
              <th className="px-4 py-3 font-medium">Estado</th>
              <th className="px-4 py-3 font-medium">Pago</th>
              <th className="px-4 py-3 font-medium">Cuota</th>
              <th className="px-4 py-3 font-medium">WhatsApp</th>
              <th className="px-4 py-3 font-medium">Uso (30 días)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {shown.map((b) => {
              const pay = paymentBadge(b);
              return (
                <tr key={b.id} className="hover:bg-stone-50">
                  <td className="px-4 py-3">
                    <Link href={`/admin/${b.id}`} className="font-medium text-stone-900 hover:underline">
                      {b.name}
                    </Link>
                    <p className="text-xs text-stone-500">
                      {BUSINESS_TYPE_LABEL[b.businessType] ?? b.businessType} · {b.owner?.email ?? "sin dueño"}
                    </p>
                  </td>
                  <td className="px-4 py-3">
                    {b.status === "ACTIVE" ? (
                      <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">Activo</span>
                    ) : (
                      <span className="rounded-md bg-stone-200 px-2 py-0.5 text-xs font-medium text-stone-700">⏸ Suspendido</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <span className={`rounded-md border px-2 py-0.5 text-xs font-medium ${pay.style}`}>{pay.label}</span>
                    {b.paidUntil && <p className="mt-0.5 text-xs text-stone-400">hasta {formatDay(b.paidUntil)}</p>}
                  </td>
                  <td className="px-4 py-3">{b.monthlyFeeUsd != null ? `US$ ${b.monthlyFeeUsd}` : "—"}</td>
                  <td className="px-4 py-3 text-xs">
                    {b.whatsapp.connected ? (
                      <span className="text-emerald-700">✓ {b.whatsapp.displayPhone ?? (b.whatsapp.viaEnv ? "desde .env" : "conectado")}</span>
                    ) : (
                      <span className="text-stone-400">Sin conectar</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs text-stone-600">
                    {b.stats.appointmentsLast30Days} turnos · {b.stats.customers} clientes
                    <p className="text-stone-400" title="Mensajes de WhatsApp de este mes y costo estimado de Meta">
                      💬 {b.whatsappUsage.serviceMessages + b.whatsappUsage.templateMessages} msj · {usd(b.whatsappUsage.estimatedUsd)}
                    </p>
                  </td>
                </tr>
              );
            })}
            {shown.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-sm text-stone-400">
                  No hay negocios para mostrar.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
