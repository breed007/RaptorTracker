/* RaptorTracker service worker.
 *
 * Deliberately conservative: the classic PWA failure mode is a stale shell that
 * pins users to an old build. So:
 *   - /api/**, /uploads/** → network only, never cached (data must be live)
 *   - navigations          → network first, cached shell only as an offline fallback
 *   - /assets/** (hashed)  → cache first (filenames change every build, so safe)
 *   - other static files   → network first, cached copy when offline
 *
 * The build (client/vite.config.js) writes BUILD and PRECACHE below: BUILD
 * names this build's cache, so a new release starts a fresh cache and the old
 * one, with every old hashed file in it, is deleted on activate. PRECACHE is
 * the app shell plus the Quick Add page and everything it imports, so Quick
 * Add opens without a signal even if it was never visited.
 */
const BUILD = 'dev';
const PRECACHE = [/* PRECACHE */];
const CACHE = `raptortracker-${BUILD}`;
const SHELL = '/index.html';

self.addEventListener('install', (event) => {
  // Each file on its own: one failed download shouldn't stop the update.
  event.waitUntil(
    caches.open(CACHE)
      .then(c => Promise.all([SHELL, ...PRECACHE].map(url => c.add(url).catch(() => {}))))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never cache API or uploads — always hit the network.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/')) return;

  // Navigations: network first so a new deploy is picked up right away.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(resp => {
          if (resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE).then(c => c.put(SHELL, copy)).catch(() => {});
          }
          return resp;
        })
        .catch(() => caches.match(SHELL).then(r => r || Response.error()))
    );
    return;
  }

  // Hashed build assets: cache first, they're immutable per build.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then(hit => hit || fetch(request).then(resp => {
        if (resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE).then(c => c.put(request, copy)).catch(() => {});
        }
        return resp;
      }))
    );
    return;
  }

  // Everything else that's static (theme script, icons, fonts, manifest).
  event.respondWith(
    fetch(request)
      .then(resp => {
        if (resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE).then(c => c.put(request, copy)).catch(() => {});
        }
        return resp;
      })
      .catch(() => caches.match(request).then(r => r || Response.error()))
  );
});

/* Background Sync (Chrome and Android only; iOS has no SyncManager). The page
 * registers 'outbox' when it queues an entry; this sends the queue even if the
 * app was closed in the meantime. It mirrors the replay in
 * client/src/lib/outbox.js: same database, same Idempotency-Key, so the page
 * and this worker can both try without creating a duplicate.
 */
const OUTBOX_DB = 'raptortracker-outbox';
const OUTBOX_STORE = 'entries';

function openOutbox() {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(OUTBOX_DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(OUTBOX_STORE, { keyPath: 'id' });
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

function outboxTx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OUTBOX_STORE, mode);
    const out = fn(tx.objectStore(OUTBOX_STORE));
    tx.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
    tx.onerror = () => reject(tx.error);
  });
}

async function replayOutbox() {
  const db = await openOutbox();
  const entries = (await outboxTx(db, 'readonly', s => s.getAll())) || [];
  const notes = [];
  for (const entry of entries.sort((a, b) => a.createdAt - b.createdAt)) {
    if (entry.rejected) continue; // waits for the owner to retry or discard it
    let res;
    try {
      res = await fetch(entry.url, {
        method: entry.method,
        credentials: 'same-origin',
        headers: Object.assign(
          { 'Content-Type': 'application/json', 'Idempotency-Key': entry.id },
          entry.units ? { 'X-RaptorTracker-Units': `${entry.units.distance}/${entry.units.volume}` } : {},
        ),
        body: JSON.stringify(entry.body),
      });
    } catch (_) {
      throw new Error('offline'); // let the browser retry the sync later
    }
    if (res.status === 401) break; // the page asks the owner to sign in
    if (res.ok) {
      const body = await res.json().catch(() => ({}));
      if (body && body.odometerWarning) notes.push(body.odometerWarning);
      await outboxTx(db, 'readwrite', s => s.delete(entry.id));
    } else if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 409 && res.status !== 429) {
      const body = await res.json().catch(() => ({}));
      // Marked rejected like the page's queue does, so it waits for the owner
      // instead of being sent again on every sync.
      await outboxTx(db, 'readwrite', s => s.put({ ...entry, attempts: (entry.attempts || 0) + 1, rejected: true, lastError: body.error || `Refused (${res.status})` }));
    }
  }
  const clients = await self.clients.matchAll({ includeUncontrolled: true });
  for (const c of clients) c.postMessage({ type: 'outbox-changed', warnings: notes });
}

self.addEventListener('sync', (event) => {
  if (event.tag === 'outbox') event.waitUntil(replayOutbox());
});
