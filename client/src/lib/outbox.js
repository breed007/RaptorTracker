// Entries saved on the phone when the server can't be reached, sent when it
// can. iOS has no Background Sync, so the queue lives in the page: it is
// replayed at start, when the phone comes back online, and when the app
// returns to the foreground. Where the browser has Background Sync (Chrome,
// Android) the service worker replays it too; client/public/sw.js reads the
// same database. Every send carries Idempotency-Key = the entry id, so the
// server turns a second send of the same entry into a no-op.
import { toast } from './toast'
import { reach, NetworkError } from './bootCache'
import { currentUnits } from './units'

const DB_NAME = 'raptortracker-outbox'
const STORE = 'entries'
// Statuses that mean "try again later", not "this entry is wrong".
const TRANSIENT = new Set([408, 409, 429])
const SEND_TIMEOUT_MS = 15000

let dbPromise = null
function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' })
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => { dbPromise = null; reject(req.error) }
    })
  }
  return dbPromise
}

function tx(mode, fn) {
  return openDb().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode)
    const req = fn(t.objectStore(STORE))
    t.oncomplete = () => resolve(req ? req.result : undefined)
    t.onerror = () => reject(t.error)
  }))
}

export async function list() {
  const all = (await tx('readonly', s => s.getAll())) || []
  return all.sort((a, b) => a.createdAt - b.createdAt)
}
const put = (entry) => tx('readwrite', s => s.put(entry))
const remove = (id) => tx('readwrite', s => s.delete(id))

// ── change notifications: this tab, other tabs, and the service worker ──
const listeners = new Set()
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(DB_NAME) : null
function notify(fromElsewhere = false) {
  listeners.forEach(fn => fn())
  if (!fromElsewhere && channel) channel.postMessage('changed')
}
if (channel) channel.onmessage = () => notify(true)

export function subscribe(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

// crypto.randomUUID only exists on HTTPS or localhost; plenty of installs run
// on plain HTTP inside the house. getRandomValues works everywhere.
function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

function send(entry) {
  return reach(entry.url, {
    method: entry.method,
    headers: unitHeaders(entry, { 'Content-Type': 'application/json', 'Idempotency-Key': entry.id }),
    body: JSON.stringify(entry.body),
  }, SEND_TIMEOUT_MS)
}

// An entry remembers the units it was typed in. If the owner switches units
// before it's sent, the server refuses it (422) instead of storing miles as
// kilometers, and it waits in the list for the owner to re-enter it.
function unitHeaders(entry, headers) {
  if (entry.units) headers['X-RaptorTracker-Units'] = `${entry.units.distance}/${entry.units.volume}`
  return headers
}

let persistAsked = false
async function queue(entry) {
  await put(entry)
  notify()
  // Ask the browser not to clear the queue under storage pressure. Safari may
  // still do so, which is why the guide says to sync soon.
  if (!persistAsked && navigator.storage?.persist) { persistAsked = true; navigator.storage.persist().catch(() => {}) }
  if ('serviceWorker' in navigator && typeof window !== 'undefined' && 'SyncManager' in window) {
    navigator.serviceWorker.ready.then(r => r.sync.register('outbox')).catch(() => {})
  }
}

const signInNeeded = () => window.dispatchEvent(new CustomEvent('raptortracker:auth-required'))

/**
 * Save a JSON entry: straight to the server when it answers, otherwise into
 * the queue. Resolves to { ok, data } when saved, { queued } when kept on the
 * phone, or { error } when the server refused it (nothing is queued then).
 */
export async function submit({ url, method = 'POST', body, vehicleId, label }) {
  const { distance, volume } = currentUnits().raw
  const entry = { id: uuid(), url, method, body, vehicleId, label, units: { distance, volume }, createdAt: Date.now(), attempts: 0, lastError: null }
  if (navigator.onLine === false) { await queue(entry); return { queued: true } }
  let res
  try {
    res = await send(entry)
  } catch (e) {
    if (!(e instanceof NetworkError)) throw e
    await queue(entry)
    return { queued: true }
  }
  const data = await res.json().catch(() => ({}))
  if (res.ok) return { ok: true, data }
  if (res.status === 401) {
    // The session ran out (they last 7 days). Keep the entry; it goes out
    // after the owner signs in again.
    await queue({ ...entry, lastError: 'Sign in again to send this.' })
    signInNeeded()
    return { queued: true, needsSignIn: true }
  }
  if (TRANSIENT.has(res.status)) { await queue(entry); return { queued: true } }
  return { error: data.error || 'Could not save.' }
}

let flushing = null
/**
 * Send everything queued, oldest first. Calls overlap safely: a second call
 * while one is running waits for it. Entries the server refused stay put
 * (marked rejected) until the owner retries or discards them.
 */
export function flush({ includeRejected = false } = {}) {
  if (!flushing) flushing = doFlush(includeRejected).finally(() => { flushing = null })
  return flushing
}

async function doFlush(includeRejected) {
  if (navigator.onLine === false) return
  let entries
  try { entries = await list() } catch (_) { return }
  let sent = 0
  let already = 0
  for (const entry of entries) {
    if (entry.rejected && !includeRejected) continue
    let res
    try {
      res = await send(entry)
    } catch (e) {
      if (e instanceof NetworkError) break // still no signal; try again later
      throw e
    }
    if (res.status === 401) {
      await put({ ...entry, lastError: 'Sign in again to send this.' })
      signInNeeded()
      break
    }
    // Odometer warnings in the response reach the owner through the toast
    // wrapper around fetch (lib/toast.js), the same as a live save.
    const data = await res.json().catch(() => ({}))
    if (res.ok) {
      await remove(entry.id)
      sent++
      if (res.headers.get('Idempotent-Replayed')) already++
    } else {
      const transient = TRANSIENT.has(res.status) || res.status >= 500
      await put({
        ...entry,
        attempts: (entry.attempts || 0) + 1,
        rejected: !transient,
        lastError: data.error || `The server answered ${res.status}.`,
      })
    }
  }
  notify()
  if (sent) {
    const fresh = sent - already
    toast(fresh > 0
      ? `Synced ${fresh} ${fresh === 1 ? 'entry' : 'entries'} saved on this phone.`
      : 'Already saved earlier, so nothing was added twice.', { tone: 'success' })
    if (already && fresh > 0) toast(`${already} ${already === 1 ? 'was' : 'were'} already saved, so ${already === 1 ? 'it was' : 'they were'} not added twice.`)
    // Remount the page and reload the garage so the new records show.
    window.dispatchEvent(new CustomEvent('raptortracker:restored', { detail: { synced: sent } }))
  }
}

export async function retry(id) {
  const entry = (await list()).find(e => e.id === id)
  if (entry && entry.rejected) await put({ ...entry, rejected: false })
  return flush()
}

export async function discard(id) {
  await remove(id)
  notify()
}

let started = false
/** Replay whenever the phone gets a signal or the app comes back. Call flush() too. */
export function startOutbox() {
  if (started || typeof window === 'undefined' || !('indexedDB' in window)) return
  started = true
  window.addEventListener('online', () => flush())
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') flush() })
  navigator.serviceWorker?.addEventListener('message', (e) => {
    if (e.data?.type !== 'outbox-changed') return
    for (const w of e.data.warnings || []) toast(w, { tone: 'warning', duration: 12000 })
    notify(true)
  })
}
