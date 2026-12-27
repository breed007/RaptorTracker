import React, { useState } from 'react'
import useOutbox from '../lib/useOutbox'
import { retry, discard } from '../lib/outbox'
import { useApp } from '../context/AppContext'
import ConfirmModal from './ConfirmModal'

const when = (ms) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** Entries saved on this phone and not yet on the server, with retry and discard. */
export default function PendingEntries() {
  const entries = useOutbox()
  const { userVehicles } = useApp()
  const [busy, setBusy] = useState(null)
  const [confirm, setConfirm] = useState(null)

  if (entries.length === 0) return null
  const truck = (id) => userVehicles.find(v => v.id === id)?.nickname

  const onRetry = async (id) => {
    setBusy(id)
    try { await retry(id) } finally { setBusy(null) }
  }

  return (
    <section id="pending" aria-labelledby="pending-title" className="card p-4 space-y-3">
      <div>
        <h2 id="pending-title" className="section-title">Not synced yet</h2>
        <p className="text-xs text-raptor-muted mt-0.5">Saved on this phone. They send on their own once the server answers.</p>
      </div>
      <ul className="divide-y divide-raptor-border">
        {entries.map((e, i) => (
          <li key={e.id} className="py-2 flex items-start gap-3">
            <div className="flex-1 min-w-0">
              <p className="text-sm text-raptor-primary">{e.label || e.url}</p>
              <p className="text-xs text-raptor-muted">
                {when(e.createdAt)}{truck(e.vehicleId) ? ` · ${truck(e.vehicleId)}` : ''}
              </p>
              {e.lastError && (
                <p id={`pending-error-${i}`} className="text-xs text-red-700 dark:text-red-300 mt-0.5">{e.lastError}</p>
              )}
            </div>
            <div className="flex gap-2 flex-shrink-0">
              <button type="button" onClick={() => onRetry(e.id)} disabled={busy === e.id}
                aria-describedby={e.lastError ? `pending-error-${i}` : undefined}
                className="btn-secondary text-xs px-3 py-1.5 disabled:opacity-50">
                {busy === e.id ? 'Sending…' : 'Retry'}
              </button>
              <button type="button" onClick={() => setConfirm(e)} className="btn-secondary text-xs px-3 py-1.5">
                Discard
              </button>
            </div>
          </li>
        ))}
      </ul>
      {confirm && (
        <ConfirmModal
          title="Discard this entry?"
          message={`${confirm.label || 'This entry'} was never sent to the server. Discarding it deletes it from this phone for good.`}
          danger
          onCancel={() => setConfirm(null)}
          onConfirm={async () => { await discard(confirm.id); setConfirm(null) }}
        />
      )}
    </section>
  )
}
