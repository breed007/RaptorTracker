import React, { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import { currentUnits } from '../lib/units'
import { localDate } from '../lib/dates'
import { shrinkImage, SCAN } from '../lib/shrinkImage'
import { submit } from '../lib/outbox'
import PendingEntries from '../components/PendingEntries'

const SERVICE_TYPES = [
  'Oil Change', 'Tire Rotation', 'Air Filter (Engine)', 'Air Filter (Cabin)',
  'Diff Fluid', 'Transfer Case Fluid', 'Brake Service', 'Alignment',
  'Wheel Balance', 'Spark Plugs', 'Battery', 'Coolant Flush',
  'Transmission Fluid', 'Brake Fluid', 'Fuel Filter',
]

const today = () => localDate()

const TABS = [
  { id: 'fuel', label: 'Fuel' },
  { id: 'odometer', label: 'Odometer' },
  { id: 'service', label: 'Service' },
  { id: 'capture', label: 'Capture' },
]

const DOC_TYPES = [
  { id: 'other', label: 'Other' },
  { id: 'registration', label: 'Registration' },
  { id: 'insurance', label: 'Insurance' },
  { id: 'title', label: 'Title' },
  { id: 'bill_of_sale', label: 'Bill of Sale' },
  { id: 'inspection', label: 'Inspection' },
]

/**
 * Phone-first quick entry. The highest-frequency actions (fuel fill, odometer
 * reading, a service) happen standing at a pump or a counter — not at a desk.
 * Big targets, minimum fields, stays put so you can log another.
 */
export default function QuickAdd() {
  const { selectedVehicleId, selectedVehicle, refreshVehicles, offline } = useApp()
  const [tab, setTab] = useState('fuel')
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState(null) // { type, text }

  const blankFuel = () => ({ date: today(), odometer: '', gallons: '', price_per_gallon: '', total_cost: '', station: '', full_tank: true })
  const [fuel, setFuel] = useState(blankFuel)
  const [odo, setOdo] = useState({ date: today(), odometer: '', note: '' })
  const [svc, setSvc] = useState({ service_type: '', date_performed: today(), mileage: '', cost: '', service_provider_type: '', vendor: '' })

  // Through the outbox: sent now if the server answers, otherwise kept on the
  // phone and sent later. The vehicle is fixed at the moment of saving.
  const post = async (url, body, label, onDone) => {
    setSaving(true); setMsg(null)
    try {
      const r = await submit({ url, body: { ...body, user_vehicle_id: selectedVehicleId }, vehicleId: selectedVehicleId, label })
      if (r.error) { setMsg({ type: 'err', text: r.error }); return false }
      setMsg(r.queued
        ? { type: 'pending', text: r.needsSignIn ? 'Saved on this phone. Sign in again to sync it.' : 'Saved on this phone, will sync.' }
        : { type: 'ok', text: 'Saved.' })
      onDone?.()
      if (r.ok) refreshVehicles?.()
      return true
    } catch {
      setMsg({ type: 'err', text: 'Could not save on this phone either. Try again.' })
      return false
    } finally { setSaving(false) }
  }
  const dist = () => currentUnits().dist

  // ── Capture: photograph a receipt or label now, file it in three taps ──
  const cameraRef = useRef(null)
  const galleryRef = useRef(null)
  const [cap, setCap] = useState({ file: null, preview: null, dest: 'document', targetId: '', name: '', notes: '', docType: 'other' })
  const [destOptions, setDestOptions] = useState({ mods: [], services: [] })

  useEffect(() => {
    if (tab !== 'capture' || !selectedVehicleId) return
    Promise.all([
      fetch(`/api/mods?vehicle_id=${selectedVehicleId}`).then(r => r.ok ? r.json() : []),
      fetch(`/api/maintenance?vehicle_id=${selectedVehicleId}`).then(r => r.ok ? r.json() : []),
    ]).then(([mods, services]) => setDestOptions({
      mods: (Array.isArray(mods) ? mods : []).slice(0, 40),
      services: (Array.isArray(services) ? services : []).slice(0, 40),
    })).catch(() => {})
  }, [tab, selectedVehicleId])

  // A mod or service picked for the previous truck isn't one of this truck's.
  useEffect(() => { setCap(c => (c.targetId ? { ...c, targetId: '' } : c)) }, [selectedVehicleId])

  // Free the preview image when the page goes away.
  const previewRef = useRef(null)
  previewRef.current = cap.preview
  useEffect(() => () => { if (previewRef.current) URL.revokeObjectURL(previewRef.current) }, [])

  const setCapField = (k, v) => setCap(c => ({ ...c, [k]: v }))

  const onCapturePick = (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    setMsg(null)
    setCap(c => ({
      ...c,
      file,
      preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
      name: c.name || file.name.replace(/\.[^.]+$/, ''),
    }))
    e.target.value = ''
  }

  const clearCapture = () => {
    if (cap.preview) URL.revokeObjectURL(cap.preview)
    setCap({ file: null, preview: null, dest: cap.dest, targetId: '', name: '', notes: '', docType: 'other' })
  }

  const submitCapture = async (e) => {
    e.preventDefault()
    if (!cap.file) { setMsg({ type: 'err', text: 'Take or choose a photo first.' }); return }
    if ((cap.dest === 'mod' || cap.dest === 'service') && !cap.targetId) {
      setMsg({ type: 'err', text: `Pick which ${cap.dest === 'mod' ? 'mod' : 'service record'} it belongs to.` })
      return
    }
    setSaving(true); setMsg(null)
    try {
      const fd = new FormData()
      const file = await shrinkImage(cap.file, SCAN)
      let url
      if (cap.dest === 'document') {
        url = '/api/documents'
        fd.append('file', file)
        fd.append('user_vehicle_id', selectedVehicleId)
        fd.append('name', cap.name || cap.file.name)
        fd.append('doc_type', cap.docType)
        if (cap.notes) fd.append('notes', cap.notes)
      } else {
        url = cap.dest === 'mod'
          ? `/api/mods/${cap.targetId}/attachments`
          : `/api/maintenance/${cap.targetId}/attachments`
        fd.append('attachments', file)
      }
      const res = await fetch(url, { method: 'POST', body: fd })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { setMsg({ type: 'err', text: data.error || 'Could not save.' }); return }
      setMsg({ type: 'ok', text: 'Filed.' })
      clearCapture()
    } catch {
      setMsg({ type: 'err', text: 'Could not save — check your connection.' })
    } finally { setSaving(false) }
  }

  const submitFuel = async (e) => {
    e.preventDefault()
    await post('/api/fuel', {
      date: fuel.date,
      odometer: fuel.odometer,
      gallons: fuel.gallons,
      price_per_gallon: fuel.price_per_gallon !== '' ? fuel.price_per_gallon : null,
      total_cost: fuel.total_cost !== '' ? fuel.total_cost : null,
      station: fuel.station || null,
      full_tank: fuel.full_tank,
    }, `Fill-up · ${Number(fuel.odometer).toLocaleString()} ${dist()} · ${fuel.gallons} ${currentUnits().vol} · ${fuel.date}`, () => setFuel(blankFuel()))
  }

  const submitOdo = async (e) => {
    e.preventDefault()
    await post('/api/mileage', odo, `Odometer · ${Number(odo.odometer).toLocaleString()} ${dist()} · ${odo.date}`, () => setOdo({ date: today(), odometer: '', note: '' }))
  }

  const submitSvc = async (e) => {
    e.preventDefault()
    if (!svc.service_type) { setMsg({ type: 'err', text: 'Pick a service type.' }); return }
    await post('/api/maintenance', {
      service_type: svc.service_type,
      date_performed: svc.date_performed,
      mileage: svc.mileage !== '' ? svc.mileage : null,
      cost: svc.cost !== '' ? svc.cost : null,
      service_provider_type: svc.service_provider_type || null,
      vendor: svc.vendor || null,
    }, `${svc.service_type} · ${svc.date_performed}`, () => setSvc({ service_type: '', date_performed: today(), mileage: '', cost: '', service_provider_type: '', vendor: '' }))
  }

  if (!selectedVehicleId) {
    return (
      <div className="flex flex-col items-center justify-center min-h-64 gap-4">
        <p className="text-raptor-secondary">No vehicle selected.</p>
        <Link to="/garage" className="btn-primary">Add a Vehicle</Link>
      </div>
    )
  }

  const field = 'input-field text-base py-3' // larger touch targets on phones
  // Examples read as examples, not as values already filled in; the odometer
  // hint is this truck's last reading rather than a made-up number.
  const lastOdo = selectedVehicle?.current_mileage
  const odoHint = lastOdo ? `Last: ${Math.round(Number(lastOdo)).toLocaleString()}` : 'e.g. 31,900'

  return (
    <div className="max-w-md mx-auto space-y-4">
      <div>
        <h1 className="page-title">Quick Add</h1>
        {selectedVehicle && <p className="text-raptor-secondary text-sm mt-0.5">{selectedVehicle.nickname}</p>}
      </div>

      {/* Tabs */}
      <div className="flex gap-1 bg-raptor-elevated border border-raptor-border rounded-lg p-1">
        {TABS.map(t => (
          <button
            key={t.id}
            type="button"
            aria-pressed={tab === t.id}
            onClick={() => { setTab(t.id); setMsg(null) }}
            className={`flex-1 px-3 py-2.5 text-sm font-medium rounded-md transition-colors ${
              tab === t.id ? 'bg-raptor-card text-raptor-primary border border-raptor-border shadow-sm' : 'text-raptor-secondary'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div role="status">
        {msg && (
          <div className={`rounded-lg px-4 py-3 text-sm ${msg.type === 'ok'
            ? 'border border-green-500/30 bg-green-500/10 text-green-700 dark:text-green-400'
            : msg.type === 'pending'
              ? 'border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300'
              : 'border border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'}`}>
            {msg.text}
          </div>
        )}
      </div>

      {tab === 'fuel' && (
        <form onSubmit={submitFuel} className="card p-4 space-y-3">
          <div>
            <label htmlFor="quick-add-odometer" className="label">Odometer ({currentUnits().dist}) *</label>
            <input id="quick-add-odometer" type="number" inputMode="numeric" value={fuel.odometer} onChange={e => setFuel(f => ({ ...f, odometer: e.target.value }))} className={field} placeholder={odoHint} required />
          </div>
          <div>
            <label htmlFor="quick-add-gallons" className="label">{currentUnits().volLong[0].toUpperCase() + currentUnits().volLong.slice(1)} *</label>
            <input id="quick-add-gallons" type="number" inputMode="decimal" step="0.001" value={fuel.gallons} onChange={e => setFuel(f => ({ ...f, gallons: e.target.value }))} className={field} placeholder={currentUnits().vol === 'L' ? 'e.g. 99.2' : 'e.g. 26.2'} required />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="quick-add-price-per-gallon" className="label">{currentUnits().perVol}</label>
              <input id="quick-add-price-per-gallon" type="number" inputMode="decimal" step="0.001" value={fuel.price_per_gallon} onChange={e => setFuel(f => ({ ...f, price_per_gallon: e.target.value }))} className={field} placeholder={currentUnits().vol === 'L' ? 'e.g. 1.899' : 'e.g. 3.459'} />
            </div>
            <div>
              <label htmlFor="quick-add-total-cost" className="label">Total ({currentUnits().symbol})</label>
              <input id="quick-add-total-cost" type="number" inputMode="decimal" step="0.01" value={fuel.total_cost} onChange={e => setFuel(f => ({ ...f, total_cost: e.target.value }))} className={field} placeholder="Calculated" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="quick-add-date" className="label">Date</label>
              <input id="quick-add-date" type="date" value={fuel.date} onChange={e => setFuel(f => ({ ...f, date: e.target.value }))} className={field} required />
            </div>
            <div>
              <label htmlFor="quick-add-station" className="label">Station</label>
              <input id="quick-add-station" type="text" value={fuel.station} onChange={e => setFuel(f => ({ ...f, station: e.target.value }))} className={field} placeholder="e.g. Costco" />
            </div>
          </div>
          <label className="flex items-start gap-3 py-1 cursor-pointer">
            <input
              type="checkbox"
              checked={fuel.full_tank}
              onChange={e => setFuel(f => ({ ...f, full_tank: e.target.checked }))}
              className="mt-0.5 w-5 h-5 accent-raptor-accent"
            />
            <span>
              <span className="block text-sm text-raptor-primary">Filled the tank</span>
              <span className="block text-xs text-raptor-muted">Turn off for a partial fill. Economy is only measured between full tanks.</span>
            </span>
          </label>
          <button type="submit" disabled={saving} className="btn-primary w-full py-3 text-base disabled:opacity-50">
            {saving ? 'Saving…' : 'Log Fill-up'}
          </button>
        </form>
      )}

      {tab === 'odometer' && (
        <form onSubmit={submitOdo} className="card p-4 space-y-3">
          <div>
            <label htmlFor="quick-add-odometer-2" className="label">Odometer ({currentUnits().dist}) *</label>
            <input id="quick-add-odometer-2" type="number" inputMode="numeric" value={odo.odometer} onChange={e => setOdo(o => ({ ...o, odometer: e.target.value }))} className={field} placeholder={odoHint} required />
          </div>
          <div>
            <label htmlFor="quick-add-date-2" className="label">Date</label>
            <input id="quick-add-date-2" type="date" value={odo.date} onChange={e => setOdo(o => ({ ...o, date: e.target.value }))} className={field} required />
          </div>
          <div>
            <label htmlFor="quick-add-note" className="label">Note</label>
            <input id="quick-add-note" type="text" value={odo.note} onChange={e => setOdo(o => ({ ...o, note: e.target.value }))} className={field} placeholder="Optional" />
          </div>
          <button type="submit" disabled={saving} className="btn-primary w-full py-3 text-base disabled:opacity-50">
            {saving ? 'Saving…' : 'Log Odometer'}
          </button>
        </form>
      )}

      {tab === 'service' && (
        <form onSubmit={submitSvc} className="card p-4 space-y-3">
          <div>
            <label htmlFor="quick-add-service-type" className="label">Service *</label>
            <select id="quick-add-service-type" value={svc.service_type} onChange={e => setSvc(s => ({ ...s, service_type: e.target.value }))} className={field} required>
              <option value="">Select…</option>
              {SERVICE_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="quick-add-date-performed" className="label">Date</label>
              <input id="quick-add-date-performed" type="date" value={svc.date_performed} onChange={e => setSvc(s => ({ ...s, date_performed: e.target.value }))} className={field} required />
            </div>
            <div>
              <label htmlFor="quick-add-mileage" className="label">Odometer ({currentUnits().dist})</label>
              <input id="quick-add-mileage" type="number" inputMode="numeric" value={svc.mileage} onChange={e => setSvc(s => ({ ...s, mileage: e.target.value }))} className={field} placeholder={odoHint} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="quick-add-cost" className="label">Cost</label>
              <input id="quick-add-cost" type="number" inputMode="decimal" step="0.01" value={svc.cost} onChange={e => setSvc(s => ({ ...s, cost: e.target.value }))} className={field} placeholder="e.g. 89.99" />
            </div>
            <div>
              <label htmlFor="quick-add-service-provider-type" className="label">Serviced by</label>
              <select id="quick-add-service-provider-type" value={svc.service_provider_type} onChange={e => setSvc(s => ({ ...s, service_provider_type: e.target.value }))} className={field}>
                <option value="">—</option>
                <option value="dealership">Dealership</option>
                <option value="independent">Independent</option>
                <option value="owner">Owner / DIY</option>
              </select>
            </div>
          </div>
          <button type="submit" disabled={saving} className="btn-primary w-full py-3 text-base disabled:opacity-50">
            {saving ? 'Saving…' : 'Log Service'}
          </button>
        </form>
      )}

      {tab === 'capture' && (
        <form onSubmit={submitCapture} className="card p-4 space-y-3">
          <p className="text-xs text-raptor-secondary">
            Standing at the counter with a receipt? Snap it now and file it — no need to find the record first.
          </p>
          {offline && (
            <p id="quick-add-capture-offline" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
              Photos need a connection. Log the fill-up or service now, and attach the photo when you’re back online.
            </p>
          )}

          {/* Camera / gallery */}
          {cap.file ? (
            <div className="rounded-lg border border-raptor-border overflow-hidden">
              {cap.preview ? (
                <img src={cap.preview} alt="Capture preview" className="w-full max-h-64 object-contain bg-raptor-elevated" />
              ) : (
                <div className="p-4 text-sm text-raptor-secondary bg-raptor-elevated">{cap.file.name}</div>
              )}
              <div className="flex items-center gap-2 p-2 border-t border-raptor-border">
                <span className="text-xs text-raptor-muted flex-1 truncate">{cap.file.name}</span>
                <button type="button" onClick={clearCapture} className="text-xs text-raptor-link underline underline-offset-2 hover:no-underline">Retake</button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <button type="button" onClick={() => cameraRef.current?.click()} disabled={offline}
                aria-describedby={offline ? 'quick-add-capture-offline' : undefined}
                className="btn-primary py-4 text-base flex items-center justify-center gap-2 disabled:opacity-50">
                <svg aria-hidden="true" className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                    d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
                Take Photo
              </button>
              <button type="button" onClick={() => galleryRef.current?.click()} disabled={offline}
                aria-describedby={offline ? 'quick-add-capture-offline' : undefined}
                className="btn-secondary py-4 text-base disabled:opacity-50">
                Choose File
              </button>
            </div>
          )}
          {/* capture="environment" opens the rear camera directly; the second
              input deliberately omits it so the photo library stays reachable */}
          <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={onCapturePick} />
          <input ref={galleryRef} type="file" accept="image/*,.pdf" className="hidden" onChange={onCapturePick} />

          {/* Destination */}
          <div>
            <label htmlFor="quick-add-dest" className="label">File it under</label>
            <select id="quick-add-dest" value={cap.dest} onChange={e => { setCapField('dest', e.target.value); setCapField('targetId', '') }} className={field}>
              <option value="document">Vehicle documents</option>
              <option value="service">A service record</option>
              <option value="mod">A mod</option>
            </select>
          </div>

          {cap.dest === 'document' && (
            <>
              <div>
                <label htmlFor="quick-add-name" className="label">Name</label>
                <input id="quick-add-name" value={cap.name} onChange={e => setCapField('name', e.target.value)} className={field} placeholder="e.g. Oil change receipt" />
              </div>
              <div>
                <label htmlFor="quick-add-doctype" className="label">Type</label>
                <select id="quick-add-doctype" value={cap.docType} onChange={e => setCapField('docType', e.target.value)} className={field}>
                  {DOC_TYPES.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
                </select>
              </div>
            </>
          )}

          {cap.dest === 'service' && (
            <div>
              <label htmlFor="quick-add-targetid" className="label">Which service?</label>
              <select id="quick-add-targetid" value={cap.targetId} onChange={e => setCapField('targetId', e.target.value)} className={field}>
                <option value="">Select a record…</option>
                {destOptions.services.map(sv => (
                  <option key={sv.id} value={sv.id}>{sv.service_type} — {sv.date_performed}</option>
                ))}
              </select>
              {destOptions.services.length === 0 && (
                <p className="text-xs text-raptor-muted mt-1">No service records yet — log one on the Service tab first.</p>
              )}
            </div>
          )}

          {cap.dest === 'mod' && (
            <div>
              <label htmlFor="quick-add-targetid-2" className="label">Which mod?</label>
              <select id="quick-add-targetid-2" value={cap.targetId} onChange={e => setCapField('targetId', e.target.value)} className={field}>
                <option value="">Select a mod…</option>
                {destOptions.mods.map(m => (
                  <option key={m.id} value={m.id}>{m.part_name}{m.brand ? ` — ${m.brand}` : ''}</option>
                ))}
              </select>
              {destOptions.mods.length === 0 && (
                <p className="text-xs text-raptor-muted mt-1">No mods yet — add one first.</p>
              )}
            </div>
          )}

          <button type="submit" disabled={saving || !cap.file || offline} className="btn-primary w-full py-3 text-base disabled:opacity-50">
            {saving ? 'Filing…' : 'File It'}
          </button>
        </form>
      )}

      <PendingEntries />

      <p className="text-xs text-raptor-muted text-center">
        Need more fields? Open the full <Link to="/fuel" className="text-raptor-link underline underline-offset-2 hover:no-underline">Fuel Log</Link> or{' '}
        <Link to="/maintenance" className="text-raptor-link underline underline-offset-2 hover:no-underline">Maintenance</Link> page.
      </p>
    </div>
  )
}
