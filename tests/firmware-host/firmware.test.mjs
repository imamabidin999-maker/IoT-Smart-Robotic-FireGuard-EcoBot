// Uji logika firmware Uno di PC (tanpa hardware).
// Sketch .ino asli dikompilasi dengan shim Arduino, dijalankan dengan sensor palsu,
// lalu keluaran Serial-nya diperiksa: setiap baris harus JSON valid (kecuali pesan untuk manusia
// di Serial Monitor yang diawali '#'), dan perilaku (state machine otomatis, dead-man timer,
// urutan ambil sampah, dll) harus sesuai.
//
// Jalankan:  node --test tests/firmware-host/
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const build = path.join(here, '.build');
const shim = path.join(here, 'shim');

function compile(name, sketchPath) {
  fs.mkdirSync(build, { recursive: true });
  const bin = path.join(build, name);
  execFileSync('g++', ['-std=c++17', '-O1', '-w', '-I', shim, `-DSKETCH_PATH="${sketchPath}"`, path.join(here, 'harness.cpp'), '-o', bin], { stdio: 'pipe' });
  return bin;
}

class Host {
  constructor(bin) {
    this.proc = spawn(bin, [], { stdio: ['pipe', 'pipe', 'inherit'] });
    this.buf = '';
    this.pending = null;
    this.chain = Promise.resolve();       // perintah selalu diproses berurutan
    this.tels = [];
    this.infos = [];
    this.notes = [];                      // baris '#' untuk dibaca manusia di Serial Monitor
    this.proc.stdout.on('data', (d) => { this.buf += d; this._drain(); });
  }
  _drain() {
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      if (!this.pending) continue;
      if (line === 'DONE') { const p = this.pending; this.pending = null; p.resolve(p.lines); }
      else this.pending.lines.push(line);
    }
  }
  /** kirim satu perintah harness, kembalikan baris keluaran */
  run(line) {
    const job = () => new Promise((resolve) => {
      this.pending = { resolve, lines: [] };
      this.proc.stdin.write(line + '\n');
    });
    this.chain = this.chain.then(job);
    return this.chain;
  }
  async step(line) {
    const lines = await this.run(line);
    const res = [];
    for (const l of lines) {
      if (l.startsWith('OUT ')) {
        const text = l.slice(4);
        if (text.startsWith('#')) { this.notes.push(text); continue; }
        let obj;
        try { obj = JSON.parse(text); } catch (e) { assert.fail(`Keluaran Serial bukan JSON valid: ${text}`); }
        if (obj.t === 'tel') this.tels.push(obj);
        if (obj.t === 'info') this.infos.push(obj);
        res.push(obj);
      } else if (l.startsWith('RES ')) res.push(Number(l.slice(4)));
    }
    return res;
  }
  init() { return this.step('INIT'); }
  t(ms) { return this.step(`T ${ms}`); }
  /** kirim baris ke Uno lalu majukan 10 ms supaya loop() sempat membacanya */
  async send(text) {
    const a = await this.step(`S ${text}`);
    const b = await this.step('T 10');
    return a.concat(b);
  }
  analog(pin, v) { return this.step(`A ${pin} ${v}`); }
  float(pin, on = true) { return this.step(`FL ${pin} ${on ? 1 : 0}`); }
  /** sensor ultrasonik di pin ECHO ini tidak menjawab (tanpa daya / kabel Trig lepas) */
  dead(pin, on = true) { return this.step(`UD ${pin} ${on ? 1 : 0}`); }
  echo(pin, cm) { return this.step(`E ${pin} ${cm}`); }
  async q(kind, pin) { return (await this.step(`${kind} ${pin}`))[0]; }
  tel() { return this.tels[this.tels.length - 1]; }
  close() { this.proc.stdin.end(); this.proc.kill(); }
}

const hosts = [];
const mk = (bin) => { const h = new Host(bin); hosts.push(h); return h; };
after(() => hosts.forEach((h) => h.close()));

// varian konfigurasi: ganti baris #define tertentu; gagal kalau barisnya tidak ditemukan
function variant(name, file, pairs) {
  let src = fs.readFileSync(path.join(root, file), 'utf8');
  for (const [from, to] of pairs) {
    assert.ok(src.includes(from), `${file}: tidak ada baris "${from}"`);
    src = src.replace(from, to);
  }
  const p = path.join(build, `${name}.ino`);
  fs.mkdirSync(build, { recursive: true });
  fs.writeFileSync(p, src);
  return compile(name, p);
}

let binFG, binEB, binFGv, binEBt, binFG4, binEBs, binEBd;
before(() => {
  // rangkaian lengkap di panduan: 3 sensor api, 1 MQ-2, pompa aktif-HIGH (bawaan), baterai 2 sel seri,
  // menyala langsung dalam mode otomatis
  binFG = variant('fireguard_ref', 'firmware/fireguard_uno/fireguard_uno.ino', [
    ['#define BOOT_MODE_AUTO  0', '#define BOOT_MODE_AUTO  1'],
    ['#define FLAME_COUNT     2 ', '#define FLAME_COUNT     3 '],
    ['#define GAS_COUNT       2 ', '#define GAS_COUNT       1 '],
    ['#define BAT_CELLS       4', '#define BAT_CELLS       2'],
    ['#define USE_NOZZLE      0', '#define USE_NOZZLE      1'],
  ]);
  // rancangan awal di panduan: sapu lewat transistor/MOSFET (PWM), baterai 2 sel seri
  binEB = variant('ecobot_ref', 'firmware/ecobot_uno/ecobot_uno.ino', [
    ['#define BRUSH_CTRL      0', '#define BRUSH_CTRL      1'],
    ['#define USE_LIFT        0', '#define USE_LIFT        1'],
    ['{ 1,    1,         1,         0,   0,    0 }', '{ 1,    1,         1,         1,   1,    1 }'],
    ['{ 2, 4, 3, 12, 12, 2 }', '{ 2, 4, 4, 12, 12, 2 }'],
    ['#define BRUSH_USE_PWM   0', '#define BRUSH_USE_PWM   1'],
    ['#define BRUSH_ACTIVE_HIGH 0', '#define BRUSH_ACTIVE_HIGH 1'],
    ['#define BAT_CELLS       4', '#define BAT_CELLS       2'],
  ]);
  binFGv = variant('fireguard_variant', 'firmware/fireguard_uno/fireguard_uno.ino', [
    ['#define BOOT_MODE_AUTO  0', '#define BOOT_MODE_AUTO  1'],
    ['#define BAT_CELLS       4', '#define BAT_CELLS       2'],
    ['#define HAS_BATTERY_SENSE 0', '#define HAS_BATTERY_SENSE 1'],
    ['#define USE_NOZZLE      0', '#define USE_NOZZLE      1'],
  ]);
  // sketch bawaan = robot tim: 2 sensor api, 2 MQ-2, relay aktif-HIGH, baterai 4 sel seri lewat buck
  binFG4 = compile('fireguard', path.join(root, 'firmware/fireguard_uno/fireguard_uno.ino'));
  // sketch bawaan = robot tim: sapu lewat relay aktif-LOW, baterai 4 sel seri lewat buck
  // rancangan lengkap robot tim sebelumnya: 6 sensor, sapu lewat relay aktif-LOW, servo pengangkat
  binEBt = variant('ecobot_full', 'firmware/ecobot_uno/ecobot_uno.ino', [
    ['#define BRUSH_CTRL      0', '#define BRUSH_CTRL      1'],
    ['#define USE_LIFT        0', '#define USE_LIFT        1'],
    ['{ 1,    1,         1,         0,   0,    0 }', '{ 1,    1,         1,         1,   1,    1 }'],
    ['{ 2, 4, 3, 12, 12, 2 }', '{ 2, 4, 4, 12, 12, 2 }'],
  ]);
  // sketch bawaan = robot tim sekarang: 3 sensor depan, sapu langsung ke 5 V, tanpa servo
  binEBd = compile('ecobot', path.join(root, 'firmware/ecobot_uno/ecobot_uno.ino'));
  // robot sapu sederhana: hanya sensor Depan, kabel motor kiri/kanan tertukar
  binEBs = variant('ecobot_simple', 'firmware/ecobot_uno/ecobot_uno.ino', [
    ['{ 1,    1,         1,         0,   0,    0 }', '{ 1,    0,         0,         0,   0,    0 }'],
    ['#define SWAP_SIDES      0', '#define SWAP_SIDES      1'],
  ]);
});

