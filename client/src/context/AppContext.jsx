import React, { createContext, useContext, useState, useEffect, useMemo, useRef } from 'react'
import { makeUnits, DEFAULT_UNITS, setCurrentUnits } from '../lib/units'
import { saveBoot, readBoot, clearBoot, reach, NetworkError } from '../lib/bootCache'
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

  // True while the server can't be reached. The app then runs from the last
  // good load (bootCache) so Quick Add still works at a pump with no signal.
  const [offline, setOfflineState] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false)
  const offlineRef = useRef(offline)
  const setOffline = (v) => { offlineRef.current = v; setOfflineState(v) }

  // Also re-run after a password change, so the "still on the .env password"
  // banner clears without a reload.
  const refreshUser = async () => {
    try {
      const r = await reach('/api/auth/me')
      const wasOffline = offlineRef.current
      setOffline(false)
      if (r.ok) {
        const me = await r.json()
        // Same owner as before: keep the object, so pages don't all reload.
        setUser(prev => (prev && prev.username === me.username && prev.mustChangePassword === me.mustChangePassword ? prev : me))
        saveBoot('user', me)
        // Started from the cache: replace it with the server's copy.
        if (wasOffline) { refreshVehicles(); refreshUnits() }
      } else {
        // A real answer that isn't a session (401): sign out, forget the cache.
        setUser(null)
        clearBoot()
      }
    } catch (e) {
      if (!(e instanceof NetworkError)) return
      // No signal. Open as the last signed-in owner rather than the sign-in
      // page, which couldn't work offline anyway. A 401 later still signs out.
      setOffline(true)
      const cached = readBoot('user')
      if (cached) setUser(prev => prev || cached)
    }
  }

  useEffect(() => {
    refreshUser().finally(() => setAuthLoading(false))
  }, [])

  // Back online: check the session again (the user effect then reloads the
  // garage and units). Offline: say so straight away.
  useEffect(() => {
    const onOnline = () => { refreshUser() }
    const onOffline = () => setOffline(true)
    // The phone can say it's online while the server still can't be reached.
    const onVisible = () => { if (document.visibilityState === 'visible' && offlineRef.current) refreshUser() }
    document.addEventListener('visibilitychange', onVisible)
    // A queued entry was refused with 401 on replay: the session expired.
    const onAuthRequired = () => { clearBoot(['user']); setUser(null) }
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    window.addEventListener('raptortracker:auth-required', onAuthRequired)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('raptortracker:auth-required', onAuthRequired)
    }
  }, [])

  const refreshVehicles = async () => {
    let data = null
    try {
      const r = await reach('/api/user-vehicles')
      const body = await r.json().catch(() => null)
      if (r.ok && Array.isArray(body)) { data = body; saveBoot('vehicles', body) }
    } catch (_) {
      data = readBoot('vehicles')
    }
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
    saveBoot('user', user) // covers a fresh sign-in, not only a reload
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
  const [rawUnits, setRawUnits] = useState(() => readBoot('units') || DEFAULT_UNITS)
  const refreshUnits = async () => {
    try {
      const r = await fetch('/api/settings/units')
      if (r.ok) {
        const { units } = await r.json()
        setRawUnits(units)
        saveBoot('units', units)
      }
    } catch (_) { /* keep what we have */ }
  }
  const units = useMemo(() => { const m = makeUnits(rawUnits); setCurrentUnits(m); return m }, [rawUnits])

  const selectVehicle = (id) => {
    setSelectedVehicleId(id)
    localStorage.setItem('selectedVehicleId', id)
  }

  const selectedVehicle = userVehicles.find(v => v.id === selectedVehicleId) || null

  const logout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {})
    clearBoot()
    setUser(null)
    setUserVehicles([])
    setSelectedVehicleId(null)
  }

  return (
    <AppContext.Provider value={{
      user, setUser, authLoading, refreshUser, offline,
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
