# Source patches

## After the container is recreated: one command

Every fix below lives inside the `postiz` container, so a new container (any `docker compose up` after a change to `docker-compose.yaml`, or a new image) starts without them. That happened on 2026-12-03 and broke LinkedIn sign-in. Put everything back with:

```bash
bash docs/patches/apply-postiz-fixes.sh           # every fix that affects posting (seconds)
bash docs/patches/apply-postiz-fixes.sh --screens # also try the screen changes (minutes)
```

It runs `postiz-fixes.js` (the compiled-JS fixes), installs poppler-utils, adds nginx's `listen 4007`, puts the LUNARTECH logo in place of Postiz's (`lunartech-logo.js` + `branding/lunartech-logo.png`, the only logo file used: sidebar icon, login logo, favicons, preview icon; originals kept as `public/*.postiz-orig` and compiled chunks in `/app/lunartech-logo-backup.tgz`), then restarts Postiz. Running it again changes nothing that is already fixed. `reapply-linkedin-fix.sh` does only the LinkedIn sign-in part.

The screen files below (PDF title box, PDF thumbnails in the media library, in-tile progress bar) **cannot be rebuilt inside the current image** (v1.47.0, 2026-04-27): it ships without the frontend's own node_modules, so Turbopack fails on `next/font/google` and webpack fails collecting `/p/[id]`. `--screens` tries anyway and puts the old screens back when it fails. They need an image built from source with these files in place.

Durable, source-level patches that survive a Postiz rebuild. Drop these into a fresh clone of Postiz and run `pnpm run build` — the patches will be baked into the build output.

## Files

| File | Replaces | Purpose |
|---|---|---|
| `use.media.directory.ts` | `libraries/react-shared-libraries/src/helpers/use.media.directory.ts` | Hook swaps `.pdf` URLs → `_thumb.jpg` URLs so `<img>` tags display thumbnails for PDFs everywhere automatically |
| `media.component.tsx` | `apps/frontend/src/components/media/media.component.tsx` | (1) `application/pdf` in default `allowedFileTypes`; (2) flex-column tile layout with filename label below image (vs. broken absolute-overlay) |
| `editor.tsx` | `apps/frontend/src/components/new-launch/editor.tsx` | `application/pdf` in the post composer's `allowedFileTypes` |
| `linkedin.provider.tsx` | `apps/frontend/src/components/new-launch/providers/linkedin/linkedin.provider.tsx` | Reverted to the upstream form. Document title now handled globally in `manage.modal.tsx` instead of per-channel |
| `manage.modal.tsx` | `apps/frontend/src/components/new-launch/manage.modal.tsx` | **NEW UX**: a single global "Document title (required for PDF posts)" input that auto-appears above the editor when a PDF is attached. One title applies to every selected channel at submit time |
| `store.ts` | `apps/frontend/src/components/new-launch/store.ts` | Adds `pdfDocumentTitle: string` + `setPdfDocumentTitle(...)` to the launch store — the single source of truth used by both UI input and submit-time injection |
| `media.dto.ts` | `libraries/nestjs-libraries/src/dtos/media/media.dto.ts` | `@IsUrl()` → `@IsUrl({ require_tld: false })` on `thumbnail` field. Required because PDF thumbnails are served from `http://localhost:4007/...` which has no TLD — default validator rejected the URL and blocked the entire post submission |
| `calendar.tsx` | `apps/frontend/src/components/launches/calendar.tsx` | Adds the **in-tile progress bar** (2px purple sweep while `state === 'QUEUE'`) and a **green flash** (1.8s pulse on the QUEUE→PUBLISHED transition) via `useRef`+`useEffect` |
| `calendar.context.tsx` | `apps/frontend/src/components/launches/calendar.context.tsx` | Conditional SWR `refreshInterval`: 2.5s when any post is QUEUE, 1 hour otherwise. Applied to both calendar + list views |
| `global.scss` | `apps/frontend/src/app/global.scss` | `@keyframes postizProgressSweep` + `@keyframes postizPublishedPulse` — the two CSS animations used by the in-tile progress UI |

## Compiled-JS hot-patches (described in docs, applied via `docker exec`)

These live inside `dist/` and get wiped on every backend build. Equivalent source changes are listed below — for each, the doc explains the exact diff to apply.

