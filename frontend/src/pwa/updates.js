// New-deploy detection for the installed app shell.
//
// The service worker (vite.config.js: skipWaiting + clientsClaim) takes over
// as soon as a deploy is downloaded, but a page that is already open keeps
// running the old JavaScript until it reloads. We never reload by ourselves
// mid-bill: we only mark the update as ready, and UpdateGate applies it at
// the next route change (a safe point: the unsaved-changes guard has
// already run) or when the user presses Reload.

const listeners = new Set()
let ready = false
let started = false

export const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000

export function isUpdateReady() {
  return ready
}

export function onUpdateReady(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function markReady() {
  if (ready) return
  ready = true
  listeners.forEach((listener) => listener())
}

function checkForUpdate(sw) {
  return Promise.resolve(sw.getRegistration?.())
    .then((registration) => registration?.update())
    .catch(() => {})
}

export function startUpdateWatch({ sw = globalThis.navigator?.serviceWorker, doc = globalThis.document } = {}) {
  if (started || !sw) return
  started = true
  // The very first install also fires controllerchange (clientsClaim); there
  // is no older version on screen then, so it is not an update.
  const hadController = Boolean(sw.controller)
  sw.addEventListener('controllerchange', () => {
    if (hadController) markReady()
  })
  // An installed app can stay open for days: look for a new deploy now and
  // then, and whenever it comes back to the screen.
  setInterval(() => checkForUpdate(sw), UPDATE_CHECK_INTERVAL_MS)
  doc?.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'visible') checkForUpdate(sw)
  })
}

// Test hook.
export function resetUpdateStateForTests() {
  ready = false
  started = false
  listeners.clear()
}
