#!/usr/bin/env bash
# Actualiza Turnito en el servidor con lo último de GitHub, sin perder datos.
#   ./deploy.sh
set -euo pipefail
cd "$(dirname "$0")"

echo "→ Bajando cambios de GitHub…"
git -C .. pull --ff-only

echo "→ Construyendo imágenes…"
docker compose build

echo "→ Reiniciando servicios (las migraciones se aplican solas)…"
docker compose up -d --remove-orphans

echo "→ Limpiando imágenes viejas…"
docker image prune -f >/dev/null

echo "→ Estado:"
docker compose ps
echo "✓ Listo. Revisá https://$(grep -E '^DOMAIN=' .env | cut -d= -f2)/api/health"
