/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx,ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        raptor: {
          orange: '#FF6B00',
          'orange-dark': '#CC5500',
          // CSS-var backed — theme switches automatically
          dark:         'var(--rl-bg-base)',
          base:         'var(--rl-bg-base)',
          card:         'var(--rl-bg-card)',
          elevated:     'var(--rl-bg-elevated)',
          input:        'var(--rl-bg-input)',
          border:       'var(--rl-border)',
          'border-light': 'var(--rl-border-light)',
          primary:      'var(--rl-text-primary)',
          secondary:    'var(--rl-text-secondary)',
          muted:        'var(--rl-text-muted)',
          accent:       'var(--rl-accent)',
          // Accent used as text or a link: tuned per theme to stay readable on its surfaces.
          link:         'var(--rl-accent-text)',
          'on-accent':  'var(--rl-on-accent)',
          sidebar:      'var(--rl-sidebar-bg)',
          // Sidebar text, hover, and borders: white-on-dark in most themes,
          // dark-on-light in Baja Light.
          'sidebar-text':          'var(--rl-sidebar-text)',
          'sidebar-muted':         'var(--rl-sidebar-text-muted)',
          'sidebar-dim':           'var(--rl-sidebar-text-dim)',
          'sidebar-hover':         'var(--rl-sidebar-hover-bg)',
          'sidebar-hover-strong':  'var(--rl-sidebar-hover-strong)',
          'sidebar-border':        'var(--rl-sidebar-border)',
          'sidebar-border-strong': 'var(--rl-sidebar-border-strong)',
          'sidebar-focus':         'var(--rl-sidebar-focus)',
          'sidebar-active':        'var(--rl-sidebar-active-text)',
        },
        ford: {
          navy:  '#003478',
          deep:  '#002255',
          blue:  '#0562D2',
        }
      },
      fontFamily: {
        sans:    ['Inter', 'system-ui', 'sans-serif'],
        display: ['Barlow Condensed', 'system-ui', 'sans-serif'],
        // Tailwind's default monospace stack unless the theme sets its own.
        mono:    'var(--rl-font-mono)',
      }
    }
  },
  plugins: []
}
