"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@/lib/auth/auth-context";
import { errorMessage, parseApiError } from "@/lib/api-client";
import type { Service } from "@/lib/services/types";
import type { Week, WeekDay } from "@/lib/schedule/types";
import { Alert, Button, Field, FullScreenLoader, Modal, Toggle } from "@/components/ui";
import { WeekEditor } from "../horarios/week-editor";

interface Professional {
  id: string;
  name: string;
  isActive: boolean;
  serviceIds: string[];
  hasOwnHours: boolean;
}

const card = "rounded-2xl border border-stone-200 bg-white p-5 shadow-sm";

export default function ProfessionalsPage() {
  const { user, apiFetch } = useAuth();
  const canEdit = user?.role === "OWNER";
  const [pros, setPros] = useState<Professional[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Professional | "new" | null>(null);
  const [hoursFor, setHoursFor] = useState<Professional | null>(null);

  const request = useCallback(
    async <T,>(path: string, init?: RequestInit): Promise<T> => {
      const res = await apiFetch(path, init);
      if (!res.ok) throw await parseApiError(res);
      return (res.status === 204 ? undefined : await res.json()) as T;
    },
    [apiFetch],
  );

  const reload = useCallback(async () => {
    const [p, s] = await Promise.all([request<Professional[]>("/api/barbers"), request<Service[]>("/api/services")]);
    setPros(p);
    setServices(s);
  }, [request]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([request<Professional[]>("/api/barbers"), request<Service[]>("/api/services")])
      .then(([p, s]) => {
        if (cancelled) return;
        setPros(p);
        setServices(s);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [request]);

  const toggleActive = async (p: Professional) => {
    setError(null);
    try {
      await request(`/api/barbers/${p.id}`, { method: "PATCH", body: JSON.stringify({ isActive: !p.isActive }) });
      await reload();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  if (loading) return <FullScreenLoader />;
  const serviceName = (id: string) => services.find((s) => s.id === id)?.name;

  return (
    <div className="max-w-3xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Profesionales</h1>
          <p className="mt-1 text-sm text-stone-500">
            Quiénes atienden, qué servicios hace cada uno y en qué horario. Si hay más de uno, el cliente elige con quién en WhatsApp.
          </p>
        </div>
        {canEdit && <Button onClick={() => setEditing("new")}>+ Agregar profesional</Button>}
      </div>

      {error && <Alert>{error}</Alert>}

      <ul className="space-y-3">
        {pros.map((p) => {
          const names = p.serviceIds.map(serviceName).filter(Boolean);
          return (
            <li key={p.id} className={`${card} ${p.isActive ? "" : "opacity-60"}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium">
                    {p.name} {!p.isActive && <span className="ml-1 rounded bg-stone-100 px-1.5 py-0.5 text-xs text-stone-500">Inactivo</span>}
                  </p>
                  <p className="mt-1 text-sm text-stone-500">
                    {names.length ? names.join(" · ") : <span className="text-amber-700">No tiene servicios asignados: no se le pueden dar turnos</span>}
                  </p>
                  <p className="mt-1 text-xs text-stone-400">{p.hasOwnHours ? "🕒 Horario propio" : "🕒 Usa el horario general del negocio"}</p>
                </div>
                {canEdit && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="ghost" onClick={() => setHoursFor(p)}>
                      Horario
                    </Button>
                    <Button variant="ghost" onClick={() => setEditing(p)}>
                      Editar
                    </Button>
                    <Toggle checked={p.isActive} label={p.isActive ? "Desactivar" : "Activar"} onChange={() => void toggleActive(p)} />
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      <Modal open={editing !== null} title={editing === "new" ? "Nuevo profesional" : "Editar profesional"} onClose={() => setEditing(null)}>
        {editing !== null && (
          <ProfessionalForm
            key={editing === "new" ? "new" : editing.id}
            initial={editing === "new" ? null : editing}
            services={services}
            onCancel={() => setEditing(null)}
            onDelete={
              editing === "new"
                ? undefined
                : async () => {
                    await request(`/api/barbers/${editing.id}`, { method: "DELETE" });
                    await reload();
                    setEditing(null);
                  }
            }
            onSave={async (body) => {
              if (editing === "new") await request("/api/barbers", { method: "POST", body: JSON.stringify(body) });
              else await request(`/api/barbers/${editing.id}`, { method: "PATCH", body: JSON.stringify(body) });
              await reload();
              setEditing(null);
            }}
          />
        )}
      </Modal>

      <Modal open={hoursFor !== null} title={`Horario de ${hoursFor?.name ?? ""}`} onClose={() => setHoursFor(null)}>
        {hoursFor && (
          <HoursEditor
            key={hoursFor.id}
            pro={hoursFor}
            request={request}
            onDone={async () => {
              await reload();
              setHoursFor(null);
            }}
          />
        )}
      </Modal>
    </div>
  );
}

function ProfessionalForm({
  initial,
  services,
  onSave,
  onDelete,
  onCancel,
}: {
  initial: Professional | null;
  services: Service[];
  onSave: (body: { name: string; serviceIds: string[] }) => Promise<void>;
  onDelete?: () => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(initial ? initial.serviceIds : services.filter((s) => s.isActive).map((s) => s.id)),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSave({ name: name.trim(), serviceIds: [...selected] });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {error && <Alert>{error}</Alert>}
      <Field label="Nombre" placeholder="Camila" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-stone-700">Servicios que hace</legend>
        {services.length === 0 ? (
          <p className="text-sm text-stone-400">Todavía no cargaste servicios.</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {services.map((s) => (
              <label key={s.id} className="flex items-center gap-2 rounded-lg border border-stone-200 px-3 py-2 text-sm">
                <input type="checkbox" checked={selected.has(s.id)} onChange={() => toggle(s.id)} className="size-4 accent-stone-900" />
                <span className={s.isActive ? "" : "text-stone-400"}>
                  {s.name}
                  {!s.isActive && " (inactivo)"}
                </span>
              </label>
            ))}
          </div>
        )}
      </fieldset>
      <div className="flex flex-wrap justify-between gap-2">
        {onDelete ? (
          <Button
            variant="dangerGhost"
            disabled={busy}
            onClick={() => {
              setError(null);
              onDelete().catch((err: unknown) => setError(errorMessage(err)));
            }}
          >
            Borrar
          </Button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" loading={busy} disabled={name.trim().length < 2}>
            Guardar
          </Button>
        </div>
      </div>
    </form>
  );
}

function HoursEditor({
  pro,
  request,
  onDone,
}: {
  pro: Professional;
  request: <T>(path: string, init?: RequestInit) => Promise<T>;
  onDone: () => Promise<void>;
}) {
  const [initial, setInitial] = useState<WeekDay[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // Sin horario propio, arranca desde el general del negocio
    const path = pro.hasOwnHours ? `/api/schedule/working-hours?barberId=${pro.id}` : "/api/schedule/working-hours";
    request<Week>(path)
      .then((w) => setInitial(w.days))
      .catch((err: unknown) => setError(errorMessage(err)));
  }, [pro, request]);

  if (error) return <Alert>{error}</Alert>;
  if (!initial) return <p className="text-sm text-stone-500">Cargando…</p>;

  return (
    <div className="space-y-4">
      <p className="text-sm text-stone-500">
        {pro.hasOwnHours
          ? "Este profesional tiene un horario propio."
          : "Ahora usa el horario general del negocio. Si lo cambiás acá, pasa a tener su propio horario."}
      </p>
      <WeekEditor
        initial={initial}
        canEdit
        onSave={async (days) => {
          await request(`/api/schedule/working-hours`, { method: "PUT", body: JSON.stringify({ barberId: pro.id, days }) });
          await onDone();
        }}
      />
      {pro.hasOwnHours && (
        <Button
          variant="secondary"
          onClick={() => {
            request(`/api/schedule/working-hours`, { method: "PUT", body: JSON.stringify({ barberId: pro.id, days: [] }) })
              .then(onDone)
              .catch((err: unknown) => setError(errorMessage(err)));
          }}
        >
          Volver al horario general
        </Button>
      )}
    </div>
  );
}
