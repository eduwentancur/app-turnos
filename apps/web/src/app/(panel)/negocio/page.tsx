"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@/lib/auth/auth-context";
import { errorMessage, parseApiError } from "@/lib/api-client";
import { Alert, Button, Field, Spinner, Toggle } from "@/components/ui";
import { WhatsappUsageCard } from "@/components/whatsapp-usage-card";
import type { UsageReport } from "@/lib/whatsapp/usage";

interface Settings {
  id: string;
  name: string;
  businessType: string;
  address: string | null;
  phone: string | null;
  paymentAlias: string | null;
  paymentHolder: string | null;
  botPaused: boolean;
  bookingFlowEnabled: boolean;
  bookingFlowAvailable: boolean;
  reminderFirstEnabled: boolean;
  reminderFirstHours: number;
  reminderSecondEnabled: boolean;
  reminderSecondHours: number;
}

interface MutedPhone {
  id: string;
  phone: string;
  label: string | null;
}

const BUSINESS_TYPES = [
  { value: "BARBERSHOP", label: "💈 Barbería" },
  { value: "HAIR_SALON", label: "💇‍♀️ Peluquería" },
  { value: "NAILS", label: "💅 Uñas / Manicura" },
  { value: "BEAUTY", label: "✨ Estética" },
  { value: "WAXING", label: "✨ Depilación" },
  { value: "OTHER", label: "📅 Otro" },
];

const card = "space-y-4 rounded-2xl border border-stone-200 bg-white p-6 shadow-sm";

export default function BusinessPage() {
  const { user, apiFetch } = useAuth();
  const isOwner = user?.role === "OWNER";
  const [settings, setSettings] = useState<Settings | null>(null);
  const [muted, setMuted] = useState<MutedPhone[]>([]);
  const [usage, setUsage] = useState<UsageReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const request = useCallback(
    async <T,>(path: string, init?: RequestInit): Promise<T> => {
      const res = await apiFetch(path, init);
      if (!res.ok) throw await parseApiError(res);
      return (res.status === 204 ? undefined : await res.json()) as T;
    },
    [apiFetch],
  );

  useEffect(() => {
    Promise.all([request<Settings>("/api/barbershop"), request<MutedPhone[]>("/api/barbershop/muted-phones")])
      .then(([s, m]) => {
        setSettings(s);
        setMuted(m);
      })
      .catch((err: unknown) => setError(errorMessage(err)));
    // El contador es informativo: si falla, el resto de la página sigue andando
    request<UsageReport>("/api/whatsapp/usage").then(setUsage, () => setUsage(null));
  }, [request]);

  const save = (patch: Partial<Settings>) =>
    request<Settings>("/api/barbershop", { method: "PATCH", body: JSON.stringify(patch) }).then((s) => {
      setSettings(s);
      return s;
    });

  if (error && !settings) return <Alert>{error}</Alert>;
  if (!settings) return <Spinner />;

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Negocio y bot</h1>
        <p className="mt-1 text-sm text-stone-500">Datos que ve el cliente en WhatsApp y cuándo responde el bot.</p>
      </div>

      <BotSection settings={settings} isOwner={isOwner} onSave={save} />
      <RemindersSection settings={settings} isOwner={isOwner} onSave={save} />
      {usage && <WhatsappUsageCard report={usage} className={card} />}
      <MutedSection
        muted={muted}
        isOwner={isOwner}
        onAdd={async (phone, label) => {
          const created = await request<MutedPhone>("/api/barbershop/muted-phones", {
            method: "POST",
            body: JSON.stringify({ phone, ...(label ? { label } : {}) }),
          });
          setMuted((list) => [created, ...list]);
        }}
        onRemove={async (id) => {
          await request<void>(`/api/barbershop/muted-phones/${id}`, { method: "DELETE" });
          setMuted((list) => list.filter((m) => m.id !== id));
        }}
      />
      <DetailsSection key={settings.id} settings={settings} isOwner={isOwner} onSave={save} />
    </div>
  );
}

