# App Turnos

Sistema de gestión de turnos para barberías: los clientes reservan por WhatsApp y el dueño administra todo desde un panel web.

## Stack

| Capa | Tecnología |
|---|---|
| Frontend | Next.js 16 (App Router) + TypeScript + Tailwind CSS 4 |
| Backend | NestJS 12 (ESM) + TypeScript |
| Base de datos | PostgreSQL 17 (Docker en local) |
| ORM | Prisma 7 + `@prisma/adapter-pg` |
| Validación | Zod (Standard Schema) |
| Tests | Vitest + Supertest |
| Monorepo | pnpm workspaces |

## Estructura

```
apps/
  api/        API NestJS (puerto 3001, prefijo /api)
  web/        Panel administrativo Next.js (puerto 3000)
packages/     Código compartido (tipos/schemas) — se usa desde el MVP
docker-compose.yml   PostgreSQL local
setup.ps1            Instalación automática en Windows
```

## Requisitos

- Node.js 22 o superior (recomendado 24 LTS)
- pnpm 10 (`npm i -g pnpm` o `corepack enable`)
- Docker Desktop (con WSL2 en Windows)
- Git

## Puesta en marcha

### Opción rápida (Windows)

```powershell
powershell -ExecutionPolicy Bypass -File .\setup.ps1
pnpm dev
```

### Manual

```bash
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env.local
pnpm install          # también genera el cliente de Prisma
pnpm db:up            # levanta PostgreSQL
pnpm db:deploy        # aplica migraciones
# generá JWT_ACCESS_SECRET en apps/api/.env (ver comentario en .env.example)
SEED_ADMIN_EMAIL=tu@email.com pnpm db:seed   # muestra la contraseña inicial una vez
pnpm dev              # API + web en paralelo
```

- API: http://localhost:3001/api/health
- Panel: http://localhost:3000

## Scripts (raíz)

| Script | Qué hace |
|---|---|
| `pnpm dev` | API y web en modo desarrollo |
| `pnpm db:up` / `pnpm db:down` | Levanta / baja PostgreSQL |
| `pnpm db:migrate` | Crea y aplica una migración nueva (desarrollo) |
| `pnpm db:deploy` | Aplica migraciones pendientes |
| `pnpm db:update` | Aplica migraciones y regenera el cliente de Prisma (usar después de `git pull`) |
| `pnpm db:seed` | Crea barbería, barbero y administrador (idempotente) |
| `pnpm db:studio` | Abre Prisma Studio |
| `pnpm build` / `pnpm lint` | Build y lint de ambas apps |
| `pnpm --filter api test` / `test:e2e` | Tests de la API |

## Decisiones de arquitectura

- **Monolito modular**: un módulo NestJS por dominio (`auth`, `services`, `schedules`, `availability`, `appointments`, `customers`, `whatsapp`). Controllers sin lógica de negocio; servicios sin conocimiento de HTTP.
- **Multi-tenant por fila**: cada entidad tiene `barbershopId`. Arranca con una barbería; sumar otra no requiere cambios de esquema.
- **Anti-solapamiento garantizado por PostgreSQL**: `EXCLUDE USING gist` sobre `(barberId, tstzrange(startsAt, endsAt))` para turnos `PENDING`/`CONFIRMED`. Cancelar libera el horario automáticamente. Ver la migración inicial.
- **Fechas en UTC** (`timestamptz`); los horarios semanales se guardan en hora local de la barbería (`timezone`).
- **Disponibilidad agrupada por franjas** (Mañana / Tarde / Noche, cortes configurables por barbería) para alimentar tanto el panel como las listas interactivas de WhatsApp (máx. 10 filas por mensaje).
- **Pago fuera del sistema**: se cobra en el local; el turno guarda `priceAtBooking` para estadísticas.

## Autenticación

- **Access token** JWT (HS256, 15 min) en memoria del navegador; se envía como `Authorization: Bearer`.
- **Refresh token** opaco y rotativo (7 días) en cookie `HttpOnly` + `SameSite=Strict`, path `/api/auth`. En la base solo se guarda su SHA-256.
- Reusar un refresh token ya rotado (fuera de una ventana de 10 s para carreras entre pestañas) revoca **todas** las sesiones del usuario.
- Contraseñas con **Argon2id**. Login limitado a 5 intentos/minuto por IP.
- Todo endpoint es privado por defecto; los públicos se marcan con `@Public()`.
- El panel llama a `/api/*` en su propio origen y Next.js lo reenvía a la API (sin CORS).

