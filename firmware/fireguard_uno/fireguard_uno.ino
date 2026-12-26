/*
  FireGuard — firmware Arduino Uno
  ------------------------------------------------------------------
  Tugas Uno di robot ini:
    - baca sensor api (IR flame) dan gas (MQ-2)
    - gerakkan motor lewat L298N (manual dari dashboard, atau otomatis)
    - nyalakan pompa air (dan arahkan servo nozzle, kalau USE_NOZZLE 1)
    - kirim telemetri JSON ke ESP (lewat Serial 57600) dan terima perintah teks

  Format pesan lengkap ada di docs/PROTOKOL.md.

  PENTING soal Serial: Uno cuma punya satu Serial hardware (pin 0/1) dan itu juga
  dipakai USB. Saat upload sketch, LEPAS kabel TX/RX ke ESP dulu, pasang lagi setelah selesai.

  Semua yang mungkin perlu Anda ubah ada di bagian KONFIGURASI paling atas. Nilai bawaannya
  sudah cocok dengan robot tim: 2 sensor api, 2 MQ-2, relay aktif-LOW, 4 baterai seri lewat buck,
  tanpa servo (nozzle dipasang mati menghadap ke depan).
*/

// ==================================================================
//  KONFIGURASI
// ==================================================================
#define FW_VERSION      "1.5.0"
#define SERIAL_BAUD     57600

// ---- jumlah sensor yang terpasang ----
#define FLAME_COUNT     2      // 2 (Kiri A0, Kanan A1) atau 3 (Kiri A0, Depan A1, Kanan A2)
#define GAS_COUNT       2      // 2 (A3 dan A4) atau 1 (A3 saja)

// ---- mode saat menyala ----
// 0 = Manual: robot diam sampai diperintah dari dashboard. Lebih aman, termasuk saat ESP restart
//     setelah update firmware. Mode Otomatis dinyalakan dari dashboard (atau ketik MODE A).
// 1 = Otomatis: langsung siaga mencari api begitu menyala.
#define BOOT_MODE_AUTO  0

// ---- pin ----
// Sensor api (output analog AO), urutan: Kiri, Depan, Kanan (kalau FLAME_COUNT 2: Kiri, Kanan)
static const uint8_t FLAME_PINS[3] = { A0, A1, A2 };
// Sensor gas MQ-2 (output analog AO)
static const uint8_t GAS_PINS[2]   = { A3, A4 };

// L298N. Bawaan: sisi kiri = channel A (OUT1/OUT2), sisi kanan = channel B (OUT3/OUT4).
// Dua motor di tiap sisi dipasang paralel ke channel yang sama.
#define PIN_ENA         5      // PWM
#define PIN_IN1         7
#define PIN_IN2         8
#define PIN_ENB         6      // PWM
#define PIN_IN3         9
#define PIN_IN4         10
// 1 = kabel motor kebalik sisi: motor KANAN di channel A (OUT1/OUT2), motor KIRI di channel B (OUT3/OUT4).
// Robot tim memakai 1. Tanda: pencet belok kiri, robot malah belok kanan.
#define SWAP_SIDES      1
#define INVERT_LEFT     0      // ganti 1 kalau roda kiri berputar terbalik
#define INVERT_RIGHT    1      // ganti 1 kalau roda kanan berputar terbalik (robot tim: 1)

// ---- nozzle ----
// 0 = tanpa servo (robot tim): selang/nozzle dipasang mati menghadap lurus ke depan. Di mode Otomatis
//     robot memutar badannya sampai api tepat di depan, baru menyemprot, dan terus membetulkan arah
//     selama menyemprot. Slider "Arah nozzle" di dashboard otomatis disembunyikan.
// 1 = ada servo nozzle di D11: robot berhenti lalu nozzle diayun kiri-kanan saat menyemprot.
#define USE_NOZZLE      0
#define PIN_NOZZLE      11     // sinyal servo nozzle (hanya kalau USE_NOZZLE 1)
#define PIN_PUMP        4      // ke IN modul relay / basis TIP120 lewat 1 kΩ / SIG modul MOSFET (BUKAN langsung ke pompa)
#define PUMP_ACTIVE_HIGH 1     // 1 = relay aktif-HIGH (relay robot tim), juga modul MOSFET. Relay aktif-LOW -> 0
                               // Cek: saat Uno baru menyala LED relay harus MATI. Kalau menyala, balik nilainya.

// ---- baterai ----
// Jumlah sel 18650 yang disusun SERI: 4 (14,8 V, wajib lewat buck untuk modul 5 V) atau 2 (7,4 V).
// Dengan 4 sel, PWM motor otomatis dibagi dua: roda tetap secepat rancangan 2 sel dan motor TT
// tidak kelebihan tegangan. Samakan dengan BAT_CELLS di tes_motor.ino.
#define BAT_CELLS       4

// Sensor tegangan (opsional). Pasang pembagi tegangan dari + baterai ke A5, lalu ubah
// HAS_BATTERY_SENSE jadi 1. Kalau tidak dipasang, biarkan 0.
//   2 sel: 10k + 10k                      -> BAT_DIVIDER_X100 200
//   4 sel: 30k (mis. 3 x 10k seri) + 10k  -> BAT_DIVIDER_X100 400
#define HAS_BATTERY_SENSE 0
#define PIN_BATTERY     A5
#define BAT_DIVIDER_X100 200   // (R1+R2)/R2 x 100. Dua resistor sama = 200

