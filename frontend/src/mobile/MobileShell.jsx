import { Suspense, useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { fetchMeta } from '../api/meta'
import { useAuth } from '../context/AuthContext'
import PageLoadingFallback from '../components/PageLoadingFallback'
import StockBillLogo from '../components/StockBillLogo'
import InstallPrompt from './InstallPrompt'
import './mobile.css'
import { CloseIcon, CustomersIcon, HomeIcon, MenuIcon, OrdersIcon, PlusIcon, StockIcon } from './icons'

// Which tab a URL belongs to. The routes are the desktop ones; the tab bar
// only groups them.
export function activeTab(pathname) {
  if (pathname === '/invoices/new') return 'new'
  if (pathname.startsWith('/dashboard') || pathname.startsWith('/reports')) return 'home'
  if (pathname.startsWith('/invoices')) return 'orders'
  if (pathname.startsWith('/customers')) return 'customers'
  if (pathname.startsWith('/inventory') || pathname.startsWith('/products') || pathname.startsWith('/stock-ledger')) return 'stock'
  return ''
}

const TABS_LEFT = [
  { key: 'home', to: '/dashboard', label: 'Home', Icon: HomeIcon },
  { key: 'orders', to: '/invoices', label: 'Orders', Icon: OrdersIcon },
]
const TABS_RIGHT = [
  { key: 'customers', to: '/customers', label: 'Customers', Icon: CustomersIcon },
  { key: 'stock', to: '/inventory', label: 'Stock', Icon: StockIcon },
]

// Everything the bottom bar does not cover, as in the desktop sidebar.
function menuSections(isAdmin) {
  return [
    { title: 'Billing', links: [['/invoices', 'Invoices'], ['/invoices/new', 'New invoice']] },
    { title: 'Stock', links: [
      ['/inventory', 'Inventory'], ['/inventory/adjustments', 'Adjustments'], ['/inventory/opening-stock', 'Opening stock'],
      ['/inventory/transfers', 'Transfers'], ['/products', 'Products'], ['/catalogue', 'Catalogue'],
      ...(isAdmin ? [['/purchases', 'Purchases'], ['/suppliers', 'Suppliers']] : []),
    ] },
    { title: 'Reports', links: [
      ['/reports/sales', 'Sales'], ['/reports/products', 'Product sales'],
      ...(isAdmin ? [['/reports/purchases', 'Purchase summary']] : []),
      ['/reports/inventory', 'Stock valuation'], ['/reports/stock-movement', 'Stock movement'], ['/reports/top-products', 'Top products'],
      ...(isAdmin ? [['/reports/customers', 'Customer sales'], ['/reports/tax', 'GST summary'], ['/reports/profit', 'Profit']] : []),
    ] },
    { title: 'Insights', links: [
      ...(isAdmin ? [
        ['/insights', 'Sales trends'], ['/insights/margins', 'Margins'], ['/insights/top-movers', 'Top movers'],
        ['/insights/receivables', 'Receivables'], ['/insights/dead-stock', 'Dead stock'],
        ['/insights/customers', 'Customer segments'],
      ] : []),
      ['/insights/reorder', 'Reorder suggestions'],
      ...(isAdmin ? [['/insights/unusual', 'Unusual entries']] : []),
    ] },
    ...(isAdmin ? [{ title: 'Settings', links: [
      ['/warehouses', 'Warehouses'], ['/settings/business', 'Business'], ['/settings/taxes', 'Taxes'], ['/audit-logs', 'Audit logs'],
    ] }] : []),
  ]
}

function TabLink({ tab, current }) {
  const { key, to, label, Icon } = tab
  return <NavLink to={to} className={() => (current === key ? 'm-tab active' : 'm-tab')} aria-current={current === key ? 'page' : undefined}>
    <Icon />
    <span>{label}</span>
  </NavLink>
}

export default function MobileShell() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const isAdmin = user?.role === 'admin'
  const [shopName, setShopName] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const current = activeTab(location.pathname)

  useEffect(() => {
    let active = true
    fetchMeta()
      .then((meta) => { if (active) setShopName(meta?.business_name || '') })
      .catch(() => {})
    return () => { active = false }
  }, [])

  // Any navigation closes the menu.
  useEffect(() => { setMenuOpen(false) }, [location.pathname, location.search])

  function signOut() {
    logout()
    navigate('/login')
  }

  return <div className="m-shell" data-testid="mobile-shell">
    <header className="m-topbar">
      <Link to="/dashboard" className="m-brand" aria-label="Go to Home">
        <StockBillLogo tone="light" iconSize={26} textSize={17} />
        {shopName && <span className="m-shop-name" data-testid="shop-name">{shopName}</span>}
      </Link>
      <button type="button" className="m-icon-button" aria-label="Open menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(true)}>
        <MenuIcon />
      </button>
    </header>

    <main className="m-main">
      <InstallPrompt />
      <Suspense fallback={<PageLoadingFallback />}>
        <Outlet />
      </Suspense>
    </main>

    <nav className="m-tabbar" aria-label="Mobile navigation">
      {TABS_LEFT.map((tab) => <TabLink key={tab.key} tab={tab} current={current} />)}
      <Link to="/invoices/new" className={current === 'new' ? 'm-tab m-tab-new active' : 'm-tab m-tab-new'} aria-label="New order">
        <span className="m-new-bubble"><PlusIcon /></span>
        <span>New</span>
      </Link>
      {TABS_RIGHT.map((tab) => <TabLink key={tab.key} tab={tab} current={current} />)}
    </nav>

    {menuOpen && <div className="m-sheet-backdrop" onClick={() => setMenuOpen(false)}>
      <div className="m-menu" role="dialog" aria-modal="true" aria-label="Menu" onClick={(e) => e.stopPropagation()}>
        <div className="m-menu-head">
          <div className="m-account">
            <div className="avatar">{(user?.first_name || user?.username || 'U').slice(0, 1).toUpperCase()}</div>
            <div><strong>{user?.username || user?.first_name}</strong><span>{isAdmin ? 'Administrator' : 'Staff'}</span></div>
          </div>
          <button type="button" className="m-icon-button" aria-label="Close menu" onClick={() => setMenuOpen(false)}><CloseIcon /></button>
        </div>
        {menuSections(isAdmin).map((section) => <section key={section.title} className="m-menu-section">
          <h2>{section.title}</h2>
          <div className="m-menu-links">
            {section.links.map(([to, label]) => <Link key={to} to={to} className="m-menu-link">{label}</Link>)}
          </div>
        </section>)}
        <button type="button" className="m-btn m-btn-block m-btn-danger" onClick={signOut}>Log out</button>
      </div>
    </div>}
  </div>
}