| Endpoint | Descripción |
|---|---|
| `POST /api/auth/login` | Email + contraseña → access token + cookie de refresh |
| `POST /api/auth/refresh` | Renueva la sesión (rota la cookie) |
| `POST /api/auth/logout` | Revoca la sesión actual |
| `GET /api/auth/me` | Usuario autenticado |
| `PATCH /api/auth/password` | Cambia la contraseña y cierra las demás sesiones |

## Servicios

| Endpoint | Rol | Descripción |
|---|---|---|
| `GET /api/services?includeInactive=true` | Todos | Lista (por defecto solo activos) |
| `GET /api/services/:id` | Todos | Detalle |
| `POST /api/services` | OWNER | Alta (se asigna a todos los barberos activos) |
| `PATCH /api/services/:id` | OWNER | Edición parcial / activar-desactivar |
| `DELETE /api/services/:id` | OWNER | Solo si no tiene turnos; si tiene, se desactiva |

- Nombre: 2–24 caracteres (límite de una fila de lista de WhatsApp), único por barbería sin distinguir mayúsculas.
- Duración: 5–480 min, múltiplo de 5. Precio: ≥ 0, hasta 2 decimales.

## Horarios y bloqueos

| Endpoint | Rol | Descripción |
|---|---|---|
| `GET /api/schedule/working-hours?barberId=` | Todos | Semana (7 días) con sus franjas en hora local |
| `PUT /api/schedule/working-hours` | OWNER | Reemplaza la semana completa (atómico) |
| `GET /api/schedule/time-offs?from=AAAA-MM-DD` | Todos | Bloqueos desde una fecha (por defecto hoy) |
| `POST /api/schedule/time-offs` | OWNER | Bloqueo de día(s) completo(s) o rango horario |
| `DELETE /api/schedule/time-offs/:id` | OWNER | Quita un bloqueo |

- Hasta 4 franjas por día, sin superposición (las franjas separadas modelan el descanso).
- Sin `barberId` = horario general de la barbería; con `barberId` = horario propio de ese barbero.
- Los bloqueos se reciben en fecha/hora local y se guardan en UTC según la zona horaria de la barbería.
  Al crear uno se informa cuántos turnos activos caen dentro (`conflictingAppointments`).

## Disponibilidad

| Endpoint | Descripción |
|---|---|
| `GET /api/availability?serviceId=&date=AAAA-MM-DD[&barberId=]` | Horarios libres del día agrupados en Mañana / Tarde / Noche |
| `GET /api/availability/days?serviceId=[&from=&days=14&barberId=]` | Cantidad de horarios libres por día |
| `GET /api/barbers` | Barberos de la barbería |

Cómo se calcula (`slot-calculator.ts`, función pura con tests unitarios):

1. Franjas del día: las propias del barbero si tiene, si no las generales de la barbería.
2. Se generan inicios cada `slotStepMinutes` (30 por defecto) donde el servicio entra completo antes del cierre.
3. Se descartan los que se superponen con turnos activos (`PENDING`/`CONFIRMED`) o bloqueos.
4. Se descartan los que empiezan dentro de los próximos 30 min. Se puede reservar hasta 60 días adelante.
5. Con varios barberos, un horario está libre si al menos uno lo está (`barberIds`).

`AvailabilityService.findFreeBarbers()` valida un horario puntual y es lo que usará la reserva antes de confirmar.
La pantalla **Vista del cliente** simula el flujo de WhatsApp (servicio → día → horario) con la paginación de 10 filas.

## Turnos

| Endpoint | Descripción |
|---|---|
| `GET /api/appointments?from=&to=[&status=&barberId=&includeCancelled=true]` | Turnos de un rango (máx. 62 días) |
| `GET /api/appointments/:id` | Detalle |
| `POST /api/appointments` | Reserva (cliente existente `customerId` o nuevo `customer: {name, phone}`) |
| `PATCH /api/appointments/:id/reschedule` | Reprograma a otro horario libre |
| `POST /api/appointments/:id/cancel` | Cancela y libera el horario |
| `PATCH /api/appointments/:id/status` | `COMPLETED` / `NO_SHOW` (después de la hora) |
| `GET /api/customers?search=&sort=recent\|frequent\|inactive\|name&page=&pageSize=` | Clientes con estadísticas |
| `GET /api/customers/:id` | Ficha con estadísticas e historial de turnos |
| `PATCH /api/customers/:id` | Edita nombre, teléfono (normalizado, único) y notas |

