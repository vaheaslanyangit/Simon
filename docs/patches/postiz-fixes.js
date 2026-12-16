// Runs inside the postiz container (node). Re-applies every compiled-JS fix in docs/
// to the built backend and orchestrator. Safe to run again: a fix already in place is
// left alone, and a spot that no longer looks as expected is reported, not guessed at.
//   docker cp postiz-fixes.js postiz:/tmp/ && docker exec postiz node /tmp/postiz-fixes.js
const fs = require('fs');

const APPS = ['/app/apps/backend/dist', '/app/apps/orchestrator/dist'];
const LIB = 'libraries/nestjs-libraries/src';
let problems = 0;

/** One fix: if `done` is already there, skip; else `from` must be there once. */
function fix(file, label, from, to, done) {
  const text = fs.readFileSync(file, 'utf8');
  if (done && text.includes(done)) return console.log(`  ok      ${label}`);
  const at = text.indexOf(from);
  if (at < 0 || text.indexOf(from, at + 1) >= 0) {
    problems++;
    return console.log(`  MISSING ${label} (the code there has changed)`);
  }
  fs.writeFileSync(file, text.replace(from, to));
  console.log(`  fixed   ${label}`);
}

function each(relative, apply) {
  for (const app of APPS) {
    const file = `${app}/${relative}`;
    if (!fs.existsSync(file)) continue;
    console.log(file.replace('/app/apps/', ''));
    apply(file);
  }
}

// docs/02 Traps 3 and 4: what Postiz asks LinkedIn for depends on the kind of LinkedIn app
// in LINKEDIN_CLIENT_ID. LinkedIn lets an app have the Community Management API (pages)
// only as its sole product, so such an app has no OpenID sign-in: no openid/profile, and
// the profile is read from /v2/me instead of /v2/userinfo.
const LINKEDIN_APPS = {
  // LUNARTECH, Community Management API approved: profiles and pages.
  '78ans8o0cpsbfk': {
    kind: 'pages',
    personal: ['w_member_social', 'r_basicprofile'],
    page: ['w_member_social', 'r_basicprofile', 'rw_organization_admin', 'w_organization_social', 'r_organization_social'],
  },
  // Dragonstone, OpenID sign-in + Share on LinkedIn: personal profiles only.
  '78k7bzuzcp8biy': { kind: 'personal', personal: ['openid', 'profile', 'w_member_social'], page: null },
};
const linkedinApp = LINKEDIN_APPS[process.env.LINKEDIN_CLIENT_ID] ?? LINKEDIN_APPS['78k7bzuzcp8biy'];
console.log(`LinkedIn app ${process.env.LINKEDIN_CLIENT_ID || '(none)'}: ${linkedinApp.kind === 'pages' ? 'profiles and pages (Community Management API)' : 'personal profiles only (OpenID)'}`);

const ME =
  "const __me = await (await fetch('https://api.linkedin.com/v2/me?projection=(id,localizedFirstName,localizedLastName,vanityName,profilePicture(displayImage~:playableStreams))', {\n" +
  '            headers: {\n                Authorization: `Bearer ${accessToken}`,\n            },\n        })).json();\n' +
  "        const id = __me.id;\n        const name = [__me.localizedFirstName, __me.localizedLastName].filter(Boolean).join(' ');\n" +
  "        const __pictures = __me.profilePicture?.['displayImage~']?.elements || [];\n" +
  '        const picture = __pictures[__pictures.length - 1]?.identifiers?.[0]?.identifier || \'\';';
const USERINFO = /const \{ name, sub: id, picture, \} = await \(await fetch\('https:\/\/api\.linkedin\.com\/v2\/userinfo', \{\s*headers: \{\s*Authorization: `Bearer \$\{accessToken\}`,\s*\},\s*\}\)\)\.json\(\);/g;

function linkedinSignIn(f, scopes) {
  let text = fs.readFileSync(f, 'utf8');
  const list = `this.scopes = [\n${scopes.map((s) => `            '${s}',`).join('\n')}\n        ];`;
  text = text.replace(/this\.scopes = \[[^\]]*\];/, list);
  text = text.replace(/&prompt=none/g, '');
  if (linkedinApp.kind === 'pages') text = text.replace(USERINFO, () => ME);
  fs.writeFileSync(f, text);
  const after = fs.readFileSync(f, 'utf8');
  const usesUserinfo = after.includes('v2/userinfo');
  console.log(`  ok      asks for: ${scopes.join(', ')} (Trap 3); no prompt=none (Trap 4)`);
  if (linkedinApp.kind === 'pages') {
    if (usesUserinfo) {
      problems++;
      console.log('  MISSING profile from /v2/me (the code there has changed)');
    } else console.log('  ok      profile read from /v2/me (no OpenID on this app)');
  }
}

