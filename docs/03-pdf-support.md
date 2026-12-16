# 03 — PDF support

Postiz internally supports LinkedIn document posts (the code is there), but the upload path rejects PDFs at **seven different layers**. Every one had to be patched.

## The seven layers

```
Browser (Uppy validator)        ← Layer 1
   │
   ▼
nginx                           (no validation, just proxy)
   │
   ▼
NestJS multipart parser
   │
   ▼
CustomFileValidationPipe        ← Layer 2 (allowlist + max size)
   │
   ▼
storage.uploadFile()            ← Layer 3 (storage MIME allowlist)
   │
   ▼
mediaService.saveFile()         (DB write — no validation)
   │
   ▼
Post creation DTO               ← Layer 4 (ValidUrlExtension)
   │
   ▼
Orchestrator picks up workflow
   │
   ▼
LinkedinProvider.prepareMediaBuffer  ← Layer 5 (Sharp pipeline)
   │
   ▼
LinkedinProvider.uploadPicture  ← Layer 6 (chunked PUT bug)
   │
   ▼
LinkedinProvider.createMainPost ← Layer 7 (isPdf detection + title field)
```

## Patches by layer

### Layer 1 — Frontend Uppy validator (`new.uploader.tsx`)

Postiz uses Uppy. The validator runs `addPreProcessor` which expands `allowedFileTypes` ("image/*,video/mp4") into specific MIME types and rejects everything else. The fix is at the **caller** level — pass `application/pdf` in `allowedFileTypes`:

**`apps/frontend/src/components/media/media.component.tsx`** — the `useUppyUploader` call:

```diff
   allowedFileTypes:
     type == 'image'
       ? 'image/*'
       : type == 'video'
       ? 'video/mp4'
-      : 'image/*,video/mp4',
+      : 'image/*,video/mp4,application/pdf',
```

**`apps/frontend/src/components/new-launch/editor.tsx`** — the post composer:

```diff
-  allowedFileTypes: 'image/*,video/mp4',
+  allowedFileTypes: 'image/*,video/mp4,application/pdf',
```

### Layer 2 — Server-side validation pipe (`custom.upload.validation.ts`)

This pipe runs on every upload, sniffs the file's MIME via `file-type`, rejects unknown types, then checks max size:

```diff
 const ALLOWED_MIME_TYPES = new Set([
   'image/jpeg', 'image/png', 'image/gif', 'image/webp',
   'image/avif', 'image/bmp', 'image/tiff',
   'video/mp4',
+  'application/pdf',
 ]);
```

The `getMaxSize` method has a hidden gotcha — it ONLY accepts `image/*` and `video/*` prefixes and throws for anything else:

```diff
 getMaxSize(mimeType: string): number {
   if (mimeType.startsWith('image/')) {
     return 10 * 1024 * 1024;
-  } else if (mimeType.startsWith('video/')) {
+  } else if (mimeType.startsWith('video/')) {
     return 1024 * 1024 * 1024;
+  } else if (mimeType === 'application/pdf') {
+    return 100 * 1024 * 1024; // LinkedIn's hard cap
   } else {
     throw new BadRequestException('Unsupported file type.');
   }
 }
```

### Layer 3 — Storage MIME allowlist

There are TWO storage backends, both with their own allowlist:

**`libraries/nestjs-libraries/src/upload/local.storage.ts`:**

```diff
 const LOCAL_STORAGE_ALLOWED_MIME = new Set([
   'image/jpeg', 'image/png', 'image/gif', 'image/webp',
   'image/avif', 'image/bmp', 'image/tiff',
   'video/mp4',
+  'application/pdf',
   'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/ogg',
 ]);
```

**`libraries/nestjs-libraries/src/upload/cloudflare.storage.ts`** — same change.

**`apps/backend/src/public-api/routes/v1/public.integrations.controller.ts`** — the public API has its own copy of the allowlist:

```diff
 const PUBLIC_API_ALLOWED_MIME = new Set([
   'image/jpeg', 'image/png', 'image/gif', 'image/webp',
   'image/avif', 'image/bmp', 'image/tiff',
   'video/mp4',
+  'application/pdf',
 ]);
```

### Layer 4 — URL extension validator

When posts are created with media, each media's `path` URL is validated to ensure the extension is acceptable. PDFs need to be added:

**`libraries/helpers/src/utils/valid.url.path.ts`:**

```diff
 export class ValidUrlExtension {
   validate(text: string): boolean {
     return (
       !!text?.split('?')?.[0].endsWith('.png') ||
       !!text?.split('?')?.[0].endsWith('.jpg') ||
       !!text?.split('?')?.[0].endsWith('.jpeg') ||
       !!text?.split('?')?.[0].endsWith('.gif') ||
       !!text?.split('?')?.[0].endsWith('.webp') ||
-      !!text?.split('?')?.[0].endsWith('.mp4')
+      !!text?.split('?')?.[0].endsWith('.mp4') ||
+      !!text?.split('?')?.[0].endsWith('.pdf')
     );
   }
 }
```

### Layer 5 — `prepareMediaBuffer` (Sharp pipeline)

Sharp can't process PDFs. See [`02-linkedin-integration.md` Trap 7](02-linkedin-integration.md).

### Layer 6 — `uploadPicture` (chunked PUT)

The single biggest bug. See [`02-linkedin-integration.md` Trap 5](02-linkedin-integration.md).

### Layer 7 — `createMainPost` (PDF auto-detection)

PDF document posts need `content.media.title` in the request body. Postiz only sets this when `firstPost.settings.post_as_images_carousel === true`. For PDFs uploaded as documents (not converted-from-images), this flag isn't set. Auto-detect from media URL. See [`02-linkedin-integration.md` Trap 6](02-linkedin-integration.md).

## End-to-end sanity test

After all seven patches:

```bash
# 1. Upload a PDF via the public API
curl -X POST http://localhost:4007/api/public/v1/upload \
  -H "Authorization: <your-api-key>" \
  -F "file=@your.pdf;type=application/pdf"
# → returns { "id": "...", "path": "http://localhost:4007/uploads/.../xxx.pdf", ... }

# 2. Create a post with it (must include tags array, even empty)
curl -X POST http://localhost:4007/api/public/v1/posts \
  -H "Authorization: <your-api-key>" -H "Content-Type: application/json" \
  -d '{
    "type": "now",
    "date": "2026-05-14T22:00:00.000Z",
    "shortLink": false,
    "tags": [],
    "posts": [{
      "integration": { "id": "<integration-id>" },
      "value": [{
        "content": "Sharing a doc",
        "image": [{ "id": "<media-id>", "path": "<media-path>" }]
      }],
      "settings": { "carousel_name": "Doc title" }
    }]
  }'
```

The orchestrator picks it up within ~5 seconds. Check the DB:

```sql
SELECT state, "releaseURL", error FROM "Post" WHERE id = '<postId>';
-- state should be PUBLISHED with a real LinkedIn URL
```

## Where you find the API key

Postiz generates an API key per organization. To skip the UI, pull it directly from Postgres:

```bash
docker exec postiz-postgres psql -U postiz-user -d postiz-db-local \
  -t -A -c 'SELECT name, "apiKey" FROM "Organization";'
```

Use the key as the literal `Authorization` header value (no `Bearer` prefix).