| Compiled-JS patch | Where to apply in source | Doc reference |
|---|---|---|
| LinkedIn scopes — drop org scopes you can't get approved for | `libraries/nestjs-libraries/src/integrations/social/linkedin.provider.ts` | `docs/02-linkedin-integration.md` Trap 3 |
| LinkedIn `prompt=none` removal | same file, `generateAuthUrl()` | `docs/02-linkedin-integration.md` Trap 4 |
| LinkedIn single-shot PUT for PDFs (the chunked-PUT bug) | same file, `uploadPicture()` | `docs/02-linkedin-integration.md` Trap 5 |
| LinkedIn `isPdf` auto-detect in `post()` | same file | `docs/02-linkedin-integration.md` Trap 6 |
| Skip Sharp for PDFs in `prepareMediaBuffer` | same file | `docs/02-linkedin-integration.md` Trap 7 |
| `application/pdf` in MIME allowlists (4 places: `local.storage.ts`, `cloudflare.storage.ts`, `custom.upload.validation.ts`, `public.integrations.controller.ts`) | each respective file | `docs/03-pdf-support.md` Layers 2 + 3 |
| `.pdf` extension in `ValidUrlExtension` | `libraries/helpers/src/utils/valid.url.path.ts` | `docs/03-pdf-support.md` Layer 4 |
| PDF thumbnail generation hook in `media.controller.ts` | `apps/backend/src/api/routes/media.controller.ts` | `docs/04-thumbnail-generation.md` |
| `getMaxSize` PDF branch in custom validation pipe | `libraries/nestjs-libraries/src/upload/custom.upload.validation.ts` | `docs/03-pdf-support.md` Layer 2 |
| X through OAuth 2.0 (only when `X_CLIENT_ID` is set): sign-in, token refresh, 401 → refresh, sign-in page reads `code`/`state` | `libraries/nestjs-libraries/src/integrations/social/x.provider.ts`, `apps/frontend/src/components/launches/continue.integration.tsx` | `docs/08-x-oauth2.md` |

## How to apply

```bash
# Fresh clone of Postiz
git clone https://github.com/gitroomhq/postiz-app
cd postiz-app

# Drop in the durable .ts/.tsx patches verbatim
cp /path/to/Simon/docs/patches/use.media.directory.ts libraries/react-shared-libraries/src/helpers/
cp /path/to/Simon/docs/patches/media.component.tsx     apps/frontend/src/components/media/
cp /path/to/Simon/docs/patches/editor.tsx              apps/frontend/src/components/new-launch/
cp /path/to/Simon/docs/patches/linkedin.provider.tsx   apps/frontend/src/components/new-launch/providers/linkedin/
cp /path/to/Simon/docs/patches/manage.modal.tsx        apps/frontend/src/components/new-launch/
cp /path/to/Simon/docs/patches/store.ts                apps/frontend/src/components/new-launch/
cp /path/to/Simon/docs/patches/media.dto.ts            libraries/nestjs-libraries/src/dtos/media/

# Apply the compiled-JS-equivalent changes to the .ts files per the docs
# (see the table above for which files + which doc)

pnpm install
pnpm run build

# Install poppler-utils for PDF thumbnail generation
docker exec postiz apt-get update && docker exec postiz apt-get install -y poppler-utils
```

The compiled-JS hot-patches are useful for **debugging without rebuilding** — apply them inside the running container with `docker exec` + `sed`/Python for fast iteration. They die on `pnpm build`, so once a change is stable, port it to the .ts file in `docs/patches/` and re-build.

## Start-up watchdog (added 2026-12-06)

`postiz-watchdog.ps1`, started without a window by `postiz-watchdog.vbs`, runs from the Windows scheduled task **Postiz Watchdog**: at sign-in and every 5 minutes after.

- It waits for Docker and starts any stopped Postiz container with `docker start`. It never recreates a container, so the fixes above stay in place.
- It waits for Temporal on port 7233.
- It restarts only the stuck part inside the container (`pm2 restart backend`, `frontend` or `orchestrator`).
- As a last resort it runs `docker restart postiz`, which keeps the container's files.
- Its log is at `%LOCALAPPDATA%\PostizWatchdog\watchdog.log`. It writes only when it had to fix something.

Why it exists: after a reboot on 2026-12-06, Temporal crash-looped nine times, and the backend started before Temporal was ready. The backend then hung with port 3000 closed: the page loaded, but nothing in it did.

To remove it: `Unregister-ScheduledTask -TaskName 'Postiz Watchdog' -Confirm:$false`.