each(`${LIB}/integrations/social/linkedin.page.provider.js`, (f) => {
  if (linkedinApp.page) linkedinSignIn(f, linkedinApp.page);
  else console.log('  skipped pages need an app with the Community Management API');
});

each(`${LIB}/integrations/social/linkedin.provider.js`, (f) => {
  linkedinSignIn(f, linkedinApp.personal);
  fix(
    f,
    'PDF uploaded in one piece (Trap 5)',
    'for (let i = 0; i < picture.length; i += 1024 * 1024 * 2) {',
    'const __chunk = isPdf ? Math.max(picture.length, 1) : 1024 * 1024 * 2;\n        for (let i = 0; i < picture.length; i += __chunk) {',
    'const __chunk =',
  );
  fix(f, 'PDF upload slice (Trap 5)', 'body: picture.slice(i, i + 1024 * 1024 * 2),', 'body: picture.slice(i, i + __chunk),', 'picture.slice(i, i + __chunk)');
  fix(
    f,
    'PDF found without the carousel switch (Trap 6)',
    'type, !!firstPost.settings?.post_as_images_carousel);',
    "type, (processedFirstPost.media || []).some((m) => m?.path?.toLowerCase().split('?')[0].endsWith('.pdf')) || !!firstPost.settings?.post_as_images_carousel);",
    "endsWith('.pdf')) || !!firstPost.settings?.post_as_images_carousel",
  );
  fix(
    f,
    'PDF skips Sharp (Trap 7)',
    "const isVideo = mediaUrl.indexOf('mp4') > -1;\n        if (isVideo) {",
    "const isVideo = mediaUrl.indexOf('mp4') > -1;\n        const __isPdf = mediaUrl.toLowerCase().split('?')[0].endsWith('.pdf');\n        if (isVideo || __isPdf) {",
    'if (isVideo || __isPdf) {',
  );
});

// docs/03 Layer 2: the upload pipe takes PDFs, up to LinkedIn's 100 MB.
each(`${LIB}/upload/custom.upload.validation.js`, (f) => {
  fix(f, 'PDF allowed', "'video/mp4',\n]", "'video/mp4',\n    'application/pdf',\n]", "'application/pdf'");
  fix(
    f,
    'PDF size limit',
    "else if (mimeType.startsWith('video/')) {\n            return 1024 * 1024 * 1024;\n        }",
    "else if (mimeType.startsWith('video/')) {\n            return 1024 * 1024 * 1024;\n        }\n        else if (mimeType === 'application/pdf') {\n            return 100 * 1024 * 1024;\n        }",
    "mimeType === 'application/pdf'",
  );
});

// docs/03 Layer 3: both stores and the public API take PDFs.
for (const relative of [`${LIB}/upload/local.storage.js`, `${LIB}/upload/cloudflare.storage.js`, 'apps/backend/src/public-api/routes/v1/public.integrations.controller.js']) {
  each(relative, (f) => fix(f, 'PDF allowed', "'video/mp4',", "'video/mp4',\n    'application/pdf',", "'application/pdf'"));
}

// docs/03 Layer 4: a post's media may end in .pdf.
each('libraries/helpers/src/utils/valid.url.path.js', (f) =>
  fix(
    f,
    '.pdf is a valid media address',
    "!!text?.split?.('?')?.[0].endsWith('.mp4'));",
    "!!text?.split?.('?')?.[0].endsWith('.mp4') ||\n            !!text?.split?.('?')?.[0].endsWith('.pdf'));",
    "endsWith('.pdf'));",
  ),
);

