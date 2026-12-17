# Protokol komunikasi

Dokumen ini menjelaskan "bahasa" yang dipakai dashboard, ESP, dan Arduino Uno. Kalau Anda mau
menambah fitur (misalnya sensor baru), baca ini dulu supaya ketiganya tetap nyambung.

```
Dashboard  <--WebSocket / MQTT-->  ESP bridge  <--Serial 57600-->  Arduino Uno
```

Prinsipnya sengaja dibuat sederhana:

- **Dashboard → robot**: teks satu baris, mis. `DRV 20 80`. Gampang diurai di Uno tanpa library.
- **Robot → dashboard**: JSON satu baris (diakhiri `\n`). Uno mencetaknya langsung pakai `Serial.print`.
- **ESP bridge hampir hanya meneruskan.** Yang dijawab sendiri oleh ESP: `PING`, perintah `OTA ...`
  (update firmware ESP, lihat [OTA.md](OTA.md)), dan pesan `bridge` berisi alamat IP, kekuatan sinyal, dan
  status OTA. ESP juga bisa mengirim `CFG` ke Uno kalau parameter robot diisi di `config.h` ESP.
- **Baris yang diawali `#` adalah pesan untuk manusia** yang menguji lewat Serial Monitor, misalnya
  `# Diabaikan: robot sedang mode OTOMATIS. Ketik MODE M dulu.` ESP bridge hanya meneruskan baris yang
  diawali `{`, jadi pesan ini tidak pernah sampai ke dashboard. Isinya boleh berubah antar versi firmware;
  jangan dijadikan dasar logika program.

## Perintah (dashboard → robot)

| Perintah | Arti | Catatan |
|---|---|---|
| `PING <n>` | Ukur latensi | Dijawab ESP: `{"t":"pong","n":<n>,...}` |
| `INFO` | Minta info robot | Dijawab ESP (`bridge`) dan Uno (`info` + telemetri) |
| `GET` | Minta satu telemetri sekarang | Dikirim dashboard begitu tersambung |
| `MODE A` / `MODE M` | Otomatis / Manual | Robot membalas dengan telemetri baru |
| `DRV <x> <y>` | Gerak manual. x: kanan+, y: maju+, masing-masing −100..100 | **Harus dikirim ulang < 600 ms sekali** (dead-man), dashboard mengirim 10×/detik |
| `SPD <n>` | Batas kecepatan manual, 0..255 | Dikirim dashboard saat tersambung dan saat slider digeser |
| `STOP` | Berhenti darurat: motor mati, pompa mati, masuk mode manual | |
| `HELP` / `?` | Daftar perintah | Dijawab dengan baris `#`, untuk Serial Monitor |
| **ESP bridge (tidak diteruskan ke Uno)** | | |
| `OTA CHECK` | Cek apakah ada firmware ESP baru di server | Dijawab pesan `ota` |
| `OTA INSTALL` | Pasang update yang tersedia | Hanya lewat WebSocket, ditolak lewat MQTT. Ditahan kalau robot belum diam |
| `OTA STATUS` | Minta status OTA terakhir | |
| **FireGuard** | | |
| `PUMP 1` / `PUMP 0` | Pompa manual | `PUMP 1` juga harus diulang < 600 ms sekali, kalau tidak pompa mati sendiri |
| `NOZ <sudut>` | Arah nozzle manual | Hanya kalau `USE_NOZZLE 1`. Dibatasi `NOZ_MIN..NOZ_MAX` di firmware |
| `CFG F <waspada> <bahaya>` | Ganti ambang sensor api (1..1023, waspada > bahaya) | Berlaku sampai Uno restart. Uno membalas `info` berisi nilai baru. Nilai yang salah ditolak tanpa mengubah apa pun |
| `CFG G <waspada> <bahaya>` | Ganti ambang sensor gas (1..1023, waspada < bahaya) | idem |
| `CFG A <putar> <maju>` | Ganti PWM mode otomatis (0..255) | idem |
| **EcoBot (penyapu)** | | |
| `BRUSH <persen>` | Motor sapu, 0..100 (0 = mati) | Nilai > 0 di bawah `BRUSH_MIN_PCT` (35) dinaikkan ke 35. Kecepatan naik pelan (soft-start) |
| `LIFT 1` / `LIFT 0` | Angkat / turunkan sapu (servo) | |
| `CFG D <depan> <serong>` | Ganti jarak menghindar mode otomatis, cm (5..100) | Berlaku sampai Uno restart. Uno membalas `info` berisi nilai baru. Nilai yang salah ditolak tanpa mengubah apa pun |
| `CFG A <putar> <maju>` | Ganti PWM mode otomatis (0..255): berputar menghindar, maju menyapu | idem |

