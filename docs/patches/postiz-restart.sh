#!/bin/bash
# Postiz panic-restart — kills all zombie node processes and brings everything up cleanly.
set -e
echo '[postiz-restart] killing stale processes...'
# Kill anything binding our ports (port 3000=backend, 3002=orchestrator health, 4200=frontend)
for port in 3000 3002 4200; do
  pid=$(ss -tlnp 2>/dev/null | grep ":${port} " | grep -oE 'pid=[0-9]+' | head -1 | sed 's/pid=//')
  [ -n "$pid" ] && { echo "  port $port held by pid $pid, killing"; kill -9 $pid 2>/dev/null; }
done
# Kill any next-server / main.js orphans
for p in $(ls /proc 2>/dev/null | grep -E '^[0-9]+$'); do
  cmd=$(cat /proc/$p/cmdline 2>/dev/null | tr '\0' ' ')
  echo "$cmd" | grep -qE 'next start|backend/src/main\.js|orchestrator/src/main\.js' && kill -9 $p 2>/dev/null
done
sleep 2
echo '[postiz-restart] pm2 reset + restart...'
pm2 delete all >/dev/null 2>&1 || true
cd /app
pm2 start 'pnpm --filter ./apps/backend run start' --name backend --kill-timeout 8000 >/dev/null
pm2 start 'pnpm --filter ./apps/orchestrator run start' --name orchestrator --kill-timeout 8000 >/dev/null
pm2 start 'pnpm --filter ./apps/frontend run start' --name frontend --kill-timeout 8000 >/dev/null
echo '[postiz-restart] done. pm2 status:'
pm2 list 2>&1 | grep -E 'name|status' | head -8
