import React, { Suspense } from 'react'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { AppProvider, useApp } from './context/AppContext'
import Layout from './components/Layout'
import Login from './pages/Login'
import { lazyPage, PageLoading, PageBoundary } from './components/PageLoading'

// Each page is its own chunk, so the first load (and Quick Add at the pump)
// doesn't download every page and the charting library. Sign-in stays in the
// main bundle so it renders without a second request.
const Dashboard = lazyPage(() => import('./pages/Dashboard'))
const Garage = lazyPage(() => import('./pages/Garage'))
const Vehicles = lazyPage(() => import('./pages/Vehicles'))
const ModList = lazyPage(() => import('./pages/ModList'))
const ModDetail = lazyPage(() => import('./pages/ModDetail'))
const AuxPanel = lazyPage(() => import('./pages/AuxPanel'))
const Maintenance = lazyPage(() => import('./pages/Maintenance'))
const Reports = lazyPage(() => import('./pages/Reports'))
const Wishlist = lazyPage(() => import('./pages/Wishlist'))
const FuelLog = lazyPage(() => import('./pages/FuelLog'))
const Warranty = lazyPage(() => import('./pages/Warranty'))
const TCO = lazyPage(() => import('./pages/TCO'))
const TireSets = lazyPage(() => import('./pages/TireSets'))
const Logbook = lazyPage(() => import('./pages/Logbook'))
const Analytics = lazyPage(() => import('./pages/Analytics'))
const Welcome = lazyPage(() => import('./pages/Welcome'))
const QuickAdd = lazyPage(() => import('./pages/QuickAdd'))
const Outings = lazyPage(() => import('./pages/Outings'))
const SettingsLayout = lazyPage(() => import('./pages/settings/SettingsLayout'))
const GeneralSettings = lazyPage(() => import('./pages/settings/GeneralSettings'))
const BackupSettings = lazyPage(() => import('./pages/settings/BackupSettings'))
const DataSettings = lazyPage(() => import('./pages/settings/DataSettings'))
const NotificationsSettings = lazyPage(() => import('./pages/settings/NotificationsSettings'))
const AccountSettings = lazyPage(() => import('./pages/settings/AccountSettings'))
const TrashSettings = lazyPage(() => import('./pages/settings/TrashSettings'))
const IntegrationsSettings = lazyPage(() => import('./pages/settings/IntegrationsSettings'))
const ShareBuild = lazyPage(() => import('./pages/ShareBuild'))
const Recalls = lazyPage(() => import('./pages/Recalls'))

function AppRoutes() {
  const { user, authLoading, userVehicles, vehiclesLoaded, pageKey, selectedVehicleId } = useApp()
  const location = useLocation()

  if (authLoading) {
    return (
      <div className="min-h-screen bg-raptor-base flex items-center justify-center">
        <div className="font-display font-bold text-2xl text-raptor-link animate-pulse tracking-wide">
          RaptorTracker
        </div>
      </div>
    )
  }

  if (!user) return <Login />

  // First run: an empty garage means a brand-new install — walk the owner
  // through adding their truck rather than dropping them into empty pages.
  if (vehiclesLoaded && userVehicles.length === 0) {
    return <Suspense fallback={<PageLoading className="min-h-screen bg-raptor-base" />}><Welcome /></Suspense>
  }

  return (
    <Layout>
      {/* Inside Layout, so the sidebar and header stay put while a page loads. */}
      <PageBoundary path={location.pathname}>
      <Suspense fallback={<PageLoading />}>
      {/* Keyed on the truck too: switching trucks starts the page fresh, so an
          open form, a half-loaded list, or a late reply for the previous truck
          can't show up under the new one. */}
      <Routes key={`${pageKey}:${selectedVehicleId ?? ''}`}>
        <Route path="/" element={<Dashboard />} />
        <Route path="/garage" element={<Garage />} />
        <Route path="/vehicles" element={<Vehicles />} />
        <Route path="/mods" element={<ModList />} />
        <Route path="/mods/new" element={<ModDetail isNew />} />
        <Route path="/mods/:id" element={<ModDetail />} />
        <Route path="/aux" element={<AuxPanel />} />
        <Route path="/share" element={<ShareBuild />} />
        <Route path="/maintenance" element={<Maintenance />} />
        <Route path="/recalls" element={<Recalls />} />
        <Route path="/wishlist" element={<Wishlist />} />
        <Route path="/fuel" element={<FuelLog />} />
        <Route path="/tires" element={<TireSets />} />
        <Route path="/outings" element={<Outings />} />
        <Route path="/warranty" element={<Warranty />} />
        <Route path="/tco" element={<TCO />} />
        <Route path="/quick" element={<QuickAdd />} />
        <Route path="/logbook" element={<Logbook />} />
        <Route path="/analytics" element={<Analytics />} />
        <Route path="/reports" element={<Reports />} />
        <Route path="/settings" element={<SettingsLayout />}>
          <Route index element={<GeneralSettings />} />
          <Route path="backups" element={<BackupSettings />} />
          <Route path="data" element={<DataSettings />} />
          <Route path="notifications" element={<NotificationsSettings />} />
          <Route path="integrations" element={<IntegrationsSettings />} />
          <Route path="account" element={<AccountSettings />} />
          <Route path="trash" element={<TrashSettings />} />
        </Route>
        {/* Pre-1.0 addresses, kept so bookmarks still land somewhere sensible */}
        <Route path="/notifications" element={<Navigate to="/settings/notifications" replace />} />
        <Route path="/account" element={<Navigate to="/settings/account" replace />} />
        <Route path="/export" element={<Navigate to="/reports" replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
      </PageBoundary>
    </Layout>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <AppProvider>
        <AppRoutes />
      </AppProvider>
    </BrowserRouter>
  )
}
