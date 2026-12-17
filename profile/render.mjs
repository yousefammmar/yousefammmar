// Draws every profile card as an animated SVG, once for light mode and once for dark,
// into profile/cards/, then writes README.md. Run: node profile/render.mjs
//
// GitHub shows these SVGs as plain images, so each file is self-contained: no scripts,
// no outside files, the font is embedded (cut down to the letters used), and all motion
// is CSS keyframes. Every element's normal style is its finished look; animations are
// only switched on inside @media (prefers-reduced-motion: no-preference).
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import subsetFont from 'subset-font';
import * as simpleIcons from 'simple-icons';

const here = (p) => new URL(p, import.meta.url);
process.chdir(fileURLToPath(here('..'))); // card and README paths are relative to the repo root
const cfg = JSON.parse(await readFile(here('config.json'), 'utf8'));
const CARDS = 'profile/cards';

// ---------- data: fetched if present, otherwise clearly labelled sample data ----------
const dataFile = here('data/github.json');
const sample = !existsSync(dataFile);
const gh = sample ? sampleData() : JSON.parse(await readFile(dataFile, 'utf8'));
if (sample) console.log('render: no profile/data/github.json, drawing sample data (labelled "Sample data").');

// ---------- small helpers ----------
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r2 = (n) => Math.round(n * 100) / 100;
const fmt = (n) => n.toLocaleString('en-US');
const CHAR = 0.6; // JetBrains Mono: every glyph is 0.6em wide, so text width is easy to know

function rng(seed) { // small seeded random generator, so re-renders give identical files
  let a = createHash('sha1').update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function wrap(str, max) { // split text into lines of at most `max` characters
  const lines = [''];
  for (const word of str.split(/\s+/)) {
    const cur = lines[lines.length - 1];
    if (!cur) lines[lines.length - 1] = word;
    else if (cur.length + 1 + word.length <= max) lines[lines.length - 1] = `${cur} ${word}`;
    else lines.push(word);
  }
  return lines;
}
const clip = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
function ramp(stops, n) { // n colours spread evenly along a list of colour stops
  return Array.from({ length: n }, (_, i) => {
    const p = (i / (n - 1)) * (stops.length - 1);
    const k = Math.min(Math.floor(p), stops.length - 2);
    const [a, b] = [hex(stops[k]), hex(stops[k + 1])];
    return `#${a.map((v, j) => Math.round(v + (b[j] - v) * (p - k)).toString(16).padStart(2, '0')).join('')}`;
  });
}

function theme(mode) {
  const c = cfg.colors[mode];
  return { mode, ...c, sq: c.squares, hot: mode === 'dark' ? c.squares[4] : c.squares[3] };
}

const fmtDate = (iso, year = true) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year && { year: 'numeric' }), timeZone: 'UTC' });
const range = (a, b) => (a === b ? fmtDate(a) : `${fmtDate(a, a.slice(0, 4) !== b.slice(0, 4))} – ${fmtDate(b)}`);

// ---------- animation ----------
// A card loops every D seconds. Elements in one group share keyframes; inside the group
// each element gets its own small delay (0..S seconds) so the build ripples across.
// Group timeline: hidden until O, pops in, holds, then clears just before the loop
// restarts (D - S, so even the most delayed element is hidden again when the loop begins).
function anim(D) {
  const rules = [];
  const delays = new Map();
  return {
    D,
    // frames: [[seconds, css], ...]
    group(cls, frames) {
      const pts = frames.map(([t, css]) => `${r2((Math.max(0, Math.min(D, t)) / D) * 100)}%{${css}}`).join('');
      rules.push(`@keyframes k${cls}{${pts}}.${cls}{animation:k${cls} ${D}s cubic-bezier(.3,.7,.3,1) infinite both}`);
    },
    pop(cls, O, S, hide = 'opacity:0;transform:scale(.2)', show = 'opacity:1;transform:scale(1)', over = 'opacity:1;transform:scale(1.18)') {
      this.group(cls, [[0, hide], [O, hide], [O + 0.22, over], [O + 0.4, show], [D - S - 0.35, show], [D - S - 0.05, hide], [D, hide]]);
    },
    fade(cls, O, S = 0) {
      this.pop(cls, O, S, 'opacity:0;transform:translateY(8px)', 'opacity:1;transform:none', 'opacity:1;transform:translateY(-1px)');
    },
    d(sec) { // class that delays an element by `sec` seconds (rounded to 0.02s)
      const k = Math.round(sec * 50);
      delays.set(k, `.d${k}{animation-delay:${r2(k / 50)}s}`);
      return `d${k}`;
    },
    css: () => rules.join('') + [...delays.values()].join(''), // delays last: they must beat the shorthand
  };
}

// ---------- font: JetBrains Mono, cut down to the characters each card uses ----------
const fontFiles = {};
async function fontCss(chars, weights) {
  let css = '';
  for (const w of weights) {
    fontFiles[w] ??= await readFile(new URL(`../node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-${w}-normal.woff2`, import.meta.url));
    const sub = await subsetFont(fontFiles[w], chars, { targetFormat: 'woff2' });
    css += `@font-face{font-family:JBM;font-weight:${w};src:url(data:font/woff2;base64,${sub.toString('base64')}) format("woff2")}`;
  }
  return css;
}

