import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync, writeFileSync } from 'fs'
import { resolve } from 'path'
import { fileURLToPath } from 'url'
import { createHash } from 'crypto'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const pkg = JSON.parse(readFileSync(resolve(__dirname, '../package.json'), 'utf8'))

// Files the service worker should have before the owner ever goes offline:
// the entry chunk, the Quick Add page, everything they import, and their CSS.
// Read from the build's own chunk graph (what Vite's manifest is made from),
// so it stays right as imports change.
const PRECACHE_PAGES = [/\/pages\/QuickAdd\.jsx$/]
const PRECACHE_STATIC = ['/theme-init.js', '/manifest.webmanifest', '/icon.svg']

function serviceWorkerBuild() {
  let outDir
  let buildId = 'dev'
  let precache = []
  return {
    name: 'raptortracker-service-worker',
    apply: 'build',
    configResolved(config) { outDir = resolve(config.root, config.build.outDir) },
    generateBundle(_options, bundle) {
      const files = Object.values(bundle)
      const byName = new Map(files.map(f => [f.fileName, f]))
      const wanted = new Set()
      const walk = (chunk) => {
        if (!chunk || chunk.type !== 'chunk' || wanted.has(chunk.fileName)) return
        wanted.add(chunk.fileName)
        for (const css of chunk.viteMetadata?.importedCss || []) wanted.add(css)
        for (const name of chunk.imports || []) walk(byName.get(name))
      }
      for (const f of files) {
        if (f.type === 'chunk' && (f.isEntry || PRECACHE_PAGES.some(re => re.test(f.facadeModuleId || '')))) walk(f)
      }
      precache = [...PRECACHE_STATIC, ...[...wanted].sort().map(n => `/${n}`)]
      // Hashed names change whenever content does, so they identify the build.
      buildId = createHash('sha256').update(files.map(f => f.fileName).sort().join('\n')).digest('hex').slice(0, 12)
    },
    writeBundle() {
      const sw = resolve(outDir, 'sw.js')
      const src = readFileSync(sw, 'utf8')
      const out = src
        .replace("const BUILD = 'dev';", `const BUILD = '${pkg.version}-${buildId}';`)
        .replace('[/* PRECACHE */]', JSON.stringify(precache))
      if (out === src) throw new Error('sw.js placeholders not found; the service worker would never update')
      writeFileSync(sw, out)
    },
  }
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString().split('T')[0]),
  },
  plugins: [react(), serviceWorkerBuild()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true
      },
      '/uploads': {
        target: 'http://localhost:3000',
        changeOrigin: true
      }
    }
  },
  build: {
    outDir: '../dist',
    // dist/ sits outside the client folder, so Vite won't empty it unless
    // asked. Without this every build's hashed files pile up and get served.
    emptyOutDir: true,
  }
})