- Cada reserva se valida contra la disponibilidad real (`findFreeBarbers`) y, además, la exclusion
  constraint de PostgreSQL rechaza choques simultáneos → `409 Ese horario se acaba de ocupar`.
- El cliente se identifica por teléfono (como en WhatsApp). Se normaliza a E.164 con reglas para Argentina
  (`3764 123456` → `+5493764123456`).
- OWNER puede reservar fuera del horario de atención (`allowOutsideSchedule`); igual se evitan choques.
- El precio queda congelado en el turno (`priceAtBooking`) para estadísticas.
- Estadísticas de cliente: una *visita* es un turno pasado que no fue cancelado ni marcado "no vino"
  (si nadie lo marcó, se asume que vino). Las notas del cliente se muestran en el detalle de cada turno.

## Bot de WhatsApp

Menú (lista interactiva): **Reservar turno · Mis turnos · Cambiar un turno · Cancelar un turno · Servicios y precios ·
Ubicación y horarios**. También responde a "hola", "menú" y a los números 1 a 6.

Reserva: nombre (solo clientes nuevos; ofrece usar el nombre de perfil de WhatsApp) → servicio → barbero (si hay más
de uno) → día (próximos días con lugar, máx. 10) → horario (agrupado Mañana/Tarde/Noche, 9 por página + "Ver más") →
confirmar. Se guarda con `source = WHATSAPP` y aparece en el calendario del panel.

Estructura (`apps/api/src/modules/whatsapp/`):

| Archivo | Responsabilidad |
|---|---|
| `bot/messages.ts` | Mensajes independientes del canal (texto, botones, lista) con los límites de WhatsApp |
| `bot/cloud-api.mapper.ts` | Conversión a payloads de la Cloud API y parseo de webhooks |
| `bot/bot.service.ts` | Idempotencia, estado de la conversación, ruteo por paso, expiración (30 min) |
| `bot/booking.flow.ts` | Reservar y reprogramar |
| `bot/manage.flow.ts` | Mis turnos y cancelar |
| `simulator.controller.ts` | `POST /api/whatsapp/simulator/messages` · `DELETE /api/whatsapp/simulator/conversation` |
| `webhook.controller.ts` | `GET/POST /api/whatsapp/webhook`: verificación de Meta y mensajes entrantes (firma `X-Hub-Signature-256`) |
| `cloud-api.client.ts` | Envío de respuestas y marcado como leído vía Graph API |
| `whatsapp-account.resolver.ts` | Qué barbería y token corresponden a cada `phone_number_id` (hoy por `.env`, luego por tabla) |

Para conectar el número real seguí [docs/whatsapp-setup.md](docs/whatsapp-setup.md).

### Turnos para varias personas

Ej.: un padre que viene con su hijo. Después de elegir el servicio el bot pregunta *"¿Solo para vos o para más
personas?"* (hasta 3). Por cada acompañante pide nombre y servicio. Solo ofrece horarios donde **entran todos
seguidos con el mismo barbero** y se confirma con un único botón. La reserva es **todo o nada**
(`AppointmentsService.createGroup`, en una transacción): si no hay lugar para todos, no se reserva ninguno.

- Cada persona es un turno propio con `guestName` (quién se atiende) y un `groupId` compartido.
- Al cancelar o cambiar, el bot pregunta si es para todos o solo para uno (`rescheduleGroup`, `cancelGroup`).
- También entiende texto/audio como *"un corte para mí y otro para mi hijo mañana a las 5"* o *"somos 3"*.
- En el panel se ven como "Benja (de Diego)" con 👥, y el detalle lista al resto del grupo.

### Texto libre y audios

- `bot/interpreter.ts`: intérprete por reglas (sin costo) que entiende pedidos en español rioplatense:
  intención (reservar, cancelar, cambiar, mis turnos, precios, ubicación), servicio, día ("mañana", "el viernes",
  "el 28", "3/12") y hora ("a las 5", "17hs", "6 y media", "a la tarde"). Lo que entiende se usa para saltear
  pasos; siempre se termina en el resumen con **Confirmar**. Si la hora pedida está ocupada, ofrece las más cercanas.
- Notas de voz: se descargan de WhatsApp, se decodifican (OGG/Opus en WebAssembly) y se transcriben con
  **Whisper en el propio servidor** (`audio/transcriber.ts`, transformers.js + ONNX, sin costo por uso).
  El bot responde primero con `🎧 Entendí: "..."` para que el cliente vea qué se transcribió.
