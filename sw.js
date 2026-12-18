/* Schmi3de Print – Service Worker: Offline-Betrieb und Empfang über „Teilen“ */
const CACHE = 's3print-v10';
const FILES = ['./', 'index.html', 'app.js', 'core.js', 'rw403b.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'pdf.min.js', 'pdf.worker.min.js'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });

function inboxPut(items) {
  return new Promise((res, rej) => {
    const r = indexedDB.open('schmi3de-print', 1);
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('jobs', { keyPath: 'id' }); d.createObjectStore('docs', { keyPath: 'id' }); d.createObjectStore('kv', { keyPath: 'k' }); d.createObjectStore('inbox', { keyPath: 'id', autoIncrement: true }); };
    r.onsuccess = () => { const t = r.result.transaction('inbox', 'readwrite'); items.forEach(i => t.objectStore('inbox').add(i)); t.oncomplete = res; t.onerror = () => rej(t.error); };
    r.onerror = () => rej(r.error);
  });
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method === 'POST' && url.pathname.endsWith('/teilen')) {
    e.respondWith((async () => {
      try {
        const fd = await e.request.formData();
        const items = [];
        for (const f of fd.getAll('pdf')) if (f && f.size) items.push({ name: f.name || 'geteilt.pdf', bytes: await f.arrayBuffer() });
        await inboxPut(items);
      } catch (err) { /* App zeigt Fehler im Protokoll */ }
      return Response.redirect('./?geteilt=1', 303);
    })());
    return;
  }
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Netz zuerst (immer aktuelle Version), sonst Cache
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => { const c = r.clone(); caches.open(CACHE).then(k => k.put(e.request, c)); return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true })));
});
