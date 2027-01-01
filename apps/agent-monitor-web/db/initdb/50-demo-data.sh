#!/bin/bash
# 載入去識別化示範資料（SEED_DEMO_DATA=true 時）。正式環境請設 SEED_DEMO_DATA=false。
set -euo pipefail
if [ "${SEED_DEMO_DATA:-true}" != "true" ]; then
  echo "[init] SEED_DEMO_DATA=$SEED_DEMO_DATA，略過示範資料"
  exit 0
fi
echo "[init] 載入示範資料"
psql -v ON_ERROR_STOP=1 -q --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --single-transaction -f /migrations/seed-demo-data.sql
