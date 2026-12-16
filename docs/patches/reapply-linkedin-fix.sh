#!/bin/bash
# Re-applies the LinkedIn fix (docs/02-linkedin-integration.md, Traps 3 and 4) inside the
# running Postiz container, then restarts it. Needed after every time the container is
# recreated (docker compose up after a change to docker-compose.yaml, a new image...),
# because the fix lives in the compiled JS, which a new container replaces.
#
#   bash docs/patches/reapply-linkedin-fix.sh
#
# Trap 3: ask LinkedIn only for what the app has (openid, profile, w_member_social).
# Trap 4: no prompt=none, so first-time sign-in shows LinkedIn's consent screen.
set -e
export MSYS_NO_PATHCONV=1
for app in backend orchestrator; do
  f="/app/apps/$app/dist/libraries/nestjs-libraries/src/integrations/social/linkedin.provider.js"
  docker exec postiz sed -i \
    -e "/^ *'r_basicprofile',$/d" \
    -e "/^ *'rw_organization_admin',$/d" \
    -e "/^ *'w_organization_social',$/d" \
    -e "/^ *'r_organization_social',$/d" \
    -e "s/&prompt=none//" \
    "$f"
  left=$(docker exec postiz sh -c "grep -c -e r_basicprofile -e 'prompt=none' $f || true")
  echo "$app: $([ "$left" = "0" ] && echo patched || echo "STILL HAS $left of the old lines")"
done
docker restart postiz >/dev/null
echo "Postiz restarting; it answers at http://localhost:4007 in about a minute."