- El modelo (`onnx-community/whisper-small`, ~250 MB) se descarga la primera vez que llega un audio, o antes con
  `pnpm --filter api model:download`. Queda en `apps/api/.cache/models`.
- En el simulador se puede grabar con el micrófono (🎤).
- Variables: `TRANSCRIPTION_ENABLED`, `TRANSCRIPTION_MODEL`, `TRANSCRIPTION_MAX_SECONDS` (90 por defecto).

- Mensajes duplicados: cada ID de mensaje se registra en `whatsapp_processed_messages`; si llega de nuevo se ignora.
- Opciones de mensajes viejos o texto cuando se espera una opción: el bot avisa y repite el paso actual.
- Si el horario se ocupa entre que el cliente lo elige y confirma, se le ofrecen los horarios actualizados.
- El calendario del panel se actualiza solo cada 30 s y avisa cuando entra un turno por WhatsApp (📲).

### Negocio y bot (pausa, números silenciados, alias)

Panel → **Negocio y bot** (solo OWNER edita):

- **Pausar el bot**: deja de responder a todos; los mensajes quedan para el dueño.
- **Números silenciados**: amigos, familia, proveedores. El webhook ni marca como leído ni contesta.
- **Alias para pagar** (+ titular): el bot lo agrega a la confirmación del turno, lo ofrece en el menú y lo manda si le piden "el alias", "para la seña", "transferir"…
- Endpoints: `GET/PATCH /api/barbershop`, `GET/POST /api/barbershop/muted-phones`, `DELETE /api/barbershop/muted-phones/:id`.

El bot entiende formas coloquiales de cancelar ("che, me bajo", "no llego", "se me complicó", "suspendé lo del viernes") y de cambiar ("pasalo para más tarde", "correlo al sábado"), y respuestas escritas de sí/no ("dale", "no, dejalo").

### Rubros y profesionales (vender a otros negocios)

El sistema sirve para cualquier negocio con turnos: barbería, peluquería, uñas, estética, depilación u otro.

- **Rubro** (panel → **Negocio y bot**): cambia cómo habla el bot con el cliente: barbero / estilista / manicurista / profesional, emojis (💈 💇‍♀️ 💅 ✨) y cómo se nombra el lugar. Campo `businessType` en `barbershops`; vocabulario en `src/common/business-type.ts`.
- El intérprete entiende pedidos de otros rubros ("hacerme las uñas", "semipermanente", "peinado", "depilación", "kapping"…).
- **Profesionales** (panel → **Profesionales**, API `/api/barbers`): alta, edición, servicios que hace cada uno, horario propio (o el general del negocio), activar/desactivar. No deja desactivar al último activo ni a alguien con turnos por delante; con historial se desactiva en lugar de borrarse.
- La plantilla de recordatorio de Meta conviene dejarla neutra (sin 💈) para usar la misma en todos los rubros.

### Recordatorios automáticos

Cada 5 minutos el backend (`RemindersService`, `@nestjs/schedule`) busca turnos activos y manda por WhatsApp un recordatorio con los botones **Confirmo ✅** / **Cancelar turno**:

- Dos recordatorios configurables por el dueño en **Negocio y bot**: el primero (24 h antes) viene prendido; el segundo (2 h antes) arranca apagado en los negocios nuevos porque Meta cobra cada plantilla.
- No se manda si el turno se reservó con menos anticipación que el recordatorio, ni el primero si ya es momento del segundo. En reservas de varias personas va uno solo.
- Cada envío se marca antes de salir: nunca se repite. Reprogramar un turno reinicia sus recordatorios.
- El cliente puede tocar los botones o escribir ("dale", "ahí estoy" / "me bajo"). Confirmar marca el turno con ✅ en el panel; cancelar libera el horario.
- Requiere la plantilla `recordatorio_turno` aprobada en Meta (ver `docs/whatsapp-setup.md`, sección 6). Sin ella solo llega a quien escribió en las últimas 24 h.
- Manual: `POST /api/whatsapp/reminders/:appointmentId` (botón **Enviar recordatorio** en el detalle del turno; `?simulate=true` para probar en el simulador).

### Formulario de reserva (WhatsApp Flows)

Al tocar **Reservar turno**, el bot manda un botón que abre un formulario dentro de WhatsApp (servicio, profesional, día y horario libres, nombre). El endpoint cifrado `POST /api/whatsapp/flows` arma cada pantalla con la disponibilidad real y crea el turno; el bot confirma por chat. Un turno usa 2 mensajes en vez de 6. Quien no puede abrirlo escribe "por chat". Configuración paso a paso: `docs/whatsapp-flows.md` (`flows:keys`, `flows:setup`).

