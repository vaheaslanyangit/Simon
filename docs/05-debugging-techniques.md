# 05 — Debugging techniques (a.k.a. the cache wars)

Most of the time we spent debugging Postiz was spent fighting **browser cache**. This file is a hard-won catalog of what works, what doesn't, and how to know which is which.

## The fundamental trap: `Cache-Control: immutable`

Next.js serves static chunks (`/_next/static/chunks/*.js`) with `Cache-Control: public, max-age=31536000, immutable`. The `immutable` directive tells the browser:

> The content at this URL will **never** change. Don't ask the server again for a year.

This is correct because Next.js uses content-hashed filenames: same file content = same filename. If you change content, the filename changes too.

**The trap** for hot-patching: if you edit a chunk file in place without changing its filename, the browser will never fetch your new bytes. Hard refresh doesn't matter. Clearing cookies doesn't matter. Without changing the URL, the browser uses the cached content.

## What does and doesn't bust this cache

| Mechanism | Works? | Notes |
|---|---|---|
| F5 / refresh | ❌ | Browser uses cache, never asks server |
| Ctrl+Shift+R / hard refresh | ❌ | Bypasses HTTP cache for THIS request, but other tabs and disk cache may still hold old |
| Incognito / private window | ✅ | New cache pool, guaranteed fresh — best diagnostic |
| DevTools → Network → "Disable cache" | ✅ but only while DevTools is open | Close DevTools = cache returns |
| DevTools → Application → "Clear site data" | ✅ | Comprehensive — nukes cache, cookies, IndexedDB, localStorage, service workers |
| `Clear-Site-Data` header from server | ✅ | Server-side equivalent of "Clear site data" |
| Rebuilding the frontend (new content hashes) | ✅✅ | The proper engineering answer — chunk filenames change, old cached entries become irrelevant |

## The `/__bust` endpoint we built

For when a user is stuck on a cached version of the app, we added an nginx location that returns a `Clear-Site-Data` header and auto-redirects to the main app:

```nginx
location = /__bust {
    add_header Clear-Site-Data "\"cache\", \"storage\"" always;
    add_header Content-Type text/html always;
    add_header Cache-Control "no-store" always;
    return 200 "<!doctype html><html><head><meta http-equiv=refresh content=\"1;url=/media?cb=v9\"><title>Clearing cache...</title></head><body>...</body></html>";
}
```

User visits `http://localhost:4007/__bust` once → browser clears cache + storage (but keeps cookies, so they stay logged in) → auto-redirects to `/media` with a cache-buster query → fresh load.

## Stripping `immutable` for future patches

After getting unstuck once, we want subsequent patches to take effect on a normal F5. Override the cache header for static chunks:

```nginx
location ~ ^/_next/static/ {
    proxy_pass http://localhost:4200;
    proxy_hide_header Cache-Control;
    add_header Cache-Control "public, max-age=60, must-revalidate" always;
}
```

Now chunks cache for 60 seconds, then revalidate. New patches show up within a minute without manual cache-busting.

## How to **know** the browser is running your new code

The single most useful debugging technique we discovered: **inject a unique runtime marker**, then ask the user to check DevTools console.

```js
// In the chunk you're patching, add:
console.log('PATCH_v4_LIVE', someVarYouWantToInspect);
```

Three outcomes, each diagnostic:

| Outcome | What it means |
|---|---|
| Marker appears in console | Patch is loaded. Bug is somewhere else. |
| Marker doesn't appear, error still happens | Browser cache. Force fresh fetch. |
| Marker appears but with unexpected input | The function IS firing — but the data it receives isn't what you assumed. |

Each outcome eliminates an entire branch of debugging. Without the marker you keep theorizing.

## The other trick: dump rendered DOM

When the user reports a visual bug, ask them to paste this in DevTools console:

```js
copy(document.querySelector('.some-class')?.outerHTML);
alert('Copied — paste back to chat');
```

The actual rendered HTML reveals:

- Which className the browser actually applied (= which version of the chunk is loaded)
- Whether your structural changes are in the DOM
- What attributes/values are present

This is how we definitively proved a flex-column patch was NOT loaded in the user's browser even after a rebuild — the rendered DOM showed `class="... relative border-transparent"` (old) instead of `class="... relative flex flex-col overflow-hidden border-transparent"` (new).

## Verifying patches at every hop

When a patch isn't visibly working, walk the chain from disk → wire → DOM:

```bash
# 1. Disk: is the patch in the file?
docker exec postiz grep -c 'YOUR_MARKER' /app/apps/frontend/.next/static/chunks/XYZ.js

# 2. Wire: does the HTTP response contain it?
curl -sS http://localhost:4007/_next/static/chunks/XYZ.js | grep -c YOUR_MARKER

# 3. Disk vs wire md5 (catch any silent rewrite):
docker exec postiz md5sum /app/apps/frontend/.next/static/chunks/XYZ.js
curl -sS http://localhost:4007/_next/static/chunks/XYZ.js | md5sum

# 4. DOM: ask user to paste outerHTML from DevTools
```

If 1, 2, 3 all match and 4 doesn't, the issue is browser cache. Cache-bust.
If 1 and 2 differ, there's a proxy or in-memory cache somewhere — find it.
If 1 has the patch but 2 doesn't, restart the frontend process (Node sometimes caches chunks in memory).

## The "Tailwind classes missing from bundle" gotcha

Tailwind/Turbopack scans the source at build time to determine which utility classes to include in the CSS bundle. If you add new classes to a source file AFTER the last build, those classes won't be in the CSS even if they're in the JSX.

**Symptom:** rendered DOM has the right className, but no visible styling.

**Workaround in-flight:** use inline `style={{...}}` — doesn't depend on the CSS bundle.

**Proper fix:** rebuild after source changes.

We hit this when adding `bg-gradient-to-t from-black/85 via-black/60 to-transparent inset-x-0` — none of those existed in the existing source, so the CSS bundle didn't include them, the gradient never rendered.

## Build-tool cache also bites

Once we *did* rebuild the frontend, the build produced new chunk hashes. We expected `0j_64kli~9kte.js` (the old hash) to disappear and a new hash to take its place. Instead we found **both** old and new patterns of media tile rendering in different chunks because Turbopack code-splits unpredictably.

Always verify the patch landed where you expect:

```bash
grep -rln 'flex-1 min-h-0 relative overflow-hidden' /app/apps/frontend/.next/static/chunks
```

If your patch is in one chunk but the page loads a different chunk, that's the lead.

## Bonus: the "screenshot looks identical" diagnostic

Three times in this debugging session the user sent the same screenshot reporting "still broken." After the third identical screenshot we asked them to paste the actual `outerHTML` instead, and that's how we proved their browser was running pre-patch code despite multiple rebuilds.

When a visual report and your server logs disagree, never trust either side alone. Ground truth lives in the DOM.
