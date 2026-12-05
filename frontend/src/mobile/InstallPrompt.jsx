import { useState, useSyncExternalStore } from 'react'
import {
  dismissInstallBanner,
  dismissIosTip,
  getInstallPrompt,
  installBannerDismissed,
  iosTipDismissed,
  isIosDevice,
  isStandalone,
  promptInstall,
  subscribeInstallPrompt,
} from '../pwa/installPrompt'

function ShareIcon() {
  return <svg className="m-inline-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d="M12 3v12M7.5 7.5 12 3l4.5 4.5M5 11v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

// Install affordances for the mobile shell: Android's install prompt as a
// banner, and a one-time "Add to Home Screen" tip on iPhone Safari. Each is
// dismissible and the dismissal is remembered on this device.
export default function InstallPrompt() {
  const deferred = useSyncExternalStore(subscribeInstallPrompt, getInstallPrompt, () => null)
  const [bannerHidden, setBannerHidden] = useState(() => installBannerDismissed())
  const [iosHidden, setIosHidden] = useState(() => iosTipDismissed())

  if (isStandalone()) return null

  if (deferred && !bannerHidden) {
    return <aside className="m-install" role="dialog" aria-label="Install StockBill">
      <img src="/stockbill-icon-maskable-192.png" alt="" className="m-install-icon" />
      <div className="m-install-copy">
        <strong>Install StockBill</strong>
        <span>Open it from your home screen like an app.</span>
      </div>
      <div className="m-install-actions">
        <button type="button" className="m-btn m-btn-primary" onClick={() => { promptInstall().catch(() => {}) }}>Install</button>
        <button type="button" className="m-btn m-btn-quiet" aria-label="Dismiss install banner" onClick={() => { dismissInstallBanner(); setBannerHidden(true) }}>Not now</button>
      </div>
    </aside>
  }

  if (!deferred && isIosDevice() && !iosHidden) {
    return <aside className="m-install" role="dialog" aria-label="Add StockBill to your Home Screen">
      <img src="/stockbill-app-icon-180.png" alt="" className="m-install-icon" />
      <div className="m-install-copy">
        <strong>Add to Home Screen</strong>
        <span>Tap <ShareIcon /> Share, then “Add to Home Screen”.</span>
      </div>
      <div className="m-install-actions">
        <button type="button" className="m-btn m-btn-quiet" aria-label="Dismiss home screen tip" onClick={() => { dismissIosTip(); setIosHidden(true) }}>Got it</button>
      </div>
    </aside>
  }

  return null
}