// ---------- svg building blocks ----------
const text = (x, y, s, { size = 16, fill, weight, anchor, cls, raw = false } = {}) =>
  `<text x="${r2(x)}" y="${r2(y)}" font-size="${size}"${fill ? ` fill="${fill}"` : ''}${weight ? ` font-weight="${weight}"` : ''}${anchor ? ` text-anchor="${anchor}"` : ''}${cls ? ` class="${cls}"` : ''}>${raw ? s : esc(s)}</text>`;
const tspan = (s, fill, weight) => `<tspan${fill ? ` fill="${fill}"` : ''}${weight ? ` font-weight="${weight}"` : ''}>${esc(s)}</tspan>`;
const rect = (x, y, w, h, fill, { rx = 3, cls, extra = '' } = {}) =>
  `<rect x="${r2(x)}" y="${r2(y)}" width="${r2(w)}" height="${r2(h)}" rx="${rx}"${fill ? ` fill="${fill}"` : ''}${cls ? ` class="${cls}"` : ''}${extra}/>`;
const prompt = (t, x, y, cmd, size = 18) => text(x, y, `${tspan('$ ', t.hot, 700)}${tspan(cmd, t.muted)}`, { size, raw: true });

// simple-icons logo, or a hand-drawn line icon when simple-icons has none.
const ICONS = Object.fromEntries(Object.values(simpleIcons).filter((i) => i?.slug).map((i) => [i.slug, i]));
const LINE_ICONS = {
  java: 'M5 10h11v4a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5z M16 11.5h1.5a2 2 0 0 1 0 4H16 M8.5 3.5c-1 1.2 1 2 0 3.5 M12 3.5c-1 1.2 1 2 0 3.5 M4 21.5h14',
  linkedin: 'M3.5 3.5h17v17h-17z M8 10.5v6 M8 7.5v.01 M11.5 16.5v-6 M11.5 13a2.5 2.5 0 0 1 5 0v3.5',
  mail: 'M3 5.5h18v13H3z M3.5 6l8.5 7 8.5-7',
  code: 'M8 7l-5 5 5 5 M16 7l5 5-5 5 M13.5 4l-3 16',
};
function icon(slug, x, y, size, color) {
  const k = r2(size / 24);
  const si = ICONS[slug];
  if (si) return `<path transform="translate(${r2(x)} ${r2(y)}) scale(${k})" fill="${color}" d="${si.path}"/>`;
  const d = LINE_ICONS[slug] ?? LINE_ICONS.code;
  return `<path transform="translate(${r2(x)} ${r2(y)}) scale(${k})" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="${d}"/>`;
}