// docs/07: thumbnails at http://localhost:4007 have no TLD.
each(`${LIB}/dtos/media/media.dto.js`, (f) =>
  fix(
    f,
    'local thumbnail addresses accepted',
    '(0, class_validator_1.IsUrl)(),\n    tslib_1.__metadata("design:type", String)\n], MediaDto.prototype, "thumbnail"',
    '(0, class_validator_1.IsUrl)({ require_tld: false }),\n    tslib_1.__metadata("design:type", String)\n], MediaDto.prototype, "thumbnail"',
    'IsUrl)({ require_tld: false }),\n    tslib_1.__metadata("design:type", String)\n], MediaDto.prototype, "thumbnail"',
  ),
);

// docs/04: a PDF gets a first-page thumbnail when it is uploaded.
const THUMB = `_generatePdfThumb(filePathUrl) {
        try {
            const { execFileSync } = require('child_process');
            const fs = require('fs');
            const FRONTEND = process.env.FRONTEND_URL || '';
            const UPLOAD_DIR = process.env.UPLOAD_DIRECTORY || '/uploads';
            const urlPath = filePathUrl.startsWith(FRONTEND) ? filePathUrl.slice(FRONTEND.length) : filePathUrl;
            const diskPath = urlPath.replace(/^\\/uploads/, UPLOAD_DIR);
            if (!fs.existsSync(diskPath)) return null;
            const thumbBase = diskPath.replace(/\\.pdf$/i, '_thumb');
            execFileSync('pdftoppm', ['-jpeg', '-jpegopt', 'quality=80', '-r', '90', '-f', '1', '-l', '1', '-singlefile', diskPath, thumbBase], { stdio: 'ignore' });
            if (!fs.existsSync(thumbBase + '.jpg')) return null;
            return filePathUrl.replace(/\\.pdf$/i, '_thumb.jpg');
        }
        catch (e) {
            console.error('PDF thumb generation failed:', e?.message || e);
            return null;
        }
    }
    async _withPdfThumb(org, media, uploaded) {
        const isPdf = uploaded?.mimetype === 'application/pdf' ||
            (uploaded?.originalname || '').toLowerCase().endsWith('.pdf') ||
            (uploaded?.path || '').toLowerCase().endsWith('.pdf');
        if (!isPdf || !media?.id) return media;
        const thumbnail = this._generatePdfThumb(uploaded.path);
        return thumbnail ? this._mediaService.saveMediaInformation(org.id, { id: media.id, thumbnail }) : media;
    }
    async uploadServer(org, file) {`;
each('apps/backend/src/api/routes/media.controller.js', (f) => {
  fix(f, 'thumbnail maker', 'async uploadServer(org, file) {', THUMB, '_generatePdfThumb(filePathUrl) {');
  fix(
    f,
    'thumbnail on upload (server)',
    'return this._mediaService.saveFile(org.id, uploadedFile.originalname, uploadedFile.path, originalName);',
    'return this._withPdfThumb(org, await this._mediaService.saveFile(org.id, uploadedFile.originalname, uploadedFile.path, originalName), uploadedFile);',
    '_withPdfThumb(org, await this._mediaService.saveFile(org.id, uploadedFile.originalname',
  );
  fix(
    f,
    'thumbnail on upload (simple)',
    'return this._mediaService.saveFile(org.id, getFile.originalname, getFile.path, originalName);',
    'return this._withPdfThumb(org, await this._mediaService.saveFile(org.id, getFile.originalname, getFile.path, originalName), getFile);',
    '_withPdfThumb(org, await this._mediaService.saveFile(org.id, getFile.originalname',
  );
});

// The channel list in a fixed order. Postiz sorts it by platform only, and leaves channels
// on the same platform in whatever order the database returns them, which changes every
// time a connection renews. Oldest connection first; to move one up, give it an earlier
// "createdAt" in the Integration table.
each(`${LIB}/database/prisma/integrations/integration.repository.js`, (f) =>
  fix(
    f,
    'channels listed in a fixed order',
    'getIntegrationsList(org) {\n        return this._integration.model.integration.findMany({\n            where: {\n                organizationId: org,\n                deletedAt: null,\n            },\n            include: {\n                customer: true,\n            },\n        });',
    "getIntegrationsList(org) {\n        return this._integration.model.integration.findMany({\n            where: {\n                organizationId: org,\n                deletedAt: null,\n            },\n            include: {\n                customer: true,\n            },\n            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],\n        });",
    "orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],\n        });",
  ),
);

