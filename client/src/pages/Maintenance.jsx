import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useApp, useUnits } from '../context/AppContext'
import ConfirmModal from '../components/ConfirmModal'
import Lightbox from '../components/Lightbox'
import { formatDue } from '../lib/dates'
import { shrinkAll, SCAN } from '../lib/shrinkImage'

// ── Interval status helpers ──────────────────────────────────────────────────

function calcIntervalStatus(interval, lastDate, lastMileage, currentMileage, u) {
  const statuses = []

  if (interval.interval_miles && lastMileage != null && currentMileage != null) {
    const dueMi = lastMileage + interval.interval_miles
    const remaining = dueMi - currentMileage
    if (remaining <= 0) statuses.push('overdue')
    // 10% of the interval, but never less than 500 mi / 800 km (matches the email reminders)
    else if (remaining <= Math.max(interval.interval_miles * 0.1, u && u.dist === 'km' ? 800 : 500)) statuses.push('due_soon')
    else statuses.push('ok')
  }

  if (interval.interval_months && lastDate) {
    const due = new Date(lastDate + 'T12:00:00')
    due.setMonth(due.getMonth() + interval.interval_months)
    const daysLeft = Math.floor((due - new Date()) / 86400000)
    if (daysLeft <= 0) statuses.push('overdue')
    else if (daysLeft <= 30) statuses.push('due_soon')
    else statuses.push('ok')
  }

  if (statuses.includes('overdue')) return 'overdue'
  if (statuses.includes('due_soon')) return 'due_soon'
  if (statuses.length === 0) return 'never'
  return 'ok'
}

