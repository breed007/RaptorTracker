import React, { useEffect, useState } from 'react'
import ConfirmModal from '../../components/ConfirmModal'
import { toast } from '../../lib/toast'

const GUIDE = 'https://github.com/breed007/RaptorTracker/blob/main/docs/home-assistant.md'

// SQLite's datetime('now') is UTC without a zone marker.
const when = (s) => (s ? new Date(String(s).replace(' ', 'T') + 'Z').toLocaleString('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
}) : null)

const SCOPE_HELP = {
  'readings:write': 'Home Assistant sends the odometer (and fuel level) when it changes.',
  'status:read': 'Home Assistant reads what service is due, recalls, and expiring paperwork.',
}

export default function IntegrationsSettings() {
  const [data, setData] = useState(null)
  const [name, setName] = useState('Home Assistant')
  const [scopes, setScopes] = useState(['readings:write', 'status:read'])
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState(null) // { token, record }
  const [copied, setCopied] = useState(false)
  const [revoking, setRevoking] = useState(null)

  const load = () => fetch('/api/api-tokens').then(r => (r.ok ? r.json() : null)).then(setData).catch(() => {})
  useEffect(() => { load() }, [])

  const toggleScope = (s, on) => setScopes(list => (on ? [...new Set([...list, s])] : list.filter(x => x !== s)))

  const create = async (e) => {
    e.preventDefault()
    setError('')
    if (!scopes.length) { setError('Pick at least one permission.'); return }
    setCreating(true)
    try {
      const res = await fetch('/api/api-tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, scopes }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { setError(body.error || 'Could not create the token.'); return }
      setCreated(body)
      setCopied(false)
      load()
    } finally { setCreating(false) }
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(created.token)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch (_) { /* clipboard blocked: the field below is selectable */ }
  }

  const revoke = async () => {
    const t = revoking
    setRevoking(null)
    const res = await fetch(`/api/api-tokens/${t.id}`, { method: 'DELETE' })
    if (res.ok) {
      toast(`Revoked “${t.name}”. Anything using it stops working now.`, { tone: 'success' })
      if (created && created.record.id === t.id) setCreated(null)
    }
    load()
  }

  const scopeList = data ? Object.keys(data.scopes || {}) : []
  const tokens = data?.tokens || []

  return (
    <div className="space-y-5">
      <div className="card p-5 space-y-3">
        <div className="section-title">Home Assistant</div>
        <p className="text-sm text-raptor-secondary">
          Home Assistant can send your truck&apos;s odometer here whenever it changes, from FordPass,
          FordConnect, an OBD dongle, or any sensor that reports mileage. It can also read what service
          is due next, open recalls, and expiring paperwork for its dashboards and automations.
        </p>
        <p className="text-sm text-raptor-secondary">
          Home Assistant calls in with a token you create here. RaptorTracker never connects to Home
          Assistant and never needs a Home Assistant token. A token here can only send readings or read
          the summary; it can&apos;t sign in or change settings.{' '}
          <a href={GUIDE} target="_blank" rel="noreferrer" className="text-raptor-accent underline">
            Setup guide with copy-paste YAML
          </a>
        </p>
      </div>

      <div className="card p-5">
        <div className="section-title mb-4">Create a Token</div>
        <form onSubmit={create} className="space-y-4">
          <div>
            <label htmlFor="token-name" className="label">Name</label>
            <input id="token-name" value={name} onChange={e => setName(e.target.value)}
              className="input-field" maxLength={60} required placeholder="Home Assistant" />
          </div>
          <fieldset className="space-y-2">
            <legend className="label">Permissions</legend>
            {scopeList.map((s, i) => (
              <label key={s} htmlFor={`token-scope-${i}`} className="flex items-start gap-3 cursor-pointer select-none">
                <input
                  id={`token-scope-${i}`} type="checkbox" checked={scopes.includes(s)}
                  onChange={e => toggleScope(s, e.target.checked)}
                  className="w-4 h-4 rounded accent-raptor-accent mt-0.5 cursor-pointer"
                />
                <span>
                  <span className="text-sm font-medium text-raptor-primary">{data.scopes[s]}</span>
                  <span className="block text-xs text-raptor-muted">{SCOPE_HELP[s]}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {error && <div className="text-sm text-red-700 dark:text-red-400">{error}</div>}
          <button type="submit" disabled={creating || !data} className="btn-primary text-sm">
            {creating ? 'Creating…' : 'Create Token'}
          </button>
        </form>
      </div>

      {created && (
        <div className="card p-5 space-y-3 border-l-4 border-l-yellow-500" role="status">
          <div className="font-semibold text-raptor-primary">Copy this token now</div>
          <p className="text-sm text-raptor-secondary">
            This is the only time it&apos;s shown. Put it in Home Assistant&apos;s <code>secrets.yaml</code>.
            If you lose it, revoke it and create another.
          </p>
          <div>
            <label htmlFor="token-value" className="label">Token for “{created.record.name}”</label>
            <div className="flex gap-2">
              <input id="token-value" readOnly value={created.token} onFocus={e => e.target.select()}
                className="input-field font-mono text-xs flex-1" />
              <button type="button" onClick={copy} className="btn-secondary text-sm whitespace-nowrap">
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>
          <button type="button" onClick={() => setCreated(null)} className="text-sm text-raptor-secondary hover:text-raptor-primary">
            I&apos;ve saved it
          </button>
        </div>
      )}

      <div className="card p-5">
        <div className="section-title mb-3">Tokens</div>
        {!data ? (
          <div className="text-raptor-muted animate-pulse text-sm">Loading…</div>
        ) : tokens.length === 0 ? (
          <p className="text-sm text-raptor-muted">No tokens yet.</p>
        ) : (
          <ul className="divide-y divide-raptor-border">
            {tokens.map(t => (
              <li key={t.id} className="py-3 flex flex-wrap items-center gap-3">
                <div className="flex-1 min-w-0">
                  <div className={`text-sm font-medium ${t.active ? 'text-raptor-primary' : 'text-raptor-muted line-through'}`}>
                    {t.name} <span className="font-mono text-xs text-raptor-muted">…{t.hint}</span>
                  </div>
                  <div className="text-xs text-raptor-muted">
                    {t.scopes.map(s => data.scopes[s] || s).join(' · ')}
                  </div>
                  <div className="text-xs text-raptor-muted">
                    Created {when(t.created_at)} · {t.last_used_at ? `last used ${when(t.last_used_at)}` : 'never used'}
                    {t.revoked_at ? ` · revoked ${when(t.revoked_at)}` : ''}
                  </div>
                </div>
                {t.active && (
                  <button type="button" onClick={() => setRevoking(t)} className="btn-secondary text-sm">
                    Revoke
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {revoking && (
        <ConfirmModal
          title="Revoke this token?"
          message={`“${revoking.name}” stops working right away. Anything using it will get an error until you give it a new token.`}
          onConfirm={revoke}
          onCancel={() => setRevoking(null)}
          danger
        />
      )}
    </div>
  )
}