// docs/08: token refresh must not die on the channel picture (2026-12-05). Every refresh
// re-saves integration.picture through storage.uploadSimple, which refuses anything but a
// public HTTPS address ("Unsafe URL"). With local storage the picture is already
// http://localhost:4007/uploads/..., so every refresh threw, the post failed with
// "Token expired or invalid", and the channel was left "between steps". Hit YouTube first;
// X (every 2 h), Threads, Instagram and LinkedIn refresh the same way.
each(`${LIB}/database/prisma/integrations/integration.service.js`, (f) =>
  fix(
    f,
    'token refresh keeps the stored channel picture',
    "? picture?.indexOf('imagedelivery.net') > -1\n                ? picture\n                : await this.storage.uploadSimple(picture)\n            : undefined;",
    "? picture?.indexOf('imagedelivery.net') > -1 ||\n                picture.startsWith(`${process.env.FRONTEND_URL}/uploads/`)\n                ? picture\n                : await this.storage.uploadSimple(picture).catch(() => picture)\n            : undefined;",
    '.uploadSimple(picture).catch(() => picture)',
  ),
);

// docs/08: X through OAuth 2.0. X apps created on or after 2026-12-01 have no OAuth 1.0a,
// and Postiz's X channel only knows OAuth 1.0a. With X_CLIENT_ID / X_CLIENT_SECRET set
// (postiz-app/.env), connecting X uses OAuth 2.0 with PKCE, and the 2-hour tokens are
// renewed 5 minutes before they run out. OAuth 2.0 tokens have no ':', which is how the
// code tells them from an OAuth 1.0a "token:secret" pair still in the database.
const X_HELPERS = `const rules_description_decorator_1 = require("../../chat/rules.description.decorator");
const __X_SCOPES = ['tweet.read', 'tweet.write', 'users.read', 'like.read', 'media.write', 'offline.access'];
function __xApp() {
    return new twitter_api_v2_1.TwitterApi({ clientId: process.env.X_CLIENT_ID, clientSecret: process.env.X_CLIENT_SECRET });
}
function __xRedirect() {
    return (process.env.X_URL || process.env.FRONTEND_URL) + '/integrations/social/x';
}
function __xClient(accessToken, accessSecret) {
    return accessSecret
        ? new twitter_api_v2_1.TwitterApi({ appKey: process.env.X_API_KEY, appSecret: process.env.X_API_SECRET, accessToken, accessSecret })
        : new twitter_api_v2_1.TwitterApi(accessToken);
}
async function __xProfile(client) {
    const { data } = await client.v2.me({ 'user.fields': ['username', 'verified', 'verified_type', 'profile_image_url', 'name'] });
    return data;
}
function __xExpires(expiresIn) {
    return Math.max(60, (expiresIn || 7200) - 300);
}`;
const X_OAUTH1_CLIENT =
  /new twitter_api_v2_1\.TwitterApi\(\{\s*appKey: process\.env\.X_API_KEY,\s*appSecret: process\.env\.X_API_SECRET,\s*accessToken: accessTokenSplit,\s*accessSecret: accessSecretSplit,\s*\}\)/g;

