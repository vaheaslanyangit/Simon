# 01 — Docker setup

## TL;DR

```bash
git clone --depth 1 https://github.com/gitroomhq/postiz-app
cd postiz-app
# Edit docker-compose.yaml — set JWT_SECRET to a random string
docker compose up -d
```

Postiz on `http://localhost:4007`. First user that registers becomes admin.

## What the compose stack looks like

The default `docker-compose.yaml` brings up nine containers:

| Container | Purpose | External port |
|---|---|---|
| `postiz` | App container — runs nginx + 3 pm2 processes (backend, frontend, orchestrator) | `4007` (mapped to internal `5000`) |
| `postiz-postgres` | Postgres 17 — Postiz data | – |
| `postiz-redis` | Redis 7 — sessions, rate limits | – |
| `temporal` | Temporal cluster — schedules background workflows for posting | `7233` |
| `temporal-postgresql` | Temporal's own Postgres | – |
| `temporal-elasticsearch` | Visibility store for Temporal | – |
| `temporal-admin-tools` | CLI sidecar | – |
| `temporal-ui` | Inspect running workflows | `8080` |
| `spotlight` | Dev-mode error viewer (optional) | `8969` |

## Critical env vars in `docker-compose.yaml`

The reference compose in [`docs/patches/docker-compose.yaml.example`](patches/docker-compose.yaml.example) uses `${VAR}` placeholders — populate them with a sibling `.env` file (see [`docs/patches/.env.example`](patches/.env.example)). Docker Compose substitutes them automatically.

| Var | Why it matters |
|---|---|
| `JWT_SECRET` | **Must be set to 32+ random hex chars.** Generate with `openssl rand -hex 32`. |
| `MAIN_URL` / `FRONTEND_URL` | Used to build absolute URLs in API responses, OAuth redirects, and media `path` fields. Default `http://localhost:4007`. |
| `BACKEND_INTERNAL_URL` | Used by orchestrator to call backend internally. Default `http://localhost:3000`. |
| `DATABASE_URL` | Postgres connection. |
| `REDIS_URL` | Redis connection. |
| `TEMPORAL_ADDRESS` | `temporal:7233`. |
| `IS_GENERAL` | `true` for self-host. Disables some hosted-only features. |
| `DISABLE_REGISTRATION` | Flip to `true` after you've created your admin account. |
| `STORAGE_PROVIDER` | `local` (saves to volume) or `cloudflare` (R2). |
| `STRIPE_SECRET_KEY` | Leave empty — when empty Postiz skips subscription checks (good for self-host). |

## Port layout (inside the container)

```
External 4007  ──nginx──>  Internal 5000  (also listens on 4007 — see /etc/nginx/nginx.conf patch)
                              │
                              ├──> /api/*       → :3000  (backend / NestJS)
                              ├──> /uploads/*   → /uploads volume
                              └──> everything  → :4200  (frontend / Next.js)
```

We patched nginx to **also listen on port 4007 internally** so the orchestrator's media-download axios call works when it tries to fetch `http://localhost:4007/uploads/...` from inside the container. (Without this it errors with `ECONNREFUSED 127.0.0.1:4007` because the container only exposes 5000 internally by default.)

The patch:

```nginx
# /etc/nginx/nginx.conf inside the container
server {
    listen 5000;
    listen 4007;   # ← added so internal fetches by FRONTEND_URL resolve
    ...
}
```

## Why Temporal is in the mix

Postiz uses Temporal to run scheduled posts. Each post creation enqueues a workflow that fires at the post's `publishDate`. This buys two things:

- Posts survive container restarts (workflows are durable in Temporal's Postgres).
- Per-platform task queues isolate failures (e.g., a TikTok rate-limit doesn't block LinkedIn posts).

The UI for Temporal is `http://localhost:8080` — useful when a scheduled post is "stuck."

## First-time setup checklist

1. **Generate a real JWT secret.** `openssl rand -hex 32` (or any 32+ random chars). Replace the placeholder in `docker-compose.yaml`.
2. **Start the stack:** `docker compose up -d`. First boot pulls images (Postgres, Redis, Temporal, Elasticsearch, Postiz) — takes 1–3 minutes.
3. **Wait for `postiz` to be healthy.** `docker compose ps` — it'll say "Up X seconds" once the backend has finished Prisma migrations + Nest startup. ~30 seconds typically.
4. **Visit `http://localhost:4007`** — redirects to `/auth/register`. Register with any email (no SMTP, no verification).
5. **Flip `DISABLE_REGISTRATION: 'true'`** in compose + `docker compose up -d` to lock it down.
6. **Install poppler-utils** in the running container — required for PDF thumbnail generation:
   ```bash
   docker exec postiz apt-get update && docker exec postiz apt-get install -y poppler-utils
   ```
   This survives the running container but is wiped on rebuild. To make permanent, add to a Dockerfile.

## Volumes that hold state

| Volume | Holds |
|---|---|
| `postgres-volume` | Postiz database (users, integrations, posts, media records) |
| `postiz-redis-data` | Redis (sessions, locks, queues) |
| `postiz-config` | (mostly empty) |
| `postiz-uploads` | Uploaded files (PDFs, images, videos) — survives container restarts |

⚠️ `docker compose down -v` wipes all of these. `docker compose down` (no `-v`) preserves them.
