# 06 — Operations

Day-to-day running of self-hosted Postiz. Specifically: the breakage patterns we hit and the recovery script we built for them.

## The recurring failure: PM2 zombie processes

The single most common operational problem: pm2 thinks the frontend is "online" but no process is actually listening on its port. New restarts fail with `EADDRINUSE`. The page returns 502 from nginx.

### Root cause

The frontend runs as:

```
pm2 → sh wrapper → pnpm → next-server (Next.js)
       │
       └── This is what pm2 supervises (the wrapper)
```

When pm2 sends `SIGTERM` to the wrapper, the wrapper exits. But `next-server` is a grandchild — the signal doesn't always propagate. `next-server` lives on, holding port 4200. pm2 starts a new wrapper, the new wrapper spawns a new `next-server`, but it can't bind 4200, fails, retries. After 30 retries pm2 gives up.

### The recovery script

We installed `/usr/local/bin/postiz-restart` in the container:

```bash
#!/bin/bash
# Postiz panic-restart — kills all zombie node processes and brings everything up cleanly.
set -e
echo '[postiz-restart] killing stale processes...'
# Kill anything bound to our service ports
for port in 3000 3002 4200; do
  pid=$(ss -tlnp 2>/dev/null | grep ":${port} " | grep -oE 'pid=[0-9]+' | head -1 | sed 's/pid=//')
  [ -n "$pid" ] && { echo "  port $port held by pid $pid, killing"; kill -9 $pid 2>/dev/null; }
done
# Kill any leftover next-server / main.js orphans
for p in $(ls /proc 2>/dev/null | grep -E '^[0-9]+$'); do
  cmd=$(cat /proc/$p/cmdline 2>/dev/null | tr '\0' ' ')
  echo "$cmd" | grep -qE 'next start|backend/src/main\.js|orchestrator/src/main\.js' && kill -9 $p 2>/dev/null
done
sleep 2
echo '[postiz-restart] pm2 reset + restart...'
pm2 delete all >/dev/null 2>&1 || true
cd /app
pm2 start 'pnpm --filter ./apps/backend run start'      --name backend      --kill-timeout 8000 >/dev/null
pm2 start 'pnpm --filter ./apps/orchestrator run start' --name orchestrator --kill-timeout 8000 >/dev/null
pm2 start 'pnpm --filter ./apps/frontend run start'     --name frontend     --kill-timeout 8000 >/dev/null
echo '[postiz-restart] done. pm2 status:'
pm2 list 2>&1 | grep -E 'name|status' | head -8
```

**Usage from the host:**

```bash
docker exec postiz postiz-restart
```

Use this when:

- The app shows "Application error: a client-side exception"
- 502 Bad Gateway from any endpoint
- pm2 lists a process as `errored` with `↺ > 0`
- Anything just feels wrong after a restart

Takes ~30 seconds. Survives container restarts because it lives in the writable layer at `/usr/local/bin/`.

To make it permanent across `docker compose down/up`, add to a Dockerfile.

## How to know which process is healthy

```bash
docker exec postiz pm2 list
```

Each row shows: `id`, `name`, `pid`, `uptime`, `↺` (restart count), `status`.

A healthy stack looks like:

```
│ 0  │ backend       │ ... pid │ 15m │ 0  │ online │
│ 1  │ orchestrator  │ ... pid │ 15m │ 0  │ online │
│ 2  │ frontend      │ ... pid │ 15m │ 0  │ online │
```

Warning signs:
- `↺` > 0: process has restarted (something crashed)
- `uptime` very low for an app that should have been running: just restarted
- `status: errored`: pm2 gave up restarting it
- Status `online` but `↺` high: zombies are blocking new starts

## Where the logs live

| Log | Location |
|---|---|
| Frontend stdout | `/root/.pm2/logs/frontend-out.log` |
| Frontend stderr | `/root/.pm2/logs/frontend-error.log` |
| Backend stdout | `/root/.pm2/logs/backend-out.log` |
| Backend stderr | `/root/.pm2/logs/backend-error.log` |
| Orchestrator | `/root/.pm2/logs/orchestrator-*.log` |
| nginx access | `/var/log/nginx/access.log` |
| nginx error | `/var/log/nginx/error.log` |

Tail any of these:

```bash
docker exec postiz tail -f /root/.pm2/logs/backend-out.log
```

## Watching post publishing in real time

```bash
docker exec postiz pm2 logs orchestrator
```

You'll see `Activity failed` / `Activity completed` messages from Temporal as it processes each scheduled post. Useful for catching errors in real time when LinkedIn or some other platform rejects a post.

## Database peek

The Postgres for Postiz lives in its own container:

```bash
# Just connect
docker exec -it postiz-postgres psql -U postiz-user -d postiz-db-local

# Or one-shot a query
docker exec postiz-postgres psql -U postiz-user -d postiz-db-local \
  -t -A -c 'SELECT id, state, "releaseURL", error FROM "Post" ORDER BY "createdAt" DESC LIMIT 5;'
```

Useful tables:
- `Organization` — has `apiKey` field for public API
- `Integration` — connected social accounts (LinkedIn, X, etc.)
- `Media` — uploaded files with `thumbnail` field
- `Post` — scheduled and published posts; `state` is `QUEUE` / `PUBLISHED` / `ERROR`

## Common stack-trace patterns

| Pattern | Cause | Fix |
|---|---|---|
| `EADDRINUSE: address already in use :::4200` | Zombie next-server | `docker exec postiz postiz-restart` |
| `ECONNREFUSED 127.0.0.1:4007` from orchestrator | Missing internal nginx listener on 4007 | See `01-setup.md` — nginx must `listen 4007` |
| `Input buffer contains unsupported image format` from Sharp | Sharp ran on a PDF | Skip Sharp for PDFs in `prepareMediaBuffer` |
| `Invalid state` from `connectSocialMedia` | OAuth callback hit with a `state` Postiz didn't issue | Re-initiate the OAuth flow from the Postiz UI, not from a manual URL |
| `media type validation failed for category` from LinkedIn | Document post body missing `title` field | Auto-detect PDFs in `createMainPost`, pass `isPdf=true` |
| `There was a problem posting your document` notification on LinkedIn | Document upload was truncated by chunked PUT | Single-shot PUT for PDFs (see `02-linkedin-integration.md` Trap 5) |

## Resetting a stuck post

If a post is stuck in `QUEUE` state for a long time and isn't moving:

```sql
-- See what's stuck
SELECT id, state, "publishDate", error
FROM "Post"
WHERE state = 'QUEUE'
ORDER BY "publishDate" DESC LIMIT 5;
```

Either:

1. **Delete and recreate** via the API. Posting will re-trigger the Temporal workflow.
2. **Cancel from Temporal UI** at `http://localhost:8080`. Find the workflow ID `post_<postId>` and terminate it.

There's no "retry" button in the Postiz UI for failed-state posts — recreating is the way.