if (!process.env.X_CLIENT_ID) {
  console.log('X: skipped (no X_CLIENT_ID; see docs/08)');
} else {
  each(`${LIB}/integrations/social/x.provider.js`, (f) => {
    fix(f, 'X OAuth 2.0 helpers', 'const rules_description_decorator_1 = require("../../chat/rules.description.decorator");', X_HELPERS, 'function __xClient(');
    const text = fs.readFileSync(f, 'utf8');
    const left = (text.match(X_OAUTH1_CLIENT) || []).length;
    if (left) fs.writeFileSync(f, text.replace(X_OAUTH1_CLIENT, '__xClient(accessTokenSplit, accessSecretSplit)'));
    const placed = (fs.readFileSync(f, 'utf8').match(/__xClient\(accessTokenSplit, accessSecretSplit\)/g) || []).length;
    if (placed) console.log(`  ${left ? 'fixed  ' : 'ok     '} X clients take OAuth 2.0 tokens (${placed})`);
    else {
      problems++;
      console.log('  MISSING X clients take OAuth 2.0 tokens (the code there has changed)');
    }
    fix(f, 'X tokens renewed on a timer', 'this.isBetweenSteps = false;', 'this.isBetweenSteps = false;\n        this.refreshCron = !!process.env.X_CLIENT_ID;', 'this.refreshCron = !!process.env.X_CLIENT_ID;');
    fix(
      f,
      'X rejected token means renew',
      "handleErrors(body) {\n        if (body.includes('Unsupported Authentication')) {",
      "handleErrors(body) {\n        if (body.includes('\"code\":401')) {\n            return {\n                type: 'refresh-token',\n                value: 'X authentication has expired, please reconnect your account',\n            };\n        }\n        if (body.includes('Unsupported Authentication')) {",
      "body.includes('\"code\":401')",
    );
    fix(
      f,
      'X token renewal',
      'async refreshToken() {\n        return {',
      "async refreshToken(refreshToken) {\n        if (process.env.X_CLIENT_ID && refreshToken) {\n            const { client, accessToken, refreshToken: nextRefreshToken, expiresIn } = await __xApp().refreshOAuth2Token(refreshToken);\n            const me = await __xProfile(client);\n            return { id: String(me.id), name: me.name, accessToken, refreshToken: nextRefreshToken, expiresIn: __xExpires(expiresIn), picture: me.profile_image_url || '', username: me.username };\n        }\n        return {",
      '__xApp().refreshOAuth2Token(refreshToken)',
    );
    fix(
      f,
      'X sign-in link (OAuth 2.0)',
      'async generateAuthUrl() {\n        const client = new twitter_api_v2_1.TwitterApi({',
      'async generateAuthUrl() {\n        if (process.env.X_CLIENT_ID) {\n            const { url, codeVerifier, state } = __xApp().generateOAuth2AuthLink(__xRedirect(), { scope: __X_SCOPES });\n            return { url, codeVerifier, state };\n        }\n        const client = new twitter_api_v2_1.TwitterApi({',
      '__xApp().generateOAuth2AuthLink(',
    );
    fix(
      f,
      'X sign-in (OAuth 2.0)',
      'async authenticate(params) {\n        const { code, codeVerifier } = params;',
      "async authenticate(params) {\n        const { code, codeVerifier } = params;\n        if (process.env.X_CLIENT_ID) {\n            const { client, accessToken, refreshToken, expiresIn } = await __xApp().loginWithOAuth2({ code, codeVerifier, redirectUri: __xRedirect() });\n            const me = await __xProfile(client);\n            return {\n                id: String(me.id),\n                accessToken,\n                name: me.name,\n                refreshToken,\n                expiresIn: __xExpires(expiresIn),\n                picture: me.profile_image_url || '',\n                username: me.username,\n                additionalSettings: [\n                    {\n                        title: 'Verified',\n                        description: 'Is this a verified user? (Premium)',\n                        type: 'checkbox',\n                        value: me.verified,\n                    },\n                ],\n            };\n        }",
      '__xApp().loginWithOAuth2(',
    );
  });

  // The page X sends you back to reads OAuth 1.0a's oauth_token / oauth_verifier only;
  // OAuth 2.0 comes back with state / code. Patched in the built pages, both copies.
  const NEXT = '/app/apps/frontend/.next';
  const pages = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) pages.push(full);
    }
  };
  for (const dir of [`${NEXT}/static`, `${NEXT}/server`]) if (fs.existsSync(dir)) walk(dir);
  let patched = 0;
  let already = 0;
  for (const file of pages) {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes('.oauth_verifier||')) continue;
    if (/(\w+)\.oauth_verifier\|\|\1\.code\|\|/.test(text)) {
      already++;
      continue;
    }
    const next = text
      .replace(/state:(\w+)\.oauth_token\|\|""/g, 'state:$1.oauth_token||$1.state||""')
      .replace(/code:(\w+)\.oauth_verifier\|\|""/g, 'code:$1.oauth_verifier||$1.code||""');
    if (next !== text) {
      fs.writeFileSync(file, next);
      patched++;
    }
  }
  console.log('frontend/.next');
  if (patched || already) console.log(`  ${patched ? 'fixed  ' : 'ok     '} X sign-in page reads code / state (${patched + already} file(s))`);
  else {
    problems++;
    console.log('  MISSING X sign-in page reads code / state (the code there has changed)');
  }
}

console.log(problems ? `\n${problems} fix(es) could not be placed.` : '\nAll compiled fixes in place.');
process.exitCode = problems ? 1 : 0;