// ====================================================================
//  FireGuard
// ====================================================================
const FG = { ENA: 5, ENB: 6, IN1: 7, IN2: 8, IN3: 9, IN4: 10, PUMP: 4, NOZ: 11, FL: [14, 15, 16], GAS: [17, 18] };

// level pin pompa di sketch bawaan (PUMP_ACTIVE_HIGH)
const FG_PUMP_ON = /#define PUMP_ACTIVE_HIGH 1/.test(fs.readFileSync(path.join(root, 'firmware/fireguard_uno/fireguard_uno.ino'), 'utf8')) ? 1 : 0;
const FG_PUMP_OFF = 1 - FG_PUMP_ON;

const FG_WIRING = (() => {
  const src = fs.readFileSync(path.join(root, 'firmware/fireguard_uno/fireguard_uno.ino'), 'utf8');
  const def = (k) => Number(new RegExp(`#define ${k}\\s+(\\d+)`).exec(src)[1]);
  return { swap: def('SWAP_SIDES') === 1, invL: def('INVERT_LEFT') === 1, invR: def('INVERT_RIGHT') === 1 };
})();

async function fgMotors(h) {
  const side = async (a, b, en) => {
    const pa = await h.q('QP', a), pb = await h.q('QP', b), pw = await h.q('QW', en);
    if (pa && !pb) return pw;
    if (!pa && pb) return -pw;
    return 0;
  };
  // nilai roda kiri/kanan seperti yang diminta firmware (SWAP_SIDES dan INVERT_* di sketch dibalik lagi)
  const a = await side(FG.IN1, FG.IN2, FG.ENA), b = await side(FG.IN3, FG.IN4, FG.ENB);
  const l = FG_WIRING.swap ? b : a, r = FG_WIRING.swap ? a : b;
  const sign = (v, inv) => (inv && v ? -v : v);
  return { l: sign(l, FG_WIRING.invL), r: sign(r, FG_WIRING.invR) };
}

async function fgBoot(h, flame = 950, gas = 150) {
  FG.FL.forEach((p) => h.analog(p, flame));
  FG.GAS.forEach((p) => h.analog(p, gas));
  await h.init();
  await h.t(300);
}

test('FireGuard: pesan info & telemetri adalah JSON valid dengan isi yang benar', async () => {
  const h = mk(binFG);
  await fgBoot(h);
  const info = h.infos[0];
  assert.equal(info.robot, 'fireguard');
  assert.equal(info.fw, '1.5.0');
  assert.deepEqual(info.flame, ['Kiri', 'Depan', 'Kanan']);
  assert.deepEqual(info.flamePins, ['A0', 'A1', 'A2']);
  assert.deepEqual(info.gas, ['MQ-2']);
  assert.deepEqual(info.th, { fw: 700, fd: 400, gw: 350, gd: 550 });
  assert.deepEqual(info.noz, { min: 40, max: 140, home: 90 });

  const t = h.tel();
  assert.equal(t.m, 'A');
  assert.equal(t.st, 'idle');
  assert.equal(t.fl.length, 3);
  assert.deepEqual(t.fs, [0, 0, 0]);
  assert.equal(t.gs.length, 1);
  assert.deepEqual(t.gl, [0]);
  assert.equal(t.gw, 1, 'sensor gas masih pemanasan');
  assert.equal(t.p, 0);
  assert.equal(t.na, 90);
  assert.equal(t.cap, 160);
  assert.equal(t.sp, 0);
  assert.ok(!('bat' in t), 'tanpa sensor baterai, field bat tidak dikirim');
  assert.equal(await h.q('QP', FG.PUMP), 0, 'pompa harus mati saat boot');
});

test('FireGuard: GET dan INFO dijawab langsung', async () => {
  const h = mk(binFG);
  await fgBoot(h);
  const r1 = await h.send('GET');
  assert.equal(r1.filter((o) => o.t === 'tel').length, 1);
  const r2 = await h.send('INFO');
  assert.ok(r2.some((o) => o.t === 'info') && r2.some((o) => o.t === 'tel'));
});

test('FireGuard: alarm gas tidak menyala selama pemanasan, menyala setelahnya', async () => {
  const h = mk(binFG);
  await fgBoot(h);
  h.analog(FG.GAS[0], 700);
  await h.t(3000);
  assert.deepEqual(h.tel().gl, [0], 'selama pemanasan level harus 0');
  assert.equal(h.tel().gw, 1);
  await h.t(18000);
  assert.equal(h.tel().gw, 0);
  assert.deepEqual(h.tel().gl, [2]);
  h.analog(FG.GAS[0], 420);
  await h.t(1000);
  assert.deepEqual(h.tel().gl, [1], 'nilai menengah = waspada');
  h.analog(FG.GAS[0], 150);
  await h.t(1000);
  assert.deepEqual(h.tel().gl, [0]);
});

test('FireGuard otomatis: siaga -> belok ke api -> semprot -> jeda -> siaga', async () => {
  const h = mk(binFG);
  await fgBoot(h);

  h.analog(FG.FL[0], 500);             // api lemah di sisi kiri
  await h.t(600);
  assert.equal(h.tel().st, 'turn');
  assert.deepEqual(h.tel().fs, [1, 0, 0]);
  const m = await fgMotors(h);
  assert.deepEqual(m, { l: -150, r: 150 }, 'berputar ke kiri di tempat');

  h.analog(FG.FL[0], 300); h.analog(FG.FL[1], 300);   // api kuat
  await h.t(400);
  assert.equal(h.tel().st, 'spray');
  assert.equal(h.tel().p, 1);
  assert.equal(await h.q('QP', FG.PUMP), 1, 'pin pompa aktif');
  assert.deepEqual(await fgMotors(h), { l: 0, r: 0 }, 'berhenti saat menyemprot');

  const angles = new Set();
  for (let i = 0; i < 12; i++) { await h.t(150); angles.add(await h.q('QS', FG.NOZ)); }
  assert.ok(Math.max(...angles) - Math.min(...angles) >= 20, `nozzle harus mengayun, sudut teramati: ${[...angles]}`);

  h.analog(FG.FL[0], 950); h.analog(FG.FL[1], 950);   // api padam
  await h.t(2800);
  assert.equal(h.tel().st, 'rest');
  assert.equal(await h.q('QP', FG.PUMP), 0, 'pompa mati setelah api padam');
  await h.t(3000);
  assert.equal(h.tel().st, 'idle');
});

test('FireGuard otomatis: pompa dibatasi 15 detik lalu jeda, lanjut lagi kalau api masih ada', async () => {
  const h = mk(binFG);
  await fgBoot(h);
  h.analog(FG.FL[0], 300); h.analog(FG.FL[1], 300);
  await h.t(1000);
  assert.equal(h.tel().st, 'spray');
  await h.t(13500);                      // ~14 detik sejak mulai menyemprot
  assert.equal(h.tel().st, 'spray', 'belum 15 detik');
  await h.t(2500);                       // ~16 detik
  assert.equal(h.tel().st, 'rest', 'melewati batas 15 detik harus jeda');
  assert.equal(await h.q('QP', FG.PUMP), 0);
  await h.t(3500);
  assert.equal(h.tel().st, 'spray', 'api masih ada -> lanjut menyemprot');
});

test('FireGuard 3 sensor: api di depan -> maju lurus, api pindah ke kanan -> berputar ke kanan', async () => {
  const h = mk(binFG);
  await fgBoot(h);
  h.analog(FG.FL[1], 550);             // hanya sensor Depan (A1) melihat api
  await h.t(1500);
  assert.equal(h.tel().st, 'approach');
  assert.deepEqual(await fgMotors(h), { l: 140, r: 140 });
  h.analog(FG.FL[1], 950); h.analog(FG.FL[2], 550);   // api sekarang hanya terlihat sensor Kanan (A2)
  await h.t(600);
  assert.equal(h.tel().st, 'turn');
  assert.deepEqual(await fgMotors(h), { l: 150, r: -150 }, 'berputar ke kanan di tempat');
});

