import React, { createContext, useContext, useState, useEffect, useMemo } from 'react'
import { makeUnits, DEFAULT_UNITS, setCurrentUnits } from '../lib/units'
import { DEFAULT_THEME, findTheme, resolveDark } from '../lib/themes'

const AppContext = createContext(null)

function applyTheme(theme, dark) {
  const root = document.documentElement
  root.dataset.theme = theme
  root.classList.toggle('dark', resolveDark(theme, dark))
  // The browser toolbar follows the theme (each theme sets --rl-theme-color).
  const color = getComputedStyle(root).getPropertyValue('--rl-theme-color').trim()
  const meta = document.querySelector('meta[name="theme-color"]')
  if (color && meta) meta.setAttribute('content', color)
}

export function AppProvider({ children }) {
  const [user, setUser] = useState(null)
  const [authLoading, setAuthLoading] = useState(true)
  const [userVehicles, setUserVehicles] = useState([])
  const [vehiclesLoaded, setVehiclesLoaded] = useState(false)
  const [selectedVehicleId, setSelectedVehicleId] = useState(null)

  const [theme, setThemeState] = useState(() => {
    const saved = localStorage.getItem('theme')
    return findTheme(saved) ? saved : DEFAULT_THEME
  })

  const [darkMode, setDarkMode] = useState(() => {
    return localStorage.getItem('darkMode') === 'true'
  })

  useEffect(() => {
    applyTheme(theme, darkMode)
    localStorage.setItem('theme', theme)
    localStorage.setItem('darkMode', darkMode)
  }, [theme, darkMode])

  const setTheme = (t) => {
    if (findTheme(t)) setThemeState(t)
  }

  const toggleDark = () => {
    if (findTheme(theme)?.forced) return // this theme is always light or always dark
    setDarkMode(d => !d)
  }

  const effectiveDarkMode = resolveDark(theme, darkMode)

  // Also re-run after a password change, so the "still on the .env password"
  // banner clears without a reload.
  const refreshUser = async () => {
    try {
      const r = await fetch('/api/auth/me')
      setUser(r.ok ? await r.json() : null)
    } catch (_) { /* leave the current user in place */ }
  }

  useEffect(() => {
    refreshUser().finally(() => setAuthLoading(false))
  }, [])

  const refreshVehicles = async () => {
    const data = await fetch('/api/user-vehicles').then(r => r.json()).catch(() => null)
    if (!data) return []
    setUserVehicles(data)
    setVehiclesLoaded(true)
    if (data.length > 0) {
      setSelectedVehicleId(prev => {
        if (prev && data.some(v => v.id === prev)) return prev
        const saved = localStorage.getItem('selectedVehicleId')
        const found = data.find(v => v.id === parseInt(saved))
        return found ? found.id : data[0].id
      })
    }
    return data
  }

  useEffect(() => {
    if (!user) { setVehiclesLoaded(false); return }
    refreshVehicles()
    refreshUnits()
    refreshUpdate()
  }, [user])

  // Undo from the trash: remount the current page so it refetches, and reload
  // the garage in case a whole vehicle came back.
  const [pageKey, setPageKey] = useState(0)
  useEffect(() => {
    const onRestored = () => { setPageKey(k => k + 1); refreshVehicles() }
    window.addEventListener('raptortracker:restored', onRestored)
    return () => window.removeEventListener('raptortracker:restored', onRestored)
  }, [])

  // The newest release the server has seen on GitHub (Settings -> General).
  const [updateInfo, setUpdateInfo] = useState(null)
  const refreshUpdate = async () => {
    try {
      const r = await fetch('/api/settings/updates')
      if (r.ok) setUpdateInfo(await r.json())
    } catch (_) { /* not worth bothering anyone about */ }
  }

  // Units of measure and currency, loaded once at sign-in and again after the
  // owner changes them. Every page labels and formats through useUnits().
  const [rawUnits, setRawUnits] = useState(DEFAULT_UNITS)
  const refreshUnits = async () => {
    try {
      const r = await fetch('/api/settings/units')
      if (r.ok) setRawUnits((await r.json()).units)
    } catch (_) { /* keep what we have */ }
  }
  const units = useMemo(() => { const m = makeUnits(rawUnits); setCurrentUnits(m); return m }, [rawUnits])

  const selectVehicle = (id) => {
    setSelectedVehicleId(id)
    localStorage.setItem('selectedVehicleId', id)
  }

  const selectedVehicle = userVehicles.find(v => v.id === selectedVehicleId) || null

  const logout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' })
    setUser(null)
    setUserVehicles([])
    setSelectedVehicleId(null)
  }

  return (
    <AppContext.Provider value={{
      user, setUser, authLoading, refreshUser,
      units, refreshUnits,
      updateInfo, setUpdateInfo, pageKey,
      userVehicles, setUserVehicles, vehiclesLoaded, refreshVehicles,
      selectedVehicleId, selectedVehicle,
      selectVehicle, logout,
      darkMode: effectiveDarkMode, toggleDark,
      theme, setTheme,
    }}>
      {children}
    </AppContext.Provider>
  )
}

export function useApp() {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp must be used within AppProvider')
  return ctx
}

// Labels and formatters for the owner's units: u.dist, u.fmtDist(n), u.money(n), u.economy(dpv)…
export function useUnits() {
  return useContext(AppContext).units
}