// ---- ambang sensor (nilai ADC 0..1023) ----
// Nilai awal. Saat berjalan, ESP bridge bisa menggantinya lewat perintah CFG (lihat docs/OTA.md),
// sehingga ambang bisa diubah lewat update firmware ESP tanpa meng-upload ulang Uno.
// Sensor api: NILAI KECIL = api kuat/dekat. Atur potensio di modul sensor dulu.
#define FLAME_WARN      700
#define FLAME_DANGER    400
// Sensor gas: NILAI BESAR = gas/asap tinggi. Kalibrasi di udara bersih dulu.
#define GAS_WARN        350
#define GAS_DANGER      550
#define HYSTERESIS      40
#define GAS_WARMUP_MS   20000UL   // MQ-2 butuh pemanasan

// ---- cek kabel sensor ----
// 1 = Uno rutin memeriksa apakah kabel AO tiap sensor masih tersambung. Pin analog yang kabelnya
// lepas tidak terbaca 0, melainkan acak (bisa terlihat seperti ada api), jadi sensor yang
// ketahuan lepas diabaikan di mode otomatis dan dilaporkan ke dashboard (fe/ge di telemetri).
#define SENSOR_CHECK    1
#define SENSOR_FLOAT_DIFF 500     // selisih bacaan LOW/HIGH yang dianggap "mengambang"

// ---- sudut servo nozzle (hanya kalau USE_NOZZLE 1) & pompa ----
#define NOZ_MIN         40
#define NOZ_MAX         140
#define NOZ_HOME        90
#define NOZ_SWEEP       25        // ayunan kiri-kanan saat menyemprot (derajat)
#define PUMP_MAX_ON_MS  15000UL   // pompa tidak dinyalakan terus-menerus lebih lama dari ini
#define PUMP_REST_MS    3000UL    // jeda pendingin setelah mencapai batas

// ---- motor ----
#define MIN_PWM         70        // di bawah ini motor biasanya cuma berdengung
#define DEFAULT_SPEED   160       // batas kecepatan manual awal (0..255)
#define AUTO_TURN_PWM   150
#define AUTO_FWD_PWM    140

// ---- waktu ----
#define DEADMAN_MS      600UL     // perintah DRV/PUMP harus diperbarui lebih sering dari ini
#define LINE_IDLE_MS    500UL     // baris tanpa Enter (Serial Monitor "No line ending") dijalankan setelah jeda ini
#define TEL_EVERY_MS    250UL
#define SENSOR_EVERY_MS 40UL

// ==================================================================
//  Label sensor (dikirim ke dashboard lewat pesan info)
// ==================================================================
#if FLAME_COUNT == 2
  #define FLAME_LABELS_JSON "[\"Kiri\",\"Kanan\"]"
  #define FLAME_PINS_JSON   "[\"A0\",\"A1\"]"
  static const int8_t FLAME_POS[FLAME_COUNT] = { -1, 1 };     // posisi untuk menentukan arah belok
#elif FLAME_COUNT == 3
  #define FLAME_LABELS_JSON "[\"Kiri\",\"Depan\",\"Kanan\"]"
  #define FLAME_PINS_JSON   "[\"A0\",\"A1\",\"A2\"]"
  static const int8_t FLAME_POS[FLAME_COUNT] = { -1, 0, 1 };
#else
  #error "FLAME_COUNT harus 2 atau 3"
#endif

#if GAS_COUNT == 1
  #define GAS_LABELS_JSON "[\"MQ-2\"]"
  #define GAS_PINS_JSON   "[\"A3\"]"
#elif GAS_COUNT == 2
  #define GAS_LABELS_JSON "[\"MQ-2 #1\",\"MQ-2 #2\"]"
  #define GAS_PINS_JSON   "[\"A3\",\"A4\"]"
#else
  #error "GAS_COUNT harus 1 atau 2"
#endif

#if BAT_CELLS < 2 || BAT_CELLS > 4
  #error "BAT_CELLS harus 2, 3, atau 4"
#endif
// sel penuh 4,2 V; setelah pembagi, A5 tidak boleh lebih dari 5 V
#if HAS_BATTERY_SENSE && (BAT_CELLS * 420L * 100L / BAT_DIVIDER_X100 > 500L)
  #error "Pembagi tegangan baterai terlalu kecil untuk BAT_CELLS ini: A5 bisa lebih dari 5 V. Lihat komentar BAT_DIVIDER_X100"
#endif

#if USE_NOZZLE
  #include <Servo.h>
#endif

// ==================================================================
//  State
// ==================================================================
enum Mode : uint8_t { MODE_MANUAL = 0, MODE_AUTO = 1 };
enum State : uint8_t { ST_IDLE, ST_TURN, ST_APPROACH, ST_SPRAY, ST_REST, ST_MANUAL };

static Mode  mode = BOOT_MODE_AUTO ? MODE_AUTO : MODE_MANUAL;

