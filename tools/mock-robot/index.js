#!/usr/bin/env node
/*
  mock-robot — robot palsu untuk mencoba & menguji dashboard tanpa hardware.

  Meniru apa yang dilakukan robot asli:
    - ESP bridge: WebSocket (bawaan port 8081/8082), jawab PING, kirim pesan "bridge", terusi perintah ke robot,
      kirim "DRV 0 0" kalau klien putus (sama seperti firmware bridge), dan alur update firmware (OTA CHECK /
      OTA INSTALL) versi cepat dari simulator
    - MQTT (opsional): broker kecil yang bisa dipakai dashboard lewat WebSocket, topik <prefix>/<robot>/{cmd,tel,status}
    - Otak robotnya: simulator yang sama dengan mode Demo di dashboard

  Pakai:
    npm install
    node index.js fireguard                      # WebSocket :8081
    node index.js ecobot --mqtt                  # + broker MQTT (WebSocket :9001), prefix "kopak"
    node index.js fireguard --ws 8085 --mqtt --mqtt-ws 9005 --prefix kelompok7

  Di dashboard: Pengaturan -> Langsung -> Alamat robot "127.0.0.1:8081".
*/
'use strict';

const http = require('http');
const net = require('net');
const path = require('path');
const { WebSocketServer } = require('ws');

