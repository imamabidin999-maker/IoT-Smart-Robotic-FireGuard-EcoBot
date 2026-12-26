// robot_name.h — memeriksa ROBOT_NAME saat kompilasi (dipakai esp_bridge.ino).
// ------------------------------------------------------------------
// ROBOT_NAME "auto": jenis robot dibaca dari pesan info Uno saat ESP menyala (lihat detectRobot() di
// esp_bridge.ino). Firmware-nya tetap satu, bernama "auto-bridge", jadi bisa dipindah ke robot mana saja.
// Ditaruh di header supaya Arduino IDE tidak membuat prototipe untuk fungsi constexpr di bawah.
#pragma once

constexpr bool sameStr(const char* a, const char* b) {
  return *a == *b && (*a == '\0' || sameStr(a + 1, b + 1));
}

static constexpr bool ROBOT_AUTO = sameStr(ROBOT_NAME, "auto");

#if defined(ESP8266)
static_assert(!ROBOT_AUTO, "ROBOT_NAME \"auto\" hanya untuk ESP32. Di ESP8266 isi \"fireguard\" atau \"ecobot\".");
#endif
static_assert(ROBOT_AUTO || sameStr(ROBOT_NAME, "fireguard") || sameStr(ROBOT_NAME, "ecobot"),
              "ROBOT_NAME harus \"fireguard\", \"ecobot\", atau \"auto\"");
