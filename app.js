/* Schmi3de Print – App-Logik */
{
'use strict';
const C = self.S3Core;
pdfjsLib.GlobalWorkerOptions.workerSrc = 'pdf.worker.min.js';
const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(what + ' – keine Antwort vom Drucker nach ' + ms / 1000 + ' s')), ms))]);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------------------------------------------------------- Einstellungen
const DEFAULTS = {
  lang: 'tspl', density: 10, speed: 3, threshold: 160, chunk: 180, writeMode: 'auto', pause: 1.5,
  widthMm: 101.6, heightMm: 152.4, gapMm: 6, dpi: 203, crop: 'auto', rotate: 'auto', marginMm: 1,
  approval: true, autoPrint: false, pollMin: 10, keepAwake: false, allDevices: false,
  gmailClientId: '', gmailQuery: 'has:attachment filename:pdf (from:gls OR subject:GLS) newer_than:14d',
  ntfyTopic: '', ntfySecret: '', ntfyOn: false, theme: 'auto', charUuid: '', notify: false, proto: '', mbChunk: 150
};
let S = { ...DEFAULTS };
try { Object.assign(S, JSON.parse(localStorage.getItem('s3print.settings') || '{}')); } catch (e) {}
if (S.writeMode !== 'auto' && S.writeMode !== 'response') S.writeMode = 'auto';
if (!S.ntfyTopic) S.ntfyTopic = 'schmi3de-' + rand(16);
if (!S.ntfySecret) S.ntfySecret = rand(10);
function rand(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return [...a].map(b => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join(''); }
function saveSettings() { try { localStorage.setItem('s3print.settings', JSON.stringify(S)); } catch (e) {} }
function dims() {
  if (S.proto === 'munbyn') return { widthMm: 100, heightMm: 150, gapMm: S.gapMm, dpi: 203.2, dotsW: 800, dotsH: 1200, density: S.density, speed: S.speed };
  const dotsW = Math.round(S.widthMm / 25.4 * S.dpi), dotsH = Math.round(S.heightMm / 25.4 * S.dpi);
  return { widthMm: S.widthMm, heightMm: S.heightMm, gapMm: S.gapMm, dpi: S.dpi, dotsW, dotsH, density: S.density, speed: S.speed };
}

// ---------------------------------------------------------------- Protokoll
const logLines = [];
function log(msg, lvl) {
  const t = new Date().toLocaleTimeString('de-DE');
  logLines.push(`${t} ${lvl === 'err' ? '✖ ' : ''}${msg}`);
  if (logLines.length > 600) logLines.shift();
  const el = $('log'); if (el) { el.textContent = logLines.join('\n'); el.scrollTop = el.scrollHeight; }
  (lvl === 'err' ? console.error : console.log)('[S3]', msg);
}
let toastT;
function say(msg) {
  if (!msg) return;
  $('answer').textContent = msg; log('» ' + msg.replace(/\n/g, ' | '));
  const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 9000);
  t.onclick = () => t.hidden = true;
}

// ---------------------------------------------------------------- Datenbank (IndexedDB)
let dbP;
function db() {
  if (!dbP) dbP = new Promise((res, rej) => {
    const r = indexedDB.open('schmi3de-print', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('jobs', { keyPath: 'id' });
      d.createObjectStore('docs', { keyPath: 'id' });
      d.createObjectStore('kv', { keyPath: 'k' });
      d.createObjectStore('inbox', { keyPath: 'id', autoIncrement: true });
    };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbP;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), s = t.objectStore(store); let out;
    const r = fn(s); if (r) r.onsuccess = () => out = r.result;
    t.oncomplete = () => res(out); t.onerror = () => rej(t.error);
  });
}
const dbGetAll = s => tx(s, 'readonly', st => st.getAll());
const dbPut = (s, v) => tx(s, 'readwrite', st => st.put(v));
const dbDel = (s, k) => tx(s, 'readwrite', st => st.delete(k));
const dbGet = (s, k) => tx(s, 'readonly', st => st.get(k));
async function kvGet(k, d) { const r = await dbGet('kv', k); return r ? r.v : d; }
const kvSet = (k, v) => dbPut('kv', { k, v });

let jobs = [];
async function loadJobs() { jobs = (await dbGetAll('jobs')).sort((a, b) => b.created - a.created); }
async function saveJob(j) { await dbPut('jobs', j); const i = jobs.findIndex(x => x.id === j.id); if (i < 0) jobs.unshift(j); else jobs[i] = j; }

// ---------------------------------------------------------------- PDF-Verarbeitung
const docCache = new Map();
async function getPdf(docId) {
  if (docCache.has(docId)) return docCache.get(docId);
  const d = await dbGet('docs', docId);
  if (!d) throw new Error('PDF nicht mehr vorhanden');
  const p = pdfjsLib.getDocument({ data: new Uint8Array(d.bytes) }).promise;
  docCache.set(docId, p);
  return p;
}
async function sha256(buf) {
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// Importiert eine PDF-Datei: jede Seite mit Inhalt wird ein Etikett-Auftrag.
async function importPdf(bytes, meta) {
  const buf = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const hash = await sha256(buf);
  const docId = 'd' + hash.slice(0, 24);
  if (!(await dbGet('docs', docId))) await dbPut('docs', { id: docId, bytes: buf.slice(0) });
  const pdf = await getPdf(docId);
  const created = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const id = docId + '-' + p;
    const existing = jobs.find(j => j.id === id);
    if (existing) { log(`Bereits vorhanden: ${existing.name} (Seite ${p})`); created.push(existing); continue; }
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    const text = tc.items.map(i => i.str).join(' ').replace(/\s+/g, ' ').trim();
    const sh = C.extractShipment(text + ' ' + (meta.subject || ''));
    const job = {
      id, docId, page: p, pages: pdf.numPages, created: Date.now(), source: meta.source, name: meta.name || 'Etikett',
      subject: meta.subject || '', gmailId: meta.gmailId || null, text: text.slice(0, 2000),
      tracking: sh.tracking, trackId: sh.trackId, carrier: sh.carrier || meta.carrier || null,
      status: 'wartet', printCount: 0, printedAt: null, error: null
    };
    // leere Seiten gleich erkennen
    try {
      const r = await renderLabel(job);
      if (r.blank) job.status = 'leer';
    } catch (e) { job.status = 'fehler'; job.error = e.message; }
    if (job.status === 'wartet' && isDuplicate(job)) job.status = 'doppelt';
    await saveJob(job);
    created.push(job);
    log(`Eingereiht: ${job.name} S.${p} – ${job.tracking || 'ohne Sendungsnr.'} – ${job.status}`);
  }
  render();
  return created;
}
function isDuplicate(job) {
  return jobs.some(j => j.id !== job.id && j.status === 'gedruckt' &&
    ((job.tracking && j.tracking === job.tracking) || (job.trackId && j.trackId === job.trackId)));
}