function start(opts) {
  const robot = opts.robot;
  const simModule = require(path.join(__dirname, '..', '..', robot, 'sim.js'));
  const log = opts.quiet ? () => {} : (...a) => console.log(`[mock-${robot}]`, ...a);

  const handle = {
    robot,
    received: [],                      // semua perintah yang diterima dari dashboard: {t, line, via}
    clients: new Set(),
    muteTel: false,                    // true = robot "diam": telemetri tidak dikirim (untuk menguji status "belum merespons")
    closers: [],
  };

  // ---------- otak robot ----------
  const publishers = [];
  handle.sim = simModule.factory((line) => {
    if (handle.muteTel && line.indexOf('"t":"tel"') >= 0) return;
    publishers.forEach((fn) => fn(line));
  });
  const sendToSim = (line, via) => {
    handle.received.push({ t: Date.now(), line, via });
    if (handle.received.length > 2000) handle.received.splice(0, 500);
    handle.sim.handle(line);
  };
  const bridgeInfo = () => JSON.stringify(Object.assign({ t: 'bridge', robot, fw: '1.0.0-mock', ip: '127.0.0.1', rssi: -48, mode: 'sta' },
    handle.sim.ota ? handle.sim.ota.bridgeFields() : {}));
  const pong = (n) => JSON.stringify({ t: 'pong', n, rssi: -48, up: Math.floor(process.uptime()) });

  // ---------- WebSocket (ESP bridge) ----------
  const wss = new WebSocketServer({ port: opts.ws });
  publishers.push((line) => { wss.clients.forEach((c) => { if (c.readyState === 1) c.send(line); }); });
  wss.on('connection', (sock) => {
    handle.clients.add(sock);
    sock.send(bridgeInfo());
    sock.on('message', (data) => {
      const text = data.toString().trim();
      if (!text) return;
      if (/^PING\b/.test(text)) { sock.send(pong(Number(text.split(/\s+/)[1]) || 0)); return; }
      if (text === 'INFO') sock.send(bridgeInfo());
      sendToSim(text, 'ws');
    });
    sock.on('close', () => { handle.clients.delete(sock); sendToSim('DRV 0 0', 'ws-close'); });
    sock.on('error', () => {});
  });
  handle.closers.push(() => new Promise((r) => { wss.clients.forEach((c) => c.terminate()); wss.close(r); }));
  log(`WebSocket  ws://127.0.0.1:${opts.ws}`);

  // ---------- MQTT (opsional) ----------
  if (opts.mqttWs || opts.mqttTcp) {
    const aedes = require('aedes')();
    const wsStream = require('websocket-stream');
    const base = `${opts.prefix}/${robot}`;
    aedes.subscribe(`${base}/cmd`, (packet, cb) => {
      const text = packet.payload.toString().trim();
      if (/^PING\b/.test(text)) publishMqtt(pong(Number(text.split(/\s+/)[1]) || 0));
      else if (/^OTA\s+INSTALL\b/i.test(text)) {
        // sama seperti firmware: pasang update tidak boleh lewat MQTT (harus ada orang di dekat robot)
        handle.received.push({ t: Date.now(), line: text, via: 'mqtt' });
        publishMqtt(JSON.stringify({ t: 'ota', st: 'blocked', cur: handle.sim.ota.cur,
          msg: 'Pasang update hanya bisa dari dashboard yang tersambung langsung ke robot, bukan lewat MQTT.' }));
      } else { if (text === 'INFO') publishMqtt(bridgeInfo()); sendToSim(text, 'mqtt'); }
      cb();
    }, () => {});
    const publishMqtt = (line) => aedes.publish({ cmd: 'publish', qos: 0, retain: false, dup: false, topic: `${base}/tel`, payload: Buffer.from(line) }, () => {});
    publishers.push(publishMqtt);
    aedes.publish({ cmd: 'publish', qos: 0, retain: true, dup: false, topic: `${base}/status`, payload: Buffer.from('online') }, () => {});
    handle.aedes = aedes;

    if (opts.mqttWs) {
      const srv = http.createServer();
      const socks = new Set();               // koneksi yang sudah di-upgrade ke WebSocket tidak dilacak http.Server
      srv.on('connection', (sk) => { socks.add(sk); sk.on('close', () => socks.delete(sk)); });
      wsStream.createServer({ server: srv }, aedes.handle);
      srv.listen(opts.mqttWs);
      handle.closers.push(() => new Promise((r) => { socks.forEach((sk) => sk.destroy()); srv.close(r); }));
      log(`MQTT (WebSocket) ws://127.0.0.1:${opts.mqttWs}  topik ${base}/{cmd,tel,status}`);
    }
    if (opts.mqttTcp) {
      const tcp = net.createServer(aedes.handle);
      tcp.listen(opts.mqttTcp);
      handle.closers.push(() => new Promise((r) => { tcp.close(r); }));
      log(`MQTT (TCP) mqtt://127.0.0.1:${opts.mqttTcp}`);
    }
    handle.closers.unshift(() => new Promise((r) => aedes.close(r)));   // putus semua klien MQTT lebih dulu
  }

  handle.close = async () => {
    handle.sim.stop();
    for (const c of handle.closers) {
      // setiap penutupan diberi batas waktu supaya pengujian tidak pernah menggantung
      try { await Promise.race([c(), new Promise((r) => setTimeout(r, 1500))]); } catch (e) { /* abaikan */ }
    }
  };
  return handle;
}

module.exports = { start };

// ---------- CLI ----------
if (require.main === module) {
  const args = process.argv.slice(2);
  const robot = (args[0] || 'fireguard').toLowerCase();
  if (!['fireguard', 'ecobot'].includes(robot)) {
    console.error('Pakai: node index.js <fireguard|ecobot> [--ws PORT] [--mqtt] [--mqtt-ws PORT] [--mqtt-tcp PORT] [--prefix AWALAN]');
    process.exit(1);
  }
  const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : def; };
  const wsDefault = robot === 'fireguard' ? 8081 : 8082;
  const wantMqtt = args.includes('--mqtt') || args.includes('--mqtt-ws') || args.includes('--mqtt-tcp');
  start({
    robot,
    ws: parseInt(opt('--ws', wsDefault), 10),
    mqttWs: wantMqtt ? parseInt(opt('--mqtt-ws', 9001), 10) : 0,
    mqttTcp: args.includes('--mqtt-tcp') ? parseInt(opt('--mqtt-tcp', 1883), 10) : 0,
    prefix: opt('--prefix', 'kopak'),
  });
}