// Ambang dan kecepatan mode otomatis yang bisa diubah saat berjalan lewat perintah CFG.
static int   flameWarn = FLAME_WARN, flameDanger = FLAME_DANGER;
static int   gasWarn = GAS_WARN, gasDanger = GAS_DANGER;
static int   autoTurnPwm = AUTO_TURN_PWM, autoFwdPwm = AUTO_FWD_PWM;
static State state = ST_IDLE;
static unsigned long stateSince = 0;

static int   flameVal[FLAME_COUNT];
static uint8_t flameLvl[FLAME_COUNT];
static int   gasVal[GAS_COUNT];
static uint8_t gasLvl[GAS_COUNT];
static bool  sensorsPrimed = false;

// 1 = kabel AO sensor itu tidak tersambung (lihat pinFloating)
static uint8_t flameErr[FLAME_COUNT];
static uint8_t gasErr[GAS_COUNT];
static uint8_t flameErrCnt[FLAME_COUNT];
static uint8_t gasErrCnt[GAS_COUNT];
static uint8_t checkNext = 0;
static unsigned long lastCheck = 0;

static unsigned long warnSince = 0;  // sejak kapan ada tanda api (0 = tidak ada)
static unsigned long calmSince = 0;  // sejak kapan tidak ada tanda api

static int   speedCap = DEFAULT_SPEED;
static int   manualX = 0, manualY = 0;
static unsigned long lastDrv = 0;
static int   lastSpeed = 0;          // kecepatan motor yang dilaporkan (0..255)
static int   outL = 0, outR = 0;     // PWM terakhir per sisi (-255..255), untuk pesan di Serial Monitor
static bool  drvHintDue = false;     // DRV baru saja menggerakkan robot dari diam

static bool  pumpOn = false;
static bool  manualPump = false;
static unsigned long lastPumpCmd = 0;
static unsigned long sprayStart = 0;

#if USE_NOZZLE
static Servo nozzle;
#endif
static int   nozCur = NOZ_HOME;
static int   nozTarget = NOZ_HOME;
static int   nozManual = NOZ_HOME;
static unsigned long lastNozStep = 0;

#if HAS_BATTERY_SENSE
static int   batMv = 0;
#endif

static unsigned long lastTel = 0;
static unsigned long lastSensor = 0;

static char  lineBuf[32];
static uint8_t lineLen = 0;
static bool  lineOverflow = false;
static unsigned long lastRxMs = 0;

// ==================================================================
//  Pesan untuk orang yang menguji lewat Serial Monitor
// ==================================================================
// Baris yang diawali '#' hanya untuk dibaca manusia. ESP bridge cuma meneruskan baris JSON
// (diawali '{'), jadi pesan ini tidak pernah sampai ke dashboard.
#define STR_(x) #x
#define XSTR(x) STR_(x)
#if USE_NOZZLE
  #define NOZ_HELP "#   PUMP 1 / PUMP 0, NOZ " XSTR(NOZ_MIN) ".." XSTR(NOZ_MAX) ",\n"
  #define NOZ_DESC "servo nozzle"
#else
  #define NOZ_HELP "#   PUMP 1 / PUMP 0,\n"
  #define NOZ_DESC "tanpa servo"
#endif
enum Hint : uint8_t { H_NONE, H_AUTO, H_UNKNOWN, H_FMT_MODE, H_FMT_DRV, H_FMT_SPD, H_FMT_PUMP, H_FMT_NOZ, H_FMT_CFG };
static uint8_t lastHint = H_NONE;
static unsigned long lastHintMs = 0;

// pesan yang sama paling sering sekali per 2 detik, supaya Serial Monitor tidak banjir
// (mis. saat dashboard terus mengirim perintah yang ditolak, atau ada derau di jalur Serial)
static bool hintOk(uint8_t id, unsigned long now) {
  if (id == lastHint && now - lastHintMs < 2000UL) return false;
  lastHint = id; lastHintMs = now;
  return true;
}

static void hintAutoMode(unsigned long now) {
  if (hintOk(H_AUTO, now)) Serial.print(F("# Diabaikan: robot sedang mode OTOMATIS. Ketik MODE M dulu.\n"));
}

static void hintFormat(uint8_t id, const __FlashStringHelper* usage, unsigned long now) {
  if (!hintOk(id, now)) return;
  Serial.print(F("# Format: ")); Serial.print(usage); Serial.print('\n');
}

// tidak dibatasi: pesan ini hanya muncul saat robot mulai bergerak dari diam
static void hintDrive() {
  if (!outL && !outR) { Serial.print(F("# Roda tidak berputar: batas kecepatan SPD 0. Ketik misalnya SPD 200.\n")); return; }
  Serial.print(F("# Roda diperintah berputar: kiri ")); Serial.print(outL);
  Serial.print(F(", kanan "));                         Serial.print(outR);
  Serial.print(F(" (PWM, maks 255). Berhenti sendiri "));
  Serial.print(DEADMAN_MS);
  Serial.print(F(" ms setelah perintah terakhir.\n"));
}

static void printHelp() {
  Serial.print(F("# Perintah: GET, INFO, MODE A (otomatis), MODE M (manual), STOP,\n"
                 "#   DRV x y (x belok, y maju, -100..100), SPD 0..255 (batas kecepatan),\n"
                 NOZ_HELP
                 "#   CFG F waspada bahaya (ambang api), CFG G waspada bahaya (gas), CFG A putar maju (PWM otomatis).\n"
                 "#   Huruf kecil juga boleh.\n"));
}

