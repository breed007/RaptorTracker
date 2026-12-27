// Every theme the owner can pick. `forced` pins a theme to light or dark and
// hides the dark-mode toggle; null means the toggle decides.
//
// public/theme-init.js runs before this bundle loads and keeps its own copy of
// the ids and `forced` values. The smoke test checks the two lists match, so
// keep each entry on one line.
export const THEMES = [
  { id: 'ford-racing', label: 'Ford Racing', forced: null, swatch: '#003478', swatchDark: '#FF6B00' },
  { id: 'fordraptorforum', label: 'FRF Forum', forced: 'dark', swatch: '#ba220a' },
  { id: 'raptor-assault', label: 'Raptor Assault', forced: null, swatch: '#ff0000' },
  { id: 'baja-light', label: 'Baja Light', forced: 'light', swatch: '#003478' },
  { id: 'baja-dark', label: 'Baja Dark', forced: 'dark', swatch: '#adc6ff' },
]

export const DEFAULT_THEME = 'ford-racing'

export function findTheme(id) {
  return THEMES.find(t => t.id === id) || null
}

/** Whether `themeId` renders dark, given the owner's dark-mode preference. */
export function resolveDark(themeId, darkPreference) {
  const forced = findTheme(themeId)?.forced
  if (forced === 'dark') return true
  if (forced === 'light') return false
  return Boolean(darkPreference)
}
