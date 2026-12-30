"use client";

import { monthLabel, usd, type UsageReport } from "@/lib/whatsapp/usage";

/** Mensajes que mandó el bot este mes y lo que Meta va a cobrar aproximadamente. */
export function WhatsappUsageCard({ report, className = "" }: { report: UsageReport; className?: string }) {
  const { current, pricing, history } = report;
  const usedFree = Math.min(current.serviceMessages, pricing.freeServicePerMonth);
  const pct = Math.round((usedFree / pricing.freeServicePerMonth) * 100);
  return (
    <section className={className}>
      <div>
        <h2 className="font-medium">💬 Mensajes de WhatsApp · {monthLabel(current.month)}</h2>
        <p className="mt-1 text-sm text-stone-500">
          Meta cobra cada mensaje que manda el bot, a la tarjeta de la cuenta de WhatsApp Business del número. Esto es una estimación; la
          factura real es la de Meta.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Respuestas del bot" value={current.serviceMessages.toLocaleString("es-AR")} hint={`${current.freeServiceLeft.toLocaleString("es-AR")} gratis restantes`} />
        <Stat label="Recordatorios" value={current.templateMessages.toLocaleString("es-AR")} hint={`${usd(pricing.templateUsd)} c/u aprox.`} />
        <Stat label="Costo estimado" value={usd(current.estimatedUsd)} hint="este mes" strong />
      </div>

      <div>
        <div className="flex justify-between text-xs text-stone-500">
          <span>Respuestas gratis usadas</span>
          <span>
            {usedFree.toLocaleString("es-AR")} de {pricing.freeServicePerMonth.toLocaleString("es-AR")}
          </span>
        </div>
        <div className="mt-1 h-2 overflow-hidden rounded-full bg-stone-100">
          <div className={`h-full rounded-full ${pct >= 90 ? "bg-red-500" : pct >= 70 ? "bg-amber-500" : "bg-emerald-500"}`} style={{ width: `${pct}%` }} />
        </div>
        <p className="mt-1 text-xs text-stone-500">
          Pasadas las {pricing.freeServicePerMonth.toLocaleString("es-AR")}, cada respuesta cuesta {usd(pricing.serviceUsd)} aprox. Los
          recordatorios se cobran siempre.
        </p>
      </div>

      {history.length > 0 && (
        <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200 text-sm">
          {history.map((m) => (
            <li key={m.month} className="flex justify-between px-4 py-2">
              <span className="capitalize text-stone-600">{monthLabel(m.month)}</span>
              <span className="text-stone-500">
                {m.serviceMessages} resp. · {m.templateMessages} record. · <b className="text-stone-800">{usd(m.estimatedUsd)}</b>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Stat({ label, value, hint, strong }: { label: string; value: string; hint: string; strong?: boolean }) {
  return (
    <div className={`rounded-lg border px-4 py-3 ${strong ? "border-amber-200 bg-amber-50" : "border-stone-200"}`}>
      <p className="text-xs text-stone-500">{label}</p>
      <p className="mt-0.5 text-xl font-semibold tracking-tight">{value}</p>
      <p className="text-xs text-stone-400">{hint}</p>
    </div>
  );
}
