import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// Installable app shell (Add to Home Screen on iPhone, install prompt on
// Android). The service worker precaches the built shell only: JS, CSS,
// fonts, icons and index.html. Everything under /api goes to the network
// every time: invoices, stock and dues must never come from a cache.
const pwa = VitePWA({
  registerType: 'autoUpdate',
  // A plain <script> registers the worker. The app never reloads by itself
  // mid-bill: src/pwa/updates.js + UpdateGate switch to a new deploy at the
  // next route change, or when the user presses Reload.
  injectRegister: 'script',
  includeAssets: ['favicon.svg', 'StockBill.ico', 'stockbill-app-icon-180.png'],
  manifest: {
    id: '/',
    name: 'StockBill',
    short_name: 'StockBill',
    description: 'Billing, stock and customer ledgers for the shop.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#f4f5f1',
    theme_color: '#0F5E57',
    icons: [
      { src: '/stockbill-icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/stockbill-icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/stockbill-icon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: '/stockbill-icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  },
  workbox: {
    globPatterns: ['**/*.{js,css,html,woff,woff2,svg,png,ico}'],
    cleanupOutdatedCaches: true,
    // A new deploy takes over at once instead of waiting for every
    // home-screen window to close (iOS rarely closes them).
    skipWaiting: true,
    clientsClaim: true,
    // Client-side routes (/invoices/12) open from the cached index.html;
    // server paths never do.
    navigateFallback: '/index.html',
    navigateFallbackDenylist: [/^\/api\//, /^\/admin\//, /^\/static\//, /^\/media\//],
    runtimeCaching: [
      {
        // Financial and stock data: always the live server, never a cache.
        urlPattern: ({ url }) => url.pathname.startsWith('/api/'),
        handler: 'NetworkOnly',
      },
      {
        urlPattern: ({ url }) => url.origin === 'https://fonts.googleapis.com',
        handler: 'StaleWhileRevalidate',
        options: { cacheName: 'google-fonts-stylesheets' },
      },
      {
        urlPattern: ({ url }) => url.origin === 'https://fonts.gstatic.com',
        handler: 'CacheFirst',
        options: {
          cacheName: 'google-fonts-webfonts',
          cacheableResponse: { statuses: [0, 200] },
          expiration: { maxEntries: 30, maxAgeSeconds: 60 * 60 * 24 * 365 },
        },
      },
    ],
  },
})

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), ...(process.env.VITEST ? [] : [pwa])],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './src/test/setup.js',
  },
})