// ==================================================================
//  Motor
// ==================================================================
// v: PWM rancangan 2 sel (-255..255). Yang benar-benar dikirim ke L298N disesuaikan dengan BAT_CELLS.
static void driveSide(int v, uint8_t inA, uint8_t inB, uint8_t en) {
  long a = v < 0 ? -(long)v : v;
  if (a > 255) a = 255;
  a = a * 2 / BAT_CELLS;
  if (a > 255) a = 255;
  if (v > 0)      { digitalWrite(inA, HIGH); digitalWrite(inB, LOW);  analogWrite(en, (int)a); }
  else if (v < 0) { digitalWrite(inA, LOW);  digitalWrite(inB, HIGH); analogWrite(en, (int)a); }
  else            { digitalWrite(inA, LOW);  digitalWrite(inB, LOW);  analogWrite(en, 0); }
}

// left/right: -255..255 (negatif = mundur)
static void motorSet(int left, int right) {
  lastSpeed = max(abs(left), abs(right));
  outL = left; outR = right;
  if (INVERT_LEFT)  left  = -left;
  if (INVERT_RIGHT) right = -right;
#if SWAP_SIDES
  driveSide(left,  PIN_IN3, PIN_IN4, PIN_ENB);
  driveSide(right, PIN_IN1, PIN_IN2, PIN_ENA);
#else
  driveSide(left,  PIN_IN1, PIN_IN2, PIN_ENA);
  driveSide(right, PIN_IN3, PIN_IN4, PIN_ENB);
#endif
}

static void motorStop() { motorSet(0, 0); }

// skala 1..100 -> MIN_PWM..cap (0 tetap 0)
static int scalePwm(int v, int cap) {
  if (v == 0) return 0;
  int a = abs(v);
  int pwm;
  if (cap <= MIN_PWM) pwm = cap;
  else pwm = MIN_PWM + (int)(((long)(cap - MIN_PWM) * a) / 100L);
  if (pwm > 255) pwm = 255;
  return v > 0 ? pwm : -pwm;
}

// x: kanan positif, y: maju positif, keduanya -100..100
static void driveVector(int x, int y, int cap) {
  int l = y + x;
  int r = y - x;
  int m = max(abs(l), abs(r));
  if (m > 100) { l = (int)((long)l * 100 / m); r = (int)((long)r * 100 / m); }
  motorSet(scalePwm(l, cap), scalePwm(r, cap));
}

// ==================================================================
//  Pompa & nozzle
// ==================================================================
static void pumpSet(bool on) {
  pumpOn = on;
  digitalWrite(PIN_PUMP, (on == (PUMP_ACTIVE_HIGH != 0)) ? HIGH : LOW);
}

static void nozzleUpdate(unsigned long now) {
#if USE_NOZZLE
  if (now - lastNozStep < 15) return;
  lastNozStep = now;
  if (nozCur < nozTarget)      nozCur = min(nozCur + 3, nozTarget);
  else if (nozCur > nozTarget) nozCur = max(nozCur - 3, nozTarget);
  nozzle.write(nozCur);
#else
  (void)now;
#endif
}

// ==================================================================
//  Sensor
// ==================================================================
static int readAvg(uint8_t pin, uint8_t n) {
  long s = 0;
  for (uint8_t i = 0; i < n; i++) s += analogRead(pin);
  return (int)(s / n);
}

static uint8_t flameLevelOf(uint8_t prev, int v) {
  if (v <= flameDanger || (prev == 2 && v <= flameDanger + HYSTERESIS)) return 2;
  if (v <= flameWarn   || (prev >= 1 && v <= flameWarn + HYSTERESIS))   return 1;
  return 0;
}

static uint8_t gasLevelOf(uint8_t prev, int v) {
  if (v >= gasDanger || (prev == 2 && v >= gasDanger - HYSTERESIS)) return 2;
  if (v >= gasWarn   || (prev >= 1 && v >= gasWarn - HYSTERESIS))   return 1;
  return 0;
}

// Pin analog yang tidak tersambung ke apa pun "mengambang": yang terbaca hanya sisa muatan.
// Pin dipaksa LOW sebentar lalu dibaca, kemudian dipaksa HIGH lalu dibaca. Sensor yang tersambung
// langsung menarik pin kembali ke nilainya sendiri, jadi dua bacaan hampir sama; pin mengambang
// terbaca sekitar 0 lalu sekitar 1023. Arus yang lewat ke sensor sangat kecil dan hanya sesaat.
// endHigh: pin api dibiarkan bermuatan HIGH (terbaca "tidak ada api"), pin gas LOW ("udara bersih"),
// supaya pin yang mengambang tidak memicu alarm palsu.
static bool pinFloating(uint8_t pin, bool endHigh) {
  int first, second;
  pinMode(pin, OUTPUT);
  digitalWrite(pin, endHigh ? LOW : HIGH);
  analogRead(pin);                       // kapasitor ADC ikut dikosongkan / diisi
  pinMode(pin, INPUT);                   // INPUT sekaligus mematikan pull-up
  delayMicroseconds(200);
  first = analogRead(pin);
  pinMode(pin, OUTPUT);
  digitalWrite(pin, endHigh ? HIGH : LOW);
  analogRead(pin);
  pinMode(pin, INPUT);
  delayMicroseconds(200);
  second = analogRead(pin);
  int diff = endHigh ? second - first : first - second;
  return diff > SENSOR_FLOAT_DIFF;
}

