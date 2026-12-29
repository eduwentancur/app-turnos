# Poner Turnito en producción

Todo corre en **un solo servidor** con Docker: base de datos, API, panel, HTTPS automático (Caddy) y backups diarios. Una sola dirección (`https://app.turnito.com.ar`) sirve el panel y el webhook de WhatsApp (`/api/whatsapp/webhook`).

## 1. Lo que necesitás

- **Servidor Linux** (Ubuntu 24.04) con **4 GB de RAM** o más (la transcripción de audios usa ~2 GB). Sirven Oracle Cloud Always Free (ARM, hasta 12 GB) o un VPS de Hetzner/DigitalOcean.
- **Dominio** (ej. `turnito.com.ar` en NIC.ar) con un registro **A** `app` → IP pública del servidor.
- **Puertos 80 y 443 abiertos** (en Oracle: en la "Security List" de la red y en el firewall de Ubuntu).

## 2. Preparar el servidor (una sola vez)

Conectate por SSH y corré:

```bash
# Docker
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER && newgrp docker

# Firewall (Ubuntu en Oracle trae reglas que bloquean 80/443)
sudo iptables -I INPUT 6 -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -p tcp --dport 443 -j ACCEPT
sudo apt-get install -y iptables-persistent && sudo netfilter-persistent save

# Código
git clone https://github.com/eduwentancur/app-turnos.git
cd app-turnos/deploy
cp .env.example .env
nano .env   # completar DOMAIN, POSTGRES_PASSWORD, JWT_ACCESS_SECRET y lo de WhatsApp
```

Para generar las contraseñas: `openssl rand -hex 24` (base) y `openssl rand -hex 32` (sesiones).

## 3. Levantar todo

```bash
docker compose up -d --build
docker compose ps          # todo en "running" / "healthy"
docker compose logs -f api # ver la API (Ctrl+C para salir)
```

La primera vez tarda unos minutos (construye las imágenes). Las migraciones de la base se aplican solas al arrancar la API. Probá `https://TU-DOMINIO/api/health`: tiene que responder `{"status":"ok"...}`.

## 4. Crear el negocio y el usuario dueño

```bash
docker compose exec -e SEED_ADMIN_EMAIL=tu@email.com -e SEED_ADMIN_NAME="Tu Nombre" api pnpm db:seed
```

Muestra una contraseña inicial (si no pasás `SEED_ADMIN_PASSWORD`). Ese primer usuario es también el **superadmin de Turnito**: en el menú ve **👑 Turnito (superadmin)**. Entrá a `https://TU-DOMINIO`, cambiala en **Mi cuenta** y cargá servicios, horarios y profesionales.

### Clientes nuevos (negocios)

Desde **👑 Turnito → + Nuevo negocio**: crea el negocio, su dueño (con contraseña inicial y un mensaje listo para mandarle), un profesional y horario de lunes a sábado. En el detalle de cada negocio:

- **Registrar pago** (extiende el vencimiento y reactiva) y **Suspender / Reactivar**: suspendido, el dueño solo ve "Cuenta suspendida" y el bot y los recordatorios se apagan; no se borra nada.
- **WhatsApp**: Phone Number ID y token permanente de ese número (se guarda cifrado con `ENCRYPTION_KEY`). El webhook es el mismo para todos.
- **Nueva contraseña al dueño** si se la olvidó.

Para dar permisos de superadmin a otro usuario: `docker compose exec api pnpm platform:grant email@dominio.com`.

## 5. Conectar WhatsApp

En Meta → tu app → WhatsApp → Configuración → **Webhook**:

- URL: `https://TU-DOMINIO/api/whatsapp/webhook`
- Identificador de verificación: el `WHATSAPP_VERIFY_TOKEN` de `deploy/.env`
- Suscribir el campo **messages**

Usá un **token permanente** (usuario del sistema en Business Manager → Usuarios del sistema → Generar token con `whatsapp_business_messaging` y `whatsapp_business_management`), no el temporal de 24 h.

Si cambiás algo en `deploy/.env`: `docker compose up -d` (recrea la API con los valores nuevos).

## 6. Actualizar a una versión nueva

```bash
cd ~/app-turnos/deploy && ./deploy.sh
```

Baja lo último de GitHub, reconstruye y reinicia. Los datos no se tocan.

## 7. Backups

- Automáticos todos los días a las 3 AM en `deploy/backups/` (7 diarios, 4 semanales, 6 mensuales).
- Backup en el momento: `./backup-now.sh`
- **Copialos fuera del servidor** (si el servidor se rompe, se pierden con él). Lo más simple, desde tu PC:

  ```bash
  scp -r ubuntu@IP-DEL-SERVIDOR:~/app-turnos/deploy/backups/last ./backups-turnito
  ```

  O automático a Google Drive con `rclone` (crontab diario de `rclone copy deploy/backups gdrive:turnito-backups`).

- **Restaurar** un backup:

  ```bash
  gunzip -c backups/last/turnos-latest.sql.gz | docker compose exec -T postgres psql -U turnos -d turnos
  ```

## 8. Monitoreo

Creá un monitor gratis en [UptimeRobot](https://uptimerobot.com) (o similar) sobre `https://TU-DOMINIO/api/health` cada 5 minutos, con aviso por email o Telegram si se cae.

## Problemas comunes

| Síntoma | Causa probable |
|---|---|
| Caddy no saca el certificado | El registro A todavía no apunta al servidor, o los puertos 80/443 están cerrados |
| La API se reinicia en bucle | Falta o está mal una variable de `deploy/.env` (`docker compose logs api` lo dice) |
| El webhook no verifica | `WHATSAPP_VERIFY_TOKEN` distinto al cargado en Meta |
| El bot no contesta | Token vencido o no permanente; `messages` sin suscribir |
| Se queda sin memoria | Servidor con menos de 4 GB: subí el plan o poné `TRANSCRIPTION_ENABLED=false` |
