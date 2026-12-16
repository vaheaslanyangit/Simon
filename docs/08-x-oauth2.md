# X (Twitter) through OAuth 2.0

## Why

X apps created on or after **2026-12-01** cannot use OAuth 1.0a. The developer portal says so on the app's Authentication settings page and offers only OAuth 2.0. Postiz's X channel (image v1.47.0) only knows OAuth 1.0a: it signs in with `X_API_KEY` / `X_API_SECRET` and stores a `token:secret` pair. With a new app, X cannot be connected at all, and the n8n `repost-video` workflow reports *"Not connected in Postiz, so skipped: X."*

`docs/patches/postiz-fixes.js` switches the X channel to OAuth 2.0 whenever `X_CLIENT_ID` is set. Without it, the fix is skipped and Postiz behaves as before.

## The X app (developer.x.com → app → User authentication settings)

| Field | Value |
|---|---|
| App permissions | Read and write |
| Type of app | Web app, automated app or bot (Confidential client) |
| Callback URI / redirect URL | `http://localhost:4007/integrations/social/x`, which is `FRONTEND_URL` (or `X_URL` if set) + `/integrations/social/x`. It must match exactly. |
| Website URL | required by X; any site of yours |

After saving, **Keys and tokens → OAuth 2.0 Client ID and Client Secret**. The secret is shown once.

## Setup

1. Add both values to `postiz-app/.env`, which git ignores. Don't put them in `docker-compose.yaml`, which git tracks:
   ```
   X_CLIENT_ID=...
   X_CLIENT_SECRET=...
   ```
   `docker-compose.yaml` passes them through as `${X_CLIENT_ID:-}` / `${X_CLIENT_SECRET:-}`.
2. Recreate the container so it sees them, then put the fixes back:
   ```bash
   cd postiz-app && docker compose up -d postiz && cd ..
   bash docs/patches/apply-postiz-fixes.sh
   ```
   The X lines should read `fixed` (or `ok`), including `frontend/.next  X sign-in page reads code / state`.
3. In Postiz: **Add Channel → X**, log in, approve. Any browser works, including one that cached Postiz before the fix (see the nginx rule below).

**Cached sign-in page (2026-12-05).** Next serves the sign-in page's script as `Cache-Control: immutable` for a year. A browser that loaded Postiz before the fix (Brave, here) keeps the old script, and a hard reload of another page doesn't replace it. The old script reads only `oauth_token` / `oauth_verifier`, so it sent an empty `state`. Postiz answered *"Could not add provider. Internal server error"*, and the backend log said `Invalid state`. The fix is `patches/nginx-x-callback.conf`, included in the container's nginx by `apply-postiz-fixes.sh`. It redirects X's `?state=…&code=…` to the same page with `?oauth_token=…&oauth_verifier=…`, which old and patched scripts both read. The previous nginx config is kept as `/etc/nginx/nginx.conf.before-x-callback` in the container.

## What the fix changes

All in the compiled `x.provider.js` (backend and orchestrator), plus the built sign-in page:

| Change | Why |
|---|---|
| `generateAuthUrl` → `generateOAuth2AuthLink` with PKCE, scopes `tweet.read tweet.write users.read like.read media.write offline.access` | OAuth 2.0 sign-in. `offline.access` gives a refresh token; `media.write` allows image/video upload; `like.read` is for the auto-repost / auto-plug options. |
| `authenticate` → `loginWithOAuth2` | Exchanges the code for an access token + refresh token. |
| `refreshToken` → `refreshOAuth2Token` | Access tokens last 2 hours. Postiz is told they last 5 minutes less, so the refresh runs before they expire. X rotates the refresh token on every use; Postiz saves the new one. |
| `refreshCron = true` | Postiz starts a background job that renews the token at each expiry (same mechanism as Threads). |
| Every X client built from the stored token: OAuth 2.0 token alone, or OAuth 1.0a if it is a `token:secret` pair | OAuth 2.0 tokens contain no `:`. Old OAuth 1.0a connections keep working. |
| `handleErrors`: an HTTP 401 from X means "renew the token" | Without this, a rejected token fails the post instead of being renewed and retried. |
| Built sign-in page (`continue.integration`): reads `code` / `state` as well as `oauth_verifier` / `oauth_token` | X's OAuth 2.0 callback sends `?state=…&code=…`; the page only passed on the OAuth 1.0a names. Patched with a string replacement in the two built chunks, because the frontend cannot be rebuilt in this image (see `patches/README.md`). |

## Token refresh broke on the channel picture (all providers, 2026-12-05)

The first YouTube video posts failed with *"Token expired or invalid, please reconnect your YouTube account"*, and the channels were left "between steps", although Google refreshed the tokens without complaint. Postiz's refresh saves the integration again through `IntegrationService.createOrUpdateIntegration`, which re-uploads the channel picture with `storage.uploadSimple`. That only accepts public HTTPS addresses, and with local storage the picture is `http://localhost:4007/uploads/...`. So every refresh threw "Unsafe URL", the post failed, and the channel was flagged `inBetweenSteps`. X (every 2 hours), Threads, Instagram and LinkedIn refresh through the same code.

`postiz-fixes.js` → *token refresh keeps the stored channel picture*: a picture already under `FRONTEND_URL/uploads/` is kept as it is, and a picture that can't be copied falls back to its original address instead of failing the refresh. If a channel is ever stuck "between steps" from before the fix: `update "Integration" set "inBetweenSteps"=false where id='…'`.

## If it goes wrong

- **X says the redirect URI doesn't match** → the Callback URI in the X app and `FRONTEND_URL`/`X_URL` + `/integrations/social/x` differ. If X won't accept a `localhost` callback, Postiz needs a public URL; set it as `X_URL` and in the X app.
- **Channel turns "reconnect" after ~2 hours** → the refresh failed: `docker exec postiz sh -c 'tail -200 /root/.pm2/logs/orchestrator-*.log'`. Usually a wrong `X_CLIENT_SECRET`, or `offline.access` was not granted.
- **Posting is refused with a usage or payment error** → that's X's API tier, not the fix.
- **Fix reports `MISSING`** → a new Postiz image changed `x.provider.js`; check whether upstream now supports OAuth 2.0 itself before re-porting.
