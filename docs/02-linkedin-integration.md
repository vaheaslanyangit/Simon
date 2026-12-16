# 02 — LinkedIn integration

LinkedIn is by far the most finicky platform to integrate. Five distinct traps surfaced in sequence. Each section below is one trap.

## Trap 1: Two layers of authentication

The mental model that unblocks everything:

```
Layer 1: You logging into Postiz (app on :4007)
   → email + password stored locally
   → has NOTHING to do with LinkedIn

Layer 2: Postiz logging into LinkedIn on your behalf
   → OAuth 2.0
   → requires you to register Postiz as an "app" on LinkedIn
   → that registration gives CLIENT_ID + CLIENT_SECRET
   → those go into docker-compose.yaml env
```

The `client_id` is **public** — it names the app, not you. The `client_secret` is **private** — it proves the request is from the registered app. Each LinkedIn user then individually authorizes that app via the OAuth flow.

## Trap 2: LinkedIn's "Products" tab gates everything

Creating an app isn't enough. On the LinkedIn developer portal → your app → **Products** tab, you must explicitly **add** the products that grant the scopes you need.

| Product | Scopes granted | Approval |
|---|---|---|
| Sign In with LinkedIn using OpenID Connect | `openid`, `profile`, `email` | Instant |
| Share on LinkedIn | `w_member_social` (post to personal feed) | Instant |
| Community Management API | `rw_organization_admin`, `w_organization_social`, `r_organization_social` (post to Company Pages) | **Manual review by LinkedIn — days to weeks** |
| Marketing Developer Platform | `r_basicprofile` etc. | Manual review |

If the Products aren't added, LinkedIn's OAuth endpoint sometimes returns the **wrong error** (e.g., "redirect_uri does not match" instead of "no products configured"). Check the Products tab first when you see confusing LinkedIn OAuth errors.

## Trap 3: Postiz requests scopes you may not have

Out of the box, Postiz's `linkedin.provider.ts` requests **all 7 scopes** including the org ones — even for personal posting. Then it strictly validates the returned scopes:

```ts
// libraries/nestjs-libraries/src/integrations/social/linkedin.provider.ts
scopes = [
  'openid',
  'profile',
  'w_member_social',
  'r_basicprofile',           // ← Marketing Developer Platform (review required)
  'rw_organization_admin',    // ← Community Management API (review required)
  'w_organization_social',    // ← Community Management API (review required)
  'r_organization_social',    // ← Community Management API (review required)
];
```

If you only have the instant-approval products, LinkedIn silently grants 3 scopes and skips the others, but the check rejects the response. You connect successfully *visually*, but Postiz throws `NotEnoughScopes`.

**Workaround for personal-feed-only posting** — narrow the scopes array:

```ts
scopes = ['openid', 'profile', 'w_member_social'];
```

**These two fixes live in the container's compiled JS, so a recreated container loses them** (it happened on 2026-12-03 when YouTube keys were added to `docker-compose.yaml`: LinkedIn sign-in went back to "Bummer, something went wrong", LinkedIn's `unauthorized_scope_error`). Put them back with:

```bash
bash docs/patches/apply-postiz-fixes.sh   # every fix in these docs
bash docs/patches/reapply-linkedin-fix.sh # only the LinkedIn sign-in fix
```

### Company Pages: the LUNARTECH app (2026-12-04)

Pages need `rw_organization_admin`, `w_organization_social` and `r_organization_social`. Our app **LUNARTECH** (`78ans8o0cpsbfk`) has the **Community Management API** approved (Development tier, since May 2026), which grants them plus `w_member_social` and `r_basicprofile`. LinkedIn only allows that product **alone** on an app, so this app has **no OpenID**: `openid`/`profile` are refused, and Postiz's `/v2/userinfo` calls fail.

So with this app, `postiz-fixes.js` makes Postiz ask for:

