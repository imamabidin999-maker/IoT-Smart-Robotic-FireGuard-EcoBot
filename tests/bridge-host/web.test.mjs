// Uji dashboard yang disajikan ESP32 sendiri (firmware/esp_bridge/web_server.h): sketch asli dijalankan
// di ESP32 palsu, lalu "browser" tiruan mengirim permintaan HTTP lewat harness (perintah HTTP, HTTPIDLE,
// HTTPHALF). Halaman yang diharapkan dibaca langsung dari web_page.h, yaitu isi yang masuk ke flash.
//
// Jalankan:  node --test tests/bridge-host/web.test.mjs
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { buildVariant, findArduinoJson, Device, mbedtlsAvailable, killAll, TEST_SECRETS, buildDir } from './sim.mjs';
import { pagesFromHeader } from './webpage.mjs';

const canRun = mbedtlsAvailable();
const skip = canRun ? false : 'libmbedtls-dev belum terpasang (sudo apt install libmbedtls-dev)';

const fnv = (buf) => {
  let h = 2166136261;
  for (const b of buf) { h ^= b; h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(16).padStart(8, '0');
};

const bins = {};
const devices = [];
const pages = pagesFromHeader();

before(async () => {
  if (!canRun) return;
  fs.mkdirSync(buildDir, { recursive: true });
  const ajDir = await findArduinoJson();
  const specs = {
    web: {},
    webeco: { secrets: `${TEST_SECRETS}#define ROBOT_NAME    "ecobot"\n` },
    webauto: { secrets: `${TEST_SECRETS}#define ROBOT_NAME    "auto"\n` },
    webport: { set: { WS_PORT: '8081' } },
    weboff: { set: { WEB_DASHBOARD: '0' } },
  };
  await Promise.all(Object.entries(specs).map(async ([n, s]) => { bins[n] = await buildVariant(n, { ...s, ajDir }); }));
});

after(() => { killAll(); for (const d of devices) d.cleanup(); });
afterEach(() => killAll());

/** nyalakan firmware dari USB. ap = robot membuat WiFi sendiri (192.168.4.1) */
async function start(variant, { ap = true, product = 'fireguard-bridge' } = {}) {
  const d = new Device(variant, bins);
  devices.push(d);
  d.usbFlash(variant, '1.2.0', product);
  const s = d.boot(ap ? { SIM_STA: '0' } : {});
  await s.run('INIT', 'T 50');
  return s;
}

/** jawaban untuk koneksi id: { status, headers: {nama: nilai}, len, hash } atau 'tanpa jawaban' */
function reply(s, id) {
  const l = s.lines.find((x) => x.startsWith(`HTTP${id} `));
  if (!l) return null;
  const rest = l.slice(`HTTP${id} `.length);
  if (rest === 'ditutup tanpa jawaban') return rest;
  const [head, body] = rest.split(' | body ');
  const parts = head.split('|').map((x) => x.trim()).filter(Boolean);
  const headers = {};
  for (const p of parts.slice(1)) { const i = p.indexOf(':'); headers[p.slice(0, i).toLowerCase()] = p.slice(i + 1).trim(); }
  const [len, hash] = body.split(' ');
  return { status: parts[0], headers, len: Number(len), hash };
}

test('halaman di web_page.h: dua robot, gzip utuh, satu file tanpa font/MQTT, ditandai halaman dari robot', () => {
  assert.deepEqual(Object.keys(pages).sort(), ['ECOBOT', 'FIREGUARD']);
  for (const [name, gz] of Object.entries(pages)) {
    assert.ok(gz.length > 10000 && gz.length < 64 * 1024, `${name}: ukuran gzip ${gz.length}`);
    const html = zlib.gunzipSync(gz).toString('utf8');
    assert.match(html, /<meta name="kopak-robot-page" content="1">/);
    assert.match(html, name === 'ECOBOT' ? /<title>[^<]*EcoBot/ : /<title>[^<]*FireGuard/);
    // semua CSS/JS sudah di dalam halaman; font, library MQTT (±105 KB gzip), dan tombol pilih robot tidak ikut
    assert.doesNotMatch(html, /<script src=|<link rel="stylesheet"|\.woff2|href="\.\.\/index\.html"/);
    assert.doesNotMatch(html, /MqttClient|MQIsdp|connack/, 'library MQTT tidak ikut');
  }
});

test('ESP32 menyajikan dashboard: GET / = halaman gzip dari flash, HEAD, alamat lain diarahkan ke /, favicon, metode lain ditolak', { skip }, async () => {
  const s = await start('web');
  assert.ok(s.lines.includes('HTTPSRV 80'), 'server HTTP dinyalakan di port 80');
  assert.match(s.log(), /Dashboard dari HP\/laptop: http:\/\/192\.168\.4\.1\/ \(atau http:\/\/fireguard\.local\/\)/);

  await s.run('HTTP 1 GET / HTTP/1.1', 'HTTP 2 HEAD / HTTP/1.1', 'HTTP 3 GET /fireguard/index.html HTTP/1.1',
    'HTTP 4 GET /favicon.ico HTTP/1.1', 'HTTP 5 POST / HTTP/1.1', 'HTTP 6 GET /?ws=81 HTTP/1.1', 'HTTP 7 GET /index.html HTTP/1.1', 'T 50');
  const fg = pages.FIREGUARD;
  for (const id of [1, 6, 7]) {
    const r = reply(s, id);
    assert.equal(r.status, 'HTTP/1.1 200 OK', `permintaan ${id}`);
    assert.equal(r.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(r.headers['content-encoding'], 'gzip');
    assert.equal(r.headers['content-length'], String(fg.length));
    assert.equal(r.headers['cache-control'], 'no-cache');
    assert.equal(r.len, fg.length);
    assert.equal(r.hash, fnv(fg), 'isi halaman sama persis dengan web_page.h');
  }
  const head = reply(s, 2);
  assert.equal(head.status, 'HTTP/1.1 200 OK');
  assert.equal(head.headers['content-length'], String(fg.length));
  assert.equal(head.len, 0, 'HEAD tanpa isi');
  assert.equal(reply(s, 3).status, 'HTTP/1.1 302 Found');
  assert.equal(reply(s, 3).headers.location, '/');
  assert.equal(reply(s, 4).status, 'HTTP/1.1 204 No Content');
  assert.equal(reply(s, 5).status, 'HTTP/1.1 405 Method Not Allowed');
  await s.close();
});

test('koneksi yang menganggur tidak menahan robot: dilayani bergantian, ditutup sendiri setelah 3 detik', { skip }, async () => {
  const s = await start('web', { ap: false });
  assert.match(s.log(), /Dashboard dari HP\/laptop: http:\/\/192\.168\.10\.31\//, 'di WiFi rumah/hotspot: IP robot');

  // browser membuka koneksi tambahan yang tidak dipakai + satu yang header-nya tidak pernah selesai
  await s.run('HTTPIDLE 1', 'HTTPHALF 2 GET / HTTP/1.1', 'T 20', 'HTTP 3 GET / HTTP/1.1', 'WSC', 'WS PING 7', 'T 20');
  assert.equal(reply(s, 3).status, 'HTTP/1.1 200 OK', 'permintaan berikutnya langsung dilayani');
  assert.ok(s.lines.some((l) => /^WS0 .*"t":"pong"/.test(l)), 'dashboard tetap dilayani');
  assert.equal(reply(s, 1), null);
  assert.equal(reply(s, 2), null);

  await s.run('T 2850');
  assert.equal(reply(s, 1), null, 'belum 3 detik');
  await s.run('T 200');
  assert.equal(reply(s, 1), 'ditutup tanpa jawaban');
  assert.equal(reply(s, 2), 'ditutup tanpa jawaban');

  // lebih dari 3 koneksi menunggu: yang paling lama ditutup untuk memberi tempat
  await s.run('HTTPIDLE 11', 'T 10', 'HTTPIDLE 12', 'T 10', 'HTTPIDLE 13', 'T 10', 'HTTPIDLE 14', 'T 10');
  assert.equal(reply(s, 11), 'ditutup tanpa jawaban');
  assert.equal(reply(s, 12), null);
  await s.run('HTTP 15 GET / HTTP/1.1', 'T 20');
  assert.equal(reply(s, 15).status, 'HTTP/1.1 200 OK');
  await s.close();
});

test('EcoBot menyajikan halaman EcoBot; WS_PORT lain diarahkan ke /?ws=PORT; WEB_DASHBOARD 0 mematikan server', { skip }, async () => {
  const e = await start('webeco', { product: 'ecobot-bridge' });
  await e.run('HTTP 1 GET / HTTP/1.1', 'T 20');
  assert.equal(reply(e, 1).hash, fnv(pages.ECOBOT), 'halaman EcoBot');
  assert.match(e.log(), /http:\/\/ecobot\.local\//);
  await e.close();

  const p = await start('webport');
  await p.run('HTTP 1 GET / HTTP/1.1', 'HTTP 2 GET /?ws=8081 HTTP/1.1', 'T 20');
  assert.equal(reply(p, 1).status, 'HTTP/1.1 302 Found');
  assert.equal(reply(p, 1).headers.location, '/?ws=8081');
  assert.equal(reply(p, 2).hash, fnv(pages.FIREGUARD));
  await p.close();

  const o = await start('weboff');
  await o.run('HTTP 1 GET / HTTP/1.1', 'T 50');
  assert.ok(!o.lines.includes('HTTPSRV 80'), 'server HTTP tidak dinyalakan');
  assert.equal(reply(o, 1), null);
  assert.doesNotMatch(o.log(), /Dashboard dari HP/);
  await o.close();
});

// ------------------------------------------------------------------
//  ROBOT_NAME "auto": satu ESP32 dipindah-pindah antara FireGuard dan EcoBot
// ------------------------------------------------------------------
test('ROBOT_NAME "auto": ESP32 yang sama dipindah ke EcoBot lalu kembali ke FireGuard, nama WiFi dan dashboard ikut', { skip }, async () => {
  const d = new Device('webauto', bins);
  devices.push(d);
  d.usbFlash('webauto', '1.2.0', 'auto-bridge');

  // dipasang di FireGuard
  let s = d.boot({ SIM_STA: '0' });
  await s.run('INIT', 'T 50', 'WSC', 'HTTP 1 GET / HTTP/1.1', 'T 50');
  assert.match(s.log(), /Uno menjawab: ini robot fireguard/);
  assert.match(s.log(), /Mode AP: WiFi "fireguard-robot"/);
  assert.match(s.log(), /mDNS: fireguard\.local/);
  assert.equal(reply(s, 1).hash, fnv(pages.FIREGUARD), 'halaman FireGuard');
  const b = s.ws('bridge')[0];
  assert.equal(b.robot, 'fireguard');
  assert.match(b.id, /^FWID:auto-bridge:1\.2\.0;$/);
  assert.equal(s.restarted, false);
  await s.close();

  // ESP yang sama dipindah ke EcoBot: tanpa upload ulang
  s = d.boot({ SIM_STA: '0', SIM_UNO: 'ecobot' });
  await s.run('INIT', 'T 50', 'WSC', 'HTTP 1 GET / HTTP/1.1', 'T 50', 'WS BRUSH 60', 'T 1000');
  assert.match(s.log(), /Uno menjawab: ini robot ecobot/);
  assert.match(s.log(), /Mode AP: WiFi "ecobot-robot"/);
  assert.equal(reply(s, 1).hash, fnv(pages.ECOBOT), 'halaman EcoBot');
  assert.equal(s.ws('bridge')[0].robot, 'ecobot');
  assert.ok(s.uno().includes('BRUSH 60'), 'perintah dashboard diteruskan ke Uno');
  assert.equal(s.restarted, false);
  await s.close();

  // kembali ke FireGuard, WiFi rumah/hotspot ditemukan
  s = d.boot({ SIM_STA: '1' });
  await s.run('INIT', 'T 50', 'WSC', 'T 50');
  assert.match(s.log(), /Uno menjawab: ini robot fireguard/);
  assert.match(s.log(), /http:\/\/fireguard\.local\//);
  assert.equal(s.ws('bridge')[0].robot, 'fireguard');
  await s.close();
});

test('ROBOT_NAME "auto": Uno telat menjawab -> pakai nama terakhir dulu, lalu restart sekali kalau ternyata robot lain', { skip }, async () => {
  const d = new Device('webauto2', bins);
  devices.push(d);
  d.usbFlash('webauto', '1.2.0', 'auto-bridge');

  // pertama kali menyala, Uno belum menjawab dan belum ada nama tersimpan
  let s = d.boot({ SIM_STA: '0', SIM_UNO: 'ecobot' });
  await s.run('UNO off', 'INIT', 'T 50');
  assert.match(s.log(), /belum ada nama tersimpan\. Sementara memakai: fireguard/);
  assert.match(s.log(), /Mode AP: WiFi "fireguard-robot"/);
  // Uno EcoBot akhirnya menjawab: nama disimpan, ESP restart
  await s.run('UNO on', 'T 4000');
  assert.match(s.log(), /Uno ternyata robot ecobot, bukan fireguard/);
  assert.ok(s.restarted, 'restart supaya nama WiFi berganti');
  assert.ok(s.uno().includes('STOP'));

  s = d.boot({ SIM_STA: '0', SIM_UNO: 'ecobot' });
  await s.run('INIT', 'T 4000');
  assert.match(s.log(), /Mode AP: WiFi "ecobot-robot"/);
  assert.equal(s.restarted, false, 'tidak restart lagi');
  await s.close();

  // boot berikutnya Uno mati: nama terakhir (ecobot) dipakai, tidak restart
  s = d.boot({ SIM_STA: '0', SIM_UNO: 'ecobot' });
  await s.run('UNO off', 'INIT', 'T 4000');
  assert.match(s.log(), /Sementara memakai nama terakhir: ecobot/);
  assert.match(s.log(), /Mode AP: WiFi "ecobot-robot"/);
  assert.equal(s.restarted, false);
  await s.close();
});
