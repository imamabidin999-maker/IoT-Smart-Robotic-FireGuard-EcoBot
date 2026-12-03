#!/usr/bin/env node
// build.mjs — membuat halaman dashboard yang disimpan di firmware ESP32 (firmware/esp_bridge/web_page.h).
//
// Kenapa ada file ini: supaya HP bisa langsung membuka dashboard dari robot (http://192.168.4.1) tanpa
// laptop. Dashboard aslinya terdiri dari belasan file (HTML, CSS, JS, font, library MQTT). Untuk ESP32,
// semuanya digabung jadi SATU halaman per robot lalu dikompres gzip, karena memori ESP32 terbatas:
//   - CSS dan JS dimasukkan langsung ke halaman, lalu dirampingkan (spasi & komentar dibuang)
//   - font tidak ikut (browser memakai font bawaan HP), library MQTT juga tidak (dari robot selalu
//     tersambung langsung lewat WebSocket)
//   - ditandai <meta name="kopak-robot-page">, sehingga dashboard otomatis tersambung ke robot yang
//     menyajikannya (lihat K.robotPage di shared/js/util.js)
//
// Pakai:
//   cd tools/robot-web && npm install
//   node build.mjs           # tulis ulang firmware/esp_bridge/web_page.h (+ salinan di dist/ untuk dilihat)
//   node build.mjs --check   # hanya memeriksa web_page.h masih sesuai dashboard terbaru (dipakai CI)
//
// Jalankan setiap kali isi folder fireguard/, ecobot/, atau shared/ diubah, lalu upload ulang ESP32.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const OUT_H = path.join(ROOT, 'firmware', 'esp_bridge', 'web_page.h');
const DIST = path.join(HERE, 'dist');
const ROBOTS = ['fireguard', 'ecobot'];
// file yang sengaja tidak ikut ke ESP32
const SKIP = new Set(['shared/css/fonts.css', 'shared/vendor/mqtt.min.js']);
// batas ukuran per halaman (gzip). Lebih dari ini kemungkinan ada file besar yang ikut tanpa sengaja.
const MAX_GZ = 64 * 1024;

const rel = (robot, href) => path.posix.normalize(path.posix.join(robot, href));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/** Satu halaman HTML mandiri untuk satu robot (belum dikompres). */
export async function buildPage(robot) {
  let html = read(`${robot}/index.html`);
  html = html.replace(/<!--[\s\S]*?-->\n?/g, '');

  // CSS: <link rel="stylesheet" href="..."> -> dikumpulkan
  const css = [];
  html = html.replace(/<link rel="stylesheet" href="([^"]+)">\n?/g, (m, href) => {
    const p = rel(robot, href);
    if (!SKIP.has(p)) css.push(read(p));
    return '';
  });

  // JS: <script src="..."></script> -> dikumpulkan sesuai urutan
  const js = [];
  html = html.replace(/<script src="([^"]+)"><\/script>\n?/g, (m, src) => {
    const p = rel(robot, src);
    if (!SKIP.has(p)) js.push(`// ${p}\n${read(p)}`);
    return '';
  });

  // tombol "pilih robot" (ke ../index.html) tidak berguna di halaman dari robot
  const home = /\s*<a class="icon-btn" href="\.\.\/index\.html"[\s\S]*?<\/a>/;
  if (!home.test(html)) throw new Error(`${robot}: tombol pilih robot tidak ditemukan`);
  html = html.replace(home, '');

  if (/<link rel="stylesheet"|<script src=/.test(html)) throw new Error(`${robot}: masih ada file luar yang belum digabung`);

  const cssMin = (await transform(css.join('\n'), { loader: 'css', minify: true, legalComments: 'none' })).code.trim();
  let jsMin = (await transform(js.join('\n;\n'), { loader: 'js', minify: true, legalComments: 'none' })).code.trim();
  if (/<\/style/i.test(cssMin)) throw new Error(`${robot}: CSS berisi </style`);
  jsMin = jsMin.replace(/<\/script/gi, '<\\/script');

  // indentasi HTML di awal baris tidak berpengaruh ke tampilan (baris barunya tetap ada). Dikerjakan
  // sebelum CSS/JS dimasukkan, karena di dalam JS spasi dan baris baru bisa jadi bagian dari teks.
  html = html.split('\n').map((l) => l.replace(/^[ \t]+/, '')).filter((l) => l !== '').join('\n') + '\n';

  // pengganti berupa fungsi: teks pengganti biasa akan mengartikan $' $& $` di dalam JS sebagai kode khusus
  const put = (s, find, add) => {
    if (!s.includes(find)) throw new Error(`${robot}: ${find} tidak ditemukan`);
    return s.replace(find, () => add);
  };
  html = put(html, '<meta charset="utf-8">', '<meta charset="utf-8">\n<meta name="kopak-robot-page" content="1">');
  html = put(html, '</head>', `<style>${cssMin}</style>\n</head>`);
  html = put(html, '</body>', `<script>${jsMin}</script>\n</body>`);

  // pastikan JS yang ada di halaman jadi masih utuh (sekali pernah rusak gara-gara $' di teks pengganti)
  const inl = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
  try { new Function(inl); } catch (e) { throw new Error(`${robot}: JS di halaman rusak: ${e.message}`); }
  return html;
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function cArray(name, buf) {
  const lines = [];
  for (let i = 0; i < buf.length; i += 20) {
    lines.push('  ' + Array.from(buf.subarray(i, i + 20), (b) => '0x' + b.toString(16).padStart(2, '0')).join(','));
  }
  return `static const uint8_t ${name}[] = {\n${lines.join(',\n')}\n};\nstatic const size_t ${name}_LEN = sizeof(${name});\n`;
}