Perintah `DRV`, `PUMP`, `NOZ`, `BRUSH`, `LIFT` **diabaikan di mode otomatis**. Selama ESP memperbarui
firmware-nya atau sedang masa percobaan, ESP sendiri menolak semua perintah gerak; yang tetap lewat hanya
`STOP`, `MODE M`, `DRV 0 0`, `PUMP 0`, `BRUSH 0`, `SPD`, `GET`, `INFO`, dan `HELP`. Perintah yang tidak dikenal,
yang formatnya salah, atau yang kepanjangan (> 31 karakter) dibuang tanpa efek apa pun. Untuk semua kasus itu
(kecuali yang kepanjangan) Uno menulis satu baris `#` sebagai penjelasan, paling sering sekali per 2 detik untuk
pesan yang sama.

Huruf besar dan kecil tidak dibedakan (`drv 0 60` = `DRV 0 60`). Satu perintah diakhiri `\n` atau `\r`.
Kalau tidak ada keduanya (pilihan "No line ending" di Serial Monitor), perintah dijalankan setelah 0,5 detik
tanpa karakter baru (`LINE_IDLE_MS`).

## Pesan dari robot (robot → dashboard)

Semua pesan punya field `t` (jenis).

### `info` — dikirim Uno saat menyala dan saat diminta (`INFO`)

FireGuard:

```json
{"t":"info","robot":"fireguard","fw":"1.5.0",
 "flame":["Kiri","Kanan"],"flamePins":["A0","A1"],
 "gas":["MQ-2 #1","MQ-2 #2"],"gasPins":["A3","A4"],
 "th":{"fw":700,"fd":400,"gw":350,"gd":550},
 "noz":{"min":40,"max":140,"home":90},
 "spd":{"turn":150,"fwd":140},"cfg":1,"pump":1}
```

`th` dan `spd` adalah nilai yang sedang dipakai (bisa berubah lewat `CFG`). `cfg: 1` berarti Uno menerima
perintah `CFG` (firmware FireGuard 1.4.0 ke atas). `noz` hanya dikirim Uno yang memakai servo nozzle (`USE_NOZZLE 1`); tanpa `noz`, dashboard
menyembunyikan slider nozzle.

Jumlah elemen `flame` dan `gas` menentukan berapa kartu sensor yang muncul di dashboard.
Jadi mengganti `FLAME_COUNT` di firmware sudah cukup, dashboard tidak perlu diubah.

EcoBot (penyapu):

```json
{"t":"info","robot":"ecobot","kind":"sweeper","fw":"2.2.0",
 "us":["Depan","Kiri-depan","Kanan-depan","Kiri","Kanan","Wadah"],
 "pins":["A0","A1","A2","A3","A4","D13"],
 "th":{"det":50,"near":20,"side":10,"binE":20,"binF":4,"obst":22,"diag":18},
 "lift":{"up":80,"down":20},
 "brush":{"pwm":0,"min":35,"auto":70},
 "spd":{"turn":130,"fwd":110},"cfg":1}
```

`brush.pwm` 0 berarti motor sapu memakai relay (hanya nyala/mati, bawaan robot tim), dan dashboard
menyembunyikan slider kecepatan sapu. `th.obst`/`th.diag` adalah jarak menghindar dan `spd` PWM mode otomatis
yang sedang dipakai (bisa diganti dengan `CFG D` / `CFG A`). `cfg` 1 = Uno menerima perintah CFG (EcoBot 2.2.0).

### `tel` — telemetri, dikirim Uno 4× per detik

Field yang sama di kedua robot:

| Field | Arti |
|---|---|
| `up` | detik sejak Uno menyala |
| `m` | `"A"` otomatis, `"M"` manual |
| `st` | status singkat (lihat tabel di bawah) |
| `sp` | kecepatan motor sekarang, 0..255 |
| `cap` | batas kecepatan manual yang aktif |
| `bat` | tegangan baterai dalam mV. **Hanya ada kalau `HAS_BATTERY_SENSE 1`** |