test('FireGuard varian 2 sensor api + 2 MQ-2 + baterai: info menyesuaikan, A1 menjadi sensor Kanan', async () => {
  const h = mk(binFGv);
  await fgBoot(h);
  const info = h.infos[0];
  assert.deepEqual(info.flame, ['Kiri', 'Kanan']);
  assert.deepEqual(info.flamePins, ['A0', 'A1']);
  assert.deepEqual(info.gas, ['MQ-2 #1', 'MQ-2 #2']);
  assert.equal(h.tel().fl.length, 2);
  assert.equal(h.tel().gs.length, 2);
  assert.ok('bat' in h.tel());
  assert.ok(h.notes.some((l) => /\(2 sensor api, 2 MQ-2, servo nozzle\)/.test(l)), h.notes.join('\n'));
  h.analog(FG.FL[1], 550);
  await h.t(1500);
  assert.equal(h.tel().st, 'turn');
  assert.deepEqual(await fgMotors(h), { l: 150, r: -150 }, 'api di A1 (Kanan) -> berputar ke kanan');
});

test('FireGuard bawaan (robot tim): 2 sensor api, 2 MQ-2, 4 sel seri, relay sesuai PUMP_ACTIVE_HIGH', async () => {
  const h = mk(binFG4);
  await fgBoot(h);
  assert.deepEqual(h.infos[0].flame, ['Kiri', 'Kanan']);
  assert.deepEqual(h.infos[0].gas, ['MQ-2 #1', 'MQ-2 #2']);
  assert.ok(h.notes.some((l) => /\(2 sensor api, 2 MQ-2, tanpa servo\), mode MANUAL/.test(l)), h.notes.join('\n'));
  assert.equal(h.tel().m, 'M', 'menyala dalam mode manual: robot diam sampai diperintah');
  assert.equal(h.tel().st, 'manual');
  assert.deepEqual(await fgMotors(h), { l: 0, r: 0 });
  assert.equal(await h.q('QP', FG.PUMP), FG_PUMP_OFF, 'pompa mati sejak boot');
  assert.equal(h.infos[0].noz, undefined, 'tanpa servo: info tidak memuat noz, dashboard menyembunyikan slider nozzle');
  assert.equal(h.tel().na, undefined);

  await h.send('MODE M');
  await h.send('SPD 255');
  await h.send('DRV 0 100'); await h.t(50);
  assert.deepEqual(await fgMotors(h), { l: 127, r: 127 }, 'PWM 255 dibagi dua untuk 4 sel');
  await h.send('DRV 0 100'); await h.t(250);
  assert.equal(h.tel().sp, 255, 'telemetri tetap memakai skala 0..255');

  await h.send('PUMP 1'); await h.t(50);
  assert.equal(await h.q('QP', FG.PUMP), FG_PUMP_ON, 'pompa menyala');
  await h.t(800);
  assert.equal(await h.q('QP', FG.PUMP), FG_PUMP_OFF, 'dead-man mematikan pompa lagi');

  await h.send('MODE A'); await h.t(50);
  h.analog(FG.FL[1], 550);              // api di sensor Kanan (A1)
  await h.t(1500);
  assert.equal(h.tel().st, 'turn');
  assert.deepEqual(await fgMotors(h), { l: 75, r: -75 }, 'AUTO_TURN_PWM 150 dibagi dua');
});

test('FireGuard tanpa servo (robot tim): robot berputar sampai api di depan baru menyemprot, dan membetulkan arah saat menyemprot', async () => {
  const h = mk(binFG4);
  await fgBoot(h);
  await h.send('MODE A'); await h.t(50);

  h.analog(FG.FL[1], 300);                       // api besar, tapi hanya terlihat sensor Kanan (di samping)
  await h.t(1200);
  assert.equal(h.tel().st, 'turn', 'api di samping: belum menyemprot, robot diputar dulu');
  assert.equal(h.tel().p, 0);
  assert.equal(await h.q('QP', FG.PUMP), FG_PUMP_OFF, 'pompa tetap mati');
  assert.deepEqual(await fgMotors(h), { l: 75, r: -75 }, 'berputar ke kanan di tempat');

  h.analog(FG.FL[0], 300);                       // setelah berputar, api terlihat sama kuat di kiri & kanan
  await h.t(400);
  assert.equal(h.tel().st, 'spray');
  assert.equal(await h.q('QP', FG.PUMP), FG_PUMP_ON, 'api tepat di depan: pompa menyala');
  assert.deepEqual(await fgMotors(h), { l: 0, r: 0 }, 'diam saat api lurus di depan');

  h.analog(FG.FL[0], 600); h.analog(FG.FL[1], 200);   // api bergeser ke kanan saat menyemprot
  await h.t(600);
  assert.equal(h.tel().st, 'spray', 'tetap menyemprot');
  assert.equal(await h.q('QP', FG.PUMP), FG_PUMP_ON);
  assert.deepEqual(await fgMotors(h), { l: 75, r: -75 }, 'badan robot dibetulkan ke kanan');

  h.analog(FG.FL[0], 200);                       // lurus lagi
  await h.t(400);
  assert.deepEqual(await fgMotors(h), { l: 0, r: 0 });

  h.analog(FG.FL[0], 950); h.analog(FG.FL[1], 950);   // padam
  await h.t(2800);
  assert.equal(h.tel().st, 'rest');
  assert.equal(await h.q('QP', FG.PUMP), FG_PUMP_OFF, 'pompa mati setelah api padam');
  assert.deepEqual(await fgMotors(h), { l: 0, r: 0 });

  await h.send('MODE M');
  await h.send('NOZ 120'); await h.t(50);
  assert.ok(h.notes.some((l) => /tanpa servo nozzle \(USE_NOZZLE 0\)/.test(l)), h.notes.join('\n'));
  await h.send('HELP'); await h.t(50);
  assert.ok(!h.notes.some((l) => /NOZ 40/.test(l)), 'HELP tidak menawarkan NOZ');
});

test('FireGuard tanpa servo: batas 15 detik pompa tetap berlaku walaupun robot terus membetulkan arah', async () => {
  const h = mk(binFG4);
  await fgBoot(h);
  await h.send('MODE A'); await h.t(50);
  h.analog(FG.FL[0], 300); h.analog(FG.FL[1], 300);
  await h.t(1000);
  assert.equal(h.tel().st, 'spray');
  for (let i = 0; i < 14; i++) {                 // api bergeser kiri-kanan terus
    h.analog(FG.FL[0], i % 2 ? 200 : 600); h.analog(FG.FL[1], i % 2 ? 600 : 200);
    await h.t(1000);
  }
  await h.t(1500);
  assert.equal(h.tel().st, 'rest', 'berhenti setelah PUMP_MAX_ON_MS');
  assert.equal(await h.q('QP', FG.PUMP), FG_PUMP_OFF, 'pompa mati');
  assert.deepEqual(await fgMotors(h), { l: 0, r: 0 }, 'roda berhenti saat jeda');
});

test('FireGuard: kabel AO sensor yang lepas dideteksi, diabaikan di mode otomatis, dan dilaporkan (fe/ge)', async () => {
  const h = mk(binFGv);                       // mode otomatis saat menyala, 2 sensor api, 2 MQ-2
  await fgBoot(h);
  await h.t(1500);
  assert.deepEqual(h.tel().fe, [0, 0], 'sensor yang tersambung tidak boleh dianggap lepas');
  assert.deepEqual(h.tel().ge, [0, 0]);

  // kabel AO sensor api kanan lepas: pin mengambang, sisa muatannya seperti "api sangat dekat"
  await h.float(FG.FL[1]);
  await h.t(2500);
  assert.deepEqual(h.tel().fe, [0, 1]);
  assert.equal(h.tel().fs[1], 0, 'sensor yang lepas tidak boleh memicu tanda api');
  assert.equal(h.tel().st, 'idle', 'robot tidak bergerak karena sensor yang lepas');
  assert.deepEqual(await fgMotors(h), { l: 0, r: 0 });
  assert.equal(await h.q('QP', FG.PUMP), FG_PUMP_OFF, 'pompa tetap mati');

  // sensor kiri tetap bekerja normal
  h.analog(FG.FL[0], 300);
  await h.t(1500);
  assert.ok(['turn', 'spray', 'approach'].includes(h.tel().st), `sensor yang masih tersambung tetap dipakai (st=${h.tel().st})`);
  h.analog(FG.FL[0], 950);
  await h.t(6000);

  // kabel MQ-2 #2 lepas: tidak memicu alarm gas
  await h.t(16000);                           // lewat masa pemanasan
  await h.float(FG.GAS[1]);
  await h.t(2500);
  assert.deepEqual(h.tel().ge, [0, 1]);
  assert.deepEqual(h.tel().gl, [0, 0]);

  // kabel dipasang lagi: status kembali normal
  await h.float(FG.FL[1], false);
  await h.float(FG.GAS[1], false);
  await h.t(3000);
  assert.deepEqual(h.tel().fe, [0, 0]);
  assert.deepEqual(h.tel().ge, [0, 0]);
  assert.equal(await h.q('QM', FG.FL[1]), 0, 'pin sensor dikembalikan ke INPUT setelah dicek');
});