// Etikett rendern: liefert {canvas, bitmap, blank}
const renderCache = new Map();
async function renderLabel(job, override) {
  const o = { crop: S.crop, rotate: S.rotate, ...(job.override || {}), ...(override || {}) };
  const key = job.id + JSON.stringify(o) + dims().dotsW + S.widthMm + S.heightMm + S.dpi + S.threshold + S.marginMm;
  if (renderCache.has(key)) return renderCache.get(key);
  const pdf = await getPdf(job.docId);
  const page = await pdf.getPage(job.page);
  const d = dims();
  const base = page.getViewport({ scale: 1 });
  // 1) Analyse in ~4 px/mm
  const pxPerMm = 4, s0 = pxPerMm * 25.4 / 72;
  const v0 = page.getViewport({ scale: s0 });
  const c0 = canvas(Math.ceil(v0.width), Math.ceil(v0.height));
  await page.render({ canvasContext: c0.getContext('2d'), viewport: v0 }).promise;
  const id0 = c0.getContext('2d').getImageData(0, 0, c0.width, c0.height).data;
  const gray = new Uint8Array(c0.width * c0.height);
  for (let i = 0; i < gray.length; i++) gray[i] = (id0[i * 4] * 299 + id0[i * 4 + 1] * 587 + id0[i * 4 + 2] * 114) / 1000;
  // Seite hat bereits Etikettengröße (±8 %, auch quer) -> ganze Seite unverändert verwenden
  const pw = base.width / 72 * 25.4, ph = base.height / 72 * 25.4;
  const near = (a, b) => Math.abs(a / b - 1) < 0.08;
  const nativeSize = (near(pw, S.widthMm) && near(ph, S.heightMm)) || (near(pw, S.heightMm) && near(ph, S.widthMm));
  let box = (o.crop === 'page' || (o.crop === 'auto' && nativeSize)) ? { x: 0, y: 0, w: c0.width, h: c0.height } : C.findLabelBox(gray, c0.width, c0.height, pxPerMm);
  if (box && nativeSize && C.isBlank(C.rgbaToBits(id0, c0.width, c0.height, 200))) box = null;
  if (!box) { const r = { blank: true, canvas: null, bitmap: null }; renderCache.set(key, r); return r; }
  const full = box.x === 0 && box.y === 0 && box.w === c0.width && box.h === c0.height;
  const boxPt = full ? { x: 0, y: 0, w: base.width, h: base.height } : { x: box.x / s0, y: box.y / s0, w: box.w / s0, h: box.h / s0 };
  // 2) Platzierung berechnen und Ausschnitt direkt in Druckauflösung rendern (keine Nachskalierung)
  const pl = C.planPlacement(boxPt, d.dotsW, d.dotsH, d.dpi, { rotate: o.rotate, marginMm: S.marginMm });
  const k = pl.scale;
  const sw = Math.round(boxPt.w * k), shh = Math.round(boxPt.h * k);
  const v1 = page.getViewport({ scale: k, offsetX: -boxPt.x * k, offsetY: -boxPt.y * k });
  const c1 = canvas(sw, shh);
  const x1 = c1.getContext('2d'); x1.fillStyle = '#fff'; x1.fillRect(0, 0, sw, shh);
  await page.render({ canvasContext: x1, viewport: v1, background: 'rgba(255,255,255,1)' }).promise;
  // 3) Auf Etikett setzen, 90°-Schritte pixelgenau
  const out = canvas(d.dotsW, d.dotsH);
  const x = out.getContext('2d');
  x.imageSmoothingEnabled = false;
  x.fillStyle = '#fff'; x.fillRect(0, 0, d.dotsW, d.dotsH);
  const rw = pl.rotate % 180 ? shh : sw, rh = pl.rotate % 180 ? sw : shh;
  const dx = Math.max(0, Math.round((d.dotsW - rw) / 2)), dy = Math.max(0, Math.round((d.dotsH - rh) / 2));
  const T = { 0: [1, 0, 0, 1, dx, dy], 90: [0, 1, -1, 0, dx + rw, dy], 180: [-1, 0, 0, -1, dx + rw, dy + rh], 270: [0, -1, 1, 0, dx, dy + rh] }[pl.rotate];
  x.setTransform(...T); x.drawImage(c1, 0, 0); x.setTransform(1, 0, 0, 1, 0, 0);
  const img = x.getImageData(0, 0, d.dotsW, d.dotsH);
  const bm = C.rgbaToBits(img.data, d.dotsW, d.dotsH, S.threshold);
  // Vorschau = exakt das, was gedruckt wird (1-Bit)
  const px = img.data;
  for (let yy = 0; yy < d.dotsH; yy++) for (let xx = 0; xx < d.dotsW; xx++) {
    const on = bm.bits[yy * bm.bytesPerRow + (xx >> 3)] & (0x80 >> (xx & 7)), i = (yy * d.dotsW + xx) * 4;
    px[i] = px[i + 1] = px[i + 2] = on ? 0 : 255; px[i + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  const r = { blank: C.isBlank(bm), canvas: out, bitmap: bm, placement: pl, box: boxPt, pageSize: { w: base.width, h: base.height } };
  renderCache.set(key, r);
  if (renderCache.size > 40) renderCache.delete(renderCache.keys().next().value);
  return r;
}
function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }

function buildJobBytes(bm, copies) {
  const d = dims();
  return S.lang === 'zpl' ? C.zplBitmapJob(bm, d, copies) : C.tsplBitmapJob(bm, d, copies);
}

// ---------------------------------------------------------------- Drucker (BLE + Web Serial)
const SPP = '00001101-0000-1000-8000-00805f9b34fb';
const u16 = n => `0000${n}-0000-1000-8000-00805f9b34fb`;
const KNOWN_SERVICES = [u16('18f0'), u16('ff00'), u16('ffe0'), u16('fee7'), u16('ae30'), u16('ae00'), u16('fff0'), u16('ff80'),
  u16('ab00'), u16('ffb0'), '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2', '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
  '0000af30-0000-1000-8000-00805f9b34fb', '0000fea6-0000-1000-8000-00805f9b34fb', '38eb4a80-c570-11e3-9507-0002a5d5c51b'];
KNOWN_SERVICES.push(RW403B.SERVICE);
const PREFERRED_CHARS = [u16('2af1'), u16('ff02'), u16('ffe1'), u16('ae01'), u16('fff2'), '49535343-8841-43f4-a8d4-ecbe34729bb3',
  'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f', '6e400002-b5a3-f393-e0a9-e50e24dcca9e'];

const printer = {
  kind: null, device: null, ch: null, port: null, writer: null, busy: false,
  get connected() { return this.kind === 'ble' ? !!(this.device?.gatt?.connected && this.ch) : this.kind === 'spp' ? !!this.writer : false; }
};
function setPState(text, cls) {
  $('pstate').textContent = text;
  $('pchip').className = 'chip ' + (cls || '');
}
function updatePState() {
  if (printer.busy) return;
  if (printer.connected) setPState((printer.device?.name || 'Drucker') + ' verbunden', 'on');
  else setPState('Drucker getrennt');
}

async function connectBle() {
  if (!navigator.bluetooth) throw new Error('Dieser Browser kann kein Bluetooth LE. Bitte Chrome auf Android verwenden.');
  const opts = S.allDevices ? { acceptAllDevices: true, optionalServices: KNOWN_SERVICES } :
    { filters: [{ namePrefix: 'RW' }, { namePrefix: 'MUNBYN' }, { namePrefix: 'Munbyn' }, { namePrefix: 'Printer' }, { namePrefix: 'BT' }, { services: [RW403B.SERVICE] },
      { services: [u16('18f0')] }, { services: [u16('ff00')] }, { services: [u16('ffe0')] }], optionalServices: KNOWN_SERVICES };
  const dev = await navigator.bluetooth.requestDevice(opts);
  await attachBle(dev);
}
let attaching = null;
function attachBle(dev) {
  if (attaching) return attaching;
  attaching = attachBleInner(dev).finally(() => attaching = null);
  return attaching;
}
async function attachBleInner(dev) {
  printer.kind = 'ble'; printer.device = dev;
  dev.removeEventListener('gattserverdisconnected', onBleLost);
  dev.addEventListener('gattserverdisconnected', onBleLost);
  setPState('Verbinde …', 'busy');
  say('Verbinde mit ' + (dev.name || 'Drucker') + ' …');
  log('Verbinde GATT …');
  const srv = await withTimeout(dev.gatt.connect(), 15000, 'Verbindungsaufbau');
  log('GATT verbunden, lese Dienste …');
  const services = await withTimeout(srv.getPrimaryServices(), 10000, 'Dienste lesen');
  const abf = services.find(x => x.uuid === RW403B.SERVICE);
  if (abf) return attachMunbyn(dev, abf);
  if (/RW40/i.test(dev.name || '')) log('Druckdienst ABF0 nicht freigegeben – bitte einmal „Suchen (Bluetooth LE)“ tippen und den Drucker neu auswählen.');
  const found = [];
  for (const s of services) {
    let chars = []; try { chars = await withTimeout(s.getCharacteristics(), 8000, 'Kanäle lesen'); } catch (e) { log('Kanäle ' + s.uuid + ': ' + e.message); }
    for (const c of chars) found.push({ s: s.uuid, c: c.uuid, ch: c, p: c.properties });
  }
  log('BLE-Dienste: ' + found.map(f => `${f.s.slice(0, 8)}/${f.c.slice(0, 8)}[${f.p.write ? 'W' : ''}${f.p.writeWithoutResponse ? 'w' : ''}${f.p.notify ? 'n' : ''}]`).join(' '));
  for (const f of (S.notify ? found.filter(f => f.p.notify || f.p.indicate) : [])) {
    try {
      await withTimeout(f.ch.startNotifications(), 5000, 'Rückkanal');
      f.ch.addEventListener('characteristicvaluechanged', ev => {
        const b = new Uint8Array(ev.target.value.buffer);
        log(`Drucker meldet (${f.c.slice(4, 8)}): ${[...b].map(x => x.toString(16).padStart(2, '0')).join(' ')} „${String.fromCharCode(...b).replace(/[^\x20-\x7e]/g, '.')}“`);
      });
      log('Rückkanal aktiv: ' + f.c.slice(4, 8));
    } catch (e) { log('Rückkanal ' + f.c.slice(4, 8) + ': ' + e.message); }
  }
  const writable = found.filter(f => f.p.write || f.p.writeWithoutResponse);
  printer.writable = writable; printer.proto = 'raw';
  const pick = writable.find(f => f.c === S.charUuid) || writable.find(f => PREFERRED_CHARS.includes(f.c)) || writable[0];
  log('Beschreibbare Kanäle: ' + writable.map(f => `${f.s.slice(4, 8)}/${f.c.slice(4, 8)} [${f.p.write ? 'mit' : ''}${f.p.write && f.p.writeWithoutResponse ? '+' : ''}${f.p.writeWithoutResponse ? 'ohne' : ''} Bestätigung]`).join(', '));
  if (!pick) throw new Error('Kein beschreibbarer Kanal gefunden. Bitte Protokoll an den Entwickler senden.');
  printer.ch = pick.ch;
  await kvSet('ble', { id: dev.id, name: dev.name, char: pick.c });
  $('devInfo').textContent = `${dev.name || 'Gerät'} · Dienst ${pick.s} · Kanal ${pick.c}`;
  log(`Verbunden mit ${dev.name || dev.id} über ${pick.c}`);
  updatePState();
}
// ---- MUNBYN RW403B: herstellereigenes Protokoll (ABF1 Steuerung, ABF3 Antworten, ABF4 Daten)
const mb = { waiters: [], decoder: null, info: null };
function mbWait(pred, ms, what) {
  return new Promise((res, rej) => {
    const w = { pred, res }; mb.waiters.push(w);
    setTimeout(() => { const i = mb.waiters.indexOf(w); if (i >= 0) { mb.waiters.splice(i, 1); rej(new Error(what + ' – keine Rückmeldung vom Drucker')); } }, ms);
  });
}
function mbOnNotify(ev) {
  const bytes = new Uint8Array(ev.target.value.buffer.slice(ev.target.value.byteOffset, ev.target.value.byteOffset + ev.target.value.byteLength));
  for (const p of mb.decoder.push(bytes)) {
    const r = RW403B.parse(p);
    if (r.type === 'info') { mb.info = r; log(`Drucker: Firmware ${r.firmware || '?'}, Zustand ${RW403B.statusText(r.printStatus)}, Papier ${r.paperType}`); }
    else if (r.type === 'status') log('Druckstatus: ' + RW403B.statusText(r.status));
    else if (r.type === 'section') { /* leise */ }
    else log('Drucker meldet: ' + JSON.stringify(r));
    for (const w of [...mb.waiters]) if (w.pred(r)) { mb.waiters.splice(mb.waiters.indexOf(w), 1); w.res(r); }
  }
}
async function attachMunbyn(dev, service) {
  const get = u => withTimeout(service.getCharacteristic(u), 8000, 'Kanal ' + u.slice(4, 8));
  printer.mbCtl = await get(RW403B.CONTROL); printer.mbData = await get(RW403B.DATA); printer.mbNotify = await get(RW403B.NOTIFY);
  mb.decoder = new RW403B.Decoder();
  printer.mbNotify.removeEventListener('characteristicvaluechanged', mbOnNotify);
  printer.mbNotify.addEventListener('characteristicvaluechanged', mbOnNotify);
  await withTimeout(printer.mbNotify.startNotifications(), 10000, 'Antwortkanal ABF3');
  printer.ch = printer.mbData; printer.proto = 'munbyn';
  if (S.proto !== 'munbyn') { S.proto = 'munbyn'; saveSettings(); renderCache.clear(); }
  await kvSet('ble', { id: dev.id, name: dev.name, char: RW403B.DATA });
  $('devInfo').textContent = `${dev.name || 'RW403B'} · MUNBYN-Protokoll (ABF0)`;
  log('MUNBYN-Protokoll erkannt (ABF1/ABF3/ABF4). Frage Geräteinfo ab …');
  try {
    const w = mbWait(r => r.type === 'info', 6000, 'Geräteinfo');
    await withTimeout(printer.mbCtl.writeValueWithResponse(RW403B.deviceInfoFrame()), 8000, 'Geräteinfo senden');
    await w;
  } catch (e) { log(e.message); }
  updatePState();
}
async function mbSendFrame(f) {
  for (let busy = 0; ; busy++) {
    try { await withTimeout(printer.mbData.writeValueWithoutResponse(f), 8000, 'Senden'); return; }
    catch (e) { if (/in progress|busy/i.test(e.message) && busy < 40) { await sleep(20 + busy * 15); continue; } throw e; }
  }
}
async function munbynPrint(bitmap, widthDots, onProg) {
  if (mb.info && mb.info.printStatus) throw new Error('Drucker nicht bereit: ' + RW403B.statusText(mb.info.printStatus));
  const chunk = Math.max(20, Math.min(400, S.mbChunk || 150));
  const sections = RW403B.printSections(bitmap, widthDots, chunk);
  const total = sections.reduce((a, x) => a + x.frames.length, 0);
  log(`MUNBYN-Druck: ${sections.length} Abschnitte, ${total} Pakete à ≤ ${chunk + 40} Bytes`);
  const t0 = performance.now(); let sent = 0;
  for (const sec of sections) {
    const ack = mbWait(r => r.type === 'section' || r.type === 'error', 10000, `Abschnitt ${sec.index}`);
    for (const f of sec.frames) { await mbSendFrame(f); await sleep(4); sent++; if (sent % 5 === 0) onProg?.(sent / (total + 1)); }
    const r = await ack;
    if (r.type === 'error') throw new Error('Drucker meldet Fehler: ' + r.info);
  }
  const done = mbWait(r => r.type === 'status' || r.type === 'error', 30000, 'Druckende');
  await withTimeout(printer.mbCtl.writeValueWithResponse(RW403B.printEndFrame()), 8000, 'Druckende senden');
  const r = await done;
  if (r.type === 'error') throw new Error('Drucker meldet Fehler: ' + r.info);
  if (r.status !== 0) throw new Error('Drucker meldet: ' + RW403B.statusText(r.status));
  onProg?.(1);
  log(`Etikett gedruckt (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
}
async function sendBitmap(bm, onProg) {
  await ensurePrinter();
  if (printer.proto === 'munbyn') return munbynPrint(bm.bits, bm.bytesPerRow * 8, onProg);
  return sendBytes(buildJobBytes(bm, 1), onProg);
}

async function onBleLost() {
  log('Bluetooth-Verbindung verloren');
  printer.ch = null; updatePState();
  for (let i = 1; i <= 3 && printer.kind === 'ble' && printer.device; i++) {
    await sleep(1500 * i);
    try { await attachBle(printer.device); log('Wieder verbunden'); return; } catch (e) { log('Wiederverbindung ' + i + ' fehlgeschlagen: ' + e.message); }
  }
}
async function connectSpp() {
  if (!navigator.serial) throw new Error('Bluetooth Classic im Browser braucht Chrome ab Version 137 auf Android.');
  const port = await navigator.serial.requestPort({ allowedBluetoothServiceClassIds: [SPP], filters: [{ bluetoothServiceClassId: SPP }] });
  await attachSpp(port);
}
async function attachSpp(port) {
  setPState('Verbinde …', 'busy');
  try { await port.open({ baudRate: 115200 }); } catch (e) { if (!/already open/i.test(e.message)) throw e; }
  printer.kind = 'spp'; printer.port = port; printer.writer = port.writable.getWriter(); printer.device = { name: 'Drucker (Classic)' };
  await kvSet('spp', true);
  $('devInfo').textContent = 'Verbunden über Bluetooth Classic (SPP)';
  log('Verbunden über Bluetooth Classic (SPP)');
  updatePState();
}
async function disconnect() {
  const k = printer.kind; printer.kind = null;
  try { if (k === 'ble') printer.device?.gatt?.disconnect(); } catch (e) {}
  try { if (k === 'spp') { printer.writer?.releaseLock(); await printer.port?.close(); } } catch (e) {}
  Object.assign(printer, { device: null, ch: null, port: null, writer: null });
  updatePState();
}
// Automatische Wiederverbindung mit dem gespeicherten Drucker (ohne Antippen, wo der Browser es erlaubt)
let autoP = null;
function autoReconnect() { if (!autoP) autoP = autoReconnectInner().finally(() => autoP = null); return autoP; }
async function autoReconnectInner() {
  if (printer.connected) return true;
  try {
    const saved = await kvGet('ble');
    if (saved && navigator.bluetooth?.getDevices) {
      const devs = await navigator.bluetooth.getDevices();
      const dev = devs.find(d => d.id === saved.id);
      if (dev) { await attachBle(dev); return true; }
    }
    if ((await kvGet('spp')) && navigator.serial?.getPorts) {
      const ports = await navigator.serial.getPorts();
      if (ports[0]) { await attachSpp(ports[0]); return true; }
    }
  } catch (e) { log('Automatische Verbindung nicht möglich: ' + e.message); updatePState(); }
  return false;
}
async function ensurePrinter() {
  if (printer.connected) return;
  say('Drucker nicht verbunden – versuche Verbindung …');
  if (await autoReconnect()) return;
  throw new Error('Kein Drucker verbunden. Bitte oben „Drucker verbinden“ tippen.');
}

async function sendBytes(bytes, onProg, opt = {}) {
  await ensurePrinter();
  const t0 = performance.now();
  if (printer.kind === 'spp') {
    for (let o = 0; o < bytes.length; o += 4096) { await printer.writer.write(bytes.subarray(o, o + 4096)); onProg?.(Math.min(1, (o + 4096) / bytes.length)); }
  } else {
    const ch = printer.ch;
    let n = opt.chunk || Math.max(20, Math.min(512, S.chunk | 0));
    const canFast = ch.properties.writeWithoutResponse, canSafe = ch.properties.write;
    // Android meldet bei Schreiben ohne Bestätigung oft „busy“ – darum mit Bestätigung, wenn der Drucker es kann
    let fast = S.writeMode === 'response' ? !canSafe : canFast;
    let gap = fast ? 20 : 0, busyHits = 0;
    log(`v9 · Sende ${bytes.length} Bytes, Paket ${n}, Modus ${fast ? 'schnell' : 'mit Bestätigung'} (Kanal: ${canSafe ? 'W' : ''}${canFast ? 'w' : ''})`);
    for (let o = 0, i = 0; o < bytes.length; i++) {
      const part = bytes.slice(o, o + n);
      for (let tries = 0, busyRow = 0; ; tries++) {
        try {
          const c = printer.ch;
          if (i === 0 && tries === 0) say('Sende … Falls Android „Koppeln?“ fragt (auch oben in der Benachrichtigungsleiste nachsehen): bitte „Koppeln“ tippen.');
          await withTimeout(fast ? c.writeValueWithoutResponse(part) : c.writeValueWithResponse(part), i === 0 ? 30000 : 8000, 'Senden');
          break;
        } catch (e) {
          const msg = e.message || '';
          if (/in progress|busy/i.test(msg)) {
            busyHits++; busyRow++; gap = Math.min(60, gap + 5);
            if (busyRow === 4 && fast && canSafe) { fast = false; log('Wechsle auf Schreiben mit Bestätigung'); }
            if (busyRow === 8 || busyRow === 16) { log('Bluetooth hängt – verbinde neu'); try { printer.device.gatt.disconnect(); } catch (x) {} await sleep(800); await attachBle(printer.device); }
            if (busyRow > 24) throw new Error('Drucker antwortet nicht (Bluetooth belegt). Drucker aus- und einschalten, dann erneut verbinden.');
            await sleep(50 + busyRow * 40); continue;
          }
          if (/keine Antwort/.test(msg) && i === 0) throw new Error('Der Drucker nimmt keine Daten an. Bitte den Drucker in den Android-Bluetooth-Einstellungen koppeln (siehe Anleitung im Chat) und dann neu verbinden.');
          if (/keine Antwort/.test(msg) && !fast && canFast) {
            log('Keine Bestätigung vom Drucker – wechsle auf Senden ohne Bestätigung');
            try { printer.device.gatt.disconnect(); } catch (x) {} await sleep(800); await attachBle(printer.device);
            fast = true; gap = 20; continue;
          }
          if (/length|size|too long|invalid/i.test(msg) && n > 20) { n = Math.max(20, n >> 1); log('Paketgröße verkleinert auf ' + n); continue; }
          if (tries >= 4) throw new Error('Übertragung abgebrochen: ' + msg);
          await sleep(300 * (tries + 1));
          if (!printer.connected) await attachBle(printer.device);
        }
      }
      o += part.length;
      if (gap) await sleep(gap);
      if (i % 20 === 0) onProg?.(o / bytes.length);
      if (i === 0) log('Erstes Datenpaket angenommen');
    }
    if (busyHits) log(`Android-Puffer ${busyHits}× voll, Pause zuletzt ${gap} ms`);
  }
  onProg?.(1);
  log(`${(bytes.length / 1024).toFixed(1)} KB gesendet in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}

// ---------------------------------------------------------------- Drucken
function progress(f, text) { $('prog').style.width = Math.round(f * 100) + '%'; if (text != null) $('progText').textContent = text; const t = $('toast'); if (t && !t.hidden && f < 1) t.textContent = (text || 'Sende …') + ' ' + Math.round(f * 100) + ' %'; }
let printChain = Promise.resolve();
function enqueuePrint(fn) { const p = printChain.then(fn, fn); printChain = p.catch(() => {}); return p; }

async function printJob(job, { force = false } = {}) {
  return enqueuePrint(async () => {
    job = jobs.find(j => j.id === job.id) || job;
    if (!force && job.status === 'gedruckt') { log(`Übersprungen (schon gedruckt): ${job.name}`); return false; }
    if (!force && isDuplicate(job)) { job.status = 'doppelt'; await saveJob(job); render(); log(`Doppelt, nicht gedruckt: ${job.tracking}`); return false; }
    const r = await renderLabel(job);
    if (r.blank) { job.status = 'leer'; await saveJob(job); render(); return false; }
    printer.busy = true; setPState('Druckt …', 'busy');
    try {
      await sendBitmap(r.bitmap, f => progress(f, `Sende ${job.name} …`));
      job.status = 'gedruckt'; job.printedAt = Date.now(); job.printCount = (job.printCount || 0) + 1; job.error = null;
      await saveJob(job); await kvSet('lastPrinted', job.id);
      progress(1, `Gedruckt: ${job.name}`);
      await sleep(S.pause * 1000);
      return true;
    } catch (e) {
      job.status = 'fehler'; job.error = e.message; await saveJob(job); log(`Fehler bei ${job.name}: ${e.message}`, 'err');
      throw e;
    } finally { printer.busy = false; updatePState(); render(); }
  });
}
async function printMany(list) {
  const done = [], failed = [];
  for (const j of list) {
    try { if (await printJob(j)) done.push(j); } catch (e) { failed.push(j); if (/Kein Drucker/.test(e.message)) break; }
  }
  return { done, failed };
}
function openJobs() { return jobs.filter(j => j.status === 'wartet'); }
function describe(j) { return `${j.tracking || j.trackId || j.name}${j.page && j.pages > 1 ? ' (S.' + j.page + ')' : ''}`; }

async function testSmall() {
  const d = dims();
  printer.busy = true; setPState('Druckt …', 'busy');
  try {
    await ensurePrinter();
    if (printer.proto === 'munbyn') { await withTimeout(printer.mbCtl.writeValueWithResponse(RW403B.selfTestFrame()), 8000, 'Selbsttest'); progress(1, 'Selbsttest gesendet – der Drucker sollte jetzt seine Testseite drucken.'); return; }
    await sendBytes(S.lang === 'zpl' ? C.zplTestText(d) : C.tsplTestText(d), f => progress(f, 'Kleiner Test …'), { chunk: 20 }); progress(1, 'Kleiner Test gesendet. Kam ein Etikett mit Rahmen, Text und Barcode?'); }
  finally { printer.busy = false; updatePState(); }
}
function probeLabel(lang, tag) {
  const d = dims();
  if (lang === 'zpl') return C.enc(`^XA^PW${d.dotsW}^LL${d.dotsH}^FO40,60^A0N,90,90^FD${tag}^FS^FO40,200^GB700,8,8^FS^XZ\r\n`);
  return C.enc(`SIZE ${d.widthMm} mm,${d.heightMm} mm\r\nGAP ${d.gapMm} mm,0 mm\r\nDIRECTION 0,0\r\nCLS\r\nTEXT 40,60,"5",0,1,1,"${tag}"\r\nBAR 40,200,700,8\r\nPRINT 1,1\r\n`);
}
async function probeAll() {
  await ensurePrinter();
  const list = printer.writable || [];
  if (!list.length) throw new Error('Keine Kanäle bekannt – bitte zuerst verbinden.');
  const orig = printer.ch, tried = [];
  printer.busy = true; setPState('Kanalsuche …', 'busy');
  try {
    for (let k = 0; k < list.length; k++) {
      for (const lang of ['tspl', 'zpl']) {
        const tag = `${lang.toUpperCase()} K${k + 1}`;
        say(`Kanalsuche: probiere ${tag} (${list[k].c.slice(4, 8)}) …`);
        printer.ch = list[k].ch;
        try { await sendBytes(probeLabel(lang, tag), null, { chunk: 20 }); tried.push(tag); log(`Kanalsuche ${tag} = ${list[k].s.slice(4, 8)}/${list[k].c.slice(4, 8)} gesendet`); }
        catch (e) { log(`Kanalsuche ${tag}: ${e.message}`); if (/koppeln/i.test(e.message)) throw e; }
        await sleep(3500);
      }
    }
  } finally { printer.ch = orig; printer.busy = false; updatePState(); }
  showProbeChoice(list);
  return `Kanalsuche fertig (${tried.length} Versuche). Welches Etikett ist herausgekommen? Bitte unten auswählen.`;
}
function showProbeChoice(list) {
  const opts = list.flatMap((f, k) => ['tspl', 'zpl'].map(l => `<button data-k="${k}" data-l="${l}">${l.toUpperCase()} K${k + 1}</button>`)).join('');
  const d = dlg(`<h2 style="font-size:20px">Was wurde gedruckt?</h2><div>Tippe auf die Beschriftung, die auf einem Etikett steht.</div><div class="btns">${opts}</div><div class="btns"><button id="pNone">Es kam gar nichts</button></div>`);
  d.querySelectorAll('button[data-k]').forEach(b => b.onclick = async () => {
    const f = list[+b.dataset.k]; S.charUuid = f.c; S.lang = b.dataset.l; saveSettings(); $('s_lang').value = S.lang;
    printer.ch = f.ch; d.close(); say(`Gespeichert: ${b.textContent}. Jetzt „Vollformat-Test 4×6“ tippen.`);
  });
  $('pNone').onclick = () => { d.close(); say('Bitte den Reiter „Protokoll“ als Screenshot schicken.'); };
}
async function testFull() {
  const d = dims();
  const c = canvas(d.dotsW, d.dotsH), x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, d.dotsW, d.dotsH);
  x.strokeStyle = '#000'; x.lineWidth = 4; x.strokeRect(8, 8, d.dotsW - 16, d.dotsH - 16);
  x.lineWidth = 2; x.beginPath();
  const mm = d.dpi / 25.4;
  for (let i = 0; i * mm < d.dotsW; i += 5) { const l = i % 10 ? 20 : 40; x.moveTo(i * mm, 8); x.lineTo(i * mm, 8 + l); }
  for (let i = 0; i * mm < d.dotsH; i += 5) { const l = i % 10 ? 20 : 40; x.moveTo(8, i * mm); x.lineTo(8 + l, i * mm); }
  x.moveTo(0, 0); x.lineTo(d.dotsW, d.dotsH); x.moveTo(d.dotsW, 0); x.lineTo(0, d.dotsH); x.stroke();
  x.fillStyle = '#000'; x.font = 'bold 64px sans-serif'; x.fillText('Schmi3de Print', 80, 160);
  x.font = '36px sans-serif'; x.fillText(`${d.widthMm} × ${d.heightMm} mm · ${d.dpi} dpi · ${S.lang.toUpperCase()}`, 80, 220);
  x.fillText(new Date().toLocaleString('de-DE'), 80, 270);
  for (let i = 0; i < 60; i++) x.fillRect(80 + i * 10, 1000, (i % 3) + 1 * 3, 120); // Strichmuster
  x.fillText('Rand soll rundum sichtbar sein', 80, 1180);
  const img = x.getImageData(0, 0, d.dotsW, d.dotsH);
  const bm = C.rgbaToBits(img.data, d.dotsW, d.dotsH, 160);
  printer.busy = true; setPState('Druckt …', 'busy');
  try { await sendBitmap(bm, f => progress(f, 'Vollformat-Test …')); progress(1, 'Vollformat-Test gedruckt.'); }
  finally { printer.busy = false; updatePState(); }
}

// ---------------------------------------------------------------- Gmail
let gToken = null, gTokenExp = 0, gClient = null, gWaiters = [];
function loadGis() {
  if (self.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client';
    s.onload = res; s.onerror = () => rej(new Error('Google-Anmeldung konnte nicht geladen werden (offline?)'));
    document.head.appendChild(s);
  });
}
async function gmailToken(interactive) {
  if (gToken && Date.now() < gTokenExp - 60000) return gToken;
  if (!S.gmailClientId) throw new Error('Gmail ist noch nicht eingerichtet: Client-ID fehlt (Einstellungen → Gmail).');
  await loadGis();
  if (!gClient) gClient = google.accounts.oauth2.initTokenClient({
    client_id: S.gmailClientId.trim(), scope: 'https://www.googleapis.com/auth/gmail.readonly',
    callback: r => {
      const w = gWaiters; gWaiters = [];
      if (r.error) { w.forEach(x => x.rej(new Error('Google: ' + r.error))); return; }
      gToken = r.access_token; gTokenExp = Date.now() + (r.expires_in || 3600) * 1000;
      $('gState').textContent = 'Angemeldet (lesend).'; w.forEach(x => x.res(gToken));
    },
    error_callback: e => { const w = gWaiters; gWaiters = []; w.forEach(x => x.rej(new Error('Google-Anmeldung: ' + (e.type || e.message)))); }
  });
  return new Promise((res, rej) => {
    gWaiters.push({ res, rej });
    gClient.requestAccessToken({ prompt: interactive ? '' : 'none', hint: undefined });
  });
}
async function gapi(path, token) {
  const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/' + path, { headers: { Authorization: 'Bearer ' + token } });
  if (r.status === 401) { gToken = null; throw new Error('Google-Anmeldung abgelaufen, bitte erneut anmelden.'); }
  if (!r.ok) throw new Error('Gmail-Fehler ' + r.status);
  return r.json();
}
function b64url(s) { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/')); const a = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; }
function walkParts(p, out) { if (!p) return out; if (p.filename && /\.pdf$/i.test(p.filename) && p.body?.attachmentId) out.push(p); (p.parts || []).forEach(q => walkParts(q, out)); return out; }

async function fetchGmail(interactive = true) {
  const token = await gmailToken(interactive);
  const seen = new Set(await kvGet('gmailSeen', []));
  const list = await gapi('messages?maxResults=30&q=' + encodeURIComponent(S.gmailQuery), token);
  const msgs = (list.messages || []).filter(m => !seen.has(m.id));
  log(`Gmail: ${list.messages?.length || 0} Treffer, ${msgs.length} neu`);
  const added = [];
  for (const m of msgs) {
    const full = await gapi(`messages/${m.id}?format=full`, token);
    const hdr = n => full.payload?.headers?.find(h => h.name.toLowerCase() === n)?.value || '';
    const subject = hdr('subject'), from = hdr('from');
    const parts = walkParts(full.payload, []);
    for (const p of parts) {
      const att = await gapi(`messages/${m.id}/attachments/${p.body.attachmentId}`, token);
      const bytes = b64url(att.data);
      const jobsNew = await importPdf(bytes, { source: 'gmail', name: p.filename, subject, gmailId: m.id, carrier: /gls/i.test(from + subject) ? 'GLS' : null });
      added.push(...jobsNew.filter(j => j.created > Date.now() - 60000));
    }
    seen.add(m.id);
    await kvSet('gmailSeen', [...seen].slice(-2000));
  }
  return added;
}

// ---------------------------------------------------------------- Befehle (Text, Sprache, Link, Fernbefehl)
// Regelbasierte deutsche Befehlserkennung – lokal, ohne Datenübertragung.
async function runCommand(raw, { origin = 'app', confirmed = false } = {}) {
  const t = (raw || '').toLowerCase().trim();
  if (!t) return '';
  const wantsPrint = /druck|print/.test(t);
  if (/wie ?viele|anzahl|versandfertig|status/.test(t) && !/^drucke/.test(t)) {
    const open = openJobs().length, today = jobs.filter(j => j.status === 'gedruckt' && j.printedAt > startOfDay()).length;
    return `${open} Etikett(en) warten auf den Druck, heute gedruckt: ${today}. Drucker: ${printer.connected ? 'verbunden' : 'getrennt'}.`;
  }
  if (/zeig|liste|welche|noch nicht/.test(t) && !/^drucke/.test(t)) {
    switchTab('queue');
    const o = openJobs();
    return o.length ? `Nicht gedruckt (${o.length}):\n` + o.map(describe).join('\n') : 'Alle Etiketten sind gedruckt.';
  }
  if (wantsPrint && /letzte|erneut|nochmal|noch einmal/.test(t)) {
    const id = await kvGet('lastPrinted'); const j = jobs.find(x => x.id === id);
    if (!j) return 'Es wurde noch nichts gedruckt.';
    if (!(await allow(origin, confirmed, `Letztes Etikett ${describe(j)} erneut drucken?`))) return 'Abgebrochen.';
    await printJob(j, { force: true }); return `Erneut gedruckt: ${describe(j)}`;
  }
  const kunde = t.match(/(?:kunde|kundin|für|an)\s+(?:(?:den|die|das|kunde|kundin|herrn?|frau)\s+)*(.+)$/);
  if (wantsPrint && kunde && !/alle|neue/.test(t)) {
    const q = kunde[1].replace(/[.!?]$/, '').trim();
    const hits = jobs.filter(j => (j.text + ' ' + j.subject + ' ' + (j.tracking || '')).toLowerCase().includes(q));
    if (!hits.length) return `Kein Etikett für „${q}“ gefunden.`;
    const j = hits[0];
    if (!(await allow(origin, confirmed, `Etikett ${describe(j)} für „${q}“ drucken?`))) return 'Abgebrochen.';
    await printJob(j, { force: j.status !== 'wartet' }); return `Gedruckt: ${describe(j)}`;
  }
  if (wantsPrint && /alle|neu|gls|offen/.test(t)) {
    let fetched = [];
    if (/neu|gls/.test(t) && S.gmailClientId) {
      try { fetched = await fetchGmail(origin === 'app'); } catch (e) { log(e.message, 'err'); if (!openJobs().length) return e.message; }
    }
    const list = openJobs();
    if (!list.length) return fetched.length ? 'Neue Etiketten gefunden, aber alle waren schon gedruckt oder leer.' : 'Keine neuen Etiketten zum Drucken.';
    if (!(await allow(origin, confirmed, `${list.length} Etikett(en) jetzt drucken?\n${list.map(describe).join('\n')}`))) return `${list.length} Etikett(en) warten auf Freigabe.`;
    const r = await printMany(list);
    return `Gedruckt: ${r.done.length}${r.done.length ? '\n' + r.done.map(describe).join('\n') : ''}` + (r.failed.length ? `\nFehler: ${r.failed.length} (siehe Warteschlange)` : '');
  }
  if (/hol|abruf|such|prüf/.test(t)) { const a = await fetchGmail(origin === 'app'); return `${a.length} neue(s) Etikett(en) eingereiht.`; }
  return 'Befehl nicht verstanden. Beispiele: „Drucke alle neuen GLS-Etiketten“, „Drucke das Etikett für Kunde Müller“, „Drucke das letzte Versandetikett erneut“, „Zeige mir alle noch nicht gedruckten Etiketten“, „Wie viele Pakete sind versandfertig?“';
}
function startOfDay() { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }
// Freigabe: Bei aktivierter Druckfreigabe immer fragen; Fernbefehle ohne Rückfrage nur im Vollautomatik-Modus.
async function allow(origin, confirmed, question) {
  if (confirmed) return true;
  if (!S.approval && (origin === 'app' || S.autoPrint)) return true;
  if (origin === 'remote') return false;
  return confirmDlg(question);
}

// ---------------------------------------------------------------- Fernbefehle über ntfy (experimentell)
let es = null;
function startNtfy() {
  stopNtfy();
  if (!S.ntfyOn || !S.ntfyTopic || !S.ntfySecret) { $('ntfyState').textContent = 'Aus.'; return; }
  const since = Math.floor(Date.now() / 1000);
  es = new EventSource(`https://ntfy.sh/${encodeURIComponent(S.ntfyTopic)}/sse?since=${since}`);
  es.onopen = () => $('ntfyState').textContent = 'Empfang aktiv.';
  es.onerror = () => $('ntfyState').textContent = 'Verbindung zu ntfy unterbrochen – wird neu versucht.';
  const handled = new Set();
  es.onmessage = async ev => {
    let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (m.event !== 'message' || handled.has(m.id)) return; handled.add(m.id);
    if (Date.now() / 1000 - m.time > 120) return; // alte Nachrichten ignorieren
    const msg = (m.message || '').trim();
    if (!msg.startsWith(S.ntfySecret + ' ')) { log('Fernbefehl ohne gültiges Geheimwort ignoriert'); return; }
    const cmd = msg.slice(S.ntfySecret.length + 1);
    log('Fernbefehl: ' + cmd);
    let ans; try { ans = await runCommand(cmd, { origin: 'remote' }); } catch (e) { ans = 'Fehler: ' + e.message; }
    say(ans);
    // Antwort ohne Kundendaten: nur die erste Zeile (Zahlen/Status)
    fetch(`https://ntfy.sh/${encodeURIComponent(S.ntfyTopic)}-antwort`, { method: 'POST', body: ans.split('\n')[0] }).catch(() => {});
  };
}
function stopNtfy() { if (es) { es.close(); es = null; } }

// ---------------------------------------------------------------- Oberfläche
function switchTab(name) {
  document.querySelectorAll('nav.tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === name));
  document.querySelectorAll('.panel').forEach(p => p.hidden = p.id !== 'tab-' + name);
}
const STATUS = { wartet: 'wartet', gedruckt: 'gedruckt', fehler: 'Fehler', doppelt: 'schon gedruckt', leer: 'leere Seite' };
function jobCard(j) {
  const when = new Date(j.printedAt || j.created).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
  return `<div class="job" data-id="${esc(j.id)}"><canvas width="72" height="108" data-thumb="${esc(j.id)}"></canvas><div>
    <h3>${esc(j.tracking ? 'Sendung ' + j.tracking : j.name)}</h3>
    <div class="mute"><span class="badge st-${esc(j.status)}">${esc(STATUS[j.status] || j.status)}</span>${esc(j.carrier || '')} · ${esc(j.source)} · ${esc(when)}${j.printCount > 1 ? ' · ' + j.printCount + '× gedruckt' : ''}</div>
    ${j.error ? `<div class="mute st-fehler">${esc(j.error)}</div>` : ''}
    <div class="row">
      <button data-act="print">${j.status === 'wartet' ? 'Drucken' : 'Erneut drucken'}</button>
      <button data-act="preview">Vorschau</button>
      ${j.status !== 'gedruckt' ? '<button data-act="done">Als gedruckt markieren</button>' : ''}
      <button data-act="del">Entfernen</button>
    </div></div></div>`;
}
function render() {
  const q = jobs.filter(j => ['wartet', 'fehler', 'doppelt'].includes(j.status));
  $('queueList').innerHTML = q.length ? q.map(jobCard).join('') : '<div class="empty">Keine offenen Etiketten. „Neue GLS-Etiketten holen“ tippen oder eine PDF teilen.</div>';
  const s = $('histSearch').value.toLowerCase().trim();
  const h = jobs.filter(j => ['gedruckt', 'leer'].includes(j.status) && (!s || (j.text + j.name + j.subject + (j.tracking || '')).toLowerCase().includes(s)));
  $('histList').innerHTML = h.length ? h.slice(0, 200).map(jobCard).join('') : '<div class="empty">Noch keine gedruckten Etiketten.</div>';
  $('openCount').textContent = `${openJobs().length} offen`;
  drawThumbs();
}
async function drawThumbs() {
  for (const c of document.querySelectorAll('canvas[data-thumb]')) {
    const j = jobs.find(x => x.id === c.dataset.thumb); if (!j || j.status === 'leer') continue;
    try { const r = await renderLabel(j); if (r.canvas && c.isConnected) { const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 72, 108); x.drawImage(r.canvas, 0, 0, 72, 108); } } catch (e) {}
  }
}
function dlg(html) { $('dlgBody').innerHTML = html; const d = $('dlg'); if (!d.open) d.showModal(); return d; }
function confirmDlg(text) {
  return new Promise(res => {
    const d = dlg(`<h2 style="font-size:20px">Bitte bestätigen</h2><div style="white-space:pre-line">${esc(text)}</div>
      <div class="btns"><button class="pri" id="dOk">Ja, drucken</button><button id="dNo">Abbrechen</button></div>`);
    $('dOk').onclick = () => { d.close(); res(true); }; $('dNo').onclick = () => { d.close(); res(false); };
    d.oncancel = () => res(false);
  });
}
async function preview(j) {
  const d = dlg(`<h2 style="font-size:20px">${esc(j.tracking ? 'Sendung ' + j.tracking : j.name)}</h2><div class="mute">Vorschau 1:1 in Druckauflösung (1-Bit)</div><div id="pv">Wird berechnet …</div>
    <div class="grid2" style="gap:8px"><label class="f">Zuschnitt<select id="pvCrop"><option value="auto">Automatisch</option><option value="page">Ganze Seite</option></select></label>
    <label class="f">Drehung<select id="pvRot"><option value="auto">Automatisch</option><option value="0">0°</option><option value="90">90°</option><option value="180">180°</option><option value="270">270°</option></select></label></div>
    <div class="btns"><button class="pri" id="pvPrint">Drucken</button><button id="pvClose">Schließen</button></div>`);
  const o = { crop: S.crop, rotate: S.rotate, ...(j.override || {}) };
  $('pvCrop').value = o.crop; $('pvRot').value = String(o.rotate);
  const draw = async () => {
    const r = await renderLabel(j);
    $('pv').innerHTML = ''; if (r.blank) { $('pv').textContent = 'Leere Seite – wird nicht gedruckt.'; return; }
    $('pv').appendChild(r.canvas.cloneNode()).getContext('2d').drawImage(r.canvas, 0, 0);
    log(`Platzierung: Drehung ${r.placement.rotate}°, Faktor ${(r.placement.scale / (S.dpi / 72)).toFixed(3)}, Ausschnitt ${Math.round(r.box.w / 72 * 25.4)}×${Math.round(r.box.h / 72 * 25.4)} mm`);
  };
  const change = async () => { j.override = { crop: $('pvCrop').value, rotate: $('pvRot').value }; await saveJob(j); await draw(); render(); };
  $('pvCrop').onchange = change; $('pvRot').onchange = change;
  $('pvClose').onclick = () => d.close();
  $('pvPrint').onclick = async () => { d.close(); try { await printJob(j, { force: true }); say('Gedruckt: ' + describe(j)); } catch (e) { say(e.message); } };
  draw();
}

async function onListClick(e) {
  const b = e.target.closest('button[data-act]'); if (!b) return;
  const j = jobs.find(x => x.id === b.closest('.job').dataset.id); if (!j) return;
  const act = b.dataset.act;
  try {
    if (act === 'print') { await printJob(j, { force: true }); say('Gedruckt: ' + describe(j)); }
    if (act === 'preview') preview(j);
    if (act === 'done') { j.status = 'gedruckt'; j.printedAt = Date.now(); await saveJob(j); render(); }
    if (act === 'del') { await dbDel('jobs', j.id); jobs = jobs.filter(x => x.id !== j.id); render(); }
  } catch (err) { say(err.message); }
}

function bindSettings() {
  for (const k of Object.keys(DEFAULTS)) {
    const el = $('s_' + k); if (!el) continue;
    if (el.type === 'checkbox') el.checked = !!S[k]; else el.value = S[k];
    el.addEventListener('change', () => {
      S[k] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? parseFloat(el.value) : el.value;
      if (k === 'gmailClientId') gClient = null;
      saveSettings(); applyTheme(); renderCache.clear();
      if (k.startsWith('ntfy')) startNtfy();
      if (k === 'autoPrint' || k === 'pollMin') schedulePoll();
      if (k === 'keepAwake') keepAwake();
      if (['crop', 'rotate', 'marginMm', 'threshold', 'widthMm', 'heightMm', 'dpi'].includes(k)) render();
    });
  }
}
function applyTheme() { if (S.theme === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = S.theme; }
let pollT = null;
function schedulePoll() {
  clearInterval(pollT);
  if (S.autoPrint && S.gmailClientId) pollT = setInterval(async () => {
    try {
      const a = await fetchGmail(false);
      if (a.length && !S.approval) { const r = await runCommand('drucke alle offenen', { origin: 'auto', confirmed: true }); say(r); notify(r); }
      else if (a.length) { say(`${a.length} neue(s) Etikett(en) warten auf Freigabe.`); notify(`${a.length} neue GLS-Etiketten warten auf Freigabe`); }
    } catch (e) { log('Automatischer Abruf: ' + e.message, 'err'); }
  }, Math.max(2, S.pollMin) * 60000);
}
function notify(t) { try { if (Notification.permission === 'granted') navigator.serviceWorker?.ready.then(r => r.showNotification('Schmi3de Print', { body: t, icon: 'icon-192.png' })); } catch (e) {} }
let wake = null;
async function keepAwake() { try { if (S.keepAwake && navigator.wakeLock) wake = await navigator.wakeLock.request('screen'); else { await wake?.release(); wake = null; } } catch (e) { log('Wach halten nicht möglich: ' + e.message); } }

async function guard(fn) { try { const r = await fn(); if (typeof r === 'string') say(r); } catch (e) { if (e.name === 'NotFoundError') say('Suche abgebrochen – kein Gerät gewählt.'); else { say(e.message); log(e.stack || e.message, 'err'); } } }

// Geteilte Dateien aus dem Service Worker übernehmen
async function takeInbox() {
  const items = await dbGetAll('inbox');
  let n = 0;
  for (const it of items) {
    try { await importPdf(it.bytes, { source: 'geteilt', name: it.name }); n++; } catch (e) { log('Geteilte Datei: ' + e.message, 'err'); }
    await dbDel('inbox', it.id);
  }
  return n;
}

async function init() {
  applyTheme(); bindSettings(); saveSettings();
  document.querySelectorAll('nav.tabs button').forEach(b => b.onclick = () => switchTab(b.dataset.tab));
  $('queueList').onclick = onListClick; $('histList').onclick = onListClick;
  $('histSearch').oninput = render;
  $('btnQuickConnect').onclick = () => guard(async () => { if (!(await autoReconnect())) await connectBle(); return printer.connected ? 'Drucker verbunden.' : ''; });
  $('btnBle').onclick = () => guard(async () => { say('Suche Drucker …'); await connectBle(); return 'Drucker verbunden. Jetzt „Kleiner Test“ tippen.'; });
  $('btnSpp').onclick = () => guard(async () => { await connectSpp(); return 'Drucker verbunden. Jetzt „Kleiner Test“ tippen.'; });
  $('btnDisconnect').onclick = () => guard(disconnect);
  $('btnTestSmall').onclick = () => guard(async () => { say('Sende kleinen Test …'); await testSmall(); return printer.proto === 'munbyn' ? 'Selbsttest gesendet – kommt die MUNBYN-Testseite?' : 'Kleiner Test gesendet. Kam ein Etikett mit Rahmen, Text und Barcode?'; });
  $('btnProbe').onclick = () => guard(probeAll);
  $('btnTestFull').onclick = () => guard(async () => { say('Sende Vollformat-Test …'); await testFull(); return printer.proto === 'munbyn' ? 'Vollformat-Test gedruckt.' : 'Vollformat-Test gesendet.'; });
  $('btnPick').onclick = () => $('filePick').click();
  $('filePick').onchange = () => guard(async () => {
    let n = 0; for (const f of $('filePick').files) { const a = await importPdf(await f.arrayBuffer(), { source: 'datei', name: f.name }); n += a.length; }
    $('filePick').value = ''; switchTab('queue'); return `${n} Etikett(en) übernommen.`;
  });
  $('btnGmail').onclick = () => guard(async () => { const a = await fetchGmail(true); switchTab('queue'); return `${a.length} neue(s) Etikett(en) eingereiht.` + (S.approval ? '' : ' ') ; });
  $('btnPrintAll').onclick = () => guard(() => runCommand('drucke alle offenen', { origin: 'app', confirmed: true }));
  $('cmdForm').onsubmit = e => { e.preventDefault(); guard(() => runCommand($('cmdInput').value)); };
  $('btnMic').onclick = () => {
    const SR = self.SpeechRecognition || self.webkitSpeechRecognition;
    if (!SR) return say('Spracheingabe wird hier nicht unterstützt – die Mikrofontaste der Tastatur geht auch.');
    const r = new SR(); r.lang = 'de-DE'; r.onresult = ev => { $('cmdInput').value = ev.results[0][0].transcript; guard(() => runCommand($('cmdInput').value)); };
    r.onerror = ev => say('Spracheingabe: ' + ev.error); r.start(); say('Ich höre zu …');
  };
  $('btnGLogin').onclick = () => guard(async () => { await gmailToken(true); return 'Bei Google angemeldet.'; });
  $('btnGLogout').onclick = () => { if (gToken && self.google?.accounts?.oauth2) google.accounts.oauth2.revoke(gToken); gToken = null; $('gState').textContent = 'Abgemeldet.'; };
  $('btnClearPrinted').onclick = () => guard(async () => { const old = jobs.filter(j => j.status === 'gedruckt' && j.printedAt < Date.now() - 30 * 864e5); for (const j of old) await dbDel('jobs', j.id); await loadJobs(); render(); return `${old.length} gelöscht.`; });
  $('btnClearAll').onclick = () => guard(async () => { if (!(await confirmDlg('Wirklich alle Etiketten und die Historie löschen?'))) return; for (const s of ['jobs', 'docs']) await tx(s, 'readwrite', st => st.clear()); await kvSet('gmailSeen', []); await loadJobs(); render(); return 'Alles gelöscht.'; });
  $('btnCopyLog').onclick = () => navigator.clipboard.writeText(logLines.join('\n')).then(() => say('Protokoll kopiert.'), () => say('Kopieren nicht möglich.'));

  await loadJobs(); render();
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(e => log('Offline-Modus nicht verfügbar: ' + e.message));
  autoReconnect();
  startNtfy(); schedulePoll(); keepAwake();
  try { if ('Notification' in self && Notification.permission === 'default' && S.autoPrint) Notification.requestPermission(); } catch (e) {}

  const p = new URLSearchParams(location.search);
  if (p.has('geteilt')) { const n = await takeInbox(); say(`${n} geteilte Datei(en) übernommen.`); }
  else await takeInbox();
  const befehl = p.get('befehl') || ({ gls: 'Drucke alle neuen GLS-Etiketten', nochmal: 'Drucke das letzte Versandetikett erneut', offen: 'Zeige mir alle noch nicht gedruckten Etiketten', status: 'Wie viele Pakete sind versandfertig?' })[p.get('aktion')];
  if (p.toString()) history.replaceState(null, '', location.pathname);
  if (befehl) { $('cmdInput').value = befehl; guard(() => runCommand(befehl, { origin: 'link' })); }
  if (!navigator.bluetooth && !navigator.serial) say('Bluetooth ist in diesem Fenster nicht verfügbar. Bitte oben rechts ⋮ → „In Chrome öffnen“ tippen.');
  log('Bereit. Bluetooth LE: ' + (navigator.bluetooth ? 'ja' : 'nein') + ', Bluetooth Classic: ' + (navigator.serial ? 'ja' : 'nein'));
}
// Für automatisierte Tests
self.S3App = { printer, importPdf, renderLabel, printJob, runCommand, jobs: () => jobs, attachBle, buildJobBytes, S, dims };
init();
}