- LinkedIn (personal): `w_member_social, r_basicprofile`
- LinkedIn Page: `w_member_social, r_basicprofile, rw_organization_admin, w_organization_social, r_organization_social`

and reads the member's id, name and photo from `/v2/me?projection=(id,localizedFirstName,localizedLastName,vanityName,profilePicture(displayImage~:playableStreams))` instead of `/v2/userinfo`. The script picks this from `LINKEDIN_CLIENT_ID`; with the older **Dragonstone** app (`78k7bzuzcp8biy`, OpenID + Share on LinkedIn) it asks for `openid, profile, w_member_social` and leaves Pages alone. Both apps already list `http://localhost:4007/integrations/social/linkedin` and `…/linkedin-page` as redirect URLs.

LinkedIn expects a Development-tier app to move up to Standard within 12 months (by about May 2027), which means sending LinkedIn a screen recording of the app in use.

## Trap 4: `prompt=none` is brittle for first-time auth

Postiz's LinkedIn auth URL hardcodes `prompt=none`:

```ts
const url = `https://www.linkedin.com/oauth/v2/authorization?response_type=code&client_id=${
  process.env.LINKEDIN_CLIENT_ID
}&prompt=none&redirect_uri=${encodeURIComponent(...)}&state=${state}&scope=...`;
```