test('FireGuard: CFG mengganti ambang api dan PWM otomatis saat berjalan, nilai yang salah ditolak', async () => {
  const h = mk(binFG4);
  await fgBoot(h);
  const info0 = h.infos[0];
  assert.equal(info0.cfg, 1, 'info memberi tahu ESP bahwa CFG didukung');
  assert.deepEqual(info0.spd, { turn: 150, fwd: 140 });

  await h.send('CFG F 600 300');
  let info = h.infos[h.infos.length - 1];
  assert.deepEqual(info.th, { fw: 600, fd: 300, gw: 350, gd: 550 }, 'info dikirim ulang dengan ambang baru');

  h.analog(FG.FL[1], 650);              // Kanan: 650 di atas ambang waspada baru (600)
  await h.send('MODE A');
  await h.t(1500);
  assert.equal(h.tel().st, 'idle', 'dengan ambang 600, nilai 650 belum dianggap api');

  await h.send('cfg f 700 400');        // huruf kecil juga diterima
  await h.t(1000);
  assert.equal(h.tel().st, 'turn', 'dengan ambang 700, nilai 650 sudah waspada');
  assert.deepEqual(await fgMotors(h), { l: 75, r: -75 }, 'PWM putar bawaan 150, dibagi dua untuk 4 sel');

  await h.send('CFG A 200 140');
  await h.t(50);
  assert.deepEqual(await fgMotors(h), { l: 100, r: -100 }, 'PWM putar baru 200, dibagi dua untuk 4 sel');
  assert.deepEqual(h.infos[h.infos.length - 1].spd, { turn: 200, fwd: 140 });

  const before = h.infos.length;
  await h.send('CFG F 300 600');        // waspada harus lebih besar dari bahaya
  await h.send('CFG G 600 500');        // gas: waspada harus lebih kecil dari bahaya
  await h.send('CFG A 300 100');        // PWM maksimal 255
  await h.send('CFG X 1 2');
  assert.equal(h.infos.length, before, 'CFG yang salah tidak mengubah apa pun');
  assert.ok(h.notes.some((l) => l.startsWith('# CFG ditolak')), h.notes.join('\n'));
  assert.deepEqual(h.infos[h.infos.length - 1].th, { fw: 700, fd: 400, gw: 350, gd: 550 });
});

test('FireGuard: pembagi 10k+10k ditolak saat BAT_CELLS 4, karena A5 bisa lebih dari 5 V', () => {
  const sketch = 'firmware/fireguard_uno/fireguard_uno.ino';
  const fourCells = [                   // bawaan sudah BAT_CELLS 4
    ['#define HAS_BATTERY_SENSE 0', '#define HAS_BATTERY_SENSE 1'],
  ];
  assert.throws(() => variant('fireguard_4s_divider_bad', sketch, fourCells));
  assert.doesNotThrow(() => variant('fireguard_4s_divider_ok', sketch, [
    ...fourCells, ['#define BAT_DIVIDER_X100 200', '#define BAT_DIVIDER_X100 400'],
  ]));
});

test('FireGuard manual: DRV, batas kecepatan, dead-man, pompa, nozzle, STOP', async () => {
  const h = mk(binFG);
  await fgBoot(h);
  await h.send('MODE M');
  await h.t(50);
  assert.equal(h.tel().m, 'M');
  assert.equal(h.tel().st, 'manual');

  await h.send('DRV 0 100');
  await h.t(100);
  assert.deepEqual(await fgMotors(h), { l: 160, r: 160 }, 'maju penuh = batas kecepatan bawaan 160');
  await h.send('DRV 0 100'); await h.t(250);        // tunggu telemetri berikutnya (DRV terus diperbarui seperti dashboard)
  assert.equal(h.tel().sp, 160);

  await h.t(800);                       // tidak ada DRV baru
  assert.deepEqual(await fgMotors(h), { l: 0, r: 0 }, 'dead-man harus menghentikan motor');

  await h.send('SPD 100');
  await h.send('DRV 0 100'); await h.t(50);
  assert.deepEqual(await fgMotors(h), { l: 100, r: 100 });
  await h.send('DRV 100 0'); await h.t(50);
  assert.deepEqual(await fgMotors(h), { l: 100, r: -100 }, 'belok kanan di tempat');
  await h.send('DRV -100 0'); await h.t(50);
  assert.deepEqual(await fgMotors(h), { l: -100, r: 100 }, 'belok kiri di tempat');
  await h.send('DRV 0 -100'); await h.t(50);
  assert.deepEqual(await fgMotors(h), { l: -100, r: -100 }, 'mundur');
  await h.send('DRV 999 999'); await h.t(50);
  const clamp = await fgMotors(h);
  assert.ok(Math.abs(clamp.l) <= 255 && Math.abs(clamp.r) <= 255);

  // pompa: tahan-tekan dengan dead-man
  for (let i = 0; i < 5; i++) { await h.send('PUMP 1'); await h.t(200); }
  assert.equal(await h.q('QP', FG.PUMP), 1);
  assert.equal(h.tel().p, 1);
  await h.t(800);
  assert.equal(await h.q('QP', FG.PUMP), 0, 'pompa mati sendiri kalau perintah berhenti');
  await h.send('PUMP 1'); await h.t(50);
  await h.send('PUMP 0'); await h.t(50);
  assert.equal(await h.q('QP', FG.PUMP), 0);

  // nozzle
  await h.send('NOZ 120'); await h.t(400);
  assert.equal(await h.q('QS', FG.NOZ), 120);
  await h.send('NOZ 999'); await h.t(600);
  assert.equal(await h.q('QS', FG.NOZ), 140, 'dibatasi NOZ_MAX');
  await h.send('NOZ -5'); await h.t(900);
  assert.equal(await h.q('QS', FG.NOZ), 40, 'dibatasi NOZ_MIN');

  // STOP
  await h.send('DRV 0 100'); await h.send('PUMP 1'); await h.t(50);
  await h.send('STOP'); await h.t(50);
  assert.deepEqual(await fgMotors(h), { l: 0, r: 0 });
  assert.equal(await h.q('QP', FG.PUMP), 0);
  assert.equal(h.tel().m, 'M');
});

test('FireGuard: di mode otomatis DRV/PUMP/NOZ diabaikan; baris rusak/kepanjangan tidak merusak apa pun', async () => {
  const h = mk(binFG);
  await fgBoot(h);
  await h.send('DRV 0 100'); await h.send('PUMP 1'); await h.send('NOZ 130'); await h.t(100);
  assert.deepEqual(await fgMotors(h), { l: 0, r: 0 });
  assert.equal(await h.q('QP', FG.PUMP), 0);
  assert.equal(await h.q('QS', FG.NOZ), 90);

  await h.send('X'.repeat(80));          // kepanjangan
  await h.send('FOO 1 2 3');
  await h.send('MODE');                  // argumen kurang
  await h.send('DRV 5');                 // argumen kurang
  await h.send('');
  const r = await h.send('GET');
  assert.equal(r.filter((o) => o.t === 'tel').length, 1, 'masih merespons setelah input sampah');
  assert.equal(h.tel().m, 'A');
});

test('FireGuard: telemetri datang ~4x per detik', async () => {
  const h = mk(binFG);
  await fgBoot(h);
  const before = h.tels.length;
  await h.t(2000);
  const n = h.tels.length - before;
  assert.ok(n >= 7 && n <= 9, `diharapkan ~8 telemetri per 2 detik, dapat ${n}`);
});

// ====================================================================
//  EcoBot (robot penyapu)
// ====================================================================
const EB = { ENA: 5, ENB: 6, IN1: 7, IN2: 8, IN3: 9, IN4: 10, BRUSH: 3, LIFT: 11,
  E: { depan: 14, kidepan: 15, kadepan: 16, kiri: 17, kanan: 18, wadah: 13 } };

