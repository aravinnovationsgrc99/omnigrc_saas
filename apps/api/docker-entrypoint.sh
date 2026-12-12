#!/bin/sh
set -e

echo "[OMNiGRC Data Plane] Starting container initialization..."

if [ -z "$DATABASE_URL" ]; then
  echo "[OMNiGRC ERROR] DATABASE_URL environment variable is required."
  exit 1
fi

if [ -z "$REDIS_URL" ]; then
  echo "[OMNiGRC ERROR] REDIS_URL environment variable is required."
  exit 1
fi

echo "[OMNiGRC Data Plane] Starting NestJS application (migrations are run separately via one-off job)..."
exec "$@"
