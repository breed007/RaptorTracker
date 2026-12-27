import { useEffect, useState } from 'react'
import { Chart as ChartJS } from 'chart.js'

// Chart colors and fonts from the active theme's CSS custom properties.
//
// Reading the properties during render gave charts the previous theme's colors:
// a child renders before AppContext's effect applies the new theme. This hook
// reads them once on mount and again whenever <html>'s theme attributes change,
// which by definition is after the new theme is in place.

function readVar(style, name) {
  return style.getPropertyValue(name).trim()
}

let probe = null

/** Any CSS color, as [r, g, b, a]. Lets withAlpha() work on hex, rgb(), or names. */
function toRgba(color) {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(color)
  if (hex) {
    let h = hex[1]
    if (h.length === 3 || h.length === 4) h = [...h].map(c => c + c).join('')
    if (h.length === 6 || h.length === 8) {
      const n = [0, 2, 4, 6].map(i => parseInt(h.slice(i, i + 2) || 'ff', 16))
      return [n[0], n[1], n[2], n[3] / 255]
    }
  }
  if (typeof document !== 'undefined') {
    // Let the browser normalize anything else (named colors, hsl(), ...).
    if (!probe) { probe = document.createElement('span'); probe.style.display = 'none'; document.body.appendChild(probe) }
    probe.style.color = ''
    probe.style.color = color
    const m = /rgba?\(([^)]+)\)/.exec(getComputedStyle(probe).color)
    if (m) {
      const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number)
      return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]
    }
  }
  return null
}

/** `color` at `alpha` opacity, as rgba(). Returns the color unchanged if it can't be parsed. */
export function withAlpha(color, alpha) {
  const c = toRgba(color)
  if (!c) return color
  return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${+(c[3] * alpha).toFixed(3)})`
}

function readTokens() {
  const style = getComputedStyle(document.documentElement)
  const text = readVar(style, '--rl-text-primary') || '#0A0A0A'
  const accent = readVar(style, '--rl-chart-accent') || readVar(style, '--rl-accent') || '#003478'
  return {
    accent,
    accentHover: readVar(style, '--rl-chart-accent-hover') || readVar(style, '--rl-accent-hover') || accent,
    accentFill: withAlpha(accent, 0.15),
    grid: withAlpha(text, 0.08),
    axis: readVar(style, '--rl-border') || withAlpha(text, 0.15),
    tick: readVar(style, '--rl-text-muted') || '#666666',
    label: readVar(style, '--rl-text-secondary') || '#555555',
    tooltipBg: readVar(style, '--rl-bg-card') || '#FFFFFF',
    tooltipBorder: readVar(style, '--rl-border') || '#E0E0E0',
    tooltipTitle: text,
    tooltipBody: readVar(style, '--rl-text-secondary') || text,
    fontFamily: readVar(style, '--rl-font-sans') || 'system-ui, sans-serif',
  }
}

function applyChartDefaults(t) {
  ChartJS.defaults.font.family = t.fontFamily
  ChartJS.defaults.color = t.tick
  ChartJS.defaults.borderColor = t.grid
  Object.assign(ChartJS.defaults.plugins.tooltip, {
    backgroundColor: t.tooltipBg,
    borderColor: t.tooltipBorder,
    borderWidth: 1,
    titleColor: t.tooltipTitle,
    bodyColor: t.tooltipBody,
  })
}

/** The active theme's chart colors and font; re-renders the caller when the theme changes. */
export function useThemeTokens() {
  const [tokens, setTokens] = useState(() => {
    const t = readTokens()
    applyChartDefaults(t)
    return t
  })

  useEffect(() => {
    const update = () => {
      const t = readTokens()
      applyChartDefaults(t)
      setTokens(prev => (JSON.stringify(prev) === JSON.stringify(t) ? prev : t))
    }
    update()
    const observer = new MutationObserver(update)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] })
    return () => observer.disconnect()
  }, [])

  return tokens
}