// Wraps a card body in the frame, styles and font. Returns the SVG text.
async function finish(t, a, { w, h, title, body, usesSample = false }) {
  if (usesSample) {
    const label = 'Sample data';
    const pw = label.length * 12 * CHAR + 16;
    body += `<g>${rect(w - pw - 12, 8, pw, 20, t.sq[0], { rx: 4, extra: ` stroke="${t.border}"` })}${text(w - pw / 2 - 12, 22, label, { size: 12, fill: t.muted, anchor: 'middle' })}</g>`;
  }
  const chars = body.replace(/<(style|defs)>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const fonts = await fontCss(chars || ' ', body.includes('font-weight="700"') ? [400, 700] : [400]);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-labelledby="title">
<title id="title">${esc(title)}</title>
<style>${fonts}text{font-family:JBM,ui-monospace,SFMono-Regular,Menlo,monospace}.a{transform-box:fill-box;transform-origin:center}@media (prefers-reduced-motion:no-preference){${a.css()}}</style>
${rect(0.5, 0.5, w - 1, h - 1, t.card, { rx: 12, extra: ` stroke="${t.border}"` })}
${body}
</svg>
`;
}

// ---------- 5x7 pixel font for the name ----------
const PIX = {
  A: '.###. #...# #...# ##### #...# #...# #...#', B: '####. #...# #...# ####. #...# #...# ####.',
  C: '.###. #...# #.... #.... #.... #...# .###.', D: '####. #...# #...# #...# #...# #...# ####.',
  E: '##### #.... #.... ####. #.... #.... #####', F: '##### #.... #.... ####. #.... #.... #....',
  G: '.###. #...# #.... #.### #...# #...# .####', H: '#...# #...# #...# ##### #...# #...# #...#',
  I: '.###. ..#.. ..#.. ..#.. ..#.. ..#.. .###.', J: '..### ...#. ...#. ...#. ...#. #..#. .##..',
  K: '#...# #..#. #.#.. ##... #.#.. #..#. #...#', L: '#.... #.... #.... #.... #.... #.... #####',
  M: '#...# ##.## #.#.# #.#.# #...# #...# #...#', N: '#...# #...# ##..# #.#.# #..## #...# #...#',
  O: '.###. #...# #...# #...# #...# #...# .###.', P: '####. #...# #...# ####. #.... #.... #....',
  Q: '.###. #...# #...# #...# #.#.# #..#. .##.#', R: '####. #...# #...# ####. #.#.. #..#. #...#',
  S: '.#### #.... #.... .###. ....# ....# ####.', T: '##### ..#.. ..#.. ..#.. ..#.. ..#.. ..#..',
  U: '#...# #...# #...# #...# #...# #...# .###.', V: '#...# #...# #...# #...# #...# .#.#. ..#..',
  W: '#...# #...# #...# #.#.# #.#.# #.#.# .#.#.', X: '#...# #...# .#.#. ..#.. .#.#. #...# #...#',
  Y: '#...# #...# .#.#. ..#.. ..#.. ..#.. ..#..', Z: '##### ....# ...#. ..#.. .#... #.... #####',
  0: '.###. #...# #..## #.#.# ##..# #...# .###.', 1: '..#.. .##.. ..#.. ..#.. ..#.. ..#.. .###.',
  2: '.###. #...# ....# ...#. ..#.. .#... #####', 3: '####. ....# ....# .###. ....# ....# ####.',
  4: '...#. ..##. .#.#. #..#. ##### ...#. ...#.', 5: '##### #.... ####. ....# ....# #...# .###.',
  6: '.###. #.... #.... ####. #...# #...# .###.', 7: '##### ....# ...#. ..#.. .#... .#... .#...',
  8: '.###. #...# #...# .###. #...# #...# .###.', 9: '.###. #...# #...# .#### ....# ....# .###.',
  '-': '..... ..... ..... .###. ..... ..... .....', '.': '..... ..... ..... ..... ..... ..... ..#..',
  ' ': '..... ..... ..... ..... ..... ..... .....',
};

// ---------- photo -> 40x40 grid of levels (-1 = background, 0 darkest .. 6 lightest) ----------
async function photoLevels(N = 40) {
  const file = fileURLToPath(here(cfg.photo.file));
  const { width, height } = await sharp(file).metadata();
  const { left, top, size } = cfg.photo.crop;
  const s = Math.round(size * Math.min(width, height));
  const box = { left: Math.round(left * width), top: Math.round(top * height), width: s, height: s };
  box.width = box.height = Math.min(s, width - box.left, height - box.top);
  const px = await sharp(file).extract(box).resize(N, N).removeAlpha().raw().toBuffer();
  const lum = [], bgLike = [];
  for (let i = 0; i < N * N; i++) {
    const [r, g, b] = [px[i * 3], px[i * 3 + 1], px[i * 3 + 2]].map((v) => v / 255);
    lum[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    bgLike[i] = lum[i] > cfg.photo.background && Math.max(r, g, b) - Math.min(r, g, b) < 0.16;
  }
  // Background = bright, grey pixels connected to the edge (flood fill), so eyes and
  // highlights inside the face stay part of the face.
  const bg = new Array(N * N).fill(false);
  const stack = [];
  for (let i = 0; i < N; i++) stack.push(i, (N - 1) * N + i, i * N, i * N + N - 1);
  while (stack.length) {
    const i = stack.pop();
    if (bg[i] || !bgLike[i]) continue;
    bg[i] = true;
    const x = i % N, y = (i / N) | 0;
    if (x > 0) stack.push(i - 1);
    if (x < N - 1) stack.push(i + 1);
    if (y > 0) stack.push(i - N);
    if (y < N - 1) stack.push(i + N);
  }
  // Stretch the face's brightness between its 3rd and 97th percentile, then cut it into
  // 7 shades, so features stay dark and skin stays light whatever the lighting.
  const fg = lum.filter((_, i) => !bg[i]).sort((p, q) => p - q);
  const lo = fg[Math.floor(fg.length * 0.03)], hi = fg[Math.floor(fg.length * 0.97)];
  return lum.map((l, i) => (bg[i] ? -1 : Math.max(0, Math.min(6, Math.floor(((l - lo) / (hi - lo || 1)) * 7)))));
}

// =====================================================================================
// CARDS. Each returns { file, w, h, alt, svg: { light, dark }, href? }
// =====================================================================================

async function header() {
  const levels = await photoLevels();
  const name = cfg.name.toUpperCase().replace(/[^A-Z0-9 .-]/g, '').slice(0, 8);
  const out = {};
  for (const mode of ['light', 'dark']) {
    const t = theme(mode), a = anim(14);
    const W = 1280, H = 420;
    // Photo: 7 shades. Light mode: dark pixels -> deep red. Dark mode: light pixels -> bright red.
    const shades = ramp(t.sq.slice(1), 7);
    const N = 40, P = 9, X0 = 40, Y0 = 30;
    let css = `.f{fill:${t.sq[0]}}` + shades.map((c, i) => `.f${i}{fill:${c}}`).join('');
    let photo = '';
    a.pop('ph', 0.1, 1.8);
    levels.forEach((lv, i) => {
      const x = i % N, y = (i / N) | 0;
      const shade = lv < 0 ? 'f' : `f${mode === 'light' ? 6 - lv : lv}`;
      photo += `<rect x="${X0 + x * P}" y="${Y0 + y * P}" width="8" height="8" rx="1.6" class="a ph ${shade} ${a.d(((x + y) / (2 * N - 2)) * 1.8)}"/>`;
    });

    // Name grid: starts as a random contribution graph, then the name lights up left to right.
    const cols = name.length * 6 + 1, rows = 9;
    const GX = 440, GW = 800, pitch = Math.min(20, Math.floor(GW / cols)), s = pitch - 3, GY = 44;
    const lit = new Set();
    [...name].forEach((ch, li) => (PIX[ch] ?? PIX[' ']).split(' ').forEach((row, r) =>
      [...row].forEach((on, k) => on === '#' && lit.add(`${1 + li * 6 + k},${1 + r}`))));
    const rand = rng(`header:${cfg.username}`);
    const weights = [0.42, 0.27, 0.17, 0.1, 0.04];
    css += t.sq.map((c, i) => `.g${i}{fill:${c}}`).join('') + '.rg{opacity:.2}.sw{opacity:0}';
    const S = 1.2, dimAt = 2.0;
    a.group('rg', [[0, 'opacity:0;transform:scale(.2)'], [0.22, 'opacity:1;transform:scale(1.15)'], [0.4, 'opacity:1;transform:scale(1)'],
      [dimAt, 'opacity:1;transform:scale(1)'], [dimAt + 0.5, 'opacity:.2;transform:scale(1)'], [14 - S - 0.35, 'opacity:.2;transform:scale(1)'],
      [14 - S - 0.05, 'opacity:0;transform:scale(.2)'], [14, 'opacity:0;transform:scale(.2)']]);
    a.pop('nm', dimAt, S);
    let grid = '', name1 = '', clipRects = '';
    for (let x = 0; x < cols; x++) {
      const dl = a.d((x / (cols - 1)) * S);
      for (let y = 0; y < rows; y++) {
        let r = rand(), lv = 0;
        while (lv < 4 && r > weights[lv]) r -= weights[lv++];
        const [px, py] = [GX + x * pitch, GY + y * pitch];
        grid += `<rect x="${px}" y="${py}" width="${s}" height="${s}" rx="2.5" class="a rg g${lv} ${dl}"/>`;
        if (lit.has(`${x},${y}`)) {
          name1 += `<rect x="${px}" y="${py}" width="${s}" height="${s}" rx="2.5" fill="${t.hot}" class="a nm ${dl}"/>`;
          clipRects += `<rect x="${px}" y="${py}" width="${s}" height="${s}"/>`;
        }
      }
    }
    // Soft light that sweeps across the lit squares once per loop.
    const gw = cols * pitch;
    a.group('sw', [[0, 'opacity:0;transform:translateX(0)'], [3.6, 'opacity:0;transform:translateX(0)'], [3.75, 'opacity:1;transform:translateX(40px)'],
      [5.2, `opacity:1;transform:translateX(${gw + 40}px)`], [5.3, `opacity:0;transform:translateX(${gw + 200}px)`], [14, `opacity:0;transform:translateX(${gw + 200}px)`]]);
    const sweep = `<defs><linearGradient id="lg"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity="${mode === 'light' ? 0.7 : 0.55}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient><clipPath id="nc">${clipRects}</clipPath></defs>`
      + `<g clip-path="url(#nc)"><rect x="${GX - 200}" y="${GY}" width="160" height="${rows * pitch}" fill="url(#lg)" class="sw"/></g>`;

    // Role and location under the name.
    a.fade('tx', 3.0, 0.4);
    const TX = GX + pitch, maxChars = Math.floor((W - 40 - TX) / (22 * CHAR));
    const roleLines = wrap(cfg.role, maxChars).slice(0, 2);
    let info = '';
    const ry = GY + rows * pitch + 44;
    roleLines.forEach((l, i) => { info += text(TX, ry + i * 32, l, { size: 22, fill: t.text, cls: `tx ${a.d(i * 0.15)}` }); });
    const ly = ry + roleLines.length * 32 + 12;
    info += `<g class="tx ${a.d(0.4)}">${rect(TX, ly - 13, 12, 12, t.hot, { rx: 2 })}${text(TX + 22, ly, cfg.location, { size: 18, fill: t.muted })}`
      + `${text(W - 40, ly, `@${cfg.username}`, { size: 18, fill: t.muted, anchor: 'end' })}</g>`;

    const body = `<style>${css}</style>${photo}${grid}${name1}${sweep}${info}`;
    out[mode] = await finish(t, a, { w: W, h: H, title: `${cfg.name}: ${cfg.role}. ${cfg.location}.`, body });
  }
  return { file: 'header', w: 1280, alt: `${cfg.name}, ${cfg.role}, ${cfg.location}`, svg: out };
}

