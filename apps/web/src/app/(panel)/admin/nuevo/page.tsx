"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth/auth-context";
import { errorMessage, parseApiError } from "@/lib/api-client";
import { Alert, Button, Field } from "@/components/ui";
import { BUSINESS_TYPE_LABEL, type BusinessDetail } from "@/lib/platform/types";

export default function NewBusinessPage() {
  const { apiFetch } = useAuth();
  const router = useRouter();
  const [form, setForm] = useState({
    name: "",
    businessType: "BARBERSHOP",
    address: "",
    ownerName: "",
    ownerEmail: "",
    monthlyFeeUsd: "15",
    paidUntil: "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ business: BusinessDetail; ownerPassword: string | null } | null>(null);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch("/api/platform/businesses", {
        method: "POST",
        body: JSON.stringify({
          name: form.name,
          businessType: form.businessType,
          ownerName: form.ownerName,
          ownerEmail: form.ownerEmail,
          ...(form.address.trim() ? { address: form.address.trim() } : {}),
          ...(form.monthlyFeeUsd.trim() ? { monthlyFeeUsd: Number(form.monthlyFeeUsd) } : {}),
          ...(form.paidUntil ? { paidUntil: form.paidUntil } : {}),
        }),
      });
      if (!res.ok) throw await parseApiError(res);
      setCreated((await res.json()) as { business: BusinessDetail; ownerPassword: string | null });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (created) {
    const loginUrl = typeof window !== "undefined" ? `${window.location.origin}/login` : "/login";
    const message =
      `¡Hola, ${created.business.owner?.name.split(" ")[0] ?? ""}! Ya tenés tu cuenta de Turnito 🎉\n\n` +
      `Entrá a: ${loginUrl}\nEmail: ${created.business.owner?.email}\n` +
      (created.ownerPassword ? `Contraseña: ${created.ownerPassword}\n\n` : "\n") +
      `Cambiá la contraseña en "Mi cuenta" y cargá tus servicios y horarios.`;
    return (
      <div className="max-w-xl space-y-5">
        <h1 className="text-2xl font-semibold tracking-tight">✅ {created.business.name} creado</h1>
        <Alert tone="success">
          Se creó el negocio con su dueño, un profesional y horario de lunes a sábado de 9 a 20 (lo pueden cambiar).
        </Alert>
        {created.ownerPassword && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm">
            <p className="font-medium text-amber-900">Contraseña inicial del dueño (se muestra una sola vez):</p>
            <p className="mt-2 select-all rounded-lg bg-white px-3 py-2 font-mono text-base">{created.ownerPassword}</p>
          </div>
        )}
        <div className="space-y-2">
          <p className="text-sm font-medium">Mensaje para mandarle:</p>
          <textarea readOnly value={message} rows={8} className="w-full rounded-lg border border-stone-300 p-3 font-mono text-xs" />
          <Button variant="secondary" onClick={() => void navigator.clipboard?.writeText(message)}>
            Copiar mensaje
          </Button>
        </div>
        <div className="flex gap-3">
          <Button onClick={() => router.push(`/admin/${created.business.id}`)}>Ir al negocio (conectar WhatsApp)</Button>
          <Link href="/admin" className="rounded-lg px-4 py-2.5 text-sm text-stone-600 hover:bg-stone-100">
            Volver a la lista
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-xl space-y-6">
      <div>
        <Link href="/admin" className="text-sm text-stone-500 hover:underline">
          ← Turnito
        </Link>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Nuevo negocio</h1>
        <p className="mt-1 text-sm text-stone-500">Crea el negocio y la cuenta del dueño para que entre a su panel.</p>
      </div>
      <form onSubmit={submit} noValidate className="space-y-4 rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
        {error && <Alert>{error}</Alert>}
        <Field label="Nombre del negocio" placeholder="Uñas Sofi" value={form.name} onChange={set("name")} autoFocus />
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-stone-700">Rubro</span>
          <select
            value={form.businessType}
            onChange={set("businessType")}
            className="block w-full rounded-lg border border-stone-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-amber-600"
          >
            {Object.entries(BUSINESS_TYPE_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Field label="Dirección" hint="opcional" value={form.address} onChange={set("address")} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nombre del dueño" placeholder="Sofía López" value={form.ownerName} onChange={set("ownerName")} />
          <Field label="Email del dueño" type="email" placeholder="sofi@gmail.com" value={form.ownerEmail} onChange={set("ownerEmail")} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Cuota mensual (US$)" type="number" min={0} value={form.monthlyFeeUsd} onChange={set("monthlyFeeUsd")} />
          <Field label="Pagado hasta" hint="ej. fin del mes de prueba" type="date" value={form.paidUntil} onChange={set("paidUntil")} />
        </div>
        <Button type="submit" loading={busy} disabled={!form.name.trim() || !form.ownerName.trim() || !form.ownerEmail.trim()}>
          Crear negocio
        </Button>
      </form>
    </div>
  );
}
