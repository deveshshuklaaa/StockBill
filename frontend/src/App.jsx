import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import {
  MobileCustomerDetail,
  MobileCustomers,
  MobileHome,
  MobileOrders,
  MobileStock,
  NewInvoiceRoute,
  Responsive,
  ResponsiveShell,
} from './mobile/Responsive'
import EnvironmentBanner from './components/EnvironmentBanner'
import AdminRoute from './components/AdminRoute'
import ProtectedRoute from './components/ProtectedRoute'
import { AuthProvider } from './context/AuthContext'
import { ToastProvider } from './components/Toast'
import UpdateGate from './components/UpdateGate'
import { ConfirmProvider } from './hooks/useConfirm'

// Lazy loaded page components
// Dev-only design-system gallery; never routed in production builds.
const UiKitPage = import.meta.env.DEV ? lazy(() => import('./components/ui/UiKitPage')) : null
const LoginPage = lazy(() => import('./pages/LoginPage'))
const DashboardPage = lazy(() => import('./pages/DashboardPage'))
const ProductsPage = lazy(() => import('./pages/ProductsPage'))
const EditProductPage = lazy(() => import('./pages/EditProductPage'))
const CataloguePage = lazy(() => import('./pages/CataloguePage'))
const CustomersPage = lazy(() => import('./pages/CustomersPage'))
const CustomerDetailPage = lazy(() => import('./pages/CustomerDetailPage'))
const InventoryPage = lazy(() => import('./pages/InventoryPage'))
const ProductStockDetailPage = lazy(() => import('./pages/ProductStockDetailPage'))
const StockAdjustmentsPage = lazy(() => import('./pages/StockAdjustmentsPage'))
const NewStockAdjustmentPage = lazy(() => import('./pages/NewStockAdjustmentPage'))
const StockAdjustmentDetailPage = lazy(() => import('./pages/StockAdjustmentDetailPage'))
const OpeningStockListPage = lazy(() => import('./pages/OpeningStockListPage'))
const NewOpeningStockPage = lazy(() => import('./pages/NewOpeningStockPage'))
const OpeningStockDetailPage = lazy(() => import('./pages/OpeningStockDetailPage'))
const WarehouseTransfersPage = lazy(() => import('./pages/WarehouseTransfersPage'))
const NewWarehouseTransferPage = lazy(() => import('./pages/NewWarehouseTransferPage'))
const WarehouseTransferDetailPage = lazy(() => import('./pages/WarehouseTransferDetailPage'))
const StockLedgerPage = lazy(() => import('./pages/StockLedgerPage'))
const PurchasesPage = lazy(() => import('./pages/PurchasesPage'))
const NewPurchasePage = lazy(() => import('./pages/NewPurchasePage'))
const PurchaseDetailPage = lazy(() => import('./pages/PurchaseDetailPage'))
const SuppliersPage = lazy(() => import('./pages/SuppliersPage'))
const SupplierDetailPage = lazy(() => import('./pages/SupplierDetailPage'))
const SupplierLedgerPage = lazy(() => import('./pages/SupplierLedgerPage'))
const WarehousesPage = lazy(() => import('./pages/WarehousesPage'))
const BusinessProfilePage = lazy(() => import('./pages/BusinessProfilePage'))
const TaxConfigurationPage = lazy(() => import('./pages/TaxConfigurationPage'))
const AuditLogsPage = lazy(() => import('./pages/AuditLogsPage'))
const InvoicesPage = lazy(() => import('./pages/InvoicesPage'))
const NewInvoicePage = lazy(() => import('./pages/NewInvoicePage'))
const InvoiceDetailPage = lazy(() => import('./pages/InvoiceDetailPage'))

// Reports
const SalesReportPage = lazy(() => import('./pages/reports/SalesReportPage'))
const Gstr1HsnReportPage = lazy(() => import('./pages/reports/Gstr1HsnReportPage'))
const PurchaseReportPage = lazy(() => import('./pages/reports/PurchaseReportPage'))
const InventoryReportPage = lazy(() => import('./pages/reports/InventoryReportPage'))
const StockMovementReportPage = lazy(() => import('./pages/reports/StockMovementReportPage'))
const ProductSalesReportPage = lazy(() => import('./pages/reports/ProductSalesReportPage'))
const CustomerSalesReportPage = lazy(() => import('./pages/reports/CustomerSalesReportPage'))
const TaxReportPage = lazy(() => import('./pages/reports/TaxReportPage'))
const ProfitReportPage = lazy(() => import('./pages/reports/ProfitReportPage'))
const TopProductsReportPage = lazy(() => import('./pages/reports/TopProductsReportPage'))

// Insights (admin only)
const InsightsPage = lazy(() => import('./pages/analytics/InsightsPage'))
const CustomerSegmentsPage = lazy(() => import('./pages/analytics/CustomerSegmentsPage'))
const MarginsPage = lazy(() => import('./pages/analytics/MarginsPage'))
const TopMoversPage = lazy(() => import('./pages/analytics/TopMoversPage'))
const ReceivablesPage = lazy(() => import('./pages/analytics/ReceivablesPage'))
const DeadStockPage = lazy(() => import('./pages/analytics/DeadStockPage'))
const UnusualEntriesPage = lazy(() => import('./pages/analytics/UnusualEntriesPage'))
// Staff-visible: no money fields
const ReorderPage = lazy(() => import('./pages/analytics/ReorderPage'))

