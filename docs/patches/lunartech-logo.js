// Puts the LUNARTECH logo in place of the Postiz logo inside the running container.
// One source image only: branding/lunartech-logo.png (LunarTech "White & Black Social Icon@4x").
// Run inside the container after docker cp'ing it to /app/apps/frontend/public/lunartech-logo.png:
//   docker exec postiz node /tmp/lunartech-logo.js
// Running it again changes nothing that is already done. Restart Postiz afterwards so the
// Next server reloads its server chunks.
//
// 1. Compiled frontend (.next): the two inline-SVG logo components become <img> tags of
//    /lunartech-logo.png (also rewrites an <img> left by an earlier version of this script).
//    - Logo (sidebar, oauth, billing): 60x60
//    - LogoTextComponent (login/register, first billing): 48x48
// 2. public/: favicon.ico, favicon.png, postiz-fav.png and postiz.svg (preview page) are made
//    from the same PNG. Originals are kept once as *.postiz-orig. Files from earlier versions
//    of this script (lunartech-icon.svg, lunartech-wordmark-white.svg) are removed.
const fs = require('fs');
const path = require('path');

const FRONT = '/app/apps/frontend';
const PUB = path.join(FRONT, 'public');
const NEXT = path.join(FRONT, '.next');
const LOGO = '/lunartech-logo.png';

const TARGETS = [
  {
    name: 'sidebar icon',
    markers: ['className:"mt-[8px] min-w-[60px] min-h-[60px]"', 'src:"/lunartech-icon.svg"'],
    img: `{src:"${LOGO}",alt:"LUNARTECH",width:"60",height:"60",className:"mt-[8px] min-w-[60px] min-h-[60px]",style:{objectFit:"contain",padding:"4px"}}`,
  },
  {
    name: 'login logo',
    markers: ['viewBox:"0 0 101 33"', 'src:"/lunartech-wordmark-white.svg"'],
    img: `{src:"${LOGO}",alt:"LUNARTECH",width:"48",height:"48",style:{width:"48px",height:"48px",alignSelf:"flex-start"}}`,
  },
];

// Index of the bracket closing the one at `open`, skipping string literals.
function closeParen(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
      continue;
    }
    if (c === '(' || c === '{' || c === '[') depth++;
    else if (c === ')' || c === '}' || c === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function patchSource(src) {
  const done = [];
  for (const t of TARGETS) {
    // The original jsxs("svg",...) or an earlier jsx("img",...) of this script.
    const re = /\(0,([\w$]+)\.jsxs?\)\("(svg|img)",\{/g;
    let m;
    while ((m = re.exec(src))) {
      const argsOpen = m.index + m[0].indexOf('("');
      const end = closeParen(src, argsOpen);
      if (end < 0) continue;
      const call = src.slice(m.index, end + 1);
      if (!t.markers.some((k) => call.includes(k))) continue;
      const repl = `(0,${m[1]}.jsx)("img",${t.img})`;
      if (call === repl) continue;
      src = src.slice(0, m.index) + repl + src.slice(end + 1);
      re.lastIndex = m.index + repl.length;
      done.push(t.name);
    }
  }
  return { src, done };
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'cache') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

let patched = 0;
for (const f of walk(NEXT)) {
  const src = fs.readFileSync(f, 'utf8');
  if (!TARGETS.some((t) => t.markers.some((k) => src.includes(k)))) continue;
  const r = patchSource(src);
  if (r.done.length) {
    fs.writeFileSync(f, r.src);
    patched++;
    console.log(`  fixed   ${r.done.join(', ')}  ${path.relative(NEXT, f)}`);
  }
}
if (!patched) console.log('  ok      compiled logos already LUNARTECH');

for (const old of ['lunartech-icon.svg', 'lunartech-wordmark-white.svg']) {
  const p = path.join(PUB, old);
  if (fs.existsSync(p)) {
    fs.unlinkSync(p);
    console.log(`  removed ${old}`);
  }
}

function keepOriginal(name) {
  const p = path.join(PUB, name);
  if (fs.existsSync(p) && !fs.existsSync(p + '.postiz-orig')) fs.copyFileSync(p, p + '.postiz-orig');
}

(async () => {
  const logoPath = path.join(PUB, 'lunartech-logo.png');
  if (!fs.existsSync(logoPath)) {
    console.log('  MISSING lunartech-logo.png in public/ (docker cp it first)');
    process.exitCode = 1;
    return;
  }
  const logo = fs.readFileSync(logoPath);
  const stamp = path.join(PUB, '.lunartech-favicon');
  const hash = 'png:' + require('crypto').createHash('md5').update(logo).digest('hex');
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === hash) {
    console.log('  ok      favicons and preview icon already LUNARTECH');
    return;
  }
  const sharp = require(require.resolve('sharp', { paths: ['/app', FRONT] }));
  const png = (size) =>
    sharp(logo)
      .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toBuffer();

  // Preview page asks for /postiz.svg: an SVG that only wraps the PNG.
  keepOriginal('postiz.svg');
  fs.writeFileSync(
    path.join(PUB, 'postiz.svg'),
    `<svg xmlns="http://www.w3.org/2000/svg" width="401" height="401" viewBox="0 0 401 401">` +
      `<image width="401" height="401" href="data:image/png;base64,${logo.toString('base64')}"/></svg>`
  );

  for (const name of ['favicon.png', 'postiz-fav.png']) {
    keepOriginal(name);
    fs.writeFileSync(path.join(PUB, name), await png(256));
  }
  // .ico holding PNG images (16, 32, 48), which every current browser reads.
  const sizes = [16, 32, 48];
  const imgs = await Promise.all(sizes.map(png));
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  sizes.forEach((s, i) => {
    const o = 6 + 16 * i;
    head.writeUInt8(s, o);
    head.writeUInt8(s, o + 1);
    head.writeUInt16LE(1, o + 4);
    head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(imgs[i].length, o + 8);
    head.writeUInt32LE(offset, o + 12);
    offset += imgs[i].length;
  });
  keepOriginal('favicon.ico');
  fs.writeFileSync(path.join(PUB, 'favicon.ico'), Buffer.concat([head, ...imgs]));
  fs.writeFileSync(stamp, hash);
  console.log('  fixed   favicon.ico, favicon.png, postiz-fav.png, postiz.svg');
})().catch((e) => {
  console.log('  FAILED  favicons: ' + e.message);
  process.exitCode = 1;
});
