// web_server.h — ESP32 menyajikan dashboard sendiri di http://<alamat robot>/ (port 80).
// ------------------------------------------------------------------
// Dengan ini HP cukup tersambung ke WiFi robot lalu membuka http://192.168.4.1 (atau IP robot di WiFi
// rumah/hotspot): tanpa laptop, tanpa internet. Halaman yang dikirim (web_page.h) dibuat oleh
// tools/robot-web/build.mjs dari dashboard biasa: satu file HTML berisi CSS dan JS, dikompres gzip.
// Setelah terbuka, halaman itu tersambung ke WebSocket robot (port WS_PORT) seperti dashboard biasa.
//
// Server ini sengaja kecil karena hanya ada satu halaman:
//   - koneksi browser dilayani bergantian di loop(), jadi koneksi yang dibuka browser tapi belum dipakai
//     tidak membuat robot berhenti melayani dashboard
//   - halaman dikirim langsung dari flash (tidak disalin ke RAM)
// Matikan dengan WEB_DASHBOARD 0 di config.h kalau flash ESP32 penuh.
#pragma once
#if defined(ESP32) && WEB_DASHBOARD

#include "web_page.h"

namespace web {

constexpr bool sameStr(const char* a, const char* b) {
  return *a == *b && (*a == '\0' || sameStr(a + 1, b + 1));
}

// Hanya halaman robot ini yang masuk ke flash (halaman robot lain tidak pernah dipakai, jadi dibuang
// compiler).
template <bool ECO> struct Page;
template <> struct Page<true> {
  static const uint8_t* data() { return webpage::ECOBOT_GZ; }
  static size_t len() { return webpage::ECOBOT_GZ_LEN; }
};
template <> struct Page<false> {
  static const uint8_t* data() { return webpage::FIREGUARD_GZ; }
  static size_t len() { return webpage::FIREGUARD_GZ_LEN; }
};
typedef Page<sameStr(ROBOT_NAME, "ecobot")> ThisPage;

const uint8_t MAX_CONN = 3;
const uint32_t IDLE_MS = 3000;          // koneksi yang belum mengirim permintaan lengkap dalam 3 detik ditutup
const uint32_t SEND_MS = 6000;          // batas waktu mengirim satu halaman

struct Conn {
  WiFiClient c;
  bool used = false;
  uint32_t t0 = 0;
  char req[80];                          // baris pertama permintaan, mis. "GET /?ws=81 HTTP/1.1"
  uint8_t reqLen = 0;
  bool reqDone = false;
  uint16_t lineChars = 0;                // panjang baris header yang sedang dibaca (0 = baris kosong)
};

static WiFiServer server(80);
static Conn conns[MAX_CONN];

static void writeText(WiFiClient& c, const char* s) { c.write((const uint8_t*)s, strlen(s)); }

static void sendAll(WiFiClient& c, const uint8_t* p, size_t n) {
  OtaNetWait wait;                       // pengiriman ke HP yang lambat tidak dianggap loop() macet
  uint32_t t0 = millis();
  while (n > 0 && c.connected() && millis() - t0 < SEND_MS) {
    size_t w = c.write(p, n > 1436 ? 1436 : n);
    if (w == 0) { delay(2); continue; }
    p += w;
    n -= w;
  }
}

static void respond(Conn& k) {
  WiFiClient& c = k.c;
  const bool get = strncmp(k.req, "GET ", 4) == 0;
  const bool head = strncmp(k.req, "HEAD ", 5) == 0;
  const char* path = strchr(k.req, ' ');
  path = path ? path + 1 : "";
  const size_t plen = strcspn(path, " ?");   // tanpa ?query

  if (!get && !head) {
    writeText(c, "HTTP/1.1 405 Method Not Allowed\r\nAllow: GET, HEAD\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
  } else if (plen == 12 && strncmp(path, "/favicon.ico", 12) == 0) {
    writeText(c, "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
  } else if (!(plen == 1 || (plen == 11 && strncmp(path, "/index.html", 11) == 0))) {
    // alamat lain (mis. /fireguard/ dari kebiasaan di laptop): arahkan ke halaman utama
    writeText(c, "HTTP/1.1 302 Found\r\nLocation: /\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
#if WS_PORT != 81
  } else if (!strstr(path, "ws=")) {
    // halaman memakai port WebSocket 81 kecuali diberi tahu lewat ?ws=
    char h[128];
    snprintf(h, sizeof(h), "HTTP/1.1 302 Found\r\nLocation: /?ws=%u\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", (unsigned)WS_PORT);
    writeText(c, h);
#endif
  } else {
    char h[200];
    snprintf(h, sizeof(h),
             "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Encoding: gzip\r\n"
             "Content-Length: %u\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
             (unsigned)ThisPage::len());
    writeText(c, h);
    if (get) sendAll(c, ThisPage::data(), ThisPage::len());
  }
  c.stop();
}

}  // namespace web

static void webBegin() {
  web::server.begin();
  MDNS.addService("http", "tcp", 80);
  IPAddress ip = apMode ? WiFi.softAPIP() : WiFi.localIP();
  LOG("Dashboard dari HP/laptop: http://%s/ (atau http://%s.local/)\n", ip.toString().c_str(), NET_HOSTNAME);
}

static void webLoop() {
  using namespace web;
  WiFiClient nc = server.accept();
  if (nc) {
    Conn* slot = nullptr;
    for (Conn& k : conns) if (!k.used) { slot = &k; break; }
    if (!slot) {                         // semua terpakai: tutup yang paling lama menunggu
      slot = &conns[0];
      for (Conn& k : conns) if ((int32_t)(k.t0 - slot->t0) < 0) slot = &k;
      slot->c.stop();
    }
    slot->c = nc;
    slot->used = true;
    slot->t0 = millis();
    slot->reqLen = 0;
    slot->req[0] = '\0';
    slot->reqDone = false;
    slot->lineChars = 0;
  }

  for (Conn& k : conns) {
    if (!k.used) continue;
    bool complete = false;
    for (int budget = 600; budget > 0 && k.c.available() > 0; budget--) {
      int ch = k.c.read();
      if (ch < 0) break;
      if (ch == '\n') {
        if (!k.reqDone) {
          if (k.reqLen > 0) k.reqDone = true;      // baris kosong sebelum permintaan diabaikan
        } else if (k.lineChars == 0) {
          complete = true;                           // baris kosong = akhir header
          break;
        }
        k.lineChars = 0;
      } else if (ch != '\r') {
        if (!k.reqDone) {
          if (k.reqLen < sizeof(k.req) - 1) { k.req[k.reqLen++] = (char)ch; k.req[k.reqLen] = '\0'; }
        } else if (k.lineChars < 1000) {
          k.lineChars++;
        }
      }
    }
    if (complete) {
      respond(k);
      k.used = false;
    } else if (!k.c.connected() || millis() - k.t0 > IDLE_MS) {
      k.c.stop();
      k.used = false;
    }
  }
}

#else
static inline void webBegin() {}
static inline void webLoop() {}
#endif
