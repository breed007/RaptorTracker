import React from 'react'
import { useApp } from '../context/AppContext'

export default function VehicleSelector() {
  const { userVehicles, selectedVehicleId, selectVehicle } = useApp()

  if (userVehicles.length === 0) {
    return <div className="text-xs text-raptor-sidebar-dim">No vehicles — add one in Garage</div>
  }

  if (userVehicles.length === 1) {
    const v = userVehicles[0]
    return (
      <div className="text-xs">
        <div className="text-raptor-sidebar-text font-semibold truncate">{v.nickname}</div>
        <div className="text-raptor-sidebar-dim">{v.model_year} {v.model}</div>
      </div>
    )
  }

  return (
    <select
      aria-label="Vehicle"
      value={selectedVehicleId || ''}
      onChange={e => selectVehicle(parseInt(e.target.value))}
      className="w-full bg-raptor-sidebar-hover border border-raptor-sidebar-border-strong text-raptor-sidebar-text text-xs rounded-md px-2 py-1.5 focus:outline-none focus:border-raptor-sidebar-focus"
    >
      {userVehicles.map(v => (
        <option key={v.id} value={v.id} style={{ background: 'var(--rl-sidebar-option-bg)', color: 'var(--rl-sidebar-text)' }}>
          {v.nickname} ({v.model_year})
        </option>
      ))}
    </select>
  )
}
