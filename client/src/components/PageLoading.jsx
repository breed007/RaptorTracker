import React, { useEffect, useState } from 'react'

const RELOAD_FLAG = 'raptortracker:chunk-reload'

/**
 * React.lazy for a page, with one recovery: after an update the server no
 * longer has the previous build's files, so a tab left open asks for a chunk
 * that is gone. Reload once to pick up the new build. Offline, or if that
 * already happened in the last minute, let the error reach PageBoundary.
 */
export function lazyPage(load) {
  return React.lazy(() => load().catch((err) => {
    const last = Number(sessionStorage.getItem(RELOAD_FLAG) || 0)
    if (navigator.onLine && Date.now() - last > 60_000) {
      sessionStorage.setItem(RELOAD_FLAG, String(Date.now()))
      window.location.reload()
      return new Promise(() => {}) // the reload replaces the page
    }
    throw err
  }))
}

/** Shown while a page's code loads. Waits a moment so fast loads don't flash. */
export function PageLoading({ label = 'Loading…', className = 'min-h-64' }) {
  const [show, setShow] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setShow(true), 150)
    return () => clearTimeout(t)
  }, [])
  return (
    <div role="status" aria-live="polite" className={`flex items-center justify-center ${className}`}>
      <span className={`text-sm text-raptor-muted ${show ? '' : 'sr-only'}`}>{label}</span>
    </div>
  )
}

/** Catches a page whose code couldn't be fetched (usually: no signal). */
export class PageBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { failed: false }
  }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  // Moving to another page clears the error without remounting the page tree.
  componentDidUpdate(prev) {
    if (this.state.failed && prev.path !== this.props.path) this.setState({ failed: false })
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div role="alert" className="max-w-md mx-auto card p-6 space-y-3 text-center">
        <h1 className="page-title">This page didn’t load</h1>
        <p className="text-sm text-raptor-secondary">
          You may be offline. Quick Add works without a signal, and entries sync when you’re back online.
        </p>
        <div className="flex gap-3 justify-center">
          <a href="/quick" className="btn-primary text-sm">Open Quick Add</a>
          <button type="button" onClick={() => window.location.reload()} className="btn-secondary text-sm">Try again</button>
        </div>
      </div>
    )
  }
}