async function about() {
  const out = {};
  const items = cfg.about;
  for (const mode of ['light', 'dark']) {
    const t = theme(mode), a = anim(12);
    const W = 1280, Y0 = 104, ROW = 54, H = Y0 + (items.length - 1) * ROW + 46;
    const S = 1.6, step = items.length > 1 ? S / (items.length - 1) : 0;
    a.pop('nd', 0.2, S);
    a.fade('tx', 0.35, S);
    // The branch line draws down as the commits appear, and retracts at the end.
    const L = (items.length - 1) * ROW + 30;
    a.group('ln', [[0, `stroke-dashoffset:${L}`], [0.2, `stroke-dashoffset:${L}`], [0.2 + S + 0.3, 'stroke-dashoffset:0'],
      [12 - 1.4, 'stroke-dashoffset:0'], [12 - 0.2, `stroke-dashoffset:${L}`], [12, `stroke-dashoffset:${L}`]]);
    let body = prompt(t, 40, 54, 'git log --graph --oneline');
    body += `<path d="M63 ${Y0 - 6}V${Y0 - 6 + L}" stroke="${t.sq[2]}" stroke-width="3" fill="none" stroke-dasharray="${L}" class="ln"/>`;
    const dateW = Math.max(...items.map((i) => i.date.length)) * 17 * CHAR + 30;
    const maxMsg = Math.floor((W - 40 - dateW - 96) / (19 * CHAR)) - 8;
    items.forEach((it, i) => {
      const y = Y0 + i * ROW, d = a.d(i * step);
      const hash = createHash('sha1').update(it.message).digest('hex').slice(0, 7);
      body += rect(56, y - 13, 14, 14, i === 0 ? t.hot : t.sq[3], { rx: 2.5, cls: `a nd ${d}` });
      const head = i === 0 ? `${tspan('(HEAD -> main)', t.hot, 700)} ` : '';
      const msg = clip(it.message, maxMsg - (i === 0 ? 15 : 0));
      body += text(96, y, `${tspan(hash, t.hot)} ${head}${tspan(msg, t.text)}`, { size: 19, raw: true, cls: `tx ${d}` });
      body += text(W - 40, y, it.date, { size: 17, fill: t.muted, anchor: 'end', cls: `tx ${d}` });
    });
    out[mode] = await finish(t, a, { w: W, h: H, title: 'About: ' + items.map((i) => `${i.message} (${i.date})`).join('; '), body });
  }
  return { file: 'about', w: 1280, alt: 'About me as a git log: ' + items.map((i) => `${i.message} (${i.date})`).join('; '), svg: out };
}

