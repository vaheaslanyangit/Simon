# Simon — Postiz Self-Host Field Notes

Deployment, debugging, and patching notes from running [Postiz](https://github.com/gitroomhq/postiz-app) self-hosted with PDF document support and LinkedIn document posts working end-to-end.

Postiz out of the box does not support PDF uploads or LinkedIn document posts in a way that actually works on a fresh self-host. The bugs span every layer of the stack — MIME allowlists, frontend validators, image-processing pipelines, LinkedIn API upload semantics, browser cache. This repo documents every problem we hit and the patches that fixed them, in the order we discovered them.

## Status

| Feature | State |
|---|---|
| Docker self-host on Windows + Docker Desktop | ✅ |
| LinkedIn personal-feed posting (text + image) | ✅ |
| LinkedIn document posts (PDF carousels) | ✅ |
| PDF upload via UI | ✅ |
| PDF thumbnail generation (first-page JPEG) | ✅ |
| Auto-thumbnail on new uploads | ✅ |
| LinkedIn Pages posting | ⏳ blocked on `Community Management API` approval |

## Quickstart

```bash
git clone https://github.com/gitroomhq/postiz-app
cd postiz-app
# Apply patches from this repo's docs/patches/ — see docs/03-pdf-support.md
docker compose up -d
# After install poppler in the running container (required for PDF thumbnails):
docker exec postiz apt-get update && docker exec postiz apt-get install -y poppler-utils
```

Then visit `http://localhost:4007`.

## Documentation map

| File | Subject |
|---|---|
| [docs/01-setup.md](docs/01-setup.md) | Docker deployment, environment, port layout |
| [docs/02-linkedin-integration.md](docs/02-linkedin-integration.md) | OAuth setup, scope traps, the redirect_uri trap, and the **chunked-PUT bug that silently corrupts PDF documents on upload** |
| [docs/03-pdf-support.md](docs/03-pdf-support.md) | Every layer that rejects PDFs (MIME sets, validators, URL extension allowlists, frontend Uppy validator) — and the single-shot upload fix |
| [docs/04-thumbnail-generation.md](docs/04-thumbnail-generation.md) | Generating PDF first-page thumbnails with `pdftoppm`, frontend hook substitution, backfilling existing rows |
| [docs/05-debugging-techniques.md](docs/05-debugging-techniques.md) | The cache-busting wars: `Cache-Control: immutable`, nginx overrides, `Clear-Site-Data`, why "Disable cache" doesn't actually persist, and how to know when the browser is lying to you |
| [docs/06-operations.md](docs/06-operations.md) | PM2 zombie processes, the `postiz-restart` recovery script, common breakage patterns |
| [docs/07-document-posts-ux.md](docs/07-document-posts-ux.md) | The global "Document title" UX for PDF posts, `IsUrl` validator pitfall on localhost thumbnails, planned in-tile progress bar |
| [docs/patches/](docs/patches/) | Durable source patches (`.ts`/`.tsx` files ready to drop into the Postiz repo) |

## Architecture map (the parts we touched)

```
                    ┌──────────────────────────────────────┐
   Browser  ──────► │ nginx (postiz container :5000+:4007) │
                    │  - /api/* → backend :3000            │
                    │  - /uploads/* → /uploads disk        │
                    │  - /_next/static/* → cache override  │
                    │  - /__bust → Clear-Site-Data         │
                    └────┬──────────────┬───────────┬──────┘
                         │              │           │
                         ▼              ▼           ▼
                ┌──────────────┐ ┌────────────┐ ┌──────────────┐
                │ Backend      │ │ Frontend   │ │ Orchestrator │
                │ NestJS :3000 │ │ Next.js    │ │ Temporal     │
                │              │ │ :4200      │ │ workers      │
                └──────┬───────┘ └────────────┘ └──────┬───────┘
                       │                               │
                       ▼                               ▼
                ┌──────────────┐                ┌────────────┐
                │ Postgres 17  │                │ LinkedIn   │
                │ (Media,Post) │                │ /rest API  │
                └──────────────┘                └────────────┘
```

## Acknowledgements

[Postiz](https://github.com/gitroomhq/postiz-app) is a great open-source social scheduler. These notes describe gaps we hit during self-host — not knocks on the project. Hopefully some of the fixes here make it upstream.

## License

The notes and patches in this repo are released under MIT.
Postiz itself is AGPL-3.0 — if you fork it and host it, your fork must be open-source too.