async function ebMotors(h) {
  const side = async (a, b, en) => {
    const pa = await h.q('QP', a), pb = await h.q('QP', b), pw = await h.q('QW', en);
    if (pa && !pb) return pw;
    if (!pa && pb) return -pw;
    return 0;
  };
  return { l: await side(EB.IN1, EB.IN2, EB.ENA), r: await side(EB.IN3, EB.IN4, EB.ENB) };
}
const brushPwm = (h) => h.q('QW', EB.BRUSH);
const liftAngle = (h) => h.q('QS', EB.LIFT);

async function ebBoot(h, dists = {}, bin = 20) {
  const d = Object.assign({ depan: 0, kidepan: 0, kadepan: 0, kiri: 0, kanan: 0, wadah: bin }, dists);
  for (const [k, cm] of Object.entries(d)) await h.echo(EB.E[k], cm);
  await h.init();
  await h.t(1500);
}

test('EcoBot sapu: info & telemetri JSON valid, urutan sensor benar, posisi istirahat saat menyala', async () => {
  const h = mk(binEB);
  await ebBoot(h, { depan: 50, kidepan: 120, kiri: 9, kanan: 25, wadah: 12 });
  const info = h.infos[0];
  assert.equal(info.robot, 'ecobot');
  assert.equal(info.kind, 'sweeper');
  assert.equal(info.fw, '2.2.0');
  assert.deepEqual(info.us, ['Depan', 'Kiri-depan', 'Kanan-depan', 'Kiri', 'Kanan', 'Wadah']);
  assert.deepEqual(info.pins, ['A0', 'A1', 'A2', 'A3', 'A4', 'D13']);
  assert.deepEqual(info.th, { det: 50, near: 20, side: 10, binE: 20, binF: 4, obst: 22, diag: 18 });
  assert.deepEqual(info.lift, { up: 80, down: 20, on: 1 });
  assert.deepEqual(info.brush, { ctrl: 1, pwm: 1, min: 35, auto: 70 });
  assert.deepEqual(info.spd, { turn: 130, fwd: 110 });
  assert.equal(info.cfg, 1);

  await h.t(2500);
  const t = h.tel();
  assert.equal(t.m, 'M');
  assert.equal(t.st, 'manual');
  assert.deepEqual(t.d, [50, 120, -1, 9, 25, 12], 'jarak tiap sensor, -1 = tidak ada pantulan');
  assert.deepEqual(t.l, [1, 0, 0, 2, 1, 0], 'level: 1 terdeteksi (<= 50), 2 dekat (samping <= 10)');
  assert.deepEqual(t.ue, [0, 0, 0, 0, 0, 0], 'semua sensor tersambung');
  assert.ok(Math.abs(t.bin - 50) <= 2, `wadah harus sekitar 50%, dapat ${t.bin}`);
  assert.equal(t.br, 0); assert.equal(t.bt, 0);
  assert.equal(t.lf, 1, 'sapu terangkat saat menyala');
  assert.equal(t.la, 80);
  assert.equal(t.sw, 0);
  assert.ok(!('bat' in t));
  assert.equal(await brushPwm(h), 0, 'motor sapu mati saat menyala');
  assert.equal(await liftAngle(h), 80);
});

test('EcoBot sapu: kapasitas wadah dihitung dari jarak (kosong 0%, penuh 100%)', async () => {
  const h = mk(binEB);
  await ebBoot(h, {}, 20);
  await h.t(3000);
  assert.ok(h.tel().bin <= 2, `kosong, dapat ${h.tel().bin}`);
  await h.echo(EB.E.wadah, 4);
  await h.t(4000);
  assert.ok(h.tel().bin >= 98, `penuh, dapat ${h.tel().bin}`);
  await h.echo(EB.E.wadah, 8);
  await h.t(4000);
  assert.ok(Math.abs(h.tel().bin - 75) <= 3, `sekitar 75%, dapat ${h.tel().bin}`);
});

test('EcoBot sapu manual: motor sapu naik pelan (soft-start), batas minimum, mati seketika, lama menyapu dihitung', async () => {
  const h = mk(binEB);
  await ebBoot(h);
  await h.send('BRUSH 100');
  await h.t(60);
  const mid = await brushPwm(h);
  assert.ok(mid > 0 && mid < 255, `kecepatan sapu harus naik bertahap, bukan lompat (PWM sementara ${mid})`);
  await h.t(800);
  assert.equal(await brushPwm(h), 255);
  await h.t(250);
  assert.equal(h.tel().br, 100);
  assert.equal(h.tel().bt, 100);

  await h.send('BRUSH 20'); await h.t(60);
  assert.equal(await brushPwm(h), Math.floor(35 * 255 / 100), 'di bawah batas minimum dinaikkan ke 35%');
  await h.send('BRUSH 60'); await h.t(300);
  assert.equal(await brushPwm(h), Math.floor(60 * 255 / 100));

  await h.t(2500);
  await h.send('BRUSH 0'); await h.t(30);
  assert.equal(await brushPwm(h), 0, 'mati langsung, tanpa menunggu');
  await h.t(250);
  assert.ok(h.tel().sw >= 3, `lama menyapu dicatat, dapat ${h.tel().sw} detik`);
  const sw = h.tel().sw;
  await h.t(2000);
  assert.equal(h.tel().sw, sw, 'saat sapu mati, hitungan tidak bertambah');
});

test('EcoBot sapu manual: servo pengangkat turun & naik bertahap', async () => {
  const h = mk(binEB);
  await ebBoot(h);
  await h.send('LIFT 0'); await h.t(60);
  const mid = await liftAngle(h);
  assert.ok(mid < 80 && mid > 20, `servo bergerak bertahap (sudut sementara ${mid})`);
  await h.t(600);
  assert.equal(await liftAngle(h), 20);
  await h.t(250);
  assert.equal(h.tel().lf, 0);
  assert.equal(h.tel().la, 20);
  await h.send('LIFT 1'); await h.t(700);
  assert.equal(await liftAngle(h), 80);
});

test('EcoBot rancangan lengkap: sapu lewat relay aktif-LOW hanya nyala/mati, 4 sel seri membagi dua PWM roda', async () => {
  const h = mk(binEBt);
  await ebBoot(h);
  assert.equal(h.infos[0].fw, '2.2.0');
  assert.deepEqual(h.infos[0].brush, { ctrl: 1, pwm: 0, min: 35, auto: 70 });
  assert.equal(await h.q('QP', EB.BRUSH), 1, 'relay aktif LOW: HIGH = mati saat menyala');
  await h.send('BRUSH 50'); await h.t(60);
  assert.equal(await h.q('QP', EB.BRUSH), 0, 'LOW = sapu menyala');
  await h.send('BRUSH 0'); await h.t(60);
  assert.equal(await h.q('QP', EB.BRUSH), 1);
  assert.equal(await brushPwm(h), 0, 'mode relay tidak memakai PWM');

  await h.send('SPD 255');
  await h.send('DRV 0 100'); await h.t(20);
  assert.deepEqual(await ebMotors(h), { l: 127, r: 127 }, '255 skala 2 sel -> 127 di baterai 4 sel');
  await h.t(260);
  assert.equal(h.tel().sp, 255, 'telemetri tetap memakai skala 2 sel');
  await h.t(700);
  assert.deepEqual(await ebMotors(h), { l: 0, r: 0 }, 'dead-man');

  await h.send('MODE A'); await h.t(1200);
  assert.equal(h.tel().st, 'sweep');
  assert.equal(await h.q('QP', EB.BRUSH), 0, 'mode otomatis menyalakan sapu (relay LOW)');
  assert.deepEqual(await ebMotors(h), { l: 55, r: 55 }, 'SWEEP_PWM 110 -> 55');
  assert.deepEqual(h.tel().ue, [0, 0, 0, 0, 0, 0]);
});