`prompt=none` tells LinkedIn "complete the auth silently if possible." For first-time consent (user hasn't authorized this app before), it sometimes returns confusing errors instead of the standard `consent_required`. Removing it produces the expected user-facing consent screen and works.

## Trap 5 (THE BIG ONE): Chunked PUT silently destroys document uploads

This is the most insidious bug in the entire stack and the reason **every PDF document post to LinkedIn was failing** until we found it.

### Symptom

`POST /rest/posts` returns 201 with a valid `urn:li:ugcPost:...`. Hours later, your LinkedIn shows "There was a problem posting your document. Please try again." in notifications. The post URL exists but renders as "this post cannot be displayed."

### Root cause

In `linkedin.provider.ts`'s `uploadPicture`:

```ts
const { value: { uploadUrl, image, video, document, uploadInstructions, ...all }, } =
  await this.fetch(`https://api.linkedin.com/rest/${endpoint}?action=initializeUpload`, ...);

const sendUrlRequest = uploadInstructions?.[0]?.uploadUrl || uploadUrl;
const etags = [];

// THIS LOOP IS BROKEN FOR DOCUMENTS
for (let i = 0; i < picture.length; i += 1024 * 1024 * 2) {
  const upload = await this.fetch(sendUrlRequest, {
    method: 'PUT',
    body: picture.slice(i, i + 1024 * 1024 * 2),
  });
  etags.push(upload.headers.get('etag'));
}
```

For **documents**, LinkedIn's `/rest/documents?action=initializeUpload` (when `fileSizeBytes` is *not* passed) returns a **single** `uploadUrl` expecting the entire file in one PUT. Postiz instead chops the PDF into 2 MB chunks and PUTs each chunk to the **same URL**.

What LinkedIn's storage does in response to N sequential PUTs to the same URL: **each PUT overwrites the previous one.** After 20 chunks, only the last 2 MB are stored. Postiz captures 20 fake etags and proceeds to create the post referencing the (now corrupt) document URN. LinkedIn accepts the post creation, then async-processes the truncated PDF and fails to render it.

### The fix

For PDFs, send the entire buffer in a single PUT — no chunking:

```ts
const etags = [];
const chunkSize = isPdf ? picture.length : 1024 * 1024 * 2;
for (let i = 0; i < picture.length; i += chunkSize) {
  const upload = await this.fetch(sendUrlRequest, {
    method: 'PUT',
    headers: {
      'X-Restli-Protocol-Version': '2.0.0',
      'LinkedIn-Version': '202601',
      Authorization: `Bearer ${accessToken}`,
      ...(isVideo
        ? { 'Content-Type': 'application/octet-stream' }
        : isPdf
          ? { 'Content-Type': 'application/pdf' }
          : {}),
    },
    body: isPdf ? picture : picture.slice(i, i + chunkSize),
  });
  etags.push(upload.headers.get('etag'));
}
```

Single-shot upload — LinkedIn stores the actual bytes — document processing succeeds — post renders.

## Trap 6: `isPdf` flag not auto-detected for `createMainPost`

Even with the chunked-PUT fix, posts won't render correctly without the document title field. Postiz passes `isPdf` to `createMainPost` from a settings flag that's only set when the user explicitly chose "post as carousel." For document uploads via the API path, that flag isn't set.

Fix in `linkedin.provider.ts`'s `post()`:

```ts
// Auto-detect PDF media so document posts always include the title field
const __hasPdfMedia = (processedFirstPost.media || []).some(
  (m) => m && m.path && m.path.toLowerCase().indexOf('.pdf') > -1
);
const mainPostId = await this.createMainPost(
  id, accessToken, processedFirstPost, mainPostMediaIds, type,
  __hasPdfMedia || !!firstPost.settings?.post_as_images_carousel
);
```

## Trap 7: Sharp crashes on PDF buffers

`prepareMediaBuffer()` runs all non-video media through Sharp for image resizing. Sharp can't process PDFs and throws `Input buffer contains unsupported image format`.

Fix:

```ts
async prepareMediaBuffer(mediaUrl: string) {
  const isVideo = mediaUrl.indexOf('mp4') > -1;
  const isPdf = mediaUrl.toLowerCase().indexOf('pdf') > -1;
  if (isVideo || isPdf) {
    // Documents and videos go to LinkedIn untouched
    return Buffer.from(await readOrFetch(mediaUrl));
  }
  return await sharp(await readOrFetch(mediaUrl), {
    animated: lookup(mediaUrl) === 'image/gif',
  })
    .toFormat('jpeg')
    .resize({ width: 1000 })
    .toBuffer();
}
```

## Trap 8: 300-page document limit

LinkedIn caps documents at 300 pages and 100 MB. Beyond either limit, the post creates successfully but renders blank or shows truncated content (e.g. our 381-page PDF showed 14 blank pages on LinkedIn's side).

For long documents, split them. `pdftk` does this losslessly:

```bash
pdftk input.pdf cat 1-222 output part1.pdf
pdftk input.pdf cat 223-381 output part2.pdf
```

Post each part as a separate carousel.

If LinkedIn's renderer still fails on the split halves, the source PDF's internal structure may be too exotic. Re-render as image-per-page using poppler + img2pdf:

```bash
pdftoppm -jpeg -jpegopt quality=75 -r 120 input.pdf /tmp/page
python3 -c "import img2pdf, glob; open('clean.pdf','wb').write(img2pdf.convert(sorted(glob.glob('/tmp/page-*.jpg'))))"
```

The resulting PDF has the simplest possible internal structure — JPEGs in a standard wrapper. LinkedIn renders this reliably.

## OAuth redirect URI

Set this exact string in LinkedIn → your app → Auth → Authorized redirect URLs:

```
http://localhost:4007/integrations/social/linkedin
```

Verbatim — no trailing slash, no `https`, no `127.0.0.1`. Postiz builds this from `${FRONTEND_URL}/integrations/social/linkedin`.

If LinkedIn rejects with "redirect_uri does not match" even after this is saved, check:

1. **Click "Update"** at the bottom of the LinkedIn page (the inline editor doesn't auto-save).
2. **Wait 5 minutes** — LinkedIn has propagation lag.
3. **Verify Client ID** matches what's in your Postiz env (you may have the wrong LinkedIn app).
4. **Verify the Products tab** has at least "Sign In with LinkedIn using OpenID Connect" added — otherwise the OAuth endpoint sometimes returns this error misleadingly.