async function main() {
  const check = process.argv.includes('--check');
  const pages = {};
  for (const robot of ROBOTS) {
    const html = await buildPage(robot);
    const gz = zlib.gzipSync(Buffer.from(html, 'utf8'), { level: 9 });
    if (gz.length > MAX_GZ) throw new Error(`${robot}: halaman ${gz.length} byte, melebihi batas ${MAX_GZ}`);
    pages[robot] = { html, gz, hash: sha256(html) };
    console.log(`${robot.padEnd(9)} ${String(Buffer.byteLength(html)).padStart(7)} byte -> gzip ${String(gz.length).padStart(6)} byte  sha256 ${pages[robot].hash.slice(0, 16)}`);
  }

  const stamp = ROBOTS.map((r) => `//   ${r} sha256 ${pages[r].hash}`).join('\n');
  if (check) {
    const cur = fs.existsSync(OUT_H) ? fs.readFileSync(OUT_H, 'utf8') : '';
    if (!cur.includes(stamp)) {
      console.error('\nweb_page.h tidak sesuai dashboard terbaru. Jalankan:  cd tools/robot-web && npm install && node build.mjs');
      process.exit(1);
    }
    console.log('web_page.h sesuai dashboard terbaru.');
    return;
  }

  const header = `// web_page.h — DIBUAT OTOMATIS oleh tools/robot-web/build.mjs, jangan diedit manual.
// Isinya halaman dashboard (satu file HTML, dikompres gzip) yang disajikan ESP32 di http://<alamat robot>/.
// Sumbernya folder fireguard/, ecobot/, dan shared/. Kalau dashboard diubah, buat ulang file ini:
//   cd tools/robot-web && npm install && node build.mjs
// Sidik isi halaman (dicek CI supaya file ini tidak tertinggal dari dashboard):
${stamp}
#pragma once
#include <stdint.h>
#include <stddef.h>

namespace webpage {
${ROBOTS.map((r) => cArray(r.toUpperCase() + '_GZ', pages[r].gz)).join('\n')}
}  // namespace webpage
`;
  fs.writeFileSync(OUT_H, header);
  fs.mkdirSync(DIST, { recursive: true });
  for (const r of ROBOTS) fs.writeFileSync(path.join(DIST, `${r}.html`), pages[r].html);
  console.log(`\nditulis: ${path.relative(ROOT, OUT_H)} (salinan HTML di tools/robot-web/dist/ untuk dilihat)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message || e); process.exit(1); });
}
