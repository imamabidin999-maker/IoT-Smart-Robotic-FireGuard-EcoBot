// Membaca halaman dashboard yang tersimpan di firmware/esp_bridge/web_page.h (isi yang masuk ke flash
// ESP32). Dipakai uji bridge-host dan uji e2e.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sketchDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../firmware/esp_bridge');

/** { FIREGUARD: Buffer gzip, ECOBOT: Buffer gzip } */
export function pagesFromHeader() {
  const t = fs.readFileSync(path.join(sketchDir, 'web_page.h'), 'utf8');
  const out = {};
  for (const m of t.matchAll(/static const uint8_t (\w+)_GZ\[\] = \{([^}]*)\}/g)) {
    out[m[1]] = Buffer.from(m[2].split(',').map((x) => parseInt(x.trim(), 16)));
  }
  return out;
}
