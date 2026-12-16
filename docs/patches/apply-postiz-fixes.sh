#!/bin/bash
# Puts every fix in docs/ back into the running postiz container, then restarts it.
# Run it after the container has been recreated (docker compose up after a change to
# docker-compose.yaml, a new image...): the fixes live inside the container and a new
# container starts without them. Running it again changes nothing that is already fixed.
#
#   bash docs/patches/apply-postiz-fixes.sh            every fix that affects posting (seconds)
#   bash docs/patches/apply-postiz-fixes.sh --screens  also try the screen changes (minutes)
#
# The screen rebuild does not work inside the current image (v1.47.0, built 2026-04-27):
# the image ships without the frontend's own node_modules, so Next's default builder
# (Turbopack) fails on next/font/google and webpack fails collecting /p/[id] (a missing
# default-stylesheet.css). When it fails, the previous screens are put back untouched.
# The screen changes need a Postiz image built from source with docs/patches applied.
#
# 1. Compiled fixes (postiz-fixes.js): LinkedIn scopes, prompt=none, PDF upload, PDF
#    detection, PDF without Sharp, PDF allowed everywhere, .pdf media, local thumbnails,
#    PDF thumbnails on upload (docs/02, 03, 04, 07); X through OAuth 2.0 when
#    X_CLIENT_ID is set; token refresh keeps the stored channel picture (docs/08).
# 2. poppler-utils for the thumbnails (docs/01, 04).
# 3. nginx also listens on 4007 inside the container (docs/01).
# 4. The screen changes in this folder, then a rebuild of the frontend (docs/03, 04, 07).
# 5. LUNARTECH logo in place of Postiz's (lunartech-logo.js + branding/lunartech-logo.png,
#    the only logo file used): sidebar icon, login logo, favicons, preview icon.
# 6. Restart.
set -e
export MSYS_NO_PATHCONV=1
# Docker on Windows needs C:/... paths, not Git Bash's /c/...
here="$(cd "$(dirname "$0")" && (pwd -W 2>/dev/null || pwd))"
screens=0
[ "$1" = "--screens" ] && screens=1

echo "1/6 compiled fixes"
docker cp "$here/postiz-fixes.js" postiz:/tmp/postiz-fixes.js
docker exec postiz node /tmp/postiz-fixes.js

echo "2/6 poppler-utils"
docker exec postiz sh -c 'command -v pdftoppm >/dev/null && echo "  ok      already there" || (apt-get update -qq && apt-get install -y -qq poppler-utils >/dev/null && echo "  fixed   installed")'

echo "3/6 nginx on 4007"
docker exec postiz sh -c "grep -q 'listen 4007;' /etc/nginx/nginx.conf && echo '  ok      already there' || (sed -i 's/listen 5000;/listen 5000;\n        listen 4007;/' /etc/nginx/nginx.conf && nginx -t 2>/dev/null && echo '  fixed   added')"
# X sign-in works even in a browser holding the old sign-in page (docs/08).
tr -d '\r' < "$here/nginx-x-callback.conf" > "$here/.nginx-x-callback.conf.lf"
docker cp "$here/.nginx-x-callback.conf.lf" postiz:/etc/nginx/x-callback.conf
rm -f "$here/.nginx-x-callback.conf.lf"
docker exec postiz sh -c "grep -q 'include /etc/nginx/x-callback.conf;' /etc/nginx/nginx.conf && echo '  ok      X callback rule already there' || (sed -i 's|listen 4007;|listen 4007;\n        include /etc/nginx/x-callback.conf;|' /etc/nginx/nginx.conf && nginx -t 2>/dev/null && echo '  fixed   X callback rule added')"

if [ "$screens" = "1" ]; then
  echo "4/6 screen changes"
  while read -r file target; do
    [ -z "$file" ] && continue
    tr -d '\r' < "$here/$file" > "$here/.$file.lf"
    docker cp "$here/.$file.lf" "postiz:$target"
    rm -f "$here/.$file.lf"
    echo "  copied  $file"
  done <<'MAP'