**FireGuard**

| Field | Arti |
|---|---|
| `fl` | nilai ADC sensor api, urut sesuai `info.flame`. **Nilai kecil = api kuat** |
| `fs` | level tiap sensor api: 0 aman, 1 waspada, 2 bahaya |
| `gs` | nilai ADC sensor gas. **Nilai besar = gas tinggi** |
| `gl` | level tiap sensor gas (0/1/2) |
| `gw` | 1 selama MQ-2 masih pemanasan (level dipaksa 0) |
| `fe` | 1 = kabel AO sensor api itu tidak tersambung (pin mengambang). Sensor itu diabaikan di mode otomatis (`fs` dipaksa 0) |
| `ge` | sama untuk sensor gas (`gl` dipaksa 0) |
| `p` | 1 kalau pompa benar-benar menyala |
| `na` | sudut servo nozzle sekarang (hanya kalau `USE_NOZZLE 1`) |

`st`: `idle` siaga · `turn` mengarah ke api · `approach` mendekati api · `spray` menyemprot · `rest` jeda pompa · `manual`

**EcoBot (penyapu)**

| Field | Arti |
|---|---|
| `d` | jarak 6 sensor dalam cm, urut `info.us`. `-1` = tidak ada pantulan / di luar jangkauan. Elemen ke-6 adalah jarak sensor Wadah ke permukaan sampah |
| `l` | level 6 sensor: 0 kosong, 1 terdeteksi (≤ `det`), 2 dekat (≤ `near`, untuk Kiri/Kanan ≤ `side`). Elemen ke-6 selalu 0 |
| `bin` | kapasitas wadah 0..100 (dihitung Uno dari jarak sensor Wadah) |
| `br` | kecepatan sapu sekarang, 0..100 (naik pelan menuju `bt`) |
| `bt` | kecepatan sapu yang diminta, 0..100 |
| `lf` | 1 = sapu diperintah terangkat, 0 = turun |
| `la` | sudut servo pengangkat sekarang |
| `sw` | total detik sapu berputar sejak Uno menyala |
| `ue` | hasil pemeriksaan kabel 6 sensor, urut `info.us`: 0 baik, 1 kabel Echo lepas (pin Echo HIGH terus), 2 sensor tidak menjawab (tidak ada pulsa: VCC, GND, atau Trig lepas). Sensor yang bermasalah terbaca `d` = -1 |

`st`: `sweep` menyapu · `avoid` mundur & berbelok menghindari rintangan · `turn` belok acak · `full` wadah penuh ·
`sensor` berhenti karena salah satu sensor depan (Depan, Kiri-depan, Kanan-depan) bermasalah · `manual`

### `bridge` — dikirim ESP saat klien tersambung dan saat `INFO`

```json
{"t":"bridge","robot":"fireguard","fw":"1.2.0","id":"FWID:fireguard-bridge:1.2.0;","board":"esp32",
 "ip":"192.168.1.20","rssi":-55,"mode":"sta",
 "ota":{"push":1,"pull":1,"sig":0,"rb":"app","st":"idle","good":"1.2.0","black":"1.3.0",
        "last":"rolled_back","lastVer":"1.3.0","lastMsg":"v1.3.0 dibatalkan: health check gagal (...)",
        "host":"fireguard","group":"kel04"}}
```

`fw` adalah versi firmware **ESP** (versi Uno ada di pesan `info`). Isi `ota`: `push`/`pull` fitur yang
aktif, `sig` 1 kalau tanda tangan diwajibkan, `rb` jenis rollback (`app` / `boot`), `good` versi terakhir
yang lolos health check, `black` versi yang pernah gagal, `last*` hasil update terakhir.

### `ota` — status update firmware ESP

Dikirim ESP saat status berubah, saat klien tersambung, dan sebagai jawaban `OTA ...`.

```json
{"t":"ota","st":"downloading","cur":"1.2.0","ver":"1.3.0","pct":40,"msg":"Mengunduh firmware. Robot dihentikan selama update."}
```

