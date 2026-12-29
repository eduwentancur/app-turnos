#!/usr/bin/env bash
# Hace un backup de la base en este momento (además del automático de las 3 AM).
set -euo pipefail
cd "$(dirname "$0")"
docker compose exec backup /backup.sh
ls -lh backups/last 2>/dev/null || ls -lh backups