use.media.directory.ts /app/libraries/react-shared-libraries/src/helpers/use.media.directory.ts
media.component.tsx /app/apps/frontend/src/components/media/media.component.tsx
editor.tsx /app/apps/frontend/src/components/new-launch/editor.tsx
linkedin.provider.tsx /app/apps/frontend/src/components/new-launch/providers/linkedin/linkedin.provider.tsx
manage.modal.tsx /app/apps/frontend/src/components/new-launch/manage.modal.tsx
store.ts /app/apps/frontend/src/components/new-launch/store.ts
media.dto.ts /app/libraries/nestjs-libraries/src/dtos/media/media.dto.ts
calendar.tsx /app/apps/frontend/src/components/launches/calendar.tsx
calendar.context.tsx /app/apps/frontend/src/components/launches/calendar.context.tsx
global.scss /app/apps/frontend/src/app/global.scss
MAP
  # Only rebuild when the screen files changed since the last rebuild.
  stamp=$(docker exec postiz sh -c 'cat /app/apps/frontend/src/components/new-launch/manage.modal.tsx /app/apps/frontend/src/components/launches/calendar.tsx /app/libraries/react-shared-libraries/src/helpers/use.media.directory.ts /app/apps/frontend/src/components/media/media.component.tsx /app/apps/frontend/src/components/new-launch/editor.tsx /app/apps/frontend/src/components/new-launch/store.ts /app/apps/frontend/src/components/launches/calendar.context.tsx /app/apps/frontend/src/app/global.scss | md5sum | cut -c1-12')
  if [ "$(docker exec postiz sh -c 'cat /app/.screens-built 2>/dev/null')" = "$stamp" ]; then
    echo "  ok      frontend already built with these"
  else
    echo "  building the frontend (several minutes)..."
    docker exec postiz sh -c 'rm -rf /tmp/next-before && cp -a /app/apps/frontend/.next /tmp/next-before'
    # webpack, not Next's default Turbopack: Turbopack fails on next/font/google here
    # ("Can't resolve '@vercel/turbopack-next/internal/font/google/font'").
    if docker exec postiz sh -c 'cd /app/apps/frontend && NODE_OPTIONS=--max-old-space-size=4096 pnpm exec next build --webpack > /tmp/frontend-build.log 2>&1'; then
      docker exec postiz sh -c "echo $stamp > /app/.screens-built && rm -rf /tmp/next-before"
      echo "  fixed   frontend rebuilt"
    else
      docker exec postiz sh -c 'rm -rf /app/apps/frontend/.next && mv /tmp/next-before /app/apps/frontend/.next'
      echo "  FAILED  frontend build; the previous screens were put back. Log: docker exec postiz tail -50 /tmp/frontend-build.log"
    fi
  fi
else
  echo "4/6 screen changes skipped (--screens to try; see the note at the top)"
fi

# After the screens step: a frontend rebuild there would bring back the compiled Postiz logo.
echo "5/6 LUNARTECH logo"
docker cp "$here/branding/lunartech-logo.png" postiz:/app/apps/frontend/public/lunartech-logo.png
docker cp "$here/lunartech-logo.js" postiz:/tmp/lunartech-logo.js
# Keep the untouched compiled chunks once, to undo: tar xzf /app/lunartech-logo-backup.tgz -C /app/apps/frontend/.next
docker exec postiz sh -c 'cd /app/apps/frontend/.next && [ -f /app/lunartech-logo-backup.tgz ] || grep -rlF -e "min-w-[60px] min-h-[60px]" -e "0 0 101 33" --include=*.js server static | tar czf /app/lunartech-logo-backup.tgz -T - 2>/dev/null || true'
docker exec postiz node /tmp/lunartech-logo.js

echo "6/6 restart"
docker restart postiz >/dev/null
# Up means the API answers too, not only the pages: after a restart the backend has been
# seen to hang silently while starting (2026-12-04), leaving every page gray. A second
# container restart clears it. Never `pm2 restart` one process: pm2 restarts the shell
# wrapper and can leave the old node process holding the port, still serving old code.
api() { curl -s -o /dev/null -m 5 -w '%{http_code}' http://localhost:4007/api/integrations/list; }
for attempt in 1 2; do
  for i in $(seq 1 24); do
    sleep 5
    code=$(api)
    if [ "$code" != "502" ] && [ "$code" != "000" ] && [ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' http://localhost:4007/auth/login)" = "200" ]; then
      echo "  Postiz is back at http://localhost:4007 (pages and API)"
      exit 0
    fi
  done
  [ "$attempt" = "1" ] && { echo "  the API is not up after 2 minutes; restarting Postiz once more"; docker restart postiz >/dev/null; }
done
echo "  Postiz's API has not come up: docker exec postiz tail -50 /root/.pm2/logs/backend-out.log"
exit 1
