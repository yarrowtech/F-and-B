import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Lists every built file so the service worker can cache the app for offline use.
const precacheList = () => ({
  name: 'precache-list',
  generateBundle(_, bundle) {
    const files = Object.keys(bundle).map((file) => `/${file}`)
    this.emitFile({ type: 'asset', fileName: 'precache.json', source: JSON.stringify(files) })
  },
})

export default defineConfig({
  plugins: [react(), tailwindcss(), precacheList()],
  build: {
    // Lower the emitted syntax baseline so older Chrome/Edge builds can parse
    // the app more reliably even without a separate legacy bundle.
    target: "es2018",
    cssTarget: "chrome61",
  },
  server: {
    host: true,
    proxy: {
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
    },
  },
})
