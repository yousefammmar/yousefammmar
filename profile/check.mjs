// Checks the rendered cards and builds a local preview page.
// Run after render.mjs: node profile/check.mjs
//  - every SVG must parse (rasterised with sharp/librsvg, which rejects broken XML)
//  - no scripts, no outside files (GitHub would block them)
//  - every card README.md points to must exist
// Writes profile/data/png/*.png (finished state) and profile/data/preview.html.
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const errors = [];
const files = (await readdir('profile/cards')).filter((f) => f.endsWith('.svg')).sort();
await mkdir('profile/data/png', { recursive: true });

for (const f of files) {
  const svg = await readFile(`profile/cards/${f}`, 'utf8');
  if (/<script|\son\w+="|<foreignObject/i.test(svg)) errors.push(`${f}: contains script or event handler`);
  const outside = [...svg.matchAll(/(?:href|src)="(?!#|data:)([^"]+)"|url\((?!#|data:)([^)]+)\)/g)];
  if (outside.length) errors.push(`${f}: refers to outside files: ${outside.map((m) => m[1] ?? m[2]).join(', ')}`);
  if (!/<title[^>]*>[^<]+<\/title>/.test(svg)) errors.push(`${f}: no <title>`);
  try {
    await sharp(Buffer.from(svg)).png().toFile(`profile/data/png/${f.replace('.svg', '.png')}`);
  } catch (e) {
    errors.push(`${f}: not a valid SVG (${e.message})`);
  }
}

const readme = await readFile('README.md', 'utf8');
for (const [, p] of readme.matchAll(/(?:src|srcset)="([^"]+)"/g)) if (!existsSync(p)) errors.push(`README.md points to missing ${p}`);
for (const m of readme.matchAll(/<img [^>]*>/g)) if (!/alt="[^"]+"/.test(m[0])) errors.push(`README.md image without alt text: ${m[0]}`);

// Preview: the README twice, at GitHub's README width (830px), light and dark side by side.
const col = (mode) => readme
  .replace(/<source [^>]*>/g, '')
  .replace(/-light\.svg/g, `-${mode}.svg`);
await writeFile('profile/data/preview.html', `<!doctype html><meta charset="utf-8"><title>Profile preview</title><base href="../../">
<style>body{margin:0;display:flex;gap:24px;padding:24px;background:#888;font:14px system-ui;flex-wrap:wrap;justify-content:center}
.col{width:830px;padding:24px 32px;border-radius:6px}.col h2{margin:0 0 12px;font-size:13px;opacity:.6}
.light{background:#fff;color:#1f2328}.dark{background:#0d1117;color:#e6edf3}img{max-width:100%;vertical-align:top}p{margin:0 0 16px}</style>
<div class="col light"><h2>light · 830px</h2>${col('light')}</div>
<div class="col dark"><h2>dark · 830px</h2>${col('dark')}</div>`);

if (errors.length) {
  console.error(`check: ${errors.length} problem(s):\n  ${errors.join('\n  ')}`);
  process.exit(1);
}
console.log(`check: ${files.length} SVGs valid, README.md links resolve. Preview: profile/data/preview.html`);