async function stack() {
  const out = {};
  const tools = cfg.stack.slice(0, 16);
  for (const mode of ['light', 'dark']) {
    const t = theme(mode), a = anim(12);
    const W = 1280, PER = 8, GAP = 14, TILE = (W - 80 - GAP * (PER - 1)) / PER, Y0 = 80;
    const rows = Math.ceil(tools.length / PER), H = Y0 + rows * TILE + (rows - 1) * GAP + 36;
    const S = 2.2, step = tools.length > 1 ? S / (tools.length - 1) : 0;
    a.pop('fl', 0.2, S, 'opacity:0;transform:scaleX(0)', 'opacity:1;transform:scaleX(1)', 'opacity:1;transform:scaleX(1.06)');
    let body = prompt(t, 40, 54, 'ls ~/stack');
    tools.forEach((tool, i) => {
      const x = 40 + (i % PER) * (TILE + GAP), y = Y0 + Math.floor(i / PER) * (TILE + GAP);
      body += `<g class="a fl ${a.d(i * step)}">${rect(x, y, TILE, TILE, t.sq[0], { rx: 8 })}`
        + icon(tool.icon, x + TILE / 2 - 22, y + 26, 44, t.hot)
        + text(x + TILE / 2, y + TILE - 22, clip(tool.name, 13), { size: 15, fill: t.text, anchor: 'middle' }) + '</g>';
    });
    out[mode] = await finish(t, a, { w: W, h: H, title: `Tech stack: ${tools.map((x) => x.name).join(', ')}`, body });
  }
  return { file: 'stack', w: 1280, alt: `Tech stack: ${tools.map((x) => x.name).join(', ')}`, svg: out };
}

async function stats() {
  const out = {};
  const items = [['commits', gh.commits], ['PRs', gh.prs], ['issues', gh.issues], ['stars', gh.stars], ['repos', gh.repos]];
  const max = Math.max(...items.map(([, v]) => v), 1);
  const MAXB = 8;
  // Log scale so a 3 still shows next to a 900.
  const blocks = (v) => (v <= 0 ? 0 : Math.max(1, Math.round((Math.log10(v + 1) / Math.log10(max + 1)) * MAXB)));
  for (const mode of ['light', 'dark']) {
    const t = theme(mode), a = anim(11);
    const W = 630, H = 340, BASE = 286, B = 22, PB = 25, COL = (W - 80) / items.length;
    a.pop('bl', 0.2, 1.9, 'opacity:0;transform:translateY(-60px)', 'opacity:1;transform:none', 'opacity:1;transform:translateY(2px)');
    a.fade('nu', 0.4, 1.9);
    let body = prompt(t, 32, 50, 'git stats') + text(W - 32, 50, `all time · ${fmt(gh.followers)} followers`, { size: 14, fill: t.muted, anchor: 'end' });
    items.forEach(([label, v], i) => {
      const cx = 40 + COL * i + COL / 2, n = blocks(v);
      for (let j = 0; j < n; j++) {
        body += rect(cx - B / 2, BASE - (j + 1) * PB, B, B, t.sq[Math.min(4, 1 + Math.floor((j / MAXB) * 4))], { rx: 3, cls: `a bl ${a.d(i * 0.25 + j * 0.08)}` });
      }
      body += text(cx, BASE - n * PB - 12, fmt(v), { size: 20, fill: t.text, weight: 700, anchor: 'middle', cls: `nu ${a.d(i * 0.25 + n * 0.08)}` });
      body += text(cx, BASE + 30, label, { size: 15, fill: t.muted, anchor: 'middle' });
    });
    out[mode] = await finish(t, a, { w: W, h: H, title: 'GitHub stats', body, usesSample: sample });
  }
  const alt = `GitHub stats${sample ? ' (sample data)' : ''}: ${items.map(([l, v]) => `${fmt(v)} ${l}`).join(', ')}, ${fmt(gh.followers)} followers`;
  return { file: 'stats', w: 630, alt, svg: out };
}

