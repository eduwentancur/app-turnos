"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useAuth } from "@/lib/auth/auth-context";
import { errorMessage, parseApiError } from "@/lib/api-client";
import { Alert, Button, Field, FullScreenLoader, Modal, TextArea } from "@/components/ui";
import { BUSINESS_TYPE_LABEL, formatDay, paymentBadge, type BusinessDetail } from "@/lib/platform/types";
import { WhatsappUsageCard } from "@/components/whatsapp-usage-card";
import { USAGE_PRICING } from "@/lib/whatsapp/usage";

const card = "space-y-4 rounded-2xl border border-stone-200 bg-white p-6 shadow-sm";

export default function BusinessAdminPage() {
  const { id } = useParams<{ id: string }>();
  const { apiFetch } = useAuth();
  const [b, setB] = useState<BusinessDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmSuspend, setConfirmSuspend] = useState(false);
  const [newPassword, setNewPassword] = useState<{ email: string; password: string } | null>(null);

  const request = useCallback(
    async <T,>(path: string, init?: RequestInit): Promise<T> => {
      const res = await apiFetch(path, init);
      if (!res.ok) throw await parseApiError(res);
      return (await res.json()) as T;
    },
    [apiFetch],
  );

  useEffect(() => {
    let cancelled = false;
    request<BusinessDetail>(`/api/platform/businesses/${id}`)
      .then((d) => {
        if (!cancelled) setB(d);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [id, request]);

  /** Ejecuta una acción que devuelve el negocio actualizado. */
  const act = async (key: string, path: string, init: RequestInit, ok?: string) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      setB(await request<BusinessDetail>(path, init));
      if (ok) setNotice(ok);
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setBusy(null);
    }
  };

  if (!b) return error ? <Alert>{error}</Alert> : <FullScreenLoader />;
  const pay = paymentBadge(b);
  const base = `/api/platform/businesses/${b.id}`;

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <Link href="/admin" className="text-sm text-stone-500 hover:underline">
          ← Turnito
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">{b.name}</h1>
          {b.status === "ACTIVE" ? (
            <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">Activo</span>
          ) : (
            <span className="rounded-md bg-stone-200 px-2 py-0.5 text-xs font-medium text-stone-700">⏸ Suspendido</span>
          )}
          <span className={`rounded-md border px-2 py-0.5 text-xs font-medium ${pay.style}`}>{pay.label}</span>
        </div>
        <p className="mt-1 text-sm text-stone-500">
          {BUSINESS_TYPE_LABEL[b.businessType] ?? b.businessType} · {b.owner ? `${b.owner.name} (${b.owner.email})` : "sin dueño"} · cliente desde{" "}
          {formatDay(b.createdAt.slice(0, 10))}
        </p>
      </div>

      {error && <Alert>{error}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}

      {/* Suscripción */}
      <section className={card}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-medium">Suscripción</h2>
            <p className="mt-1 text-sm text-stone-500">
              {b.paidUntil ? `Pagado hasta el ${formatDay(b.paidUntil)}` : "Sin fecha de pago cargada"} ·{" "}
              {b.monthlyFeeUsd != null ? `US$ ${b.monthlyFeeUsd}/mes` : "sin cuota"}
            </p>
          </div>
          {b.status === "ACTIVE" ? (
            <Button variant="dangerGhost" onClick={() => setConfirmSuspend(true)}>
              ⏸ Suspender
            </Button>
          ) : (
            <Button loading={busy === "activate"} onClick={() => void act("activate", `${base}/activate`, { method: "POST" }, "Negocio reactivado.")}>
              ▶ Reactivar
            </Button>
          )}
        </div>
        <PaymentForm
          fee={b.monthlyFeeUsd}
          busy={busy === "pay"}
          onSubmit={(body) => act("pay", `${base}/payments`, { method: "POST", body: JSON.stringify(body) }, "Pago registrado.")}
        />
        <SubscriptionForm
          key={`${b.paidUntil}-${b.monthlyFeeUsd}-${b.platformNotes}`}
          business={b}
          busy={busy === "sub"}
          onSubmit={(body) => act("sub", base, { method: "PATCH", body: JSON.stringify(body) }, "Datos guardados.")}
        />
        {b.payments.length > 0 && (
          <div>
            <p className="mb-2 text-sm font-medium">Pagos registrados</p>
            <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200 text-sm">
              {b.payments.map((p) => (
                <li key={p.id} className="flex flex-wrap justify-between gap-2 px-3 py-2">
                  <span>
                    {formatDay(p.createdAt.slice(0, 10))} · {p.months} {p.months === 1 ? "mes" : "meses"}
                    {p.amountUsd != null && ` · US$ ${p.amountUsd}`}
                    {p.note && <span className="text-stone-500"> · {p.note}</span>}
                  </span>
                  <span className="text-stone-500">hasta {formatDay(p.paidUntil)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* WhatsApp */}
      <WhatsappSection
        business={b}
        busy={busy === "wa"}
        onConnect={(body) => act("wa", `${base}/whatsapp`, { method: "PUT", body: JSON.stringify(body) }, "WhatsApp conectado.")}
        onDisconnect={() => void act("wa", `${base}/whatsapp`, { method: "DELETE" }, "WhatsApp desconectado.")}
        onSetFlow={(bookingFlowId) =>
          act(
            "flow",
            `${base}/whatsapp/flow`,
            { method: "PUT", body: JSON.stringify({ bookingFlowId }) },
            bookingFlowId ? "Formulario de reserva activado." : "Formulario quitado: se reserva por chat.",
          )
        }
        flowBusy={busy === "flow"}
      />

      {/* Mensajes de WhatsApp */}
      <WhatsappUsageCard
        className={card}
        report={{ pricing: USAGE_PRICING, current: b.whatsappUsage, history: b.whatsappUsageHistory }}
      />

      {/* Usuarios */}
      <section className={card}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-medium">Usuarios del negocio</h2>
            <p className="mt-1 text-sm text-stone-500">
              {b.stats.appointmentsLast30Days} turnos en los últimos 30 días · {b.stats.customers} clientes
            </p>
          </div>
          <Button
            variant="secondary"
            loading={busy === "pwd"}
            onClick={async () => {
              setBusy("pwd");
              setError(null);
              try {
                setNewPassword(await request(`${base}/owner/reset-password`, { method: "POST" }));
              } catch (err) {
                setError(errorMessage(err));
              } finally {
                setBusy(null);
              }
            }}
          >
            🔑 Nueva contraseña al dueño
          </Button>
        </div>
        <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200 text-sm">
          {b.users.map((u) => (
            <li key={u.id} className="flex justify-between gap-2 px-3 py-2">
              <span>
                {u.name} <span className="text-stone-500">· {u.email}</span>
              </span>
              <span className="text-xs text-stone-500">{u.role === "OWNER" ? "Dueño" : "Empleado"}</span>
            </li>
          ))}
        </ul>
      </section>

      <Modal open={confirmSuspend} title={`¿Suspender ${b.name}?`} onClose={() => setConfirmSuspend(false)}>
        <div className="space-y-4 text-sm">
          <p>Mientras esté suspendido:</p>
          <ul className="list-disc space-y-1 pl-5 text-stone-600">
            <li>El dueño entra al panel pero solo ve el aviso de cuenta suspendida.</li>
            <li>El bot de WhatsApp deja de responder y no salen recordatorios.</li>
            <li>No se borra nada: al reactivarlo (o registrar un pago) vuelve todo como estaba.</li>
          </ul>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirmSuspend(false)}>
              Cancelar
            </Button>
            <Button
              variant="danger"
              loading={busy === "suspend"}
              onClick={async () => {
                if (await act("suspend", `${base}/suspend`, { method: "POST" }, "Negocio suspendido.")) setConfirmSuspend(false);
              }}
            >
              Suspender
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={newPassword !== null} title="Nueva contraseña del dueño" onClose={() => setNewPassword(null)}>
        {newPassword && (
          <div className="space-y-3 text-sm">
            <p>
              Pasale estos datos a <strong>{newPassword.email}</strong>. Se cerraron sus sesiones abiertas.
            </p>
            <p className="select-all rounded-lg bg-stone-100 px-3 py-2 font-mono text-base">{newPassword.password}</p>
            <p className="text-xs text-stone-500">Se muestra una sola vez. Que la cambie en &quot;Mi cuenta&quot;.</p>
          </div>
        )}
      </Modal>
    </div>
  );
}

function PaymentForm({
  fee,
  busy,
  onSubmit,
}: {
  fee: number | null;
  busy: boolean;
  onSubmit: (body: { months: number; amountUsd?: number; note?: string }) => Promise<boolean>;
}) {
  const [months, setMonths] = useState("1");
  const [amount, setAmount] = useState(fee != null ? String(fee) : "");
  const [note, setNote] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    const ok = await onSubmit({
      months: Number(months),
      ...(amount.trim() ? { amountUsd: Number(amount) } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
    });
    if (ok) setNote("");
  }

  return (
    <form onSubmit={submit} noValidate className="rounded-xl bg-stone-50 p-4">
      <p className="mb-3 text-sm font-medium">💵 Registrar pago</p>
      <div className="grid gap-3 sm:grid-cols-[110px_130px_1fr_auto] sm:items-end">
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-stone-700">Meses</span>
          <select
            value={months}
            onChange={(e) => setMonths(e.target.value)}
            className="block w-full rounded-lg border border-stone-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-amber-600"
          >
            {[1, 2, 3, 6, 12].map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <Field label="Monto (US$)" type="number" min={0} value={amount} onChange={(e) => setAmount(e.target.value)} />
        <Field label="Nota" hint="opcional" placeholder="Transferencia MP" value={note} onChange={(e) => setNote(e.target.value)} />
        <Button type="submit" loading={busy}>
          Registrar
        </Button>
      </div>
      <p className="mt-2 text-xs text-stone-500">Extiende el vencimiento y, si estaba suspendido, lo reactiva.</p>
    </form>
  );
}

function SubscriptionForm({
  business,
  busy,
  onSubmit,
}: {
  business: BusinessDetail;
  busy: boolean;
  onSubmit: (body: { monthlyFeeUsd: number | null; paidUntil: string | null; platformNotes: string | null }) => Promise<boolean>;
}) {
  const [fee, setFee] = useState(business.monthlyFeeUsd != null ? String(business.monthlyFeeUsd) : "");
  const [paidUntil, setPaidUntil] = useState(business.paidUntil ?? "");
  const [notes, setNotes] = useState(business.platformNotes ?? "");

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit({ monthlyFeeUsd: fee.trim() ? Number(fee) : null, paidUntil: paidUntil || null, platformNotes: notes.trim() || null });
      }}
      className="space-y-3"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Cuota mensual (US$)" type="number" min={0} value={fee} onChange={(e) => setFee(e.target.value)} />
        <Field label="Pagado hasta" hint="corrección manual" type="date" value={paidUntil} onChange={(e) => setPaidUntil(e.target.value)} />
      </div>
      <TextArea label="Notas internas" hint="no las ve el negocio" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      <Button type="submit" variant="secondary" loading={busy}>
        Guardar
      </Button>
    </form>
  );
}

function WhatsappSection({
  business,
  busy,
  onConnect,
  onDisconnect,
  onSetFlow,
  flowBusy,
}: {
  business: BusinessDetail;
  busy: boolean;
  onConnect: (body: { phoneNumberId: string; accessToken: string; displayPhone?: string }) => Promise<boolean>;
  onDisconnect: () => void;
  onSetFlow: (bookingFlowId: string | null) => Promise<boolean>;
  flowBusy: boolean;
}) {
  const [phoneNumberId, setPhoneNumberId] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [displayPhone, setDisplayPhone] = useState("");
  const [editing, setEditing] = useState(!business.whatsapp.connected);
  const wa = business.whatsapp;
  const [flowId, setFlowId] = useState(wa.bookingFlowId ?? "");

  return (
    <section className={card}>
      <div>
        <h2 className="font-medium">WhatsApp</h2>
        <p className="mt-1 text-sm text-stone-500">
          {wa.connected
            ? wa.viaEnv
              ? "Conectado con el número de las variables de entorno (.env)."
              : `Conectado${wa.displayPhone ? `: ${wa.displayPhone}` : ""}. El token está guardado cifrado.`
            : "Sin conectar: el bot de este negocio no responde."}
        </p>
      </div>
      {!editing ? (
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => setEditing(true)}>
            Cambiar número o token
          </Button>
          {wa.connected && !wa.viaEnv && (
            <Button variant="dangerGhost" loading={busy} onClick={onDisconnect}>
              Desconectar
            </Button>
          )}
        </div>
      ) : (
        <form
          noValidate
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await onConnect({ phoneNumberId: phoneNumberId.trim(), accessToken: accessToken.trim(), ...(displayPhone.trim() ? { displayPhone: displayPhone.trim() } : {}) });
            if (ok) {
              setAccessToken("");
              setEditing(false);
            }
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Phone Number ID" hint="Meta → WhatsApp → Configuración de la API" value={phoneNumberId} onChange={(e) => setPhoneNumberId(e.target.value)} />
            <Field label="Número visible" hint="opcional" placeholder="+54 9 376 412-3456" value={displayPhone} onChange={(e) => setDisplayPhone(e.target.value)} />
          </div>
          <Field
            label="Token de acceso permanente"
            hint="de un usuario del sistema"
            type="password"
            autoComplete="off"
            value={accessToken}
            onChange={(e) => setAccessToken(e.target.value)}
          />
          <p className="text-xs text-stone-500">
            El webhook es el mismo para todos los negocios (la app de Meta de Turnito). Este número tiene que estar dado de alta en esa app.
          </p>
          <div className="flex gap-2">
            <Button type="submit" loading={busy} disabled={!phoneNumberId.trim() || accessToken.trim().length < 20}>
              Guardar conexión
            </Button>
            {wa.connected && (
              <Button variant="secondary" onClick={() => setEditing(false)}>
                Cancelar
              </Button>
            )}
          </div>
        </form>
      )}

      {wa.connected && !wa.viaEnv && (
        <div className="space-y-2 rounded-lg border border-stone-200 p-4">
          <h3 className="text-sm font-medium">📋 Formulario de reserva (WhatsApp Flows)</h3>
          <p className="text-xs text-stone-500">
            {wa.bookingFlowId
              ? `Activo (ID ${wa.bookingFlowId}): al tocar "Reservar turno", el cliente elige todo en un formulario. Un turno usa 2 mensajes en vez de 6.`
              : "Sin formulario: se reserva por chat. Subilo con pnpm --filter api flows:setup --business " + business.slug + " (lo guarda solo) o pegá acá el ID."}
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-56">
              <Field label="ID del formulario" value={flowId} onChange={(e) => setFlowId(e.target.value)} placeholder="1234567890123456" />
            </div>
            <Button variant="secondary" loading={flowBusy} disabled={!/^\d{6,25}$/.test(flowId.trim()) || flowId.trim() === wa.bookingFlowId} onClick={() => void onSetFlow(flowId.trim())}>
              Guardar
            </Button>
            {wa.bookingFlowId && (
              <Button
                variant="dangerGhost"
                loading={flowBusy}
                onClick={async () => {
                  if (await onSetFlow(null)) setFlowId("");
                }}
              >
                Quitar
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
