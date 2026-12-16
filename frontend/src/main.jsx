import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// StockBill wordmark font, bundled (the shop laptop may be offline): weight 600 only.
import '@fontsource/space-grotesk/600.css'
// Body and UI fonts, bundled (the shop laptop may be offline).
import '@fontsource/dm-sans/400.css'
import '@fontsource/dm-sans/500.css'
import '@fontsource/dm-sans/600.css'
import '@fontsource/dm-sans/700.css'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
// Design system: fixed order (tokens first, print last). See .claude/work/PLAN.md.
import './styles/tokens.css'
import './styles/base.css'
import './styles/components.css'
import './styles/layout.css'
import './styles/pages/sales.css'
import './styles/pages/purchases.css'
import './styles/pages/inventory.css'
import './styles/pages/stock.css'
import './styles/pages/parties.css'
import './styles/pages/settings.css'
import './styles/pages/reports.css'
import './styles/print.css'
import App from './App.jsx'
import { startInstallPromptCapture } from './pwa/installPrompt'
import { startUpdateWatch } from './pwa/updates'

// Android's install prompt can fire before the signed-in shell mounts.
startInstallPromptCapture()
// Notice new deploys so the open app can switch to them at a safe moment.
startUpdateWatch()

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
