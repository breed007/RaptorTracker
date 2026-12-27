import React, { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import useOutbox from '../lib/useOutbox'
import { flush, startOutbox } from '../lib/outbox'

/**
 * The offline notice and the count of entries waiting on this phone. The live
 * region is always in the page, so a screen reader hears it appear.
 */
export default function SyncStatus() {
  const { offline } = useApp()
  const entries = useOutbox()

  // Signed in (Layout only renders then): send anything left from before.
  useEffect(() => { startOutbox(); flush() }, [])

  const pending = entries.length
  const show = offline || pending > 0
  return (
    <div role="status" className={show ? 'mb-4' : 'sr-only'}>
      {show && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-raptor-border bg-raptor-elevated px-3 py-2 text-sm text-raptor-primary">
          {offline && (
            <span className="flex items-center gap-2">
              <span aria-hidden="true" className="w-2 h-2 rounded-full bg-amber-500" />
              Offline. Showing what this phone last loaded.
            </span>
          )}
          {pending > 0 && (
            <Link to="/quick#pending" className="inline-flex items-center gap-2 text-raptor-link underline underline-offset-2 hover:no-underline">
              <span className="inline-flex min-w-6 h-6 px-2 items-center justify-center rounded-full bg-raptor-accent text-raptor-on-accent text-xs font-semibold no-underline">
                {pending}
              </span>
              {pending === 1 ? 'entry' : 'entries'} not synced
            </Link>
          )}
        </div>
      )}
    </div>
  )
}
