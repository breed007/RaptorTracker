import React, { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import { toast } from '../lib/toast'

const STATUS_COLORS = {
  Installed:   'border-green-500 bg-green-50 dark:border-green-700 dark:bg-green-900/20',
  Ordered:     'border-blue-500 bg-blue-50 dark:border-blue-700 dark:bg-blue-900/20',
  In_Transit:  'border-amber-500 bg-amber-50 dark:border-amber-700 dark:bg-amber-900/20',
  Researching: 'border-gray-400 bg-gray-50 dark:border-gray-700 dark:bg-gray-800/30',
  Removed:     'border-red-400 bg-red-50 dark:border-red-900 dark:bg-red-950/20',
}

const STATUS_DOT = {
  Installed:   'bg-green-500',
  Ordered:     'bg-blue-500',
  In_Transit:  'bg-amber-500',
  Researching: 'bg-gray-400',
  Removed:     'bg-red-500',
}

export default function AuxPanel() {
  const { selectedVehicleId, selectedVehicle } = useApp()
  const [mods, setMods] = useState([])
  const [auxLayout, setAuxLayout] = useState([])
  // null until the vehicle's layout is known, so the "no AUX panel" card
  // doesn't flash on every visit.
  const [auxCount, setAuxCount] = useState(null)
  const [reclaiming, setReclaiming] = useState(null) // switch_number being reclaimed/restored
  const [capacity, setCapacity] = useState(null)
  const [editingFuses, setEditingFuses] = useState(false)
  const [fuseDraft, setFuseDraft] = useState({})
  const [fuseError, setFuseError] = useState('')

  // Instant paint from context, then corrected by the fresh fetch below
  useEffect(() => {
    if (!selectedVehicle) return
    setAuxLayout(selectedVehicle.aux_switch_layout || [])
    if (selectedVehicle.aux_switch_count != null) setAuxCount(selectedVehicle.aux_switch_count)
  }, [selectedVehicle])

  // Always refetch mods AND the vehicle layout on mount / vehicle change.
  // The vehicle GET applies dismissed AUX warnings server-side, so this keeps
  // the panel in sync after mod edits and after a warning is dismissed
  // (context's copy of the layout is only loaded once at login).
  const reload = () => {
    if (!selectedVehicleId) return
    fetch(`/api/mods?vehicle_id=${selectedVehicleId}`)
      .then(r => r.json())
      .then(setMods)
      .catch(() => {})
    fetch(`/api/user-vehicles/${selectedVehicleId}`)
      .then(r => r.ok ? r.json() : null)
      .then(v => {
        if (v) {
          setAuxLayout(v.aux_switch_layout || [])
          setAuxCount(v.aux_switch_count || 0)
        }
      })
      .catch(() => {})
    fetch(`/api/aux-capacity?vehicle_id=${selectedVehicleId}`)
      .then(r => r.ok ? r.json() : null)
      .then(setCapacity)
      .catch(() => {})
  }
  useEffect(reload, [selectedVehicleId])

  // An owner's own fuse rating for a switch. Ford's figure stays the default
  // and is always shown beside it; null goes back to it.
  const saveFuse = async (switchNumber, value) => {
    setFuseError('')
    const res = await fetch(`/api/user-vehicles/${selectedVehicleId}/aux-fuse`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ switch_number: switchNumber, fuse_amps: value === '' ? null : value }),
    })
    if (!res.ok) {
      const d = await res.json().catch(() => ({}))
      setFuseError(d.error || 'Could not save that rating.')
      return
    }
    setFuseDraft(d => { const n = { ...d }; delete n[switchNumber]; return n })
    reload()
  }

  // Quick lookup of per-switch electrical load
  const capBySwitch = {}
  for (const s of capacity?.switches || []) capBySwitch[s.switch_number] = s

  // Reclaim a factory slot as a normal available switch (or restore it to factory)
  const handleReclaim = async (switchNumber, reclaim = true) => {
    setReclaiming(switchNumber)
    try {
      const res = await fetch(`/api/user-vehicles/${selectedVehicleId}/aux-reclaim`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ switch_number: switchNumber, reclaim }),
      })
      if (res.ok) {
        // Refetch the layout and the capacity summary, whose free and in-use
        // counts change with the slot.
        reload()
      } else {
        const d = await res.json().catch(() => ({}))
        toast(d.error || 'Could not change that switch.', { tone: 'error' })
      }
    } catch {
      toast('Could not change that switch. Check the connection and try again.', { tone: 'error' })
    } finally {
      setReclaiming(null)
    }
  }

  if (!selectedVehicleId) {
    return (
      <div className="flex flex-col items-center justify-center min-h-64 gap-4">
        <p className="text-raptor-secondary">No vehicle selected.</p>
        <Link to="/garage" className="btn-primary">Add a Vehicle</Link>
      </div>
    )
  }

  if (auxCount === null) return null

  if (auxCount === 0) {
    return (
      <div className="space-y-5">
        <h1 className="page-title">AUX Switch Panel</h1>
        <div className="card p-8 text-center">
          <div className="text-4xl mb-3">⚡</div>
          <div className="text-raptor-primary font-semibold mb-2">No AUX Panel on This Vehicle</div>
          <p className="text-raptor-secondary text-sm">
            {selectedVehicle?.generation ? `The ${selectedVehicle.generation} ` : 'This truck '}
            doesn&apos;t have Ford&apos;s overhead AUX switch panel, so there are no upfitter switches to plan.
          </p>
        </div>
      </div>
    )
  }

  // Build switch→mod map from the aux_switches array (falls back to legacy aux_switch)
  const auxModMap = {} // { switch_number: { mod, label } }
  for (const mod of mods) {
    const switches = Array.isArray(mod.aux_switches) && mod.aux_switches.length > 0
      ? mod.aux_switches
      : (mod.aux_switch ? [{ switch_number: mod.aux_switch, label: mod.aux_label || '' }] : [])
    for (const sw of switches) {
      if (sw.switch_number) {
        auxModMap[sw.switch_number] = { mod, label: sw.label || '' }
      }
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="page-title">AUX Switch Panel</h1>
        {selectedVehicle && (
          <p className="text-raptor-secondary text-sm mt-0.5">
            {selectedVehicle.nickname} — {selectedVehicle.generation}
          </p>
        )}
      </div>

      {/* Legend */}
      <div className="flex flex-wrap gap-3 text-xs text-raptor-secondary">
        <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-green-500"></span>Installed</span>
        <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-blue-500"></span>Ordered</span>
        <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-amber-500"></span>In Transit</span>
        <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-gray-400"></span>Available</span>
        <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full border-2 border-amber-500" aria-hidden="true"></span>Factory Use (tap to reclaim)</span>
      </div>

      {/* Electrical capacity planning */}
      {capacity?.summary && (
        <div className="card p-4">
          <div className="flex items-center gap-2 mb-3 flex-wrap">
            <span className="section-title">Switch Capacity</span>
            {capacity.summary.over > 0 && (
              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400">
                {capacity.summary.over} over fuse rating
              </span>
            )}
            {capacity.summary.over === 0 && capacity.summary.tight > 0 && (
              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-500">
                {capacity.summary.tight} near capacity
              </span>
            )}
            {capacity.summary.conflicts > 0 && (
              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-500">
                {capacity.summary.conflicts} sharing a factory circuit
              </span>
            )}
            <Link to="/wishlist" className="ml-auto text-xs text-raptor-link underline underline-offset-2 hover:no-underline">Plan in Wishlist →</Link>
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
            <span className="text-raptor-secondary">Free switches: <span className="text-raptor-primary font-semibold">{capacity.summary.free}</span></span>
            <span className="text-raptor-secondary">In use: <span className="text-raptor-primary font-semibold">{capacity.summary.occupied}</span></span>
            {capacity.summary.spokenFor > 0 && (
              <span className="text-raptor-secondary">Planned: <span className="text-raptor-primary font-semibold">{capacity.summary.spokenFor}</span></span>
            )}
            {capacity.summary.factoryUsed > 0 && (
              <span className="text-raptor-secondary">Factory-used: <span className="text-raptor-primary font-semibold">{capacity.summary.factoryUsed}</span></span>
            )}
          </div>
          {capacity.source?.text && (
            <p className="text-xs text-raptor-muted mt-3">
              <span className="text-raptor-secondary">Default ratings:</span> {capacity.source.text}
              {capacity.source.confidence === 'community' && ' Check your own fuse box before relying on them.'}
              {' '}
              <button type="button" onClick={() => setEditingFuses(v => !v)} className="text-raptor-link underline underline-offset-2 hover:no-underline">
                {editingFuses ? 'Done editing' : 'Edit fuse ratings'}
              </button>
            </p>
          )}
          {editingFuses && (
            <div className="mt-3 pt-3 border-t border-raptor-border space-y-2">
              <p className="text-xs text-raptor-muted">
                Set the fuse your truck actually has on each switch: a rewired circuit, or a correction.
                The planner uses your value; Ford's stays one click away.
              </p>
              {(capacity.switches || []).map(sw => {
                const draft = fuseDraft[sw.switch_number]
                const value = draft !== undefined ? draft : String(sw.fuse_amps ?? '')
                return (
                  <div key={sw.switch_number} className="flex items-center gap-3 flex-wrap text-sm">
                    <label htmlFor={`fuse-${sw.switch_number}`} className="font-mono text-xs w-12 text-raptor-secondary">AUX {sw.switch_number}</label>
                    <input
                      id={`fuse-${sw.switch_number}`}
                      type="number" min="1" max="60" step="0.5" inputMode="decimal"
                      value={value}
                      onChange={e => setFuseDraft(d => ({ ...d, [sw.switch_number]: e.target.value }))}
                      className="input-field w-20 py-1"
                    />
                    <span className="text-xs text-raptor-muted">A · Ford: {sw.fuse_amps_default}A</span>
                    {draft !== undefined && draft !== String(sw.fuse_amps) && (
                      <button type="button" onClick={() => saveFuse(sw.switch_number, draft)} className="btn-primary text-xs px-3 py-1">Save</button>
                    )}
                    {sw.fuse_overridden && (
                      <button type="button" onClick={() => saveFuse(sw.switch_number, '')} className="text-xs text-raptor-link underline underline-offset-2 hover:no-underline">
                        Reset to {sw.fuse_amps_default}A
                      </button>
                    )}
                  </div>
                )
              })}
              {fuseError && <p className="text-xs text-red-700 dark:text-red-400">{fuseError}</p>}
            </div>
          )}
          {capacity.needsHome?.length > 0 && (
            <div className="mt-3 pt-3 border-t border-raptor-border space-y-1.5">
              <div className="text-xs font-semibold text-raptor-secondary uppercase tracking-wide">Needs a switch</div>
              {capacity.needsHome.map(item => (
                <div key={`${item.kind}-${item.id}`} className="text-sm flex flex-wrap items-baseline gap-x-2">
                  <span className="text-raptor-primary">{item.name}</span>
                  <span className="text-raptor-muted text-xs">
                    {item.amps}A · {item.kind === 'mod' ? (item.status || 'mod').toLowerCase() : 'wishlist'}
                  </span>
                  {item.tooBig ? (
                    <span className="text-xs text-red-700 dark:text-red-400 font-medium">
                      More than any switch carries ({capacity.summary.largestFuse}A max). Plan a relay and its own fused circuit.
                    </span>
                  ) : item.fits.length > 0 ? (
                    <span className="text-xs text-green-700 dark:text-green-400">
                      Fits on AUX {item.fits.join(', ')}
                    </span>
                  ) : (
                    <span className="text-xs text-yellow-800 dark:text-yellow-500">No free switch has room for it.</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {auxLayout.map(slot => {
          const cap = capBySwitch[slot.switch_number]
          const assignment = auxModMap[slot.switch_number]
          const assignedMod = assignment?.mod
          const switchLabel = assignment?.label

          const slotClass = assignedMod
            ? STATUS_COLORS[assignedMod.status] || STATUS_COLORS.Researching
            : slot.factory_used
              ? 'border-amber-400 bg-amber-50 dark:border-amber-700 dark:bg-amber-900/20'
              : 'border-raptor-border bg-raptor-elevated'

          const dotClass = assignedMod
            ? STATUS_DOT[assignedMod.status]
            : slot.factory_used ? 'border-2 border-amber-500' : 'bg-gray-300 dark:bg-gray-700'

          const Header = (
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <span className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${dotClass}`} />
                <span className="text-xs font-mono font-semibold text-raptor-secondary">
                  AUX {slot.switch_number} — {slot.fuse_amps}A
                </span>
                {slot.fuse_overridden && (
                  <span className="text-[0.65rem] text-raptor-link font-medium" title={`Ford's rating is ${slot.fuse_amps_default}A`}>
                    your rating
                  </span>
                )}
              </div>
              {!assignedMod && !slot.factory_used && (
                <span className="text-xs text-raptor-muted font-medium">Available</span>
              )}
            </div>
          )

          // Electrical load bar — only when there's something to say
          const load = cap && cap.fuse_amps && (cap.totalAmps > 0 || cap.unknownDraw) ? (
            <div className="mt-2">
              <div className="flex items-center justify-between text-xs mb-1 gap-2">
                <span className="text-raptor-muted">
                  {cap.unknownDraw && cap.totalAmps === 0 ? '?' : `${cap.totalAmps}A${cap.unknownDraw ? '+' : ''}`} of {cap.fuse_amps}A
                  {cap.plannedAmps > 0 && <span className="text-raptor-link"> · {cap.plannedAmps}A planned</span>}
                </span>
                {cap.status === 'over' && <span className="text-red-700 dark:text-red-400 font-semibold flex-shrink-0">over fuse</span>}
                {cap.status === 'tight' && <span className="text-yellow-800 dark:text-yellow-500 font-semibold flex-shrink-0">near limit</span>}
                {cap.status === 'conflict' && <span className="text-yellow-800 dark:text-yellow-500 font-semibold flex-shrink-0">shares factory circuit</span>}
                {(cap.status === 'ok' || cap.status === 'conflict') && cap.unknownDraw && <span className="text-raptor-muted flex-shrink-0">draw unknown</span>}
              </div>
              <div className="h-1.5 rounded-full bg-raptor-elevated overflow-hidden">
                <div
                  className={`h-full rounded-full ${cap.status === 'over' ? 'bg-red-500' : cap.status === 'tight' ? 'bg-yellow-500' : 'bg-green-500'}`}
                  style={{ width: `${Math.min(100, (cap.totalAmps / cap.fuse_amps) * 100)}%` }}
                />
              </div>
            </div>
          ) : null

          // CASE 1 — assigned mod: whole-card link to the mod
          if (assignedMod) {
            return (
              <Link key={slot.switch_number} to={`/mods/${assignedMod.id}`} className="block">
                <div className={`card border-2 ${slotClass} p-4 transition-colors`}>
                  {Header}
                  <div className="text-sm font-semibold text-raptor-primary truncate">{assignedMod.part_name}</div>
                  {(switchLabel || slot.default_label) && (
                    <div className="text-xs text-raptor-secondary mt-0.5 truncate">{switchLabel || slot.default_label}</div>
                  )}
                  {assignedMod.brand && <div className="text-xs text-raptor-muted mt-0.5">{assignedMod.brand}</div>}
                  {load}
                </div>
              </Link>
            )
          }

          // CASE 2 — factory slot, unassigned: explicit "assign" and "mark available" actions
          if (slot.factory_used) {
            const auxLabel = slot.default_label && slot.default_label !== 'User Available' ? slot.default_label : ''
            const assignHref = auxLabel
              ? `/mods/new?aux=${slot.switch_number}&aux_label=${encodeURIComponent(auxLabel)}`
              : `/mods/new?aux=${slot.switch_number}`
            return (
              <div key={slot.switch_number} className={`card border-2 ${slotClass} p-4`}>
                {Header}
                {slot.warning_note && (
                  <div className="bg-amber-50 border border-amber-300 dark:bg-amber-900/30 dark:border-amber-800 rounded px-2.5 py-1.5 mb-2">
                    <div className="flex items-start gap-1.5">
                      <span className="text-amber-700 dark:text-amber-400 text-xs mt-px flex-shrink-0">⚠</span>
                      <p className="text-xs text-amber-700 dark:text-amber-300 leading-snug flex-1">{slot.warning_note}</p>
                    </div>
                  </div>
                )}
                <div className="text-sm text-amber-700 dark:text-amber-400 font-medium">{slot.default_label}</div>
                <div className="text-xs text-raptor-muted mt-0.5">Factory-wired slot</div>
                {load}
                <div className="mb-3" />
                <div className="flex flex-wrap gap-2">
                  <Link to={assignHref} className="btn-primary text-xs">Assign a mod</Link>
                  <button
                    onClick={() => handleReclaim(slot.switch_number, true)}
                    disabled={reclaiming === slot.switch_number}
                    className="btn-secondary text-xs disabled:opacity-50"
                  >
                    {reclaiming === slot.switch_number ? 'Saving…' : 'Mark as available'}
                  </button>
                </div>
              </div>
            )
          }

          // CASE 3 — normal available (including reclaimed): whole-card link to add a mod
          return (
            <Link key={slot.switch_number} to={`/mods/new?aux=${slot.switch_number}`} className="block">
              <div className={`card border-2 ${slotClass} p-4 transition-colors relative`}>
                {Header}
                <div className="text-xs text-raptor-muted italic">No assignment — tap to add</div>
                {load}
                {slot.reclaimed && (
                  <button
                    onClick={e => { e.preventDefault(); e.stopPropagation(); handleReclaim(slot.switch_number, false) }}
                    disabled={reclaiming === slot.switch_number}
                    className="absolute bottom-2 right-2 text-xs text-raptor-muted hover:text-amber-600 dark:hover:text-amber-400 underline underline-offset-2 disabled:opacity-50"
                    title="Restore the factory designation for this slot"
                  >
                    ↺ factory
                  </button>
                )}
              </div>
            </Link>
          )
        })}
      </div>

      <p className="text-xs text-raptor-muted">
        Tap a slot to assign or edit a mod. Factory-wired slots (amber) can be assigned a mod directly, or marked as available to use like any other switch.
      </p>
    </div>
  )
}
