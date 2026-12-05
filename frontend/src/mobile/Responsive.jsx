import { lazy } from 'react'
import { useSearchParams } from 'react-router-dom'
import AppShell from '../components/AppShell'
import { useIsMobile } from '../hooks/useIsMobile'
import MobileShell from './MobileShell'

// Same routes and URLs on every screen size: below the breakpoint the
// layout route renders the mobile shell, and these routes render their
// mobile screen instead of the desktop page. Every other route shows its
// desktop page inside the mobile shell.
export const MobileHome = lazy(() => import('./MobileHome'))
export const MobileOrders = lazy(() => import('./MobileOrders'))
export const MobileNewOrder = lazy(() => import('./MobileNewOrder'))
export const MobileCustomers = lazy(() => import('./MobileCustomers'))
export const MobileCustomerDetail = lazy(() => import('./MobileCustomerDetail'))
export const MobileStock = lazy(() => import('./MobileStock'))

export function ResponsiveShell() {
  return useIsMobile() ? <MobileShell /> : <AppShell />
}

export function Responsive({ desktop, mobile }) {
  return useIsMobile() ? mobile : desktop
}

// Editing a draft (?edit=) or correcting a posted invoice (?amend=) keeps
// the full desktop editor; a fresh order on a phone gets the mobile screen.
export function NewInvoiceRoute({ desktop }) {
  const isMobile = useIsMobile()
  const [searchParams] = useSearchParams()
  const fullEditor = searchParams.get('edit') || searchParams.get('amend')
  return isMobile && !fullEditor ? <MobileNewOrder /> : desktop
}