async function languages() {
  const total = gh.languages.reduce((n, l) => n + l.size, 0) || 1;
  let list = gh.languages.slice(0, 4).map((l) => ({ name: l.name, v: l.size }));
  const rest = total - list.reduce((n, l) => n + l.v, 0);
  if (rest > 0) list.push({ name: 'Other', v: rest });
  // Largest-remainder rounding so the squares add up to exactly 100.
  list.forEach((l) => { l.exact = (l.v / total) * 100; l.pct = Math.floor(l.exact); });
  let left = 100 - list.reduce((n, l) => n + l.pct, 0);
  [...list].sort((p, q) => (q.exact - q.pct) - (p.exact - p.pct)).forEach((l) => { if (left > 0) { l.pct++; left--; } });
  const out = {};
  for (const mode of ['light', 'dark']) {
    const t = theme(mode), a = anim(12);
    const W = 630, H = 340, X0 = 32, Y0 = 76, P = 24;
    const colors = [t.sq[4], t.sq[3], t.sq[2], t.sq[1], t.muted];
    a.pop('lq', 0.2, 2.0);
    a.fade('lg', 0.3, 1.6);
    let body = prompt(t, 32, 50, 'languages') + text(W - 32, 50, 'by code size', { size: 14, fill: t.muted, anchor: 'end' });
    let k = 0;
    list.forEach((l, li) => {
      for (let j = 0; j < l.pct; j++, k++) {
        body += rect(X0 + (k % 10) * P, Y0 + Math.floor(k / 10) * P, 20, 20, colors[li], { rx: 3, cls: `a lq ${a.d(k * 0.02)}` });
      }
    });
    for (; k < 100; k++) body += rect(X0 + (k % 10) * P, Y0 + Math.floor(k / 10) * P, 20, 20, t.sq[0], { rx: 3 });
    list.forEach((l, li) => {
      const y = 104 + li * 44, d = a.d(li * 0.4);
      body += `<g class="lg ${d}">${rect(300, y - 14, 16, 16, colors[li], { rx: 3 })}${text(328, y, clip(l.name, 16), { size: 17, fill: t.text })}`
        + `${text(W - 32, y, `${l.pct}%`, { size: 17, fill: t.muted, anchor: 'end' })}</g>`;
    });
    out[mode] = await finish(t, a, { w: W, h: H, title: 'Most used languages', body, usesSample: sample });
  }
  return { file: 'languages', w: 630, alt: `Most used languages${sample ? ' (sample data)' : ''}: ${list.map((l) => `${l.name} ${l.pct}%`).join(', ')}`, svg: out };
}

function streaks(days) {
  let longest = { len: 0 }, cur = null;
  days.forEach((d, i) => {
    if (d.count > 0) {
      cur ??= { start: i, len: 0 };
      cur.len++; cur.end = i;
      if (cur.len > longest.len) longest = { ...cur };
    } else cur = null;
  });
  // Current streak: counts back from today; a quiet today doesn't break it yet.
  let i = days.length - 1;
  if (i >= 0 && days[i].count === 0) i--;
  const end = i;
  while (i >= 0 && days[i].count > 0) i--;
  const current = end - i > 0 ? { start: i + 1, end, len: end - i } : { len: 0 };
  return { longest, current };
}

