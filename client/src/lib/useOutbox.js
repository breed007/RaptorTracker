import { useEffect, useState } from 'react'
import { list, subscribe } from './outbox'

/** The queued entries, kept current as they're added, sent, or discarded. */
export default function useOutbox() {
  const [entries, setEntries] = useState([])
  useEffect(() => {
    if (typeof indexedDB === 'undefined') return undefined
    let live = true
    const load = () => list().then(e => { if (live) setEntries(e) }).catch(() => {})
    load()
    const off = subscribe(load)
    return () => { live = false; off() }
  }, [])
  return entries
}
