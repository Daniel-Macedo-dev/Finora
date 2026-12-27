import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import { configDefaults } from 'vitest/config'
import { legacyCssLayer } from './vite.layer.ts'

// Same rule as e2e/env.ts parseApiOrigin: never an empty origin.
const apiTarget = (process.env.FINORA_API_URL?.trim() ?? '').replace(/\/+$/, '') || 'http://localhost:8080'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    legacyCssLayer(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: null,
      includeAssets: ['favicon.svg', 'pwa-192.svg', 'pwa-512.svg', 'pwa-maskable.svg'],
      manifest: {
        name: 'Finora',
        short_name: 'Finora',
        description: 'Controle financeiro pessoal e planejamento de compras',
        lang: 'pt-BR',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#f6f4f0',
        theme_color: '#f6f4f0',
        orientation: 'any',
        icons: [
          { src: '/pwa-192.svg', sizes: '192x192', type: 'image/svg+xml' },
          { src: '/pwa-512.svg', sizes: '512x512', type: 'image/svg+xml' },
          {
            src: '/pwa-maskable.svg',
            sizes: '512x512',
            type: 'image/svg+xml',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // The default list leaves fonts out, so an offline screen lost its own.
        globPatterns: ['**/*.{js,css,html,ttf}'],
        cleanupOutdatedCaches: true,
        clientsClaim: false,
        skipWaiting: false,
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api(?:\/|$)/],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname === '/api' || url.pathname.startsWith('/api/'),
            handler: 'NetworkOnly',
            method: 'GET',
          },
          ...(['POST', 'PUT', 'PATCH', 'DELETE'] as const).map((method) => ({
            urlPattern: ({ url }: { url: URL }) => url.pathname === '/api' || url.pathname.startsWith('/api/'),
            handler: 'NetworkOnly' as const,
            method,
          })),
        ],
      },
    }),
  ],
  server: {
    proxy: {
      // In development the web app talks to the local Spring Boot API.
      '/api': {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
  preview: {
    proxy: {
      '/api': { target: apiTarget, changeOrigin: true },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    exclude: ['e2e/**', 'node_modules/**'],
    // Tests read the stylesheets from disk, so --changed cannot link them to a CSS edit.
    // The second pattern covers a checkout inside a dot folder, which a plain ** does not cross.
    forceRerunTriggers: [...configDefaults.forceRerunTriggers, '**/*.css', '**/.*/**/*.css'],
  },
})