async function streak() {
  const days = gh.calendar.days;
  const maxCount = Math.max(...days.map((d) => d.count), 1);
  const level = (d) => d.level ?? (d.count === 0 ? 0 : Math.min(4, Math.ceil((d.count / maxCount) * 4)));
  const { longest, current } = streaks(days);
  const first = new Date(`${days[0].date}T00:00:00Z`).getUTCDay();
  const pos = (i) => ({ col: Math.floor((i + first) / 7), row: (i + first) % 7 });
  const desc = (s) => (s.len ? `${s.len} day${s.len === 1 ? '' : 's'}` : '0 days');
  const out = {};
  for (const mode of ['light', 'dark']) {
    const t = theme(mode), a = anim(14);
    const W = 1280, H = 290, X0 = 40, Y0 = 96, P = 16, C = 13;
    const weeks = pos(days.length - 1).col + 1;
    a.pop('cd', 0.1, 1.95);
    const SL = longest.len > 1 ? Math.min(1.8, 0.12 * (longest.len - 1)) : 0;
    a.pop('st', 2.0, SL, 'opacity:0;transform:scale(.4)', 'opacity:1;transform:scale(1)', 'opacity:1;transform:scale(1.5)');
    a.fade('sx', 0.5, 1.0);
    let body = prompt(t, 40, 54, 'git contributions --past-year');
    let lastMonth = -1;
    days.forEach((d, i) => {
      const { col, row } = pos(i);
      const m = new Date(`${d.date}T00:00:00Z`).getUTCMonth();
      if (row === 0 && m !== lastMonth && col < weeks - 1) {
        lastMonth = m;
        body += text(X0 + col * P, Y0 - 10, new Date(`${d.date}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }), { size: 12, fill: t.muted });
      }
      body += rect(X0 + col * P, Y0 + row * P, C, C, t.sq[level(d)], { rx: 2.5, cls: `a cd ${a.d((col / Math.max(1, weeks - 1)) * 1.8 + row * 0.02)}` });
    });
    // Longest streak lights up one day at a time.
    for (let k = 0; longest.len && k < longest.len; k++) {
      const { col, row } = pos(longest.start + k);
      body += rect(X0 + col * P, Y0 + row * P, C, C, t.hot, { rx: 2.5, cls: `a st ${a.d(longest.len > 1 ? (k / (longest.len - 1)) * SL : 0)}`, extra: ` stroke="${t.text}" stroke-width="1.5"` });
    }
    // Legend under the graph.
    const lx = X0 + weeks * P - 5 * P - 3;
    body += text(lx - 10, Y0 + 7 * P + 26, 'Less', { size: 12, fill: t.muted, anchor: 'end' });
    t.sq.forEach((c, i) => { body += rect(lx + i * P, Y0 + 7 * P + 15, C, C, c, { rx: 2.5 }); });
    body += text(lx + 5 * P + 6, Y0 + 7 * P + 26, 'More', { size: 12, fill: t.muted });
    body += rect(X0, Y0 + 7 * P + 15, C, C, t.hot, { rx: 2.5, extra: ` stroke="${t.text}" stroke-width="1.5"` })
      + text(X0 + 22, Y0 + 7 * P + 26, 'longest streak', { size: 12, fill: t.muted });
    // Numbers on the right.
    const RX = X0 + weeks * P + 40;
    const blocks = [
      ['total contributions', fmt(gh.calendar.total), range(days[0].date, days[days.length - 1].date)],
      ['current streak', desc(current), current.len ? range(days[current.start].date, days[current.end].date) : 'no contributions yet'],
      ['longest streak', desc(longest), longest.len ? range(days[longest.start].date, days[longest.end].date) : 'no contributions yet'],
    ];
    blocks.forEach(([label, val, dates], i) => {
      const y = 82 + i * 68;
      body += `<g class="sx ${a.d(i * 0.5)}">${text(RX, y, label, { size: 13, fill: t.muted })}`
        + `${text(RX, y + 26, val, { size: 24, fill: i === 2 ? t.hot : t.text, weight: 700 })}${text(RX, y + 46, dates, { size: 13, fill: t.muted })}</g>`;
    });
    out[mode] = await finish(t, a, { w: W, h: H, title: 'Contributions in the past year', body, usesSample: sample });
  }
  const alt = `Contribution graph for the past year${sample ? ' (sample data)' : ''}: ${fmt(gh.calendar.total)} contributions, current streak ${desc(current)}, longest streak ${desc(longest)}`;
  return { file: 'streak', w: 1280, alt, svg: out };
}

async function projectsHeading() {
  const out = {};
  for (const mode of ['light', 'dark']) {
    const t = theme(mode), a = anim(10);
    const W = 1280, H = 96;
    a.pop('pq', 0.1, 1.2);
    a.fade('ph', 0.2);
    let body = `<g class="ph">${prompt(t, 40, 56, 'ls ~/projects', 22)}</g>`
      + text(W - 40, 56, `${cfg.projects.length} pinned · click a card to open it`, { size: 15, fill: t.muted, anchor: 'end', cls: 'ph' });
    const rand = rng(`projects:${cfg.username}`);
    for (let i = 0; i < 14; i++) body += rect(330 + i * 22, 38, 16, 16, t.sq[1 + Math.floor(rand() * 4)], { rx: 3, cls: `a pq ${a.d(i * 0.09)}` });
    out[mode] = await finish(t, a, { w: W, h: H, title: 'Projects', body });
  }
  return { file: 'projects', w: 1280, alt: 'Projects', svg: out };
}

async function project(p, idx) {
  const out = {};
  for (const mode of ['light', 'dark']) {
    const t = theme(mode), a = anim(10);
    const W = 630, H = 220;
    a.pop('pq', 0, 1.2);
    a.fade('pt', 0.3, 0.6);
    const rand = rng(`project:${p.name}`);
    let body = '';
    for (let x = 0; x < 10; x++) for (let y = 0; y < 3; y++) {
      body += rect(W - 32 - (10 - x) * 13 + 3, 26 + y * 13, 10, 10, t.sq[Math.floor(rand() * 5)], { rx: 2, cls: `a pq ${a.d(x * 0.11 + y * 0.03)}` });
    }
    body += text(32, 58, clip(p.name, 26), { size: 24, fill: t.text, weight: 700, cls: `pt ${a.d(0)}` });
    wrap(p.description, Math.floor((W - 64) / (16 * CHAR))).slice(0, 3).forEach((l, i) => {
      body += text(32, 98 + i * 24, l, { size: 16, fill: t.muted, cls: `pt ${a.d(0.2)}` });
    });
    let x = 32, row = `${rect(x, 178, 12, 12, t.hot, { rx: 2 })}${text(x + 20, 189, p.language, { size: 15, fill: t.text })}`;
    x += 20 + p.language.length * 15 * CHAR + 18;
    for (const tag of (p.tags ?? []).slice(0, 3)) {
      const tw = tag.length * 13 * CHAR + 16;
      if (x + tw > W - 32) break;
      row += rect(x, 172, tw, 24, t.sq[0], { rx: 4, extra: ` stroke="${t.border}"` }) + text(x + tw / 2, 188.5, tag, { size: 13, fill: t.muted, anchor: 'middle' });
      x += tw + 8;
    }
    body += `<g class="pt ${a.d(0.6)}">${row}</g>`;
    out[mode] = await finish(t, a, { w: W, h: H, title: `${p.name}: ${p.description}`, body });
  }
  return { file: `project-${idx + 1}`, w: 630, alt: `${p.name}: ${p.description} (${p.language})`, href: p.url, svg: out };
}

async function link(l, idx) {
  const out = {};
  for (const mode of ['light', 'dark']) {
    const t = theme(mode), a = anim(10);
    const W = 300, H = 96;
    a.pop('li', 0.1, 0.9);
    a.fade('lt', 0.3, 0.3);
    let body = `<g class="a li ${a.d(0)}">${rect(20, 20, 56, 56, t.sq[0], { rx: 8 })}${icon(l.icon, 32, 32, 32, t.hot)}</g>`;
    body += text(92, 46, l.label, { size: 20, fill: t.text, weight: 700, cls: `lt ${a.d(0)}` });
    body += text(92, 70, clip(l.handle ?? '', 20), { size: 13, fill: t.muted, cls: `lt ${a.d(0.3)}` });
    for (let i = 0; i < 4; i++) body += rect(W - 20 - (4 - i) * 12 + 2, 20, 8, 8, t.sq[1 + i], { rx: 2, cls: `a li ${a.d(0.3 + i * 0.15)}` });
    out[mode] = await finish(t, a, { w: W, h: H, title: `${l.label}: ${l.handle ?? l.url}`, body });
  }
  return { file: `link-${idx + 1}`, w: 300, alt: `${l.label}${l.handle ? ` (${l.handle})` : ''}`, href: l.url, svg: out };
}

async function footer() {
  const out = {};
  for (const mode of ['light', 'dark']) {
    const t = theme(mode), a = anim(12);
    const W = 1280, H = 180, N = 44, P = 20, BX = 260;
    a.fade('f1', 0.2);
    a.pop('fb', 0.8, 1.6);
    a.fade('f2', 2.6);
    a.fade('f3', 3.0);
    let body = `<g class="f1">${prompt(t, 40, 56, 'git push origin main', 20)}</g>`;
    body += text(40, 102, 'Writing objects:', { size: 17, fill: t.muted, cls: 'f1' });
    for (let i = 0; i < N; i++) {
      body += rect(BX + i * P, 87, 16, 16, t.sq[1 + Math.min(3, Math.floor((i / N) * 4))], { rx: 3, cls: `a fb ${a.d((i / (N - 1)) * 1.6)}` });
    }
    body += text(BX + N * P + 12, 102, '100%', { size: 17, fill: t.text, weight: 700, cls: 'f2' });
    body += text(40, 146, 'Everything up-to-date', { size: 20, fill: t.hot, weight: 700, cls: 'f3' });
    body += text(W - 40, 146, 'thanks for stopping by', { size: 15, fill: t.muted, anchor: 'end', cls: 'f3' });
    out[mode] = await finish(t, a, { w: W, h: H, title: 'git push origin main: Everything up-to-date', body });
  }
  return { file: 'footer', w: 1280, alt: 'git push origin main: Everything up-to-date', svg: out };
}

// ---------- sample data (only used when nothing was fetched) ----------
function sampleData() {
  const rand = rng(`sample:${cfg.username}`);
  const end = new Date();
  end.setUTCHours(0, 0, 0, 0);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 364 - start.getUTCDay());
  const days = [];
  let busy = false;
  for (const d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    if (rand() < 0.12) busy = !busy;
    const count = busy || rand() < 0.3 ? 1 + Math.floor(rand() * 9) : 0;
    days.push({ date: d.toISOString().slice(0, 10), count });
  }
  return {
    login: cfg.username, followers: 12, repos: 24, stars: 18, commits: 640, prs: 35, issues: 9,
    languages: [{ name: 'JavaScript', size: 46 }, { name: 'Java', size: 24 }, { name: 'HTML', size: 14 }, { name: 'C++', size: 9 }, { name: 'CSS', size: 7 }],
    calendar: { total: days.reduce((n, d) => n + d.count, 0), days },
  };
}

// =====================================================================================
// Render everything, then README.md
// =====================================================================================
const cards = [
  await header(), await about(), await stack(), await stats(), await languages(), await streak(),
  await projectsHeading(), ...(await Promise.all(cfg.projects.slice(0, 4).map(project))),
  ...(await Promise.all(cfg.links.slice(0, 4).map(link))), await footer(),
];

await rm(CARDS, { recursive: true, force: true });
await mkdir(CARDS, { recursive: true });
for (const c of cards) {
  for (const mode of ['light', 'dark']) await writeFile(`${CARDS}/${c.file}-${mode}.svg`, c.svg[mode]);
}

const pic = (c, width) => {
  const img = `<picture><source media="(prefers-color-scheme: dark)" srcset="${CARDS}/${c.file}-dark.svg"><img src="${CARDS}/${c.file}-light.svg" width="${width}" alt="${esc(c.alt)}"></picture>`;
  return c.href ? `<a href="${esc(c.href)}">${img}</a>` : img;
};
const by = (f) => cards.find((c) => c.file === f);
const full = (f) => `<p>${pic(by(f), '100%')}</p>`;
const row = (list, width) => `<p>\n${list.map((c) => pic(c, width)).join('\n')}\n</p>`;
const projs = cards.filter((c) => c.file.startsWith('project-'));
const links = cards.filter((c) => c.file.startsWith('link-'));

const readme = `<!-- Generated by profile/render.mjs from profile/config.json. Edit the config, not this file. -->
${full('header')}
${full('about')}
${full('stack')}
${row([by('stats'), by('languages')], '49%')}
${full('streak')}
${full('projects')}
${[0, 2].map((i) => row(projs.slice(i, i + 2), '49%')).join('\n')}
${row(links, '23%')}
${full('footer')}
`;
await writeFile('README.md', readme);
console.log(`render: wrote ${cards.length * 2} cards to ${CARDS}/ and README.md${sample ? ' (sample data)' : ''}.`);