### Costo de WhatsApp (mensajes de Meta)

Meta cobra cada mensaje entregado a la cuenta de WhatsApp Business dueña del número (tarifas de Argentina desde el 1/10/2026, en `apps/api/src/common/whatsapp-usage.ts`):

- Respuestas del bot dentro de la conversación: 1.000 gratis por mes, después ~US$ 0,026 c/u.
- Plantillas (recordatorios): ~US$ 0,03 c/u, siempre.
- `WhatsappUsageService` cuenta lo que manda el bot por negocio y mes (`whatsapp_usage`). El dueño lo ve en **Negocio y bot** (`GET /api/whatsapp/usage`) y el superadmin en la lista y el detalle de cada negocio.
- Para gastar menos, el bot junta avisos con la pregunta siguiente en un solo mensaje y "¿Vienen más?" va dentro de la lista de servicios.

### Superadmin de Turnito (tus clientes)

Panel **👑 Turnito** (solo usuarios con `isPlatformAdmin`; el primer admin del seed lo es, o `pnpm --filter api platform:grant email`):

- Resumen: negocios activos, ingreso mensual, pagos vencidos, suspendidos. Lista con estado, vencimiento, cuota, WhatsApp y uso.
- **Alta de negocio** con dueño, profesional y horario inicial. **Registrar pago** (extiende `paidUntil` y reactiva), **suspender / reactivar**, notas internas, nueva contraseña al dueño.
- **Suspendido**: `TenantAccessGuard` responde 403 a todo salvo `/api/auth/*`, el panel muestra "Cuenta suspendida", y el bot y los recordatorios lo ignoran. Se invalida al instante (`TenantStatusCache`).
- **WhatsApp por negocio**: tabla `whatsapp_accounts` (token cifrado AES-256-GCM con `ENCRYPTION_KEY`); `WhatsappAccountResolver` busca primero ahí y después en las variables de entorno.
- API: `/api/platform/summary`, `/api/platform/businesses[/:id]`, `…/suspend`, `…/activate`, `…/payments`, `…/whatsapp`, `…/owner/reset-password`.

### Semáforo de confirmación (calendario de Turnos)

- 🟡 **Amarillo**: turno agendado, el cliente todavía no confirmó. Con 📨 si ya se le mandó un recordatorio y no respondió.
- 🟢 **Verde**: confirmó que viene (tocó "Confirmo ✅" en el recordatorio o escribió "dale"), o el local lo marcó a mano desde el detalle del turno (**Marcar como confirmado**, ej. si avisó por teléfono).
- Atendido (celeste), No vino (rojo) y Cancelado (gris) no llevan semáforo.
- API: `PATCH /api/appointments/:id/attendance` `{ confirmed: boolean }`; las respuestas de turnos incluyen `confirmedByCustomerAt` y `lastReminderAt`.

### Aviso de turno nuevo en el panel

El panel consulta `GET /api/appointments/recent?since=…` cada 15 s y muestra un aviso (y el sonido elegido en **Aviso** del menú lateral: campanita, una voz que dice "Nuevo turno. Juan, mañana a las 17:30", ambas o sin sonido; se guarda por navegador) cuando entra un turno por WhatsApp. Pensado para dejar el panel abierto en una tablet en el local.

## Producción

Ver **[docs/deploy.md](docs/deploy.md)**: Docker Compose con API, panel, Caddy (HTTPS automático) y backups diarios en un solo servidor (`deploy/`). El CI de GitHub (`.github/workflows/ci.yml`) corre lint, tests y build en cada push.

## Notas

- Las exclusion constraints no se pueden declarar en `schema.prisma`; viven en SQL dentro de las migraciones. Si en el futuro se regeneran migraciones, hay que conservarlas.
- El proyecto usa el puerto 5433 para no chocar con un Postgres instalado en Windows. Si también está ocupado, cambiá el mapeo en `docker-compose.yml` (ej. `"5434:5432"`) y ajustá `DATABASE_URL`.

## Roadmap

1. ✅ Etapa 1 — Preparación: monorepo, Prisma, PostgreSQL, health check
2. 🔄 Etapa 2 — MVP: ✅ auth admin · ✅ servicios · ✅ horarios · ✅ disponibilidad · ✅ turnos y calendario · ✅ clientes
3. 🔄 Etapa 3 — WhatsApp: ✅ bot y simulador · ✅ webhook de Meta · ⏳ número de la barbería (Embedded Signup) · ⏳ recordatorios