test('EcoBot: kabel Echo lepas dan sensor yang tidak menjawab dideteksi (ue), mode otomatis berhenti sampai tersambung lagi', async () => {
  const h = mk(binEBt);
  await ebBoot(h, { depan: 0, kidepan: 0, kadepan: 0, kiri: 0, kanan: 0 });
  await h.t(1500);
  assert.deepEqual(h.tel().ue, [0, 0, 0, 0, 0, 0], 'ruangan kosong (tidak ada pantulan) bukan berarti kabel lepas');

  let n = h.notes.length;
  await h.float(EB.E.depan);                        // kabel Echo sensor Depan dicabut
  await h.t(1500);
  assert.deepEqual(h.tel().ue, [1, 0, 0, 0, 0, 0]);
  assert.equal(h.tel().d[0], -1);
  assert.ok(notesSince(h, n).some((l) => /^# Sensor Depan: pin Echo HIGH terus\. Kabel Echo lepas\?/.test(l)), notesSince(h, n).join('\n'));

  await h.send('MODE A'); await h.t(800);
  assert.equal(h.tel().st, 'sensor', 'robot buta ke depan: tidak boleh jalan');
  assert.deepEqual(await ebMotors(h), { l: 0, r: 0 });
  assert.equal(await h.q('QP', EB.BRUSH), 1, 'sapu mati');
  assert.equal(h.tel().lf, 1, 'sapu terangkat');

  n = h.notes.length;
  await h.float(EB.E.depan, false);                 // dipasang lagi
  await h.t(1500);
  assert.deepEqual(h.tel().ue, [0, 0, 0, 0, 0, 0]);
  assert.ok(notesSince(h, n).some((l) => /^# Sensor Depan tersambung lagi/.test(l)));
  assert.equal(h.tel().st, 'sweep', 'lanjut menyapu');

  n = h.notes.length;
  await h.dead(EB.E.kanan);                         // sensor samping tanpa daya
  await h.t(1500);
  assert.deepEqual(h.tel().ue, [0, 0, 0, 0, 2, 0]);
  assert.ok(notesSince(h, n).some((l) => /^# Sensor Kanan tidak menjawab\. Cek kabel VCC, GND, dan Trig/.test(l)), notesSince(h, n).join('\n'));
  assert.equal(h.tel().st, 'sweep', 'sensor samping saja: tetap menyapu, hanya dilaporkan');

  await h.dead(EB.E.kidepan);                       // sensor serong depan tidak menjawab
  await h.t(1500);
  assert.deepEqual(h.tel().ue, [0, 2, 0, 0, 2, 0]);
  assert.equal(h.tel().st, 'sensor');
  assert.deepEqual(await ebMotors(h), { l: 0, r: 0 });

  await h.send('MODE M'); await h.t(100);
  await h.send('DRV 0 60'); await h.t(20);
  assert.notDeepEqual(await ebMotors(h), { l: 0, r: 0 }, 'mode manual tetap bisa dikendalikan');
});

test('EcoBot: CFG mengganti jarak menghindar dan PWM otomatis saat berjalan, nilai yang salah ditolak', async () => {
  const h = mk(binEB);
  await ebBoot(h, { depan: 26 });
  await h.send('MODE A'); await h.t(1500);
  assert.equal(h.tel().st, 'sweep', 'benda 26 cm masih lebih jauh dari OBST_CM 22');
  assert.deepEqual(await ebMotors(h), { l: 110, r: 110 });

  let n = h.infos.length;
  await h.send('CFG A 150 120'); await h.t(100);
  assert.deepEqual(h.infos[n].spd, { turn: 150, fwd: 120 }, 'Uno membalas dengan info berisi nilai baru');
  assert.deepEqual(await ebMotors(h), { l: 120, r: 120 });

  n = h.infos.length;
  await h.send('cfg d 30 20'); await h.t(100);
  assert.equal(h.infos[n].th.obst, 30);
  assert.equal(h.infos[n].th.diag, 20);
  await h.t(100);
  assert.equal(h.tel().st, 'avoid', 'sekarang 26 cm sudah dianggap rintangan');

  n = h.infos.length;
  const nn = h.notes.length;
  for (const bad of ['CFG D 3 20', 'CFG D 30 101', 'CFG A 300 100', 'CFG A -1 100']) { await h.send(bad); await h.t(2100); }
  assert.equal(h.infos.length, n, 'nilai yang salah tidak mengubah apa pun');
  assert.ok(notesSince(h, nn).some((l) => /^# CFG ditolak: jarak 5\.\.100 cm, PWM 0\.\.255/.test(l)), notesSince(h, nn).join('\n'));
  await h.send('CFG X 1 2'); await h.t(50);
  assert.ok(h.notes.some((l) => /^# Format: CFG D 22 18/.test(l)));
});

test('EcoBot: pembagi 10k+10k ditolak saat BAT_CELLS 4, karena A5 bisa lebih dari 5 V', () => {
  const sketch = 'firmware/ecobot_uno/ecobot_uno.ino';
  assert.throws(() => variant('ecobot_4s_divider_bad', sketch, [['#define HAS_BATTERY_SENSE 0', '#define HAS_BATTERY_SENSE 1']]));
  assert.doesNotThrow(() => variant('ecobot_4s_divider_ok', sketch, [
    ['#define HAS_BATTERY_SENSE 0', '#define HAS_BATTERY_SENSE 1'],
    ['#define BAT_DIVIDER_X100 200', '#define BAT_DIVIDER_X100 400'],
  ]));
});

test('EcoBot sapu manual: DRV, dead-man, dan pengaman tabrakan depan (termasuk serong)', async () => {
  const h = mk(binEB);
  await ebBoot(h, { depan: 100 });
  await h.send('DRV 0 100'); await h.t(100);
  assert.deepEqual(await ebMotors(h), { l: 160, r: 160 });
  await h.t(800);
  assert.deepEqual(await ebMotors(h), { l: 0, r: 0 }, 'dead-man');

  await h.echo(EB.E.depan, 4);
  await h.t(1500);
  await h.send('DRV 0 100'); await h.t(100);
  assert.deepEqual(await ebMotors(h), { l: 0, r: 0 }, 'maju diblokir: ada benda 4 cm di depan');
  await h.send('DRV 100 0'); await h.t(100);
  assert.deepEqual(await ebMotors(h), { l: 160, r: -160 }, 'berputar di tempat tetap boleh');
  await h.send('DRV 0 -100'); await h.t(100);
  assert.deepEqual(await ebMotors(h), { l: -160, r: -160 }, 'mundur boleh');

  await h.echo(EB.E.depan, 0);
  await h.echo(EB.E.kadepan, 5);
  await h.t(1500);
  await h.send('DRV 0 100'); await h.t(100);
  assert.deepEqual(await ebMotors(h), { l: 0, r: 0 }, 'maju diblokir: ada benda 5 cm di serong kanan depan');
});

test('EcoBot sederhana: sensor yang tidak dipasang (US_ON 0) tidak dianggap lepas, mode otomatis tetap menyapu; SWAP_SIDES menukar channel', async () => {
  const h = mk(binEBs);
  await ebBoot(h, { depan: 0 });
  for (const k of ['kidepan', 'kadepan', 'kiri', 'kanan', 'wadah']) await h.float(EB.E[k]);   // pin Echo kosong
  await h.t(2500);
  assert.deepEqual(h.infos[0].usOn, [1, 0, 0, 0, 0, 0]);
  assert.deepEqual(h.tel().ue, [0, 0, 0, 0, 0, 0], 'sensor yang tidak dipasang bukan "kabel lepas"');
  assert.deepEqual(h.tel().d, [-1, -1, -1, -1, -1, -1]);
  assert.ok(!h.notes.some((l) => /Kabel Echo lepas/.test(l)), h.notes.join('\n'));

  await h.send('MODE M');
  await h.send('DRV 60 0'); await h.t(50);
  const m = await ebMotors(h);                    // channel A (pin IN1/IN2/ENA) sekarang = roda kanan
  assert.ok(m.l < 0 && m.r > 0, `putar kanan: channel A mundur, channel B maju (${JSON.stringify(m)})`);
  await h.send('STOP'); await h.t(50);

  await h.send('MODE A'); await h.t(1500);
  assert.equal(h.tel().st, 'sweep', 'tetap menyapu dengan sensor Depan saja');
  await h.echo(EB.E.depan, 15);                   // rintangan di depan
  await h.t(800);
  assert.equal(h.tel().st, 'avoid');
});

test('EcoBot bawaan (robot tim): 3 sensor depan, Trig Kanan-depan di D3, sapu langsung ke 5 V, tanpa servo', async () => {
  const h = mk(binEBd);
  await ebBoot(h, { depan: 0, kidepan: 0, kadepan: 0 });
  for (const k of ['kiri', 'kanan', 'wadah']) await h.float(EB.E[k]);
  await h.t(2500);
  const info = h.infos[0];
  assert.deepEqual(info.usOn, [1, 1, 1, 0, 0, 0]);
  assert.equal(info.brush.ctrl, 0, 'dashboard menyembunyikan tombol sapu');
  assert.equal(info.brush.pwm, 0);
  assert.equal(info.lift.on, 0, 'dashboard menyembunyikan tombol angkat sapu');
  assert.deepEqual(h.tel().ue, [0, 0, 0, 0, 0, 0]);
  assert.equal(await h.q('QM', 3), 1, 'D3 = Trig sensor Kanan-depan (OUTPUT)');
  assert.equal(await h.q('QP', 3), 0, 'D3 tidak ditahan HIGH oleh kode sapu');

  await h.echo(EB.E.kadepan, 30); await h.t(600);
  assert.equal(h.tel().d[2], 30, 'sensor Kanan-depan (Trig D3) mengukur');

  await h.send('BRUSH 70'); await h.t(100);
  assert.equal(await h.q('QP', 3), 0, 'perintah sapu tidak menyentuh D3');
  await h.send('MODE A'); await h.t(300);
  assert.equal(h.tel().st, 'sweep', 'tanpa servo: langsung menyapu, tidak menunggu sapu turun');
  assert.deepEqual(await ebMotors(h), { l: 55, r: 55 }, 'maju pelan (SWEEP_PWM 110 dibagi dua untuk 4 sel)');
});

test('EcoBot sapu otomatis: sapu turun dulu, baru berputar, lalu maju pelan', async () => {
  const h = mk(binEB);
  await ebBoot(h);
  await h.send('MODE A'); await h.t(60);
  assert.equal(h.tel().m, 'A');
  assert.equal(await brushPwm(h), 0, 'sapu belum berputar selama masih turun');
  await h.t(1200);
  assert.equal(await liftAngle(h), 20, 'sapu turun ke lantai');
  assert.equal(await brushPwm(h), Math.floor(70 * 255 / 100), 'sapu berputar 70% di mode otomatis');
  assert.deepEqual(await ebMotors(h), { l: 110, r: 110 }, 'maju pelan saat menyapu');
  assert.equal(h.tel().st, 'sweep');
  assert.equal(h.tel().lf, 0);
});

test('EcoBot sapu otomatis: rintangan di depan -> sapu berhenti & terangkat, mundur, putar ke sisi yang lega, lanjut menyapu', async () => {
  const h = mk(binEB);
  await ebBoot(h, { kiri: 25, kidepan: 30 });           // sisi kiri sempit, kanan lega
  await h.send('MODE A'); await h.t(1500);
  assert.equal(h.tel().st, 'sweep');

  await h.echo(EB.E.depan, 15);
  let reversed = false, turnedRight = false, brushOffWhileAvoid = true, sawAvoid = false;
  for (let i = 0; i < 25; i++) {
    await h.t(60);
    const st = h.tel().st;
    const m = await ebMotors(h);
    if (st === 'avoid') {
      sawAvoid = true;
      if (await brushPwm(h) !== 0) brushOffWhileAvoid = false;
    }
    if (m.l < 0 && m.r < 0) reversed = true;
    if (m.l > 0 && m.r < 0) turnedRight = true;
  }
  assert.ok(sawAvoid, 'harus masuk state avoid');
  assert.ok(reversed, 'mundur dulu');
  assert.ok(turnedRight, 'berputar ke kanan (sisi yang lega)');
  assert.ok(brushOffWhileAvoid, 'sapu mati selama menghindar');
  assert.equal(h.tel().lf, 1, 'sapu terangkat saat menghindar');

  await h.echo(EB.E.depan, 0);                           // rintangan sudah tidak di depan
  await h.t(2500);
  assert.equal(h.tel().st, 'sweep');
  assert.equal(await brushPwm(h), Math.floor(70 * 255 / 100), 'sapu berputar lagi');
});

test('EcoBot sapu otomatis: terlalu dekat dinding samping -> menjauh sedikit sambil tetap maju', async () => {
  const h = mk(binEB);
  await ebBoot(h, { kiri: 6 });
  await h.send('MODE A'); await h.t(1200);
  assert.deepEqual(await ebMotors(h), { l: 110, r: 75 }, 'dinding kiri: roda kanan diperlambat (belok kanan)');
  await h.echo(EB.E.kiri, 0); await h.echo(EB.E.kanan, 6);
  await h.t(1200);
  assert.deepEqual(await ebMotors(h), { l: 75, r: 110 }, 'dinding kanan: belok kiri');
});

test('EcoBot sapu otomatis: tanpa rintangan, sesekali belok acak (sapu tetap berputar)', async () => {
  const h = mk(binEB);
  await ebBoot(h);
  await h.send('MODE A');
  let sawTurn = false, brushDuringTurn = true;
  for (let i = 0; i < 60; i++) {
    await h.t(250);
    if (h.tel().st === 'turn') {
      sawTurn = true;
      if (await brushPwm(h) === 0) brushDuringTurn = false;
    }
  }
  assert.ok(sawTurn, 'dalam 15 detik harus ada belok acak');
  assert.ok(brushDuringTurn, 'saat belok acak sapu tetap menyapu');
});

test('EcoBot sapu otomatis: wadah penuh -> berhenti, sapu mati & terangkat; dikosongkan -> lanjut', async () => {
  const h = mk(binEB);
  await ebBoot(h, {}, 4);
  await h.send('MODE A'); await h.t(4500);
  assert.equal(h.tel().st, 'full');
  assert.deepEqual(await ebMotors(h), { l: 0, r: 0 });
  assert.equal(await brushPwm(h), 0);
  assert.equal(await liftAngle(h), 80);
  await h.echo(EB.E.wadah, 20);
  await h.t(5000);
  assert.equal(h.tel().st, 'sweep');
  assert.equal(await brushPwm(h), Math.floor(70 * 255 / 100));
});

test('EcoBot sapu: BRUSH/LIFT diabaikan di mode otomatis; kembali manual = posisi istirahat', async () => {
  const h = mk(binEB);
  await ebBoot(h);
  await h.send('MODE A'); await h.t(1500);
  await h.send('BRUSH 0'); await h.send('LIFT 1'); await h.t(300);
  assert.equal(await brushPwm(h), Math.floor(70 * 255 / 100), 'mode otomatis yang mengatur sapu');
  assert.equal(await liftAngle(h), 20);
  await h.send('MODE M'); await h.t(800);
  assert.equal(await brushPwm(h), 0);
  assert.equal(await liftAngle(h), 80);
  assert.deepEqual(await ebMotors(h), { l: 0, r: 0 });
});

test('EcoBot sapu: STOP menghentikan semua (roda, sapu) dan masuk manual; baris sampah tidak merusak', async () => {
  const h = mk(binEB);
  await ebBoot(h);
  await h.send('MODE A'); await h.t(1500);
  assert.deepEqual(await ebMotors(h), { l: 110, r: 110 });
  await h.send('STOP'); await h.t(50);
  assert.equal(h.tel().m, 'M');
  assert.deepEqual(await ebMotors(h), { l: 0, r: 0 });
  assert.equal(await brushPwm(h), 0);
  await h.send('Z'.repeat(70)); await h.send('???'); await h.send('SPD'); await h.send('BRUSH'); await h.send('LIFT');
  await h.send('CLAW 1'); await h.send('PICK');            // perintah versi capit lama: diabaikan
  const r = await h.send('GET');
  assert.equal(r.filter((o) => o.t === 'tel').length, 1);
  assert.equal(h.tel().st, 'manual');
});

// ====================================================================
//  Uji lewat Serial Monitor (tanpa dashboard)
// ====================================================================
const notesSince = (h, n) => h.notes.slice(n);

test('Serial Monitor: pesan pembuka menyebut versi & mode, baris lain tetap JSON', async () => {
  const fg = mk(binFG);
  await fgBoot(fg);
  assert.ok(fg.notes.some((l) => /^# FireGuard 1\.5\.0 siap \(3 sensor api, 1 MQ-2, servo nozzle\), mode OTOMATIS/.test(l)), fg.notes.join('\n'));
  assert.ok(fg.notes.some((l) => /Ketik MODE M dulu/.test(l)));
  assert.ok(fg.infos.length >= 1 && fg.tels.length >= 1, 'info & telemetri tetap terkirim');
  const eb = mk(binEB);
  await ebBoot(eb);
  assert.ok(eb.notes.some((l) => /^# EcoBot 2\.2\.0 siap, mode MANUAL/.test(l)), eb.notes.join('\n'));
});

test('Serial Monitor: perintah huruf kecil diterima', async () => {
  const h = mk(binFG);
  await fgBoot(h);
  await h.send('mode m'); await h.t(50);
  assert.equal(h.tel().m, 'M');
  await h.send('drv 0 100'); await h.t(50);
  assert.deepEqual(await fgMotors(h), { l: 160, r: 160 });
  await h.send('Stop'); await h.t(50);
  assert.deepEqual(await fgMotors(h), { l: 0, r: 0 });
});

test('Serial Monitor: baris tanpa Enter ("No line ending") tetap dijalankan setelah jeda', async () => {
  const h = mk(binFG);
  await fgBoot(h);
  await h.step('SN MODE M');
  await h.t(200);
  assert.equal(h.tel().m, 'A', 'belum dijalankan sebelum jeda');
  await h.t(500);
  assert.equal(h.tel().m, 'M', 'dijalankan setelah jeda ±0,5 detik');
  await h.step('SN DRV 0 100');
  await h.t(560);
  assert.deepEqual(await fgMotors(h), { l: 160, r: 160 });
});

test('Serial Monitor: perintah yang diabaikan di mode otomatis diberi pesan, tanpa membanjiri', async () => {
  const h = mk(binFG);
  await fgBoot(h);
  let n = h.notes.length;
  await h.send('DRV 0 100');
  assert.equal(notesSince(h, n).filter((l) => /mode OTOMATIS\. Ketik MODE M dulu/.test(l)).length, 1, notesSince(h, n).join('\n'));
  assert.deepEqual(await fgMotors(h), { l: 0, r: 0 });
  n = h.notes.length;
  for (let i = 0; i < 5; i++) await h.send('DRV 0 100');
  assert.equal(notesSince(h, n).length, 0, 'pesan yang sama tidak diulang dalam 2 detik');
  await h.t(2100);
  n = h.notes.length;
  await h.send('DRV 0 0');                       // nol: tidak ada yang perlu diberitahukan
  assert.equal(notesSince(h, n).length, 0);
  await h.send('PUMP 1');
  assert.equal(notesSince(h, n).filter((l) => /Ketik MODE M dulu/.test(l)).length, 1);
});

test('Serial Monitor: format salah & perintah tak dikenal dijelaskan, PING tetap diam, HELP berisi daftar', async () => {
  const h = mk(binFG);
  await fgBoot(h);
  await h.send('MODE M');
  let n = h.notes.length;
  await h.send('PING 123');
  assert.equal(notesSince(h, n).length, 0, 'PING tidak perlu pesan');
  await h.send('DRV 5');
  assert.ok(notesSince(h, n).some((l) => /^# Format: DRV x y/.test(l)), notesSince(h, n).join('\n'));
  await h.send('SPD');                           // format salah perintah lain: tetap dijelaskan walau berdekatan
  assert.ok(notesSince(h, n).some((l) => /^# Format: SPD 0\.\.255/.test(l)), notesSince(h, n).join('\n'));
  await h.send('MAJU');
  assert.ok(notesSince(h, n).some((l) => /^# Perintah tidak dikenal: MAJU\. Ketik HELP/.test(l)));
  n = h.notes.length;
  await h.send('help');
  const help = notesSince(h, n).join('\n');
  assert.match(help, /DRV x y/);
  assert.match(help, /PUMP 1/);
  assert.match(help, /NOZ 40\.\.140/);
});

test('Serial Monitor: DRV yang diterima menyebut PWM tiap sisi, sekali per gerakan', async () => {
  const h = mk(binFG);
  await fgBoot(h);
  await h.send('MODE M');
  let n = h.notes.length;
  await h.send('DRV 0 60'); await h.t(20);
  const msg = notesSince(h, n).filter((l) => /^# Roda diperintah berputar/.test(l));
  assert.equal(msg.length, 1, notesSince(h, n).join('\n'));
  assert.match(msg[0], /kiri 124, kanan 124 \(PWM, maks 255\)\. Berhenti sendiri 600 ms/);
  n = h.notes.length;
  for (let i = 0; i < 4; i++) { await h.send('DRV 0 60'); await h.t(100); }
  assert.equal(notesSince(h, n).length, 0, 'selama terus bergerak tidak diulang');
  await h.t(700);                                // dead-man menghentikan robot
  n = h.notes.length;
  await h.send('DRV 60 0'); await h.t(20);       // perintah berikutnya (< 2 detik dari pesan pertama) tetap dijawab
  assert.ok(notesSince(h, n).some((l) => /kiri 124, kanan -124/.test(l)), notesSince(h, n).join('\n'));
  await h.t(700);
  await h.send('SPD 0');
  n = h.notes.length;
  await h.send('DRV 0 60'); await h.t(20);
  assert.ok(notesSince(h, n).some((l) => /^# Roda tidak berputar: batas kecepatan SPD 0/.test(l)), notesSince(h, n).join('\n'));
});

test('EcoBot Serial Monitor: pin ECHO memakai pull-up, sensor yang belum dipasang terbaca -1 dan tidak menahan gerak', async () => {
  const h = mk(binEB);
  await ebBoot(h);                        // echo 0 = tidak ada pantulan (ruangan kosong)
  for (const pin of Object.values(EB.E)) assert.equal(await h.q('QM', pin), 2, `pin ${pin} harus INPUT_PULLUP`);
  await h.t(300);
  assert.deepEqual(h.tel().d.slice(0, 5), [-1, -1, -1, -1, -1]);
  await h.send('DRV 0 100'); await h.t(50);
  assert.deepEqual(await ebMotors(h), { l: 160, r: 160 });
});

test('EcoBot Serial Monitor: maju yang ditahan pengaman diberi pesan berisi jarak sensor', async () => {
  const h = mk(binEB);
  await ebBoot(h, { depan: 4 });
  const n = h.notes.length;
  await h.send('DRV 0 100'); await h.t(50);
  assert.deepEqual(await ebMotors(h), { l: 0, r: 0 });
  const msg = notesSince(h, n).filter((l) => /^# Maju ditahan/.test(l));
  assert.equal(msg.length, 1, notesSince(h, n).join('\n'));
  assert.match(msg[0], /<= 6 cm di depan \(cm: Depan 4, Kiri-depan -1, Kanan-depan -1\)/);
  assert.ok(!notesSince(h, n).some((l) => /Roda diperintah berputar/.test(l)), 'jangan bilang roda berputar kalau ditahan');
});

test('EcoBot Serial Monitor: huruf kecil diterima, BRUSH/LIFT di mode otomatis diberi pesan', async () => {
  const h = mk(binEB);
  await ebBoot(h);
  await h.send('brush 70'); await h.t(800);
  assert.equal(await brushPwm(h), Math.floor(70 * 255 / 100));
  await h.send('brush 0');
  await h.send('mode a'); await h.t(50);
  assert.equal(h.tel().m, 'A');
  const n = h.notes.length;
  await h.send('LIFT 0');
  assert.ok(notesSince(h, n).some((l) => /mode OTOMATIS\. Ketik MODE M dulu/.test(l)), notesSince(h, n).join('\n'));
});

test('Sketch tes_motor memakai pin L298N yang sama dengan firmware robot', () => {
  const pins = (file) => {
    const src = fs.readFileSync(path.join(root, file), 'utf8');
    const out = {};
    for (const k of ['ENA', 'IN1', 'IN2', 'ENB', 'IN3', 'IN4']) {
      const m = src.match(new RegExp(`#define PIN_${k}\\s+(\\d+)`));
      assert.ok(m, `${file}: PIN_${k} tidak ditemukan`);
      out[k] = Number(m[1]);
    }
    return out;
  };
  const t = pins('firmware/tes_motor/tes_motor.ino');
  assert.deepEqual(t, pins('firmware/fireguard_uno/fireguard_uno.ino'));
  assert.deepEqual(t, pins('firmware/ecobot_uno/ecobot_uno.ino'));
});