// satu sensor per pemanggilan; status berubah setelah 2 kali berturut-turut terdeteksi
static void checkOneSensor() {
  uint8_t i = checkNext;
  checkNext = (uint8_t)((checkNext + 1) % (FLAME_COUNT + GAS_COUNT));
  if (i < FLAME_COUNT) {
    bool fl = pinFloating(FLAME_PINS[i], true);
    if (fl && flameErrCnt[i] < 3) flameErrCnt[i]++;
    if (!fl && flameErrCnt[i] > 0) flameErrCnt[i]--;
    if (flameErrCnt[i] >= 2) flameErr[i] = 1;
    if (flameErrCnt[i] == 0) flameErr[i] = 0;
  } else {
    i -= FLAME_COUNT;
    bool fl = pinFloating(GAS_PINS[i], false);
    if (fl && gasErrCnt[i] < 3) gasErrCnt[i]++;
    if (!fl && gasErrCnt[i] > 0) gasErrCnt[i]--;
    if (gasErrCnt[i] >= 2) gasErr[i] = 1;
    if (gasErrCnt[i] == 0) gasErr[i] = 0;
  }
}

static void readSensors(unsigned long now) {
  for (uint8_t i = 0; i < FLAME_COUNT; i++) {
    int raw = readAvg(FLAME_PINS[i], 4);
    flameVal[i] = sensorsPrimed ? (flameVal[i] * 3 + raw) / 4 : raw;    // penghalus sederhana
    flameLvl[i] = flameErr[i] ? 0 : flameLevelOf(flameLvl[i], flameVal[i]);   // kabel lepas: abaikan
  }
  bool warm = now < GAS_WARMUP_MS;
  for (uint8_t i = 0; i < GAS_COUNT; i++) {
    int raw = readAvg(GAS_PINS[i], 4);
    gasVal[i] = sensorsPrimed ? (gasVal[i] * 3 + raw) / 4 : raw;
    gasLvl[i] = (warm || gasErr[i]) ? 0 : gasLevelOf(gasLvl[i], gasVal[i]);   // pemanasan / kabel lepas: jangan alarm
  }
#if HAS_BATTERY_SENSE
  unsigned long mv = (unsigned long)readAvg(PIN_BATTERY, 8) * 5000UL / 1023UL * BAT_DIVIDER_X100 / 100UL;
  batMv = sensorsPrimed ? (batMv * 7 + (int)mv) / 8 : (int)mv;
#endif
  sensorsPrimed = true;
}

// ==================================================================
//  Mode otomatis
// ==================================================================
static void enterState(State s, unsigned long now) { state = s; stateSince = now; }

// -1 = api di kiri, 0 = lurus, +1 = api di kanan (pakai titik berat intensitas)
static int8_t steerDir() {
  long num = 0, den = 0;
  for (uint8_t i = 0; i < FLAME_COUNT; i++) {
    int w = (flameWarn + HYSTERESIS) - flameVal[i];
    if (w > 0) { num += (long)w * FLAME_POS[i] * 100L; den += w; }
  }
  if (den == 0) return 0;
  long pos = num / den;           // -100..100
  if (pos > 30) return 1;
  if (pos < -30) return -1;
  return 0;
}

static void autoStep(unsigned long now) {
  bool anyWarn = false, anyFire = false;
  for (uint8_t i = 0; i < FLAME_COUNT; i++) {
    if (flameLvl[i] >= 1) anyWarn = true;
    if (flameLvl[i] == 2) anyFire = true;
  }
  if (anyWarn) { if (!warnSince) warnSince = now; calmSince = 0; }
  else         { warnSince = 0; if (!calmSince) calmSince = now; }

  switch (state) {
    case ST_IDLE:
      motorStop(); pumpSet(false); nozTarget = NOZ_HOME;
      if (warnSince && now - warnSince > 300) enterState(ST_TURN, now);
      break;

    case ST_TURN: {
      int8_t dir = steerDir();
      // tanpa servo, nozzle hanya bisa menyemprot lurus: putar dulu sampai api tepat di depan
      if (anyFire && (USE_NOZZLE || dir == 0)) { motorStop(); enterState(ST_SPRAY, now); sprayStart = now; }
      else if (!anyWarn && calmSince && now - calmSince > 2000) { motorStop(); enterState(ST_IDLE, now); }
      else if (dir == 0) enterState(ST_APPROACH, now);
      else motorSet(dir * autoTurnPwm, -dir * autoTurnPwm);   // putar di tempat
      break;
    }

    case ST_APPROACH: {
      int8_t dir = steerDir();
      if (anyFire && (USE_NOZZLE || dir == 0)) { motorStop(); enterState(ST_SPRAY, now); sprayStart = now; }
      else if (!anyWarn && calmSince && now - calmSince > 2000) { motorStop(); enterState(ST_IDLE, now); }
      else if (dir != 0) enterState(ST_TURN, now);
      else motorSet(autoFwdPwm, autoFwdPwm);
      break;
    }

    case ST_SPRAY: {
      pumpSet(true);
#if USE_NOZZLE
      motorStop();
      nozTarget = NOZ_HOME + (int)(((now / 400) % 2 == 0) ? NOZ_SWEEP : -NOZ_SWEEP);   // ayun kiri-kanan
#else
      // nozzle mati menghadap depan: kalau api bergeser ke samping, badan robot yang diputar
      // (pompa tetap menyala, batas PUMP_MAX_ON_MS tetap dihitung dari awal menyemprot)
      int8_t dir = steerDir();
      if (dir) motorSet(dir * autoTurnPwm, -dir * autoTurnPwm);
      else     motorStop();
#endif
      if (calmSince && now - calmSince > 2500) { pumpSet(false); enterState(ST_REST, now); }
      else if (now - sprayStart > PUMP_MAX_ON_MS) { pumpSet(false); enterState(ST_REST, now); }
      if (state != ST_SPRAY) motorStop();
      break;
    }

    case ST_REST:
      motorStop(); pumpSet(false); nozTarget = NOZ_HOME;
      if (anyFire && now - stateSince > PUMP_REST_MS) { enterState(ST_SPRAY, now); sprayStart = now; }
      else if (!anyWarn && now - stateSince > 2500) enterState(ST_IDLE, now);
      else if (anyWarn && now - stateSince > PUMP_REST_MS) enterState(ST_APPROACH, now);
      break;

    default:
      enterState(ST_IDLE, now);
  }
}

