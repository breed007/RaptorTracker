// What the app needs to open without a signal: the signed-in owner, the
// garage, and the units. Saved after every good load and read only when the
// server can't be reached. A 401 or signing out clears it.
const PREFIX = 'raptortracker:boot:'
const KEYS = ['user', 'vehicles', 'units']

export function saveBoot(key, value) {
  try { localStorage.setItem(PREFIX + key, JSON.stringify(value)) } catch (_) { /* storage full or blocked */ }
}

export function readBoot(key) {
  try {
    const raw = localStorage.getItem(PREFIX + key)
    return raw ? JSON.parse(raw) : null
  } catch (_) { return null }
}

export function clearBoot(keys = KEYS) {
  for (const k of keys) {
    try { localStorage.removeItem(PREFIX + k) } catch (_) { /* nothing to clear */ }
  }
}

// No answer from the app: the request never left the phone, or the proxy in
// front of a stopped server answered for it. Anything else is a real answer.
export const UNREACHABLE = new Set([502, 503, 504])

export class NetworkError extends Error {}

/** fetch that throws NetworkError when the server can't be reached. */
export async function reach(url, options = {}, timeoutMs = 8000) {
  const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined
  let res
  try {
    res = await fetch(url, { ...options, ...(signal && !options.signal ? { signal } : {}) })
  } catch (e) {
    throw new NetworkError(e.message || 'offline')
  }
  if (UNREACHABLE.has(res.status)) throw new NetworkError(`HTTP ${res.status}`)
  return res
}