function BotSection({
  settings,
  isOwner,
  onSave,
}: {
  settings: Settings;
  isOwner: boolean;
  onSave: (patch: Partial<Settings>) => Promise<Settings>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const paused = settings.botPaused;

  return (
    <section className={`${card} ${paused ? "border-amber-300 bg-amber-50/50" : ""}`}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="font-medium">{paused ? "⏸ Bot en pausa" : "🤖 Bot activo"}</h2>
          <p className="mt-1 text-sm text-stone-500">
            {paused
              ? "No le responde a nadie. Los mensajes quedan para que los contestes vos."
              : "Responde solo a los clientes y les da turnos las 24 horas."}
          </p>
        </div>
        <Toggle
          checked={!paused}
          disabled={!isOwner || saving}
          label="Bot activo"
          onChange={async (active) => {
            setSaving(true);
            setError(null);
            try {
              await onSave({ botPaused: !active });
            } catch (err) {
              setError(errorMessage(err));
            } finally {
              setSaving(false);
            }
          }}
        />
      </div>
      {settings.bookingFlowAvailable && (
        <div className="flex items-start justify-between gap-4 border-t border-stone-100 pt-4">
          <div>
            <h3 className="text-sm font-medium">📋 Reservar con formulario</h3>
            <p className="mt-1 text-sm text-stone-500">
              {settings.bookingFlowEnabled
                ? "El cliente elige servicio, día y horario en un formulario dentro de WhatsApp. Gasta menos mensajes."
                : "Se reserva por chat, con listas paso a paso."}
            </p>
          </div>
          <Toggle
            checked={settings.bookingFlowEnabled}
            disabled={!isOwner || saving}
            label="Reservar con formulario"
            onChange={async (on) => {
              setSaving(true);
              setError(null);
              try {
                await onSave({ bookingFlowEnabled: on });
              } catch (err) {
                setError(errorMessage(err));
              } finally {
                setSaving(false);
              }
            }}
          />
        </div>
      )}
      {error && <Alert>{error}</Alert>}
    </section>
  );
}

const FIRST_HOURS = [3, 6, 12, 24, 48, 72];
const SECOND_HOURS = [1, 2, 3, 4, 6, 12];
const hoursLabel = (h: number) => (h === 1 ? "1 hora antes" : h % 24 === 0 ? `${h / 24 === 1 ? "1 día" : `${h / 24} días`} antes (${h} h)` : `${h} horas antes`);

function RemindersSection({
  settings,
  isOwner,
  onSave,
}: {
  settings: Settings;
  isOwner: boolean;
  onSave: (patch: Partial<Settings>) => Promise<Settings>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const update = async (patch: Partial<Settings>) => {
    setBusy(true);
    setError(null);
    try {
      await onSave(patch);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const rows = [
    {
      title: "Primer recordatorio",
      enabledKey: "reminderFirstEnabled",
      hoursKey: "reminderFirstHours",
      options: FIRST_HOURS.filter((h) => h > settings.reminderSecondHours),
    },
    {
      title: "Segundo recordatorio",
      enabledKey: "reminderSecondEnabled",
      hoursKey: "reminderSecondHours",
      options: SECOND_HOURS.filter((h) => h < settings.reminderFirstHours),
    },
  ] as const;

  return (
    <section className={card}>
      <div>
        <h2 className="font-medium">⏰ Recordatorios automáticos</h2>
        <p className="mt-1 text-sm text-stone-500">
          El bot le escribe al cliente antes del turno con los botones &quot;Confirmo ✅&quot; y &quot;Cancelar turno&quot;. Si cancela, el horario
          queda libre solo.
        </p>
      </div>
      <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200">
        {rows.map((row) => {
          const enabled = settings[row.enabledKey];
          const hours = settings[row.hoursKey];
          const options = row.options.includes(hours as never) ? row.options : [...row.options, hours].sort((x, y) => x - y);
          return (
            <li key={row.title} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="flex items-center gap-3">
                <Toggle
                  checked={enabled}
                  disabled={!isOwner || busy}
                  label={row.title}
                  onChange={(v) => void update({ [row.enabledKey]: v })}
                />
                <span className={`text-sm font-medium ${enabled ? "" : "text-stone-400"}`}>{row.title}</span>
              </div>
              <select
                value={hours}
                disabled={!isOwner || busy || !enabled}
                onChange={(e) => void update({ [row.hoursKey]: Number(e.target.value) })}
                className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm outline-none focus:border-amber-600 disabled:opacity-50"
              >
                {options.map((h) => (
                  <option key={h} value={h}>
                    {hoursLabel(h)}
                  </option>
                ))}
              </select>
            </li>
          );
        })}
      </ul>
      {error && <Alert>{error}</Alert>}
      <p className="text-xs text-stone-500">
        Si el turno se reservó con menos anticipación que el recordatorio, ese recordatorio no se manda (el cliente acaba de recibir la
        confirmación).
      </p>
      <p className="text-xs text-stone-500">
        💡 Meta cobra cada recordatorio (unos US$ 0,03). Con uno solo, el día anterior, alcanza para la mayoría de los negocios.
      </p>
    </section>
  );
}

function MutedSection({
  muted,
  isOwner,
  onAdd,
  onRemove,
}: {
  muted: MutedPhone[];
  isOwner: boolean;
  onAdd: (phone: string, label: string) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
}) {
  const [phone, setPhone] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onAdd(phone, label.trim());
      setPhone("");
      setLabel("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={card}>
      <div>
        <h2 className="font-medium">Números a los que el bot no responde</h2>
        <p className="mt-1 text-sm text-stone-500">
          Amigos, familia, proveedores… El bot ignora sus mensajes y los contestás vos.
        </p>
      </div>

      {isOwner && (
        <form onSubmit={submit} noValidate className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <Field label="Teléfono" placeholder="3764 123456" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <Field label="Quién es" hint="opcional" placeholder="Juan (fútbol)" value={label} onChange={(e) => setLabel(e.target.value)} />
          <Button type="submit" loading={busy} disabled={phone.trim().length < 8}>
            Agregar
          </Button>
        </form>
      )}
      {error && <Alert>{error}</Alert>}

      {muted.length === 0 ? (
        <p className="text-sm text-stone-400">Todavía no agregaste ninguno.</p>
      ) : (
        <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200">
          {muted.map((m) => (
            <li key={m.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{m.label ?? m.phone}</p>
                {m.label && <p className="text-xs text-stone-500">{m.phone}</p>}
              </div>
              {isOwner && (
                <Button variant="dangerGhost" onClick={() => void onRemove(m.id).catch((err: unknown) => setError(errorMessage(err)))}>
                  Quitar
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DetailsSection({
  settings,
  isOwner,
  onSave,
}: {
  settings: Settings;
  isOwner: boolean;
  onSave: (patch: Partial<Settings>) => Promise<Settings>;
}) {
  const [form, setForm] = useState({
    name: settings.name,
    businessType: settings.businessType,
    address: settings.address ?? "",
    phone: settings.phone ?? "",
    paymentAlias: settings.paymentAlias ?? "",
    paymentHolder: settings.paymentHolder ?? "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    setSaved(false);
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await onSave(form);
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className={card}>
      <h2 className="font-medium">Datos del negocio</h2>
      {error && <Alert>{error}</Alert>}
      {saved && <Alert tone="success">Cambios guardados.</Alert>}
      <fieldset disabled={!isOwner} className="space-y-4">
        <Field label="Nombre" value={form.name} onChange={set("name")} />
        <label className="block">
          <span className="mb-1.5 flex items-baseline justify-between gap-2 text-sm font-medium text-stone-700">
            Rubro
            <span className="text-xs font-normal text-stone-400">Cambia cómo habla el bot (barbero, estilista, manicurista…)</span>
          </span>
          <select
            value={form.businessType}
            onChange={set("businessType")}
            className="block w-full rounded-lg border border-stone-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-amber-600"
          >
            {BUSINESS_TYPES.map((b) => (
              <option key={b.value} value={b.value}>
                {b.label}
              </option>
            ))}
          </select>
        </label>
        <Field label="Dirección" hint="El bot la manda con el link de Google Maps" value={form.address} onChange={set("address")} />
        <Field label="Teléfono" value={form.phone} onChange={set("phone")} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Alias para pagar" hint="Mercado Pago o banco" placeholder="barberia.bf.mp" value={form.paymentAlias} onChange={set("paymentAlias")} />
          <Field label="Titular" hint="opcional" placeholder="Bruno F." value={form.paymentHolder} onChange={set("paymentHolder")} />
        </div>
        <p className="text-xs text-stone-500">
          Si cargás un alias, el bot lo manda al confirmar un turno y cuando le piden &quot;el alias&quot; o &quot;para la seña&quot;.
        </p>
      </fieldset>
      {isOwner && (
        <Button type="submit" loading={saving}>
          Guardar
        </Button>
      )}
    </form>
  );
}