// ==================================================================
//  Mode manual
// ==================================================================
static void manualStep(unsigned long now) {
  if ((manualX != 0 || manualY != 0) && now - lastDrv > DEADMAN_MS) { manualX = 0; manualY = 0; }   // dead-man
  driveVector(manualX, manualY, speedCap);
  if (drvHintDue) { drvHintDue = false; hintDrive(); }

  if (manualPump && now - lastPumpCmd > DEADMAN_MS) manualPump = false;                              // dead-man pompa
  pumpSet(manualPump);
  nozTarget = nozManual;
}

static void setMode(Mode m, unsigned long now) {
  mode = m;
  manualX = manualY = 0;
  drvHintDue = false;
  manualPump = false;
  motorStop();
  pumpSet(false);
  nozManual = NOZ_HOME;
  nozTarget = NOZ_HOME;
  warnSince = 0; calmSince = 0;
  enterState(m == MODE_AUTO ? ST_IDLE : ST_MANUAL, now);
}

// ==================================================================
//  Telemetri
// ==================================================================
static const char* stateName() {
  if (mode == MODE_MANUAL) return "manual";
  switch (state) {
    case ST_TURN:     return "turn";
    case ST_APPROACH: return "approach";
    case ST_SPRAY:    return "spray";
    case ST_REST:     return "rest";
    default:          return "idle";
  }
}

static void printIntArray(const int* a, uint8_t n) {
  Serial.print('[');
  for (uint8_t i = 0; i < n; i++) { if (i) Serial.print(','); Serial.print(a[i]); }
  Serial.print(']');
}
static void printLvlArray(const uint8_t* a, uint8_t n) {
  Serial.print('[');
  for (uint8_t i = 0; i < n; i++) { if (i) Serial.print(','); Serial.print((int)a[i]); }
  Serial.print(']');
}

static void sendInfo() {
  Serial.print(F("{\"t\":\"info\",\"robot\":\"fireguard\",\"fw\":\"" FW_VERSION "\",\"flame\":" FLAME_LABELS_JSON
                 ",\"flamePins\":" FLAME_PINS_JSON ",\"gas\":" GAS_LABELS_JSON ",\"gasPins\":" GAS_PINS_JSON ",\"th\":{\"fw\":"));
  Serial.print(flameWarn);    Serial.print(F(",\"fd\":"));
  Serial.print(flameDanger);  Serial.print(F(",\"gw\":"));
  Serial.print(gasWarn);      Serial.print(F(",\"gd\":"));
  Serial.print(gasDanger);    Serial.print(F("}"));
#if USE_NOZZLE
  Serial.print(F(",\"noz\":{\"min\":"));
  Serial.print(NOZ_MIN);      Serial.print(F(",\"max\":"));
  Serial.print(NOZ_MAX);      Serial.print(F(",\"home\":"));
  Serial.print(NOZ_HOME);     Serial.print(F("}"));
#endif
  Serial.print(F(",\"spd\":{\"turn\":"));
  Serial.print(autoTurnPwm);  Serial.print(F(",\"fwd\":"));
  Serial.print(autoFwdPwm);   Serial.print(F("},\"cfg\":1,\"pump\":1}\n"));
}