function App() {
  return (
    <AuthProvider>
      <ToastProvider>
       <ConfirmProvider>
        <EnvironmentBanner />
        <BrowserRouter>
          <UpdateGate />
          <Routes>
            <Route
              path="/login"
              element={
                <Suspense fallback={<div className="loading-screen">Loading...</div>}>
                  <LoginPage />
                </Suspense>
              }
            />
            {UiKitPage && (
              <Route
                path="/ui-kit"
                element={<Suspense fallback={<div className="loading-screen">Loading...</div>}><UiKitPage /></Suspense>}
              />
            )}
            <Route element={<ProtectedRoute />}>
              {/* Desktop sidebar layout, or the mobile shell at phone widths (mobile/Responsive.jsx). */}
              <Route element={<ResponsiveShell />}>
                <Route path="/" element={<Navigate to="/dashboard" replace />} />
                <Route path="/dashboard" element={<Responsive desktop={<DashboardPage />} mobile={<MobileHome />} />} />
                <Route path="/reports/sales" element={<SalesReportPage />} />
                <Route path="/reports/gstr1-hsn" element={<Gstr1HsnReportPage />} />
                <Route path="/reports/purchases" element={<PurchaseReportPage />} />
                <Route path="/reports/inventory" element={<InventoryReportPage />} />
                <Route path="/reports/stock-movement" element={<StockMovementReportPage />} />
                <Route path="/reports/products" element={<ProductSalesReportPage />} />
                <Route path="/reports/customers" element={<CustomerSalesReportPage />} />
                <Route path="/reports/tax" element={<TaxReportPage />} />
                <Route path="/reports/profit" element={<ProfitReportPage />} />
                <Route path="/reports/top-products" element={<TopProductsReportPage />} />
                <Route element={<AdminRoute />}>
                  <Route path="/insights" element={<InsightsPage />} />
                  <Route path="/insights/margins" element={<MarginsPage />} />
                  <Route path="/insights/top-movers" element={<TopMoversPage />} />
                  <Route path="/insights/receivables" element={<ReceivablesPage />} />
                  <Route path="/insights/dead-stock" element={<DeadStockPage />} />
                  <Route path="/insights/customers" element={<CustomerSegmentsPage />} />
                  <Route path="/insights/unusual" element={<UnusualEntriesPage />} />
                </Route>
                <Route path="/insights/reorder" element={<ReorderPage />} />
                <Route path="/products" element={<ProductsPage />} />
                <Route path="/products/:id/edit" element={<EditProductPage />} />
                <Route path="/catalogue" element={<CataloguePage />} />
                <Route path="/customers" element={<Responsive desktop={<CustomersPage />} mobile={<MobileCustomers />} />} />
                <Route path="/customers/:id" element={<Responsive desktop={<CustomerDetailPage />} mobile={<MobileCustomerDetail />} />} />
                <Route path="/inventory" element={<Responsive desktop={<InventoryPage />} mobile={<MobileStock />} />} />
                <Route path="/inventory/:productId" element={<ProductStockDetailPage />} />
                <Route path="/inventory/adjustments" element={<StockAdjustmentsPage />} />
                <Route path="/inventory/adjustments/new" element={<NewStockAdjustmentPage />} />
                <Route path="/inventory/adjustments/:id" element={<StockAdjustmentDetailPage />} />
                <Route path="/inventory/opening-stock" element={<OpeningStockListPage />} />
                <Route path="/inventory/opening-stock/new" element={<NewOpeningStockPage />} />
                <Route path="/inventory/opening-stock/:id" element={<OpeningStockDetailPage />} />
                <Route path="/inventory/transfers" element={<WarehouseTransfersPage />} />
                <Route path="/inventory/transfers/new" element={<NewWarehouseTransferPage />} />
                <Route path="/inventory/transfers/:id" element={<WarehouseTransferDetailPage />} />
                <Route path="/stock-ledger" element={<StockLedgerPage />} />
                <Route path="/purchases" element={<PurchasesPage />} />
                <Route path="/purchases/new" element={<NewPurchasePage />} />
                <Route path="/purchases/:id" element={<PurchaseDetailPage />} />
                <Route path="/suppliers" element={<SuppliersPage />} />
                <Route path="/suppliers/:id" element={<SupplierDetailPage />} />
                <Route path="/suppliers/:id/ledger" element={<SupplierLedgerPage />} />
                <Route path="/warehouses" element={<WarehousesPage />} />
                <Route path="/settings/business" element={<BusinessProfilePage />} />
                <Route path="/settings/taxes" element={<TaxConfigurationPage />} />
                <Route path="/audit-logs" element={<AuditLogsPage />} />
                <Route path="/invoices" element={<Responsive desktop={<InvoicesPage />} mobile={<MobileOrders />} />} />
                <Route path="/invoices/new" element={<NewInvoiceRoute desktop={<NewInvoicePage />} />} />
                <Route path="/invoices/:id" element={<InvoiceDetailPage />} />
                <Route path="*" element={<Navigate to="/dashboard" replace />} />
              </Route>
            </Route>
          </Routes>
        </BrowserRouter>
       </ConfirmProvider>
      </ToastProvider>
    </AuthProvider>
  )
}

export default App