| `st` | Arti |
|---|---|
| `idle` | belum ada apa-apa |
| `off` | Pull OTA tidak bisa (server belum diisi, atau robot dalam mode AP) |
| `checking` | sedang mengambil manifest |
| `uptodate` | versi server tidak lebih baru |
| `available` | ada versi baru (`ver`), menunggu `OTA INSTALL`. Bisa ada `notes` |
| `blocked` | update ditahan; alasannya di `msg` (robot belum diam, versi pernah gagal, Uno terlalu lama, ...) |
| `downloading` / `verifying` / `rebooting` | sedang memasang; `pct` progres unduhan |
| `push` | sedang menerima firmware dari Arduino IDE (Push OTA) |
| `trial` | firmware baru sedang masa percobaan; `msg` menyebut pemeriksaan yang belum lolos |
| `valid` | firmware baru lolos health check |
| `rolling_back` / `rolled_back` | firmware baru gagal, kembali ke versi lama |
| `error` | gagal; firmware lama tetap dipakai. Alasannya di `msg` |

### `pong` — jawaban ESP untuk `PING`

```json
{"t":"pong","n":123456,"rssi":-55,"up":3600}
```

Dashboard mengirim `PING <performance.now()>` tiap 2 detik; selisih waktunya adalah latensi yang tampil di kartu Status Sistem.

## MQTT

Format pesannya sama persis, hanya dibungkus topik:

| Topik | Arah | Isi |
|---|---|---|
| `<prefix>/<robot>/cmd` | dashboard → robot | perintah teks, satu per pesan |
| `<prefix>/<robot>/tel` | robot → dashboard | JSON (`tel`, `info`, `bridge`, `ota`, `pong`) |
| `<prefix>/<robot>/status` | ESP → semua | `online` / `offline` (retained; `offline` dikirim broker lewat *last will* kalau ESP mati mendadak) |

`<robot>` adalah `fireguard` atau `ecobot`. `<prefix>` default `kopak`. Kalau memakai broker publik, **ganti prefix
dengan yang unik**, karena siapa pun yang tahu topiknya bisa membaca telemetri dan mengirim perintah.

## Status koneksi di dashboard

| Tampilan | Artinya |
|---|---|
| Demo | robot virtual di browser |
| Terhubung | tersambung ke ESP **dan** telemetri dari Uno masih segar (< 3 detik) |
| Robot belum merespons | ESP tersambung, tapi tidak ada telemetri dari Uno. Hampir selalu kabel TX/RX atau baud rate |
| Robot offline | (MQTT) broker melaporkan ESP sudah putus |
| Menyambung… | sedang mencoba / menyambung ulang (jeda makin lama, maks 10 detik) |
| Terputus / Belum dikonfigurasi | mode langsung belum diisi alamat, atau diputus |

## Pengaman yang sudah ada

- **Dead-man gerak**: Uno menghentikan motor kalau `DRV` tidak diperbarui selama 600 ms.
- **Dead-man pompa**: pompa manual mati kalau `PUMP 1` tidak diperbarui selama 600 ms.
- Dashboard mengirim `DRV 0 0` beberapa kali saat joystick dilepas, tab disembunyikan, jendela kehilangan fokus, atau halaman ditutup.
- ESP mengirim `DRV 0 0` dan `BRUSH 0` ke Uno saat klien WebSocket terputus (FireGuard mengabaikan `BRUSH`).
- Pompa dibatasi 15 detik menyala terus, lalu jeda 3 detik (`PUMP_MAX_ON_MS`, `PUMP_REST_MS`).
- Servo digerakkan bertahap (bukan lompat) supaya arus tidak melonjak dan me-reset Uno.
- Mode manual EcoBot menahan gerak maju kalau ada benda ≤ 6 cm di depan atau serong depan.
- EcoBot: motor sapu dinaikkan pelan (soft-start) dan baru berputar setelah sapu turun (mode otomatis).
- Uno menyala dalam mode Manual (`BOOT_MODE_AUTO 0`), dan ESP mengirim `STOP` setiap kali menyala.
- FireGuard: sensor yang kabel AO-nya lepas dideteksi Uno dan diabaikan di mode otomatis (`fe`/`ge`), supaya
  pin yang mengambang tidak dikira api.
- EcoBot: sensor ultrasonik yang kabelnya lepas atau tidak menjawab dideteksi Uno (`ue`). Mode otomatis berhenti
  (`st` = `sensor`) kalau sensor depan yang bermasalah, supaya robot tidak berjalan tanpa bisa melihat rintangan.
- Update firmware ESP: hanya dipasang setelah disetujui, robot harus diam, dan firmware baru harus lolos
  health check (detailnya di [OTA.md](OTA.md)).