static void sendTelemetry(unsigned long now) {
  Serial.print(F("{\"t\":\"tel\",\"up\":")); Serial.print(now / 1000UL);
  Serial.print(F(",\"m\":\""));              Serial.print(mode == MODE_AUTO ? 'A' : 'M');
  Serial.print(F("\",\"st\":\""));           Serial.print(stateName());
  Serial.print(F("\",\"fl\":"));             printIntArray(flameVal, FLAME_COUNT);
  Serial.print(F(",\"fs\":"));               printLvlArray(flameLvl, FLAME_COUNT);
  Serial.print(F(",\"gs\":"));               printIntArray(gasVal, GAS_COUNT);
  Serial.print(F(",\"gl\":"));               printLvlArray(gasLvl, GAS_COUNT);
#if SENSOR_CHECK
  Serial.print(F(",\"fe\":"));               printLvlArray(flameErr, FLAME_COUNT);
  Serial.print(F(",\"ge\":"));               printLvlArray(gasErr, GAS_COUNT);
#endif
  Serial.print(F(",\"gw\":"));               Serial.print(now < GAS_WARMUP_MS ? 1 : 0);
  Serial.print(F(",\"p\":"));                Serial.print(pumpOn ? 1 : 0);
#if USE_NOZZLE
  Serial.print(F(",\"na\":"));               Serial.print(nozCur);
#endif
  Serial.print(F(",\"sp\":"));               Serial.print(lastSpeed);
  Serial.print(F(",\"cap\":"));              Serial.print(speedCap);
#if HAS_BATTERY_SENSE
  Serial.print(F(",\"bat\":"));              Serial.print(batMv);
#endif
  Serial.print(F("}\n"));
}

// ==================================================================
//  Perintah dari dashboard (lewat ESP) atau Serial Monitor
// ==================================================================
static int clampi(long v, int lo, int hi) { return v < lo ? lo : (v > hi ? hi : (int)v); }

static void handleLine(char* line, unsigned long now) {
  char* cmd = strtok(line, " ");
  if (!cmd) return;
  char* a1 = strtok(NULL, " ");
  char* a2 = strtok(NULL, " ");
  char* a3 = strtok(NULL, " ");
  bool manual = (mode == MODE_MANUAL);

  if (!strcmp(cmd, "GET"))  { sendTelemetry(now); return; }
  if (!strcmp(cmd, "INFO")) { sendInfo(); sendTelemetry(now); return; }
  if (!strcmp(cmd, "HELP") || !strcmp(cmd, "?")) { printHelp(); return; }
  if (!strcmp(cmd, "PING")) return;                    // sudah dijawab ESP

  if (!strcmp(cmd, "MODE")) {
    if (a1 && a1[0] == 'A')      setMode(MODE_AUTO, now);
    else if (a1 && a1[0] == 'M') setMode(MODE_MANUAL, now);
    else { hintFormat(H_FMT_MODE, F("MODE A (otomatis) atau MODE M (manual)"), now); return; }
    sendTelemetry(now);
    return;
  }
  if (!strcmp(cmd, "DRV")) {
    if (!a1 || !a2) { hintFormat(H_FMT_DRV, F("DRV x y, x belok -100..100, y maju -100..100. Contoh: DRV 0 60"), now); return; }
    int x = clampi(atol(a1), -100, 100);
    int y = clampi(atol(a2), -100, 100);
    if (!manual) { if (x || y) hintAutoMode(now); return; }
    if ((x || y) && !manualX && !manualY) drvHintDue = true;   // mulai bergerak dari diam
    manualX = x; manualY = y;
    lastDrv = now;
    return;
  }
  if (!strcmp(cmd, "SPD")) {
    if (!a1) { hintFormat(H_FMT_SPD, F("SPD 0..255 (batas kecepatan). Contoh: SPD 200"), now); return; }
    speedCap = clampi(atol(a1), 0, 255);
    return;
  }
  if (!strcmp(cmd, "STOP")) {
    setMode(MODE_MANUAL, now);
    sendTelemetry(now);
    return;
  }
  if (!strcmp(cmd, "PUMP")) {
    if (!a1) { hintFormat(H_FMT_PUMP, F("PUMP 1 (nyala selama perintah terus diulang) atau PUMP 0"), now); return; }
    bool on = (a1[0] == '1');
    if (!manual) { if (on) hintAutoMode(now); return; }
    manualPump = on; lastPumpCmd = now;
    return;
  }
  if (!strcmp(cmd, "CFG")) {
    // CFG F <waspada> <bahaya>  : ambang sensor api (nilai kecil = api)
    // CFG G <waspada> <bahaya>  : ambang sensor gas (nilai besar = gas)
    // CFG A <putar> <maju>      : PWM mode otomatis
    // Dua nilai dikirim sekaligus supaya pasangan ambang selalu diperiksa bersama.
    if (!a1 || !a2 || !a3) { hintFormat(H_FMT_CFG, F("CFG F 700 400 (api), CFG G 350 550 (gas), CFG A 150 140 (PWM otomatis)"), now); return; }
    long v1 = atol(a2), v2 = atol(a3);
    bool ok = true;
    if (a1[0] == 'F' && !a1[1]) {
      ok = v2 >= 1 && v2 < v1 && v1 <= 1023;
      if (ok) { flameWarn = (int)v1; flameDanger = (int)v2; }
    } else if (a1[0] == 'G' && !a1[1]) {
      ok = v1 >= 1 && v1 < v2 && v2 <= 1023;
      if (ok) { gasWarn = (int)v1; gasDanger = (int)v2; }
    } else if (a1[0] == 'A' && !a1[1]) {
      ok = v1 >= 0 && v1 <= 255 && v2 >= 0 && v2 <= 255;
      if (ok) { autoTurnPwm = (int)v1; autoFwdPwm = (int)v2; }
    } else {
      hintFormat(H_FMT_CFG, F("CFG F 700 400 (api), CFG G 350 550 (gas), CFG A 150 140 (PWM otomatis)"), now);
      return;
    }
    if (!ok) {
      if (hintOk(H_FMT_CFG, now))
        Serial.print(F("# CFG ditolak: api waspada > bahaya, gas waspada < bahaya, nilai 1..1023 (PWM 0..255).\n"));
      return;
    }
    sendInfo();                          // ESP dan dashboard melihat nilai baru
    return;
  }
  if (!strcmp(cmd, "NOZ")) {
#if !USE_NOZZLE
    if (hintOk(H_FMT_NOZ, now))
      Serial.print(F("# Robot ini tanpa servo nozzle (USE_NOZZLE 0). Arahkan semprotan dengan memutar robot (DRV).\n"));
    return;
#endif
    if (!a1) { hintFormat(H_FMT_NOZ, F("NOZ " XSTR(NOZ_MIN) ".." XSTR(NOZ_MAX) ". Contoh: NOZ " XSTR(NOZ_HOME)), now); return; }
    if (!manual) { hintAutoMode(now); return; }
    nozManual = clampi(atol(a1), NOZ_MIN, NOZ_MAX);
    return;
  }
  if (hintOk(H_UNKNOWN, now)) {
    Serial.print(F("# Perintah tidak dikenal: ")); Serial.print(cmd);
    Serial.print(F(". Ketik HELP untuk daftar perintah.\n"));
  }
}

