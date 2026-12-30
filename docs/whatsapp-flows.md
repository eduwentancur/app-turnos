# Formulario de reserva (WhatsApp Flows)

Con el formulario, el cliente toca **Reservar turno**, se abre una pantalla dentro de WhatsApp y elige
servicio, profesional, día y horario (solo ve horarios libres). Toca **Confirmar turno** y le llega la
confirmación por chat.

- Un turno usa **2 mensajes** del bot en vez de 6 (Meta no cobra las pantallas del formulario).
- El bot de siempre sigue para todo lo demás: audios, "che, me bajo", recordatorios, cambiar/cancelar.
- Si el cliente usa WhatsApp Web o una versión vieja (el formulario no abre), escribe **"por chat"** y sigue con las listas.
- Reservas para varias personas ("somos 2", "para mí y mi hijo") van por chat.
- El dueño lo puede apagar en **Negocio y bot → Reservar con formulario**.

## Cómo funciona por dentro

```
Cliente toca "Reservar turno"
  → el bot manda un mensaje con el botón "Elegir turno" (flow_token firmado: negocio + teléfono)
Cliente abre el formulario
  → WhatsApp llama a POST /api/whatsapp/flows (cifrado RSA + AES-GCM, firmado con el app secret)
  → nuestro servidor responde con servicios, días y horarios libres reales
Cliente confirma
  → el servidor crea el turno (mismas reglas que el panel) y cierra el formulario
  → llega al webhook una respuesta "nfm_reply" y el bot manda la confirmación con el alias de pago
```

Código: `apps/api/src/modules/whatsapp/flows/` (pantallas en `booking-flow.definition.ts`).

## Requisitos

- El servidor en producción con **HTTPS** (el endpoint tiene que ser público y responder en menos de 10 s).
- La app de Meta con el webhook funcionando (ver `whatsapp-setup.md`).
- Para mandarle el formulario a clientes reales, Meta pide la **empresa verificada**. En borrador se puede probar con los números de prueba.

## Paso a paso

### 1. Generar la clave (una sola vez)

En el servidor (o en tu PC para probar):

```bash
pnpm --filter api flows:keys                     # en tu PC: la agrega a apps/api/.env
pnpm --filter api flows:keys ../../deploy/.env   # en el servidor (desde la carpeta del repo): la agrega a deploy/.env
```

Después reiniciá la API (`./deploy/deploy.sh` en el servidor). La clave nunca se muestra en pantalla:
no la copies al chat ni a GitHub.

La misma clave sirve para todos los negocios. Si algún día la cambiás, hay que repetir el paso 2 en cada número.

### 2. Subir el formulario a la cuenta de WhatsApp

Necesitás el **ID de la cuenta de WhatsApp Business (WABA)**: Meta → WhatsApp → Configuración de la API
(en la cuenta de prueba es `1178488564870960`).

Número del `.env` (Bruno / pruebas):

```bash
pnpm --filter api flows:setup --waba <WABA_ID> --endpoint https://<tu-dominio>/api/whatsapp/flows
```

Número de otro negocio cargado en el superadmin:

```bash
pnpm --filter api flows:setup --business <slug> --waba <WABA_ID> --endpoint https://<tu-dominio>/api/whatsapp/flows
```

El script:
1. sube la clave pública al número,
2. crea el formulario "turnito_reservar_turno" (categoría Reservar turno) con la URL del endpoint,
3. sube las pantallas y muestra si Meta encontró errores,
4. con `--business` guarda el ID en el negocio; sin `--business` te dice qué poner en `WHATSAPP_BOOKING_FLOW_ID`.

### 3. Probar en borrador

- En el `.env`: `WHATSAPP_BOOKING_FLOW_ID=<ID>` y `WHATSAPP_FLOW_DRAFT=true`. Reiniciá la API.
- Desde un número de prueba de la app, mandá "hola" y tocá **Reservar turno**.
- En Meta → WhatsApp Manager → Flows podés ver el estado y la "salud" del endpoint.

### 4. Publicar

Cuando esté probado (y la empresa verificada):

```bash
pnpm --filter api flows:setup --flow-id <ID> --endpoint https://<tu-dominio>/api/whatsapp/flows --publish
```

y poné `WHATSAPP_FLOW_DRAFT=false`. Un formulario publicado no se puede editar: para cambiar las pantallas,
corré `flows:setup` sin `--flow-id` (crea uno nuevo) y reemplazá el ID.

## Si algo falla

| Síntoma | Causa probable |
| --- | --- |
| El botón dice que el formulario no está disponible | Endpoint caído, sin HTTPS, o falta `WHATSAPP_FLOWS_PRIVATE_KEY` en el servidor |
| En los logs: "firma inválida" | `WHATSAPP_APP_SECRET` no es el de la app dueña del formulario |
| En los logs: "No se pudo descifrar" (421) | La clave del servidor no es la que se subió: repetí el paso 2 |
| "Este formulario venció" | Pasaron más de 24 h desde que se mandó: el cliente escribe "turno" y le llega otro |
| El bot sigue mandando listas | Falta `WHATSAPP_BOOKING_FLOW_ID`/ID en el superadmin, el dueño lo apagó, o el cliente pidió "por chat" |
