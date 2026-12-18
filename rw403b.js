/* Schmi3de Print – MUNBYN RW403B Bluetooth-LE-Protokoll (Dienst ABF0)
 * Eigene Umsetzung des herstellerspezifischen Übertragungsformats:
 *  - ABF1: Steuerbefehle (Schreiben mit Bestätigung)
 *  - ABF3: Antworten des Druckers (Benachrichtigungen)
 *  - ABF4: Bilddaten (Schreiben ohne Bestätigung)
 * Rahmen: 0x55, Länge (14 Bit) + Prüfsumme, Protobuf-Nachricht.
 * Bilddaten: 1 Bit je Punkt (1 = schwarz), zeilenweise, heatshrink-komprimiert (Fenster 11, Vorschau 4). */
(function (root) {
  'use strict';
  const uuid = n => `0000${n}-0000-1000-8000-00805f9b34fb`;
  const SERVICE = uuid('abf0'), CONTROL = uuid('abf1'), NOTIFY = uuid('abf3'), DATA = uuid('abf4');
  const EV = { deviceInfo: 1, selfTest: 2, devicePrint: 4, cancel: 5, report: 6, printEnd: 10 };

  // ---- Protobuf (nur das Nötige) ----
  function varint(out, v) { v = BigInt(v); do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; out.push(b); } while (v); }
  function fVarint(out, f, v) { varint(out, f << 3); varint(out, v); }
  function fSint(out, f, v) { fVarint(out, f, v >= 0 ? 2 * v : -2 * v - 1); }
  function fBytes(out, f, bytes) { varint(out, (f << 3) | 2); varint(out, bytes.length); for (const b of bytes) out.push(b); }
  function readFields(buf) {
    const fields = []; let o = 0;
    const rv = () => { let v = 0, s = 0; while (o < buf.length) { const b = buf[o++]; v += (b & 0x7f) * 2 ** s; if (!(b & 0x80)) return v; s += 7; } return null; };
    while (o < buf.length) {
      const key = rv(); if (key == null) break;
      const f = Math.floor(key / 8), t = key & 7;
      if (t === 0) fields.push({ f, v: rv() });
      else if (t === 2) { const n = rv(); fields.push({ f, b: buf.slice(o, o + n) }); o += n; }
      else if (t === 1) o += 8; else if (t === 5) o += 4; else break;
    }
    return fields;
  }
  const utf8 = b => new TextDecoder().decode(b || new Uint8Array());

  // ---- Rahmen ----
  function frame(payload) {
    const n = payload.length;
    if (n > 0x3fff) throw new Error('Rahmen zu groß');
    const out = new Uint8Array(n + 4);
    out[0] = 0x55; out[1] = n & 0xff; out[2] = (n >> 8) & 0xff;
    let c = out[0] ^ out[1] ^ out[2];
    out[2] |= (c & 0x0c) << 4;
    out[3] = (c >> 4) & 0x03;
    for (const b of payload) c ^= b;
    out[3] |= c & 0xfc;
    out.set(payload, 4);
    return out;
  }
  function message(event, payload, sendInt) {
    const m = []; fVarint(m, 1, event);
    if (sendInt != null) fSint(m, 4, sendInt);
    if (payload && payload.length) fBytes(m, 5, payload);
    return frame(Uint8Array.from(m));
  }
  // Zerlegt eingehende Bytes in Nachrichten (Rahmen können über mehrere Pakete verteilt sein)
  class Decoder {
    constructor() { this.buf = []; }
    push(bytes) {
      for (const b of bytes) this.buf.push(b);
      const out = [];
      for (;;) {
        const s = this.buf.indexOf(0x55); if (s < 0) { this.buf = []; break; }
        if (s > 0) this.buf.splice(0, s);
        if (this.buf.length < 4) break;
        const n = (this.buf[1] | (this.buf[2] << 8)) & 0x3fff;
        let c = 0x55 ^ this.buf[1] ^ (this.buf[2] & 0x3f);
        const head = ((this.buf[3] & 3) << 4) | ((((this.buf[1] | (this.buf[2] << 8)) >> 12) & 0x0f));
        if (n === 0 || n > 1156 || head !== (c & 0x3c)) { this.buf.shift(); continue; }
        if (this.buf.length < n + 4) break;
        const p = this.buf.slice(4, 4 + n); for (const b of p) c ^= b;
        if ((c & 0xfc) === (this.buf[3] & 0xfc)) out.push(Uint8Array.from(p));
        this.buf.splice(0, n + 4);
      }
      return out;
    }
  }
  function parse(payload) {
    let event = 0, status = 0, data = null, err = null;
    for (const x of readFields(payload)) {
      if (x.f === 1) event = x.v; else if (x.f === 2) status = x.v; else if (x.f === 3) data = x.b; else if (x.f === 4) err = x.b;
    }
    const code = b => { let c = 0, info = ''; for (const x of readFields(b || new Uint8Array())) { if (x.f === 1) c = x.v; if (x.f === 2) info = utf8(x.b); } return { c, info }; };
    if (event === EV.report) {
      const r = code(data);
      if (r.c === 11 && r.info === '2') return { type: 'section' };
      if (r.c === 10) return { type: 'status', status: parseInt(r.info, 10) || 0, raw: r.info };
      return { type: 'report', code: r.c, info: r.info };
    }
    if (event === EV.deviceInfo && data) {
      const r = { type: 'info', firmware: '', printStatus: 0, paperStatus: 0, paperType: 0 };
      for (const x of readFields(data)) {
        if (x.f === 3) r.firmware = utf8(x.b); else if (x.f === 4) r.paperStatus = x.v;
        else if (x.f === 9) r.printStatus = parseInt(utf8(x.b), 10) || 0; else if (x.f === 10) r.paperType = x.v;
      }
      return r;
    }
    if (status !== 0 && status !== 200) { const r = code(err || data); return { type: 'error', event, status, info: r.info || 'Status ' + status }; }
    return { type: 'ack', event, status };
  }

  // ---- heatshrink (Fenster 2^11, Länge bis 16), gierige Suche ----
  function compress(src) {
    const W = 11, L = 4, WS = 1 << W, ML = 1 << L;
    const out = []; let cur = 0, mask = 0x80;
    const put = (v, bits) => { for (let s = bits - 1; s >= 0; s--) { if ((v >> s) & 1) cur |= mask; mask >>= 1; if (!mask) { out.push(cur); cur = 0; mask = 0x80; } } };
    for (let i = 0; i < src.length;) {
      const start = Math.max(0, i - WS), maxLen = Math.min(ML, src.length - i);
      let bestLen = 0, bestDist = 0;
      if (maxLen >= 2) for (let c = i - 1; c >= start; c--) {
        if (src[c] !== src[i]) continue;
        let l = 1; while (l < maxLen && src[c + l] === src[i + l]) l++;
        if (l > bestLen) { bestLen = l; bestDist = i - c; if (l === maxLen) break; }
      }
      if (bestLen >= 3) { put(0, 1); put(bestDist - 1, W); put(bestLen - 1, L); i += bestLen; }
      else { put(1, 1); put(src[i], 8); i++; }
    }
    if (mask !== 0x80) out.push(cur);
    return Uint8Array.from(out);
  }
  function decompress(data) {
    const W = 11, L = 4; let bit = 0; const out = [];
    const rd = n => { if (bit + n > data.length * 8) return null; let v = 0; for (let k = 0; k < n; k++, bit++) v = (v << 1) | ((data[bit >> 3] >> (7 - (bit & 7))) & 1); return v; };
    for (;;) {
      const t = rd(1); if (t == null) break;
      if (t) { const v = rd(8); if (v == null) break; out.push(v); }
      else { const d = rd(W), l = rd(L); if (d == null || l == null) break; for (let k = 0; k <= l; k++) out.push(out[out.length - d - 1]); }
    }
    return Uint8Array.from(out);
  }

  // ---- Druckauftrag in Abschnitte und Pakete zerlegen ----
  // bitmap: Uint8Array, bytesPerRow*height, 1 = schwarz; widthDots muss durch 8 teilbar sein
  function printSections(bitmap, widthDots, chunk) {
    const whole = compress(bitmap).length;
    const base = whole > 30720 ? 4608 : 8192;
    const secLen = Math.max(widthDots, base - (base % widthDots));
    const total = Math.ceil(bitmap.length / secLen);
    const widthMm = Math.max(1, Math.round(widthDots / 8));
    const imgChunk = Math.max(20, Math.min(400, chunk || 150));
    const sections = [];
    for (let s = 0; s < total; s++) {
      const comp = compress(bitmap.subarray(s * secLen, (s + 1) * secLen));
      const nPk = Math.ceil(comp.length / imgChunk), frames = [];
      for (let p = 0; p < nPk; p++) {
        const m = [];
        fVarint(m, 1, 1);                                  // Seite
        fBytes(m, 2, comp.subarray(p * imgChunk, (p + 1) * imgChunk));
        fSint(m, 3, bitmap.length);                        // gesamte unkomprimierte Länge
        fVarint(m, 4, nPk); fVarint(m, 5, p + 1);          // Pakete im Abschnitt / Nummer
        if (p === 0) fVarint(m, 6, widthMm);               // Breite in mm
        fVarint(m, 7, total); fVarint(m, 8, 1);            // Abschnitte gesamt / komprimiert
        fSint(m, 10, comp.length); fVarint(m, 12, s + 1);  // Abschnittslänge / -nummer
        frames.push(message(EV.devicePrint, Uint8Array.from(m)));
      }
      sections.push({ index: s + 1, frames, compressed: comp.length });
    }
    return sections;
  }

  const FLAGS = ['Drucker ist beschäftigt', 'Papier wird nicht erkannt', 'Druckspeicher ist voll', 'Abdeckung ist geöffnet', 'Papierstau',
    'Druckkopf ist zu heiß', 'Akkustand ist niedrig', 'Motor ist zu heiß', 'Papier wird kalibriert'];
  const statusText = st => st === 0 ? 'bereit' : (FLAGS.filter((_, i) => st & (1 << i)).join(', ') || 'Status ' + st);

  root.RW403B = {
    SERVICE, CONTROL, NOTIFY, DATA, EV, statusText, frame, message, Decoder, parse, compress, decompress, printSections, readFields,
    selfTestFrame: () => message(EV.selfTest), deviceInfoFrame: () => message(EV.deviceInfo),
    printEndFrame: () => message(EV.printEnd), cancelFrame: () => message(EV.cancel)
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.RW403B;
})(typeof self !== 'undefined' ? self : globalThis);