static void finishLine(unsigned long now) {
  if (lineLen > 0 && !lineOverflow) { lineBuf[lineLen] = '\0'; handleLine(lineBuf, now); }
  lineLen = 0; lineOverflow = false;
}

static void readSerial(unsigned long now) {
  while (Serial.available() > 0) {
    char c = (char)Serial.read();
    lastRxMs = now;
    if (c == '\n' || c == '\r') {
      finishLine(now);
    } else if (lineLen < sizeof(lineBuf) - 1) {
      lineBuf[lineLen++] = (c >= 'a' && c <= 'z') ? (char)(c - 'a' + 'A') : c;   // huruf kecil juga diterima
    } else {
      lineOverflow = true;      // baris kepanjangan: buang sampai ketemu newline
    }
  }
  // Serial Monitor dengan pilihan "No line ending" tidak mengirim Enter: jalankan setelah jeda
  if ((lineLen > 0 || lineOverflow) && now - lastRxMs >= LINE_IDLE_MS) finishLine(now);
}

// ==================================================================
//  setup & loop
// ==================================================================
void setup() {
  pinMode(PIN_ENA, OUTPUT); pinMode(PIN_IN1, OUTPUT); pinMode(PIN_IN2, OUTPUT);
  pinMode(PIN_ENB, OUTPUT); pinMode(PIN_IN3, OUTPUT); pinMode(PIN_IN4, OUTPUT);
  pumpSet(false);                       // pompa harus mati dulu sebelum apa pun (ditulis sebelum pin jadi OUTPUT,
  pinMode(PIN_PUMP, OUTPUT);            // supaya relay aktif-LOW tidak sempat menyala sesaat)
  pinMode(LED_BUILTIN, OUTPUT);
  motorStop();

#if USE_NOZZLE
  nozzle.attach(PIN_NOZZLE);
  nozzle.write(NOZ_HOME);
#endif

  Serial.begin(SERIAL_BAUD);

  unsigned long now = millis();
  readSensors(now);
  setMode(BOOT_MODE_AUTO ? MODE_AUTO : MODE_MANUAL, now);
  sendInfo();
  Serial.print(F("# FireGuard " FW_VERSION " siap (" XSTR(FLAME_COUNT) " sensor api, " XSTR(GAS_COUNT) " MQ-2, " NOZ_DESC "), "));
#if BOOT_MODE_AUTO
  Serial.print(F("mode OTOMATIS: diam sampai sensor api melihat api.\n"
                 "# Uji dari Serial Monitor: ketik MODE M, lalu DRV 0 60 (maju) atau DRV 60 0 (putar kanan).\n"
                 "# Sensor api belum dipasang? Ketik MODE M dulu, pin yang kosong bisa terbaca seperti ada api.\n"));
#else
  Serial.print(F("mode MANUAL: robot diam. Ketik MODE A (atau pilih Otomatis di dashboard) untuk mulai mencari api.\n"
                 "# Uji dari Serial Monitor: DRV 0 60 (maju) atau DRV 60 0 (putar kanan).\n"));
#endif
  Serial.print(F("# HELP = daftar perintah.\n"));
}

void loop() {
  unsigned long now = millis();

  readSerial(now);

  if (now - lastSensor >= SENSOR_EVERY_MS) { lastSensor = now; readSensors(now); }
#if SENSOR_CHECK
  if (now - lastCheck >= 150) { lastCheck = now; checkOneSensor(); }   // tiap sensor dicek kira-kira tiap 0,6 detik
#endif

  if (mode == MODE_AUTO) autoStep(now);
  else                   manualStep(now);

  nozzleUpdate(now);

  bool anyFire = false;
  for (uint8_t i = 0; i < FLAME_COUNT; i++) if (flameLvl[i] == 2) anyFire = true;
  digitalWrite(LED_BUILTIN, anyFire ? HIGH : LOW);       // LED di board menyala kalau api terdeteksi

  if (now - lastTel >= TEL_EVERY_MS) { lastTel = now; sendTelemetry(now); }
}