function IntervalStatusBadge({ status }) {
  const cfg = {
    overdue:  { cls: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',    label: 'Overdue' },
    due_soon: { cls: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400', label: 'Due Soon' },
    ok:       { cls: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',    label: 'OK' },
    never:    { cls: 'bg-raptor-elevated text-raptor-muted', label: 'Never Logged' },
  }[status] || { cls: 'bg-raptor-elevated text-raptor-muted', label: '—' }
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold ${cfg.cls}`}>
      {cfg.label}
    </span>
  )
}

function fmtInterval(miles, months, u) {
  const parts = []
  if (miles) parts.push(u.fmtDist(miles))
  if (months) parts.push(`${months} mo`)
  return parts.length ? `Every ${parts.join(' or ')}` : '—'
}

// ── ServiceIntervals component ───────────────────────────────────────────────

function ServiceIntervals({ vehicleId }) {
  const u = useUnits()
  const [data, setData]           = useState(null)       // { intervals, currentMileage }
  const [loading, setLoading]     = useState(true)
  const [expanded, setExpanded]   = useState(false)
  const [editItem, setEditItem]   = useState(null)       // interval being edited, or {} for new
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [mileageEdit, setMileageEdit] = useState(false)
  const [mileageVal, setMileageVal]   = useState('')
  const [saving, setSaving]       = useState(false)
  const [form, setForm]           = useState({ service_type: '', interval_miles: '', interval_months: '', notes: '' })
  const [loadingFactory, setLoadingFactory] = useState(false)

  const fetchIntervals = useCallback(() => {
    if (!vehicleId) return
    fetch(`/api/intervals?vehicle_id=${vehicleId}`)
      .then(r => r.json())
      .then(d => { setData(d); setLoading(false) })
  }, [vehicleId])

  useEffect(() => { setLoading(true); fetchIntervals() }, [fetchIntervals])

  const handleLoadFactory = async () => {
    setLoadingFactory(true)
    await fetch('/api/intervals/load-factory', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vehicle_id: vehicleId })
    })
    fetchIntervals()
    setLoadingFactory(false)
    setExpanded(true)
  }

  const handleSaveMileage = async () => {
    setSaving(true)
    await fetch('/api/intervals/mileage', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vehicle_id: vehicleId, current_mileage: mileageVal ? parseInt(mileageVal) : null })
    })
    fetchIntervals()
    setSaving(false)
    setMileageEdit(false)
  }

  const openEdit = (item) => {
    setEditItem(item)
    setForm({
      service_type: item.service_type || '',
      interval_miles: item.interval_miles ?? '',
      interval_months: item.interval_months ?? '',
      notes: item.notes || '',
    })
  }

  const handleSaveInterval = async (e) => {
    e.preventDefault()
    setSaving(true)
    const payload = {
      user_vehicle_id: vehicleId,
      service_type: form.service_type,
      interval_miles: form.interval_miles !== '' ? parseInt(form.interval_miles) : null,
      interval_months: form.interval_months !== '' ? parseInt(form.interval_months) : null,
      notes: form.notes || null,
    }
    if (editItem?.id) {
      await fetch(`/api/intervals/${editItem.id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })
    } else {
      await fetch('/api/intervals', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })
    }
    fetchIntervals()
    setEditItem(null)
    setSaving(false)
  }

  const handleDelete = async () => {
    await fetch(`/api/intervals/${deleteTarget}`, { method: 'DELETE' })
    fetchIntervals()
    setDeleteTarget(null)
  }

  const intervals = data?.intervals || []
  const currentMileage = data?.currentMileage

  const overdue  = intervals.filter(i => calcIntervalStatus(i, i.last_date, i.last_mileage, currentMileage, u) === 'overdue')
  const dueSoon  = intervals.filter(i => calcIntervalStatus(i, i.last_date, i.last_mileage, currentMileage, u) === 'due_soon')

  return (
    <div className="card overflow-hidden">
      {/* Section header */}
      <button
        onClick={() => setExpanded(o => !o)}
        className="w-full flex items-center justify-between px-5 py-4 hover:bg-raptor-elevated transition-colors text-left"
      >
        <div className="flex items-center gap-3">
          <svg aria-hidden="true" className="w-4 h-4 text-raptor-link flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
              d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
          </svg>
          <span className="section-title">Reminders &amp; Service Intervals</span>
          {!loading && (overdue.length > 0 || dueSoon.length > 0) && (
            <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${overdue.length > 0 ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400' : 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400'}`}>
              {overdue.length > 0 ? `${overdue.length} overdue` : `${dueSoon.length} due soon`}
            </span>
          )}
        </div>
        <svg aria-hidden="true" className={`w-4 h-4 text-raptor-muted transition-transform ${expanded ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {expanded && (
        <div className="border-t border-raptor-border">
          {/* Toolbar */}
          <div className="px-5 py-3 flex flex-wrap items-center gap-3 border-b border-raptor-border bg-raptor-elevated/40">
            {/* Current mileage */}
            <div className="flex items-center gap-2">
              <span className="text-xs text-raptor-muted">Current mileage:</span>
              {mileageEdit ? (
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    value={mileageVal}
                    onChange={e => setMileageVal(e.target.value)}
                    className="input-field w-28 text-sm py-1 px-2"
                    placeholder="e.g. 31,900"
                  />
                  <button onClick={handleSaveMileage} disabled={saving} className="btn-primary text-xs py-1 px-2">Save</button>
                  <button onClick={() => setMileageEdit(false)} className="btn-secondary text-xs py-1 px-2">Cancel</button>
                </div>
              ) : (
                <button
                  onClick={() => { setMileageVal(currentMileage ?? ''); setMileageEdit(true) }}
                  className="text-xs font-semibold text-raptor-link underline underline-offset-2 hover:no-underline"
                >
                  {currentMileage ? u.fmtDist(currentMileage) : 'Set mileage'}
                </button>
              )}
            </div>

            <div className="ml-auto flex items-center gap-2">
              <button
                onClick={handleLoadFactory}
                disabled={loadingFactory}
                className="btn-secondary text-xs flex items-center gap-1.5"
              >
                <svg aria-hidden="true" className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
                {loadingFactory ? 'Loading…' : 'Load Ford Factory Defaults'}
              </button>
              <button
                onClick={() => openEdit({})}
                className="btn-primary text-xs flex items-center gap-1.5"
              >
                <svg aria-hidden="true" className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                </svg>
                Add Custom
              </button>
            </div>
          </div>

          {/* Add/Edit form */}
          {editItem !== null && (
            <div className="px-5 py-4 border-b border-raptor-border bg-raptor-elevated/30">
              <div className="text-xs font-semibold text-raptor-muted uppercase tracking-wide mb-3">
                {editItem?.id ? 'Edit Interval' : 'New Custom Interval'}
              </div>
              <form onSubmit={handleSaveInterval} className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="col-span-2">
                  <label htmlFor="maintenance-service-type" className="label">Service Type *</label>
                  <input id="maintenance-service-type" type="text" value={form.service_type} onChange={e => setForm(f => ({ ...f, service_type: e.target.value }))} className="input-field" required placeholder="e.g. Diff Fluid" />
                </div>
                <div>
                  <label htmlFor="maintenance-interval-miles" className="label">Every ({u.distLong})</label>
                  <input id="maintenance-interval-miles" type="number" value={form.interval_miles} onChange={e => setForm(f => ({ ...f, interval_miles: e.target.value }))} className="input-field" placeholder="e.g. 10000" />
                </div>
                <div>
                  <label htmlFor="maintenance-interval-months" className="label">Every (months)</label>
                  <input id="maintenance-interval-months" type="number" value={form.interval_months} onChange={e => setForm(f => ({ ...f, interval_months: e.target.value }))} className="input-field" placeholder="e.g. 12" />
                </div>
                <div className="col-span-2 sm:col-span-4">
                  <label htmlFor="maintenance-notes" className="label">Notes</label>
                  <input id="maintenance-notes" type="text" value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} className="input-field" placeholder="Optional notes or product recommendation" />
                </div>
                <div className="col-span-2 sm:col-span-4 flex gap-2">
                  <button type="submit" disabled={saving} className="btn-primary text-xs">{saving ? 'Saving…' : editItem?.id ? 'Save' : 'Add'}</button>
                  <button type="button" onClick={() => setEditItem(null)} className="btn-secondary text-xs">Cancel</button>
                </div>
              </form>
            </div>
          )}

          {/* Intervals table */}
          {loading ? (
            <div className="px-5 py-6 text-raptor-muted animate-pulse text-sm">Loading…</div>
          ) : intervals.length === 0 ? (
            <div className="px-5 py-8 text-center">
              <p className="text-raptor-secondary text-sm mb-3">No intervals configured yet.</p>
              <button onClick={handleLoadFactory} disabled={loadingFactory} className="btn-primary text-sm">
                Load Ford Factory Defaults
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-raptor-border">
                    <th className="text-left px-5 py-2 text-xs text-raptor-muted font-medium">Service</th>
                    <th className="text-left px-3 py-2 text-xs text-raptor-muted font-medium hidden sm:table-cell">Interval</th>
                    <th className="text-left px-3 py-2 text-xs text-raptor-muted font-medium hidden md:table-cell">Last Done</th>
                    <th className="text-left px-3 py-2 text-xs text-raptor-muted font-medium">Status</th>
                    <th className="px-3 py-2 w-16" />
                  </tr>
                </thead>
                <tbody>
                  {intervals.map(item => {
                    const status = calcIntervalStatus(item, item.last_date, item.last_mileage, currentMileage, u)
                    const lastDoneStr = item.last_date
                      ? new Date(item.last_date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                      : '—'
                    return (
                      <tr key={item.id} className="border-b border-raptor-border last:border-0 hover:bg-raptor-elevated/40 transition-colors">
                        <td className="px-5 py-3">
                          <div className="font-medium text-raptor-primary">{item.service_type}</div>
                          {item.is_factory ? <span className="text-xs text-raptor-muted">Ford factory</span> : <span className="text-xs text-raptor-muted">Custom</span>}
                          {item.notes ? <div className="text-xs text-raptor-muted mt-0.5 sm:hidden">{fmtInterval(item.interval_miles, item.interval_months, u)}</div> : null}
                        </td>
                        <td className="px-3 py-3 text-raptor-secondary hidden sm:table-cell">
                          {fmtInterval(item.interval_miles, item.interval_months, u)}
                        </td>
                        <td className="px-3 py-3 text-raptor-secondary hidden md:table-cell">
                          {lastDoneStr}
                          {item.last_mileage && <div className="text-xs text-raptor-muted">{u.fmtDist(item.last_mileage)}</div>}
                        </td>
                        <td className="px-3 py-3">
                          <IntervalStatusBadge status={status} />
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex gap-1 justify-end">
                            <button aria-label="Edit" onClick={() => openEdit(item)} className="text-raptor-muted hover:text-raptor-primary p-1.5 rounded hover:bg-raptor-elevated transition-colors" title="Edit">
                              <svg aria-hidden="true" className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                              </svg>
                            </button>
                            <button aria-label="Delete" onClick={() => setDeleteTarget(item.id)} className="text-raptor-muted hover:text-red-500 p-1.5 rounded hover:bg-raptor-elevated transition-colors" title="Delete">
                              <svg aria-hidden="true" className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                              </svg>
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {deleteTarget && (
        <ConfirmModal
          title="Delete Interval"
          message="Remove this service interval? This won't delete any maintenance records."
          danger
          onConfirm={handleDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  )
}

// ── Service forecast ─────────────────────────────────────────────────────────

function ServiceForecast({ vehicleId }) {
  const u = useUnits()
  const [data, setData] = useState(null)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    if (!vehicleId) return
    fetch(`/api/forecast?vehicle_id=${vehicleId}&months=12`)
      .then(r => r.ok ? r.json() : null)
      .then(setData)
      .catch(() => {})
  }, [vehicleId])

  if (!data || !data.items?.length) return null

  const money = (v) => v == null ? null : u.money0(v)
  const fmtDate = (d) => d ? new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : '—'
  const shown = expanded ? data.items : data.items.filter(i => i.projectedDate).slice(0, 5)

  return (
    <div className="card overflow-hidden">
      <button
        onClick={() => setExpanded(o => !o)}
        className="w-full flex items-center justify-between px-5 py-4 hover:bg-raptor-elevated transition-colors text-left"
      >
        <div className="flex items-center gap-3 flex-wrap">
          <svg aria-hidden="true" className="w-4 h-4 text-raptor-link flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
          <span className="section-title">Service Forecast</span>
          {data.summary.overdue > 0 && (
            <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400">
              {data.summary.overdue} overdue
            </span>
          )}
          <span className="text-xs text-raptor-muted">
            {data.summary.dueInHorizon} due in {data.horizonMonths} months
            {data.summary.forecastCost > 0 && ` · ~${money(data.summary.forecastCost)}`}
          </span>
        </div>
        <svg aria-hidden="true" className={`w-4 h-4 text-raptor-muted transition-transform ${expanded ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      <div className="border-t border-raptor-border">
        {data.milesPerMonth == null ? (
          <div className="px-5 py-3 text-xs text-raptor-muted">
            Projections need at least two odometer readings — log fuel, service mileage, or an odometer entry and dates will appear here.
          </div>
        ) : (
          <div className="px-5 py-2 text-xs text-raptor-muted">
            Based on about {Math.round(data.milesPerMonth).toLocaleString()} {u.distLong}/month
            {data.currentMileage ? ` at ${u.fmtDist(data.currentMileage)}` : ''}.
          </div>
        )}

        <div className="divide-y divide-raptor-border">
          {shown.map(item => (
            <div key={item.id} className="px-5 py-2.5 flex items-center gap-3 text-sm">
              <span className="flex-1 min-w-0">
                <span className="text-raptor-primary font-medium">{item.service_type}</span>
                {item.projectedDate ? (
                  <span className="block text-xs text-raptor-muted">
                    {item.overdue ? 'Overdue now' : formatDue(item.daysOut)}
                    {item.milesRemaining != null && ` · ${u.fmtDist(item.milesRemaining)} to go`}
                    {item.basis === 'time' && ' · time-based'}
                  </span>
                ) : (
                  <span className="block text-xs text-raptor-muted italic">{item.reason}</span>
                )}
              </span>
              {item.estimatedCost > 0 && (
                <span className="text-xs text-raptor-secondary flex-shrink-0">~{money(item.estimatedCost)}</span>
              )}
              <span className={`text-xs font-medium flex-shrink-0 w-20 text-right ${
                item.overdue ? 'text-red-700 dark:text-red-400' : item.projectedDate ? 'text-raptor-secondary' : 'text-raptor-muted'
              }`}>
                {fmtDate(item.projectedDate)}
              </span>
            </div>
          ))}
        </div>

        {!expanded && data.items.length > shown.length && (
          <button onClick={() => setExpanded(true)} className="w-full px-5 py-2 text-xs text-raptor-link underline underline-offset-2 hover:no-underline text-left">
            Show all {data.items.length} intervals →
          </button>
        )}
        {data.summary.forecastCost > 0 && (
          <p className="px-5 py-2 text-xs text-raptor-muted border-t border-raptor-border">
            Cost estimates come from your own service history
            {data.summary.costKnownFor < data.summary.dueInHorizon &&
              ` (${data.summary.dueInHorizon - data.summary.costKnownFor} upcoming service${data.summary.dueInHorizon - data.summary.costKnownFor === 1 ? ' has' : 's have'} no prior cost logged)`}.
          </p>
        )}
      </div>
    </div>
  )
}

// ────────────────────────────────────────────────────────────────────────────

const SERVICE_TYPES = [
  'Oil Change', 'Tire Rotation', 'Air Filter (Engine)', 'Air Filter (Cabin)',
  'Diff Fluid', 'Transfer Case Fluid', 'Brake Service', 'Alignment',
  'Wheel Balance', 'Spark Plugs', 'Battery', 'Coolant Flush',
  'Transmission Fluid', 'Brake Fluid', 'Fuel Filter', 'Custom'
]

const EMPTY_FORM = {
  service_type: '', custom_type: '', date_performed: '', mileage: '', cost: '', vendor: '', notes: '',
  service_provider_type: ''
}

const PROVIDER_TYPES = [
  { value: '', label: 'Not specified' },
  { value: 'dealership', label: 'Dealership' },
  { value: 'independent', label: 'Independent Shop' },
  { value: 'owner', label: 'Owner / DIY' },
]

const PROVIDER_LABELS = {
  dealership: 'Dealership',
  independent: 'Independent',
  owner: 'Owner / DIY',
}

function AttachmentThumb({ src, onRemove }) {
  const isPdf = src.toLowerCase().endsWith('.pdf')
  const filename = src.split('/').pop()
  return (
    <div className="relative group rounded-lg overflow-hidden border border-raptor-border bg-raptor-elevated flex-shrink-0">
      {isPdf ? (
        <a
          href={src}
          target="_blank"
          rel="noopener noreferrer"
          className="flex flex-col items-center justify-center w-20 h-20 gap-1 text-raptor-muted hover:text-raptor-link transition-colors p-1"
          title={filename}
        >
          <svg aria-hidden="true" className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
              d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
          </svg>
          <span className="text-xs truncate w-full text-center px-1">PDF</span>
        </a>
      ) : (
        <img src={src} alt="" className="w-20 h-20 object-cover" />
      )}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="absolute top-0.5 right-0.5 bg-black/70 text-white rounded-full w-5 h-5 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity text-xs hover:bg-red-700"
          aria-label="Remove"
        >
          ×
        </button>
      )}
    </div>
  )
}

export default function Maintenance() {
  const { selectedVehicleId } = useApp()
  const u = useUnits()
  const [records, setRecords] = useState([])
  const [loading, setLoading] = useState(false)
  const [editId, setEditId] = useState(null)
  const [showForm, setShowForm] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [form, setForm] = useState(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  // Attachment state
  const attachInputRef = useRef(null)
  const [attachTarget, setAttachTarget] = useState(null)
  const [uploading, setUploading] = useState(null)
  const [attachError, setAttachError] = useState('')
  const [lightbox, setLightbox] = useState(null) // { photos, index }

  const fetchRecords = () => {
    if (!selectedVehicleId) return
    setLoading(true)
    fetch(`/api/maintenance?vehicle_id=${selectedVehicleId}`)
      .then(r => r.json())
      .then(data => { setRecords(data); setLoading(false) })
  }

  useEffect(() => { fetchRecords() }, [selectedVehicleId])

  const openNew = () => {
    setEditId(null)
    setForm(EMPTY_FORM)
    setError('')
    setShowForm(true)
  }

  const openEdit = (record) => {
    setEditId(record.id)
    const isCustom = !SERVICE_TYPES.slice(0, -1).includes(record.service_type)
    setForm({
      service_type: isCustom ? 'Custom' : record.service_type,
      custom_type: isCustom ? record.service_type : '',
      date_performed: record.date_performed || '',
      mileage: record.mileage ?? '',
      cost: record.cost ?? '',
      vendor: record.vendor || '',
      notes: record.notes || '',
      service_provider_type: record.service_provider_type || ''
    })
    setError('')
    setShowForm(true)
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setSaving(true)
    const service_type = form.service_type === 'Custom' ? form.custom_type : form.service_type
    if (!service_type) { setError('Service type is required'); setSaving(false); return }
    const payload = {
      user_vehicle_id: selectedVehicleId, service_type,
      date_performed: form.date_performed,
      mileage: form.mileage !== '' ? form.mileage : null,
      cost: form.cost !== '' ? form.cost : null,
      vendor: form.vendor || null,
      notes: form.notes || null,
      service_provider_type: form.service_provider_type || null
    }
    try {
      const url = editId ? `/api/maintenance/${editId}` : '/api/maintenance'
      const method = editId ? 'PUT' : 'POST'
      const res = await fetch(url, {
        method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      })
      if (!res.ok) { const d = await res.json(); setError(d.error || 'Error') }
      else { fetchRecords(); setShowForm(false); setEditId(null) }
    } finally { setSaving(false) }
  }

  const handleDelete = async () => {
    await fetch(`/api/maintenance/${deleteTarget}`, { method: 'DELETE' })
    fetchRecords()
    setDeleteTarget(null)
  }

  // ── Attachments ──────────────────────────────────────────────────────────────

  const handleAttachClick = (recordId) => {
    setAttachTarget(recordId)
    setAttachError('')
    attachInputRef.current.value = ''
    attachInputRef.current.click()
  }

  const handleAttachFile = async (e) => {
    const files = Array.from(e.target.files)
    if (!files.length || !attachTarget) return
    setUploading(attachTarget)
    setAttachError('')
    const formData = new FormData()
    for (const f of await shrinkAll(files, SCAN)) formData.append('attachments', f)
    try {
      const res = await fetch(`/api/maintenance/${attachTarget}/attachments`, { method: 'POST', body: formData })
      if (!res.ok) {
        const d = await res.json()
        setAttachError(d.error || 'Upload failed')
      } else {
        fetchRecords()
      }
    } catch {
      setAttachError('Upload failed — check your connection')
    } finally {
      setUploading(null)
      setAttachTarget(null)
    }
  }

  const handleRemoveAttachment = async (recordId, filename) => {
    setAttachError('')
    try {
      const res = await fetch(`/api/maintenance/${recordId}/attachments/${filename}`, { method: 'DELETE', reportErrors: false })
      if (!res.ok) { const d = await res.json(); setAttachError(d.error || 'Remove failed') }
      else fetchRecords()
    } catch {
      setAttachError('Remove failed')
    }
  }

  const openLightbox = (attachments, index) => {
    const images = attachments.filter(a => !a.toLowerCase().endsWith('.pdf'))
    const imageIndex = attachments.slice(0, index + 1).filter(a => !a.toLowerCase().endsWith('.pdf')).length - 1
    if (images.length > 0 && imageIndex >= 0) setLightbox({ photos: images, index: imageIndex })
  }

  const totalCost = records.reduce((s, r) => s + (r.cost || 0), 0)

  if (!selectedVehicleId) {
    return (
      <div className="flex flex-col items-center justify-center min-h-64 gap-4">
        <p className="text-raptor-secondary">No vehicle selected.</p>
        <Link to="/garage" className="btn-primary">Add a Vehicle</Link>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      {/* Forward-looking service projection */}
      <ServiceForecast vehicleId={selectedVehicleId} />

      {/* Reminders & Service Intervals */}
      <ServiceIntervals vehicleId={selectedVehicleId} />

      {/* Hidden attachment file input */}
      <input
        ref={attachInputRef}
        type="file"
        accept=".jpg,.jpeg,.png,.webp,.tiff,.tif,.pdf"
        multiple
        className="hidden"
        onChange={handleAttachFile}
      />

      <div className="flex items-center justify-between">
        <h1 className="page-title">Maintenance Log</h1>
        <button onClick={openNew} className="btn-primary text-sm flex items-center gap-2">
          <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
          </svg>
          Add Entry
        </button>
      </div>

      {showForm && (
        <div className="card p-5">
          <div className="section-title mb-4">{editId ? 'Edit Entry' : 'New Entry'}</div>
          <form onSubmit={handleSubmit} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="maintenance-service-type-2" className="label">Service Type *</label>
              <select id="maintenance-service-type-2"
                value={form.service_type}
                onChange={e => setForm(f => ({ ...f, service_type: e.target.value }))}
                className="input-field"
                required
              >
                <option value="">Select…</option>
                {SERVICE_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
            {form.service_type === 'Custom' && (
              <div>
                <label htmlFor="maintenance-custom-type" className="label">Custom Service Name *</label>
                <input id="maintenance-custom-type"
                  type="text"
                  value={form.custom_type}
                  onChange={e => setForm(f => ({ ...f, custom_type: e.target.value }))}
                  className="input-field"
                  required
                />
              </div>
            )}
            <div>
              <label htmlFor="maintenance-date-performed" className="label">Date *</label>
              <input id="maintenance-date-performed"
                type="date"
                value={form.date_performed}
                onChange={e => setForm(f => ({ ...f, date_performed: e.target.value }))}
                className="input-field"
                required
              />
            </div>
            <div>
              <label htmlFor="maintenance-mileage" className="label">Mileage</label>
              <input id="maintenance-mileage"
                type="number"
                value={form.mileage}
                onChange={e => setForm(f => ({ ...f, mileage: e.target.value }))}
                className="input-field"
                placeholder="e.g. 12500"
              />
            </div>
            <div>
              <label htmlFor="maintenance-cost" className="label">Cost (USD)</label>
              <input id="maintenance-cost"
                type="number"
                value={form.cost}
                onChange={e => setForm(f => ({ ...f, cost: e.target.value }))}
                className="input-field"
                placeholder="0.00"
                step="0.01"
              />
            </div>
            <div>
              <label htmlFor="maintenance-service-provider-type" className="label">Serviced By</label>
              <select id="maintenance-service-provider-type"
                value={form.service_provider_type}
                onChange={e => setForm(f => ({ ...f, service_provider_type: e.target.value }))}
                className="input-field"
              >
                {PROVIDER_TYPES.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="maintenance-vendor" className="label">Vendor / Shop</label>
              <input id="maintenance-vendor"
                type="text"
                value={form.vendor}
                onChange={e => setForm(f => ({ ...f, vendor: e.target.value }))}
                className="input-field"
                placeholder={form.service_provider_type === 'owner' ? 'Optional for DIY' : 'e.g. dealership or shop name'}
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="maintenance-notes-2" className="label">Notes</label>
              <textarea id="maintenance-notes-2"
                value={form.notes}
                onChange={e => setForm(f => ({ ...f, notes: e.target.value }))}
                className="input-field"
                rows={2}
              />
            </div>
            {error && <div className="sm:col-span-2 text-red-700 dark:text-red-400 text-sm">{error}</div>}
            <div className="sm:col-span-2 flex gap-3">
              <button type="submit" disabled={saving} className="btn-primary text-sm">
                {saving ? 'Saving…' : editId ? 'Save' : 'Add'}
              </button>
              <button type="button" onClick={() => { setShowForm(false); setEditId(null) }} className="btn-secondary text-sm">
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {attachError && (
        <div className="text-sm text-red-700 dark:text-red-400">{attachError}</div>
      )}

      {loading ? (
        <div className="text-raptor-muted animate-pulse">Loading…</div>
      ) : records.length === 0 ? (
        <div className="card p-10 text-center">
          <p className="text-raptor-secondary mb-4">No maintenance records yet.</p>
          <button onClick={openNew} className="btn-primary text-sm">Add First Entry</button>
        </div>
      ) : (
        <>
          <div className="space-y-3">
            {records.map(r => {
              const attachments = r.attachments || []
              const imageAttachments = attachments.filter(a => !a.toLowerCase().endsWith('.pdf'))
              return (
                <div key={r.id} className="card p-4 space-y-3">
                  {/* Record header */}
                  <div className="flex items-start gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-3 flex-wrap">
                        <span className="font-semibold text-raptor-primary">{r.service_type}</span>
                        <span className="text-xs text-raptor-muted">
                          {new Date(r.date_performed + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                        </span>
                        {r.mileage != null && (
                          <span className="text-xs text-raptor-muted">{u.fmtDist(r.mileage)}</span>
                        )}
                        {r.cost != null && (
                          <span className="text-sm text-raptor-link font-semibold">
                            {u.money(r.cost)}
                          </span>
                        )}
                      </div>
                      {(r.vendor || r.service_provider_type) && (
                        <div className="text-xs text-raptor-muted mt-0.5 flex items-center gap-2 flex-wrap">
                          {r.service_provider_type && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-raptor-elevated border border-raptor-border">
                              {PROVIDER_LABELS[r.service_provider_type] || r.service_provider_type}
                            </span>
                          )}
                          {r.vendor && <span>{r.vendor}</span>}
                        </div>
                      )}
                      {r.notes && <div className="text-sm text-raptor-secondary mt-1 whitespace-pre-wrap">{r.notes}</div>}
                    </div>

                    {/* Actions */}
                    <div className="flex gap-1 flex-shrink-0">
                      <button
                        onClick={() => handleAttachClick(r.id)}
                        disabled={uploading === r.id}
                        className="text-raptor-muted hover:text-raptor-link p-1.5 rounded-lg hover:bg-raptor-elevated transition-colors"
                        title="Attach invoice or photo"
                      >
                        {uploading === r.id ? (
                          <svg aria-hidden="true" className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                          </svg>
                        ) : (
                          <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                              d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" />
                          </svg>
                        )}
                      </button>
                      <button aria-label="Edit"
                        onClick={() => openEdit(r)}
                        className="text-raptor-muted hover:text-raptor-primary p-1.5 rounded-lg hover:bg-raptor-elevated transition-colors"
                        title="Edit"
                      >
                        <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                            d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                        </svg>
                      </button>
                      <button aria-label="Delete"
                        onClick={() => setDeleteTarget(r.id)}
                        className="text-raptor-muted hover:text-red-500 p-1.5 rounded-lg hover:bg-raptor-elevated transition-colors"
                        title="Delete"
                      >
                        <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                            d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                        </svg>
                      </button>
                    </div>
                  </div>

                  {/* Attachments */}
                  {attachments.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-2 border-t border-raptor-border">
                      {attachments.map((src, i) => {
                        const isPdf = src.toLowerCase().endsWith('.pdf')
                        const filename = src.split('/').pop()
                        return (
                          <div key={src} className="relative group">
                            {isPdf ? (
                              <a
                                href={src}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex flex-col items-center justify-center w-20 h-20 rounded-lg border border-raptor-border bg-raptor-elevated text-raptor-muted hover:text-raptor-link hover:border-raptor-accent transition-colors gap-1 p-1"
                                title={filename}
                              >
                                <svg aria-hidden="true" className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
                                    d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                </svg>
                                <span className="text-xs font-medium">PDF</span>
                              </a>
                            ) : (
                              <button
                                type="button"
                                onClick={() => openLightbox(attachments, i)}
                                aria-label={`View attachment ${i + 1}`}
                                className="w-20 h-20 rounded-lg border border-raptor-border overflow-hidden hover:border-raptor-accent transition-colors"
                              >
                                <img src={src} alt="" className="w-full h-full object-cover" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleRemoveAttachment(r.id, filename)}
                              className="absolute -top-1.5 -right-1.5 bg-red-600 text-white rounded-full w-5 h-5 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity text-xs shadow"
                              aria-label="Remove attachment"
                            >
                              ×
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          {totalCost > 0 && (
            <div className="text-sm text-raptor-secondary px-1">
              Total maintenance spend:{' '}
              <span className="text-raptor-primary font-semibold">
                {u.money(totalCost)}
              </span>
            </div>
          )}
        </>
      )}

      {deleteTarget && (
        <ConfirmModal
          title="Delete Entry"
          message="Delete this maintenance record and its attachments? You can restore it from Settings → Trash for 30 days."
          danger
          onConfirm={handleDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}

      {lightbox && (
        <Lightbox
          photos={lightbox.photos}
          startIndex={lightbox.index}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  )
}
