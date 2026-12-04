import { copyFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { kinoticDecorators } from '@kinotic-ai/persistence/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url))

export default defineConfig({
  plugins: [
    // Compiles the TC39 decorators on entity and repository classes, which Vite leaves in the bundle
    kinoticDecorators(),
    {
      // The sign-up email links to /signup/verify: serve the app there even on a host without an SPA fallback
      name: 'spa-routes',
      apply: 'build',
      closeBundle() {
        for (const d of ['signup/verify', 'login', 'signup']) {
          mkdirSync(src(`dist/${d}`), { recursive: true })
          copyFileSync(src('dist/index.html'), src(`dist/${d}/index.html`))
        }
      },
    },
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icons/icon.svg'],
      manifest: {
        name: 'CNC Studio', short_name: 'CNC Studio', description: 'Make real parts on your CNC router by talking, drawing or taking a photo.',
        start_url: '/', scope: '/', display: 'standalone', orientation: 'any', background_color: '#05080d', theme_color: '#05080d',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: 'icons/icon.svg', sizes: 'any', type: 'image/svg+xml' },
        ],
      },
      workbox: {
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024, navigateFallbackDenylist: [/^\/api\//],
        // the 3D CAD kernel (22 MB) is only fetched by people who open the Advanced 3D CAD tab, then kept for next time
        globIgnores: ['**/*.wasm'],
        runtimeCaching: [{ urlPattern: /\.wasm$/, handler: 'CacheFirst', options: { cacheName: 'cad-kernel', expiration: { maxEntries: 2 } } }],
      },
    }),
  ],
  resolve: {
    // The deployment builds this UI without building the workspace packages, so bundle their source
    alias: {
      '@cnc-studio/domain': src('../../domain/index.ts'),
      '@cnc-studio/engine': src('../../engine/src/index.ts'),
    },
  },
  worker: { format: 'es' },
  server: { host: true },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 4000 },
})
