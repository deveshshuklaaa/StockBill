// Android/Chrome fires `beforeinstallprompt` once, often before the signed-in
// shell has mounted (on the login page, say). Capture it as early as
// main.jsx runs and keep it here until the install banner asks for it.

const DISMISS_KEY = 'stockbill_install_banner_dismissed'
const IOS_TIP_KEY = 'stockbill_ios_install_tip_dismissed'

let deferredPrompt = null
let installed = false
const listeners = new Set()

function emit() { listeners.forEach((listener) => listener()) }

export function subscribeInstallPrompt(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getInstallPrompt() { return installed ? null : deferredPrompt }

let capturing = false
export function startInstallPromptCapture(win = window) {
  if (capturing || !win?.addEventListener) return
  capturing = true
  win.addEventListener('beforeinstallprompt', (event) => {
    // Keep Chrome's own mini-infobar away; the app shows its own banner.
    event.preventDefault()
    deferredPrompt = event
    emit()
  })
  win.addEventListener('appinstalled', () => {
    installed = true
    deferredPrompt = null
    emit()
  })
}

export async function promptInstall() {
  const event = deferredPrompt
  if (!event) return 'unavailable'
  deferredPrompt = null
  emit()
  await event.prompt()
  const choice = await event.userChoice?.catch?.(() => null)
  return choice?.outcome || 'dismissed'
}

// Opened from the home screen already: no install hints at all.
export function isStandalone(win = window) {
  return Boolean(
    win.navigator?.standalone ||
    (typeof win.matchMedia === 'function' && win.matchMedia('(display-mode: standalone)').matches)
  )
}

// iPhone / iPad Safari, which has no install prompt: the user has to use
// Share -> Add to Home Screen. iPadOS reports itself as a Mac with touch.
export function isIosDevice(win = window) {
  const nav = win.navigator || {}
  const ua = nav.userAgent || ''
  return /iPhone|iPad|iPod/i.test(ua) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1)
}

function readFlag(key) {
  try { return window.localStorage.getItem(key) === '1' } catch { return false }
}
function writeFlag(key) {
  try { window.localStorage.setItem(key, '1') } catch { /* private mode: show again next time */ }
}

export const installBannerDismissed = () => readFlag(DISMISS_KEY)
export const dismissInstallBanner = () => writeFlag(DISMISS_KEY)
export const iosTipDismissed = () => readFlag(IOS_TIP_KEY)
export const dismissIosTip = () => writeFlag(IOS_TIP_KEY)

// Tests only.
export function resetInstallPromptForTests() {
  deferredPrompt = null
  installed = false
  emit()
}
