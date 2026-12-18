/* Schmi3de Print – Kernfunktionen (ohne Browser-Abhängigkeiten, testbar in Node)
 * Bildanalyse (Etikett finden), 1-Bit-Wandlung, TSPL- und ZPL-Erzeugung, Sendungsnummern. */
(function (root) {
  'use strict';

  // ---- Etikett auf der Seite finden ------------------------------------------------------
  // gray: Uint8Array (0=schwarz, 255=weiss), w/h in Pixeln, pxPerMm: Auflösung der Analyse.
  // Liefert {x,y,w,h} in Pixeln oder null bei leerer Seite.
  function findLabelBox(gray, w, h, pxPerMm, opts) {
    opts = opts || {};
    const thr = opts.threshold || 200;
    const dark = new Uint8Array(w * h);
    let total = 0;
    for (let i = 0; i < w * h; i++) if (gray[i] < thr) { dark[i] = 1; total++; }
    if (total < 20) return null; // leere Seite
    removeLongThinLines(dark, w, h, pxPerMm);
    const gap = Math.max(2, Math.round((opts.gapMm || 6) * pxPerMm));
    const blocks = [];
    xyCut(dark, w, 0, 0, w, h, gap, 0, blocks);
    if (!blocks.length) return null;
    // Größter Block (Fläche) = Versandetikett; Kleinkram (Hinweistexte) fällt weg.
    blocks.sort((a, b) => b.w * b.h - a.w * a.h);
    let best = { ...blocks[0] };
    // Nahe Blöcke (<= 15 mm) dazunehmen, solange das Ergebnis höchstens A5-groß bleibt
    const near = 15 * pxPerMm, maxA = 160 * pxPerMm, maxB = 220 * pxPerMm;
    for (let changed = true; changed;) {
      changed = false;
      for (const b of blocks) {
        const nx = Math.min(best.x, b.x), ny = Math.min(best.y, b.y);
        const nw = Math.max(best.x + best.w, b.x + b.w) - nx, nh = Math.max(best.y + best.h, b.y + b.h) - ny;
        if (nw === best.w && nh === best.h) continue;
        const dx = Math.max(0, b.x - (best.x + best.w), best.x - (b.x + b.w)), dy = Math.max(0, b.y - (best.y + best.h), best.y - (b.y + b.h));
        if (Math.max(dx, dy) <= near && Math.min(nw, nh) <= maxA && Math.max(nw, nh) <= maxB) { best = { x: nx, y: ny, w: nw, h: nh }; changed = true; }
      }
    }
    // Kleine Nachbarblöcke, die direkt am Etikett hängen (z. B. Logo), einschließen
    const pad = Math.round(1 * pxPerMm);
    return clampBox({ x: best.x - pad, y: best.y - pad, w: best.w + 2 * pad, h: best.h + 2 * pad }, w, h);
  }

  function clampBox(b, w, h) {
    const x = Math.max(0, b.x), y = Math.max(0, b.y);
    return { x, y, w: Math.min(w, b.x + b.w) - x, h: Math.min(h, b.y + b.h) - y };
  }

  // Schnittlinien entfernen: dünn (<= 0,8 mm) und entweder fast seitenbreit (> 90 %)
  // oder gestrichelt (Füllgrad < 75 %) über mehr als die halbe Seite. Etikettenrahmen bleiben erhalten.
  function removeLongThinLines(d, w, h, pxPerMm) {
    const maxThick = Math.max(2, Math.round(0.8 * pxPerMm));
    const rowLong = new Uint8Array(h), colLong = new Uint8Array(w);
    const isCut = (first, last, cnt, dim) => {
      const ext = last - first + 1;
      return first >= 0 && (ext > 0.9 * dim || (ext > 0.5 * dim && cnt / ext < 0.75 && cnt > 0.2 * dim));
    };
    for (let y = 0; y < h; y++) {
      let first = -1, last = -1, cnt = 0;
      for (let x = 0; x < w; x++) if (d[y * w + x]) { if (first < 0) first = x; last = x; cnt++; }
      if (isCut(first, last, cnt, w)) rowLong[y] = 1;
    }
    for (let x = 0; x < w; x++) {
      let first = -1, last = -1, cnt = 0;
      for (let y = 0; y < h; y++) if (d[y * w + x]) { if (first < 0) first = y; last = y; cnt++; }
      if (isCut(first, last, cnt, h)) colLong[x] = 1;
    }
    clearBands(rowLong, h, maxThick, y => { for (let x = 0; x < w; x++) d[y * w + x] = 0; });
    clearBands(colLong, w, maxThick, x => { for (let y = 0; y < h; y++) d[y * w + x] = 0; });
  }
  function clearBands(flags, n, maxThick, clear) {
    for (let i = 0; i < n;) {
      if (!flags[i]) { i++; continue; }
      let j = i; while (j < n && flags[j]) j++;
      if (j - i <= maxThick) for (let k = i; k < j; k++) clear(k);
      i = j;
    }
  }

  // Rekursiver XY-Schnitt an weißen Streifen >= gap
  function xyCut(d, W, x0, y0, w, h, gap, depth, out) {
    // enges Rechteck um Inhalt
    let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if (d[y * W + x]) {
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    if (maxX < 0) return;
    x0 = minX; y0 = minY; w = maxX - minX + 1; h = maxY - minY + 1;
    if (depth > 6) { out.push({ x: x0, y: y0, w, h }); return; }
    const rows = new Uint32Array(h), cols = new Uint32Array(w);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y0 + y) * W + x0 + x]) { rows[y]++; cols[x]++; }
    const cutY = findGap(rows, gap), cutX = findGap(cols, gap);
    // den breiteren Spalt zuerst schneiden
    const useY = cutY && (!cutX || cutY.len >= cutX.len);
    if (useY) {
      xyCut(d, W, x0, y0, w, cutY.start, gap, depth + 1, out);
      xyCut(d, W, x0, y0 + cutY.start + cutY.len, w, h - cutY.start - cutY.len, gap, depth + 1, out);
    } else if (cutX) {
      xyCut(d, W, x0, y0, cutX.start, h, gap, depth + 1, out);
      xyCut(d, W, x0 + cutX.start + cutX.len, y0, w - cutX.start - cutX.len, h, gap, depth + 1, out);
    } else out.push({ x: x0, y: y0, w, h });
  }
  function findGap(p, gap) {
    let best = null;
    for (let i = 0; i < p.length;) {
      if (p[i]) { i++; continue; }
      let j = i; while (j < p.length && !p[j]) j++;
      if (j - i >= gap && i > 0 && j < p.length && (!best || j - i > best.len)) best = { start: i, len: j - i };
      i = j;
    }
    return best;
  }

  // ---- Platzierung auf dem Etikett ------------------------------------------------------
  // box in PDF-Punkten (1/72 Zoll). Liefert Drehung und Skalierung (Punkte -> Druckpunkte).
  function planPlacement(boxPt, labelDotsW, labelDotsH, dpi, opts) {
    opts = opts || {};
    const marginDots = Math.round((opts.marginMm == null ? 1 : opts.marginMm) / 25.4 * dpi);
    let rotate = 0;
    if (opts.rotate === 'auto' || opts.rotate == null) rotate = boxPt.w > boxPt.h * 1.05 ? 90 : 0;
    else rotate = +opts.rotate;
    const bw = rotate % 180 ? boxPt.h : boxPt.w, bh = rotate % 180 ? boxPt.w : boxPt.h;
    const availW = labelDotsW - 2 * marginDots, availH = labelDotsH - 2 * marginDots;
    let scale = Math.min(availW / bw, availH / bh); // Druckpunkte je PDF-Punkt, Seitenverhältnis bleibt
    const native = dpi / 72;
    // Etiketten, die nahezu 1:1 passen (±4 %), unverändert lassen -> Barcodes exakt
    if (Math.abs(scale / native - 1) < 0.04 && bw * native <= labelDotsW + 2 && bh * native <= labelDotsH + 2) scale = native;
    return { rotate, scale, outW: Math.round(bw * scale), outH: Math.round(bh * scale) };
  }

  // ---- 1-Bit ---------------------------------------------------------------------------
  // rgba: Uint8ClampedArray (Canvas), liefert {bytesPerRow, height, bits} mit 1 = schwarz
  function rgbaToBits(rgba, w, h, threshold) {
    threshold = threshold || 160;
    const bpr = Math.ceil(w / 8);
    const bits = new Uint8Array(bpr * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const a = rgba[i + 3] / 255;
      const lum = (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) * a + 255 * (1 - a);
      if (lum < threshold) bits[y * bpr + (x >> 3)] |= 0x80 >> (x & 7);
    }
    return { bytesPerRow: bpr, height: h, bits };
  }
  function isBlank(bm) { for (let i = 0; i < bm.bits.length; i++) if (bm.bits[i]) return false; return true; }

  // ---- TSPL ----------------------------------------------------------------------------
  function enc(s) { const a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i) & 255; return a; }
  function concat(parts) {
    let n = 0; parts.forEach(p => n += p.length);
    const out = new Uint8Array(n); let o = 0; parts.forEach(p => { out.set(p, o); o += p.length; });
    return out;
  }
  function tsplHeader(s) {
    return `SIZE ${s.widthMm} mm,${s.heightMm} mm\r\nGAP ${s.gapMm} mm,0 mm\r\nDIRECTION ${s.direction || 0},0\r\n` +
      `REFERENCE 0,0\r\nOFFSET 0 mm\r\nSET TEAR ON\r\nDENSITY ${s.density}\r\nSPEED ${s.speed}\r\nCLS\r\n`;
  }
  // TSPL-BITMAP: Bit 0 = schwarz, darum invertieren
  function tsplBitmapJob(bm, s, copies) {
    const inv = new Uint8Array(bm.bits.length);
    for (let i = 0; i < inv.length; i++) inv[i] = ~bm.bits[i] & 255;
    const xOff = Math.max(0, Math.floor((s.dotsW - bm.bytesPerRow * 8) / 2)) || 0;
    return concat([enc(tsplHeader(s) + `BITMAP ${xOff},0,${bm.bytesPerRow},${bm.height},0,`), inv,
      enc(`\r\nPRINT 1,${copies || 1}\r\n`)]);
  }
  function tsplTestText(s) {
    return enc(tsplHeader(s) +
      `BOX 16,16,${s.dotsW - 16},${s.dotsH - 16},4\r\n` +
      `TEXT 60,80,"4",0,1,1,"Schmi3de Print"\r\nTEXT 60,160,"3",0,1,1,"TSPL-Test OK"\r\n` +
      `BARCODE 60,240,"128",120,1,0,3,3,"SCHMI3DE"\r\nPRINT 1,1\r\n`);
  }

  // ---- ZPL -----------------------------------------------------------------------------
  function zplRepeat(ch, n) {
    let s = '';
    while (n > 0) {
      const k = Math.min(n, 419);
      const hi = Math.floor(k / 20), lo = k % 20;
      s += (hi ? String.fromCharCode(102 + hi) : '') + (lo ? String.fromCharCode(70 + lo) : '') + ch;
      n -= k;
    }
    return s;
  }
  function zplCompressRow(hex) {
    if (/^0+$/.test(hex)) return ',';
    if (/^F+$/.test(hex)) return '!';
    hex = hex.replace(/0+$/, m => m.length > 1 ? ',' : m);
    let out = '';
    for (let i = 0; i < hex.length;) {
      const c = hex[i]; let j = i; while (j < hex.length && hex[j] === c) j++;
      const n = j - i; out += (n > 2 && c !== ',') ? zplRepeat(c, n) : c.repeat(n); i = j;
    }
    return out;
  }
  function zplBitmapJob(bm, s, copies) {
    const H = '0123456789ABCDEF';
    let prev = null, body = '';
    for (let y = 0; y < bm.height; y++) {
      let hex = '';
      for (let x = 0; x < bm.bytesPerRow; x++) { const b = bm.bits[y * bm.bytesPerRow + x]; hex += H[b >> 4] + H[b & 15]; }
      body += hex === prev ? ':' : zplCompressRow(hex);
      prev = hex;
    }
    const total = bm.bytesPerRow * bm.height;
    return enc(`^XA^PW${s.dotsW}^LL${s.dotsH}^LH0,0^MD${Math.max(-30, Math.min(30, (s.density - 8) * 2))}` +
      `^PR${s.speed}^FO0,0^GFA,${total},${total},${bm.bytesPerRow},${body}^FS^PQ${copies || 1}^XZ\r\n`);
  }
  function zplTestText(s) {
    return enc(`^XA^PW${s.dotsW}^LL${s.dotsH}^FO16,16^GB${s.dotsW - 32},${s.dotsH - 32},4^FS` +
      `^FO60,80^A0N,60,60^FDSchmi3de Print^FS^FO60,160^A0N,40,40^FDZPL-Test OK^FS` +
      `^FO60,240^BCN,120,Y,N,N^FDSCHMI3DE^FS^XZ\r\n`);
  }

  // ---- Sendungsnummern -----------------------------------------------------------------
  function extractShipment(text) {
    const t = (text || '').replace(/\s+/g, ' ');
    const r = { tracking: null, trackId: null, carrier: null };
    if (/\bGLS\b/i.test(t)) r.carrier = 'GLS';
    let m = t.match(/(?:Paket(?:nummer|-?nr\.?)|Parcel\s*(?:no\.?|number)|Sendungs(?:nummer|-?nr\.?)|Paket\s*Nr\.?)\D{0,15}(\d{11,14})/i);
    if (m) r.tracking = m[1];
    if (!r.tracking) { m = t.match(/(?<![\d])(\d{11,12})(?![\d])/); if (m) r.tracking = m[1]; }
    m = t.match(/Track[\s-]*ID\W{0,3}([A-Z0-9]{8})\b/i);
    if (m) r.trackId = m[1].toUpperCase();
    return r;
  }

  const api = { findLabelBox, planPlacement, rgbaToBits, isBlank, tsplBitmapJob, tsplTestText,
    zplBitmapJob, zplTestText, zplCompressRow, extractShipment, concat, enc };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.S3Core = api;
})(typeof self !== 'undefined' ? self : this);
