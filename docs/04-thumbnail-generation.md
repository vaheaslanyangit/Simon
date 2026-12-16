# 04 — PDF thumbnail generation

Postiz's media library renders every uploaded file as `<img src={media.path} />`. For PDFs, `media.path` is a `.pdf` URL — browsers can't render PDFs in `<img>` tags, so you get a broken-image icon.

The fix has two halves:

1. **Backend** — when a PDF is uploaded, render its first page to a JPEG and save the thumbnail URL on the Media record.
2. **Frontend** — when the UI builds an `<img src>` for a PDF, swap the `.pdf` URL for the `_thumb.jpg` URL.

## Backend half — generate thumbnails on upload

### Install poppler in the container

`pdftoppm` (Poppler) is the most reliable way to render a PDF page as an image. Not bundled with Postiz, install via apt:

```bash
docker exec postiz apt-get update
docker exec postiz apt-get install -y poppler-utils
```

⚠️ This is wiped on container rebuild. To make permanent, add to a Dockerfile:

```dockerfile
RUN apt-get update && apt-get install -y poppler-utils && rm -rf /var/lib/apt/lists/*
```

### Hook into both upload endpoints

`MediaController` has two upload paths: `uploadServer` and `uploadSimple`. Both need the thumbnail hook.

**`apps/backend/src/api/routes/media.controller.ts`:**

```typescript
/* Helper: generate a JPEG thumbnail from the PDF's first page */
async _generatePdfThumb(filePathUrl: string): Promise<string | null> {
  try {
    const { execFileSync } = require('child_process');
    const fs = require('fs');
    const FRONTEND = process.env.FRONTEND_URL || '';
    const UPLOAD_DIR = process.env.UPLOAD_DIRECTORY || '/uploads';
    // filePathUrl is e.g. http://localhost:4007/uploads/2026/05/14/xxx.pdf
    const urlPath = filePathUrl.startsWith(FRONTEND)
      ? filePathUrl.slice(FRONTEND.length)
      : filePathUrl;
    const diskPath = urlPath.replace(/^\/uploads/, UPLOAD_DIR);
    if (!fs.existsSync(diskPath)) return null;
    const thumbBase = diskPath.replace(/\.pdf$/i, '_thumb');
    execFileSync('pdftoppm', [
      '-jpeg', '-jpegopt', 'quality=80',
      '-r', '90',                  // 90 DPI = ~1218x854 for a 975x683pt page
      '-f', '1', '-l', '1',         // only the first page
      '-singlefile',                // output a single image, not page-N suffixed
      diskPath, thumbBase,
    ], { stdio: 'ignore' });
    const thumbDisk = thumbBase + '.jpg';
    if (!fs.existsSync(thumbDisk)) return null;
    return filePathUrl.replace(/\.pdf$/i, '_thumb.jpg');
  } catch (e) {
    console.error('PDF thumb generation failed:', e?.message || e);
    return null;
  }
}

async uploadServer(org, file) {
  const originalName = file?.originalname || '';
  const uploadedFile = await this.storage.uploadFile(file);
  const media = await this._mediaService.saveFile(
    org.id, uploadedFile.originalname, uploadedFile.path, originalName,
  );
  // PDF thumb-gen runs after the row is saved
  if (
    uploadedFile.mimetype === 'application/pdf' ||
    (uploadedFile.originalname || '').toLowerCase().endsWith('.pdf')
  ) {
    const thumb = await this._generatePdfThumb(uploadedFile.path);
    if (thumb) {
      return this._mediaService.saveMediaInformation(org.id, {
        id: media.id,
        thumbnail: thumb,
      });
    }
  }
  return media;
}

// uploadSimple gets the same treatment
```

`saveMediaInformation` already exists on `mediaService` and updates the `thumbnail` field on the Media row. No new database calls needed.

## Frontend half — make `<img src>` use the thumbnail

Postiz routes every `<img src>` through a hook called `useMediaDirectory().set(path)`. By default it returns the path unchanged (it's a placeholder for future remote-URL rewriting). We hijack it as the single chokepoint that converts `.pdf` URLs to `_thumb.jpg` URLs.

**`libraries/react-shared-libraries/src/helpers/use.media.directory.ts`:**

```typescript
import { useCallback } from 'react';

export const useMediaDirectory = () => {
  const set = useCallback((path: string) => {
    if (typeof path === 'string' && path.toLowerCase().endsWith('.pdf')) {
      return path.replace(/\.pdf$/i, '_thumb.jpg');
    }
    return path;
  }, []);
  return { set };
};
```

One change, every `<img src={mediaDirectory.set(media.path)}>` in the codebase now serves the thumbnail for PDFs and the original path for everything else. No component-level changes required.

## Backfilling existing PDFs

If you upload PDFs *before* this patch is in, their Media rows have `thumbnail: NULL`. Generate the thumbs and patch the DB:

```bash
docker exec postiz bash -c '
FRONTEND_URL="http://localhost:4007"
UPLOAD_DIR="/uploads"
for pdf_path in /uploads/2026/*/*/*.pdf; do
  thumb_base="${pdf_path%.pdf}_thumb"
  [ -f "${thumb_base}.jpg" ] && continue
  pdftoppm -jpeg -jpegopt quality=80 -r 90 -f 1 -l 1 -singlefile "$pdf_path" "$thumb_base"
done
'

# Then update the DB to reference the new thumbnails
docker exec postiz-postgres psql -U postiz-user -d postiz-db-local -c "
UPDATE \"Media\"
SET thumbnail = REGEXP_REPLACE(path, '\.pdf$', '_thumb.jpg')
WHERE (path ILIKE '%.pdf') AND (thumbnail IS NULL OR thumbnail = '') AND \"deletedAt\" IS NULL;
"
```

## Tile layout fix

While we're rendering thumbnails, the original tile layout overlays the filename absolutely at the bottom-right with no width constraint — long PDF filenames overflow into adjacent tiles.

The fix is structural: turn the tile into a proper flex column with the filename in its own row below the image. See `docs/patches/media.component.tsx` for the exact change.

```jsx
// BEFORE — broken: filename floats over the image with no truncation
<div className="... relative">
  <div className="absolute bottom-[10px] end-[10px] z-[100]">{media.originalName}</div>
  <div className="w-full h-full overflow-hidden">
    <img ... />
  </div>
</div>

// AFTER — flex-column: image gets all leftover space, filename has its own bounded row
<div className="... relative flex flex-col overflow-hidden">
  <div className="flex-1 min-h-0 relative overflow-hidden">
    <img ... />
  </div>
  <div style={{ overflow:'hidden', whiteSpace:'nowrap', textOverflow:'ellipsis', ... }}>
    {media.originalName || media.name}
  </div>
</div>
```

Flexbox keeps the filename physically inside its tile — it can't overflow even with extreme filenames.

## Why we used inline styles instead of Tailwind for the filename strip

Tailwind ships only the utility classes it detects at build time. When we first tried `bg-gradient-to-t from-black/85 via-black/60 to-transparent inset-x-0`, the CSS bundle had been built before the source patch, so those classes were missing from the CSS file. The DOM had the classNames but no rules → no rendering.

Lesson: when hot-patching frontend with new Tailwind utilities, you must rebuild the frontend to scan the new source. Inline `style={{...}}` doesn't need scanning — it works regardless of when the CSS bundle was built.
