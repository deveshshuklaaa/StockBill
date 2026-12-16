import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as inventoryApi from '../api/inventory'
import * as purchasesApi from '../api/purchases'
import * as transfersApi from '../api/transfers'
import NewWarehouseTransferPage from '../pages/NewWarehouseTransferPage'
import WarehouseTransferDetailPage from '../pages/WarehouseTransferDetailPage'
import WarehouseTransfersPage from '../pages/WarehouseTransfersPage'

const useAuth = vi.hoisted(() =>
  vi.fn(() => ({
    user: { id: 1, username: 'admin', role: 'admin' },
    token: 'tok',
    loading: false,
  }))
)
vi.mock('../context/AuthContext', () => ({ useAuth }))

const SAMPLE_PRODUCT_192 = {
  id: 181,
  name: "Chheda's Soya Snax",
  sku: 'TEST-SKU-192',
  mrp: '10.00',
  current_stock: '1000.000',
  cost_price: '6.20',
  base_unit: 'piece',
  attributes: {
    units_per_master_box: 192,
    net_weight: 0.038,
  },
}

const SAMPLE_PRODUCT_PIECE = {
  id: 182,
  name: 'Parle-G 100g',
  sku: 'PARLE-100',
  mrp: '10.00',
  current_stock: '500.000',
  cost_price: '7.50',
  base_unit: 'piece',
  attributes: {},
}

const SAMPLE_WAREHOUSES = [
  { id: 1, name: 'Main Hub', code: 'HUB' },
  { id: 2, name: 'Branch Store', code: 'BRANCH' },
]

const LINE_192 = {
  id: 1,
  product: 181,
  product_name: "Chheda's Soya Snax",
  product_sku: 'TEST-SKU-192',
  quantity: '2.000',
  unit: 'master box',
  conversion_factor: '192.000',
  base_quantity: '384.000',
  unit_cost_snapshot: '6.20',
  transfer_value: '2380.80',
}

const LINE_PIECE = {
  id: 2,
  product: 182,
  product_name: 'Parle-G 100g',
  product_sku: 'PARLE-100',
  quantity: '30.000',
  unit: 'piece',
  conversion_factor: '1.000',
  base_quantity: '30.000',
  unit_cost_snapshot: '7.50',
  transfer_value: '225.00',
}

const SAMPLE_TRANSFERS = [
  {
    id: 10,
    transfer_number: 'TRF/26-27/000001',
    effective_date: '2026-10-01',
    source_warehouse: 1,
    source_warehouse_name: 'Main Hub',
    source_warehouse_code: 'HUB',
    destination_warehouse: 2,
    destination_warehouse_name: 'Branch Store',
    destination_warehouse_code: 'BRANCH',
    line_items: [LINE_192, LINE_PIECE],
    line_count: 2,
    total_base_quantity: '414.000',
    transfer_value: '2605.80',
    reason: 'Stock Replenishment',
    note: '',
    created_by_username: 'admin',
    created_at: '2026-10-01T10:00:00Z',
  },
  {
    id: 11,
    transfer_number: 'TRF/26-27/000002',
    effective_date: '2026-10-02',
    source_warehouse: 1,
    source_warehouse_name: 'Main Hub',
    source_warehouse_code: 'HUB',
    destination_warehouse: 2,
    destination_warehouse_name: 'Branch Store',
    destination_warehouse_code: 'BRANCH',
    line_items: [LINE_PIECE],
    line_count: 1,
    total_base_quantity: '30.000',
    transfer_value: '225.00',
    reason: 'Order Fulfillment',
    note: '',
    created_by_username: 'admin',
    created_at: '2026-10-02T10:00:00Z',
  },
]

const BALANCES = {
  181: [
    { id: 10, product: 181, warehouse: 1, quantity_on_hand: '1000.000', average_cost: '6.20' },
    { id: 11, product: 181, warehouse: 2, quantity_on_hand: '50.000', average_cost: '5.00' },
  ],
  182: [{ id: 12, product: 182, warehouse: 1, quantity_on_hand: '10.000', average_cost: '7.50' }],
}

function renderNewPage() {
  return render(
    <MemoryRouter initialEntries={['/inventory/transfers/new']}>
      <Routes>
        <Route path="/inventory/transfers/new" element={<NewWarehouseTransferPage />} />
        <Route path="/inventory/transfers/:id" element={<div>Transfer Detail</div>} />
      </Routes>
    </MemoryRouter>
  )
}

async function addProduct(user, query, name) {
  await user.type(screen.getByLabelText(/Add product/i), query)
  // The search is debounced (250 ms); allow headroom on a busy machine.
  const option = await screen.findByRole(
    'option',
    { name: new RegExp(name.replace(/[()]/g, '.')) },
    { timeout: 4000 }
  )
  await user.click(option)
}

describe('Warehouse Transfers Frontend Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAuth.mockReturnValue({
      user: { id: 1, username: 'admin', role: 'admin' },
      token: 'tok',
      loading: false,
    })
    vi.spyOn(purchasesApi, 'fetchWarehouses').mockResolvedValue(SAMPLE_WAREHOUSES)
    vi.spyOn(transfersApi, 'fetchNextTransferNumber').mockResolvedValue('TRF/26-27/000001')
    vi.spyOn(inventoryApi, 'fetchProductInventory').mockImplementation(async (id) => BALANCES[id] || [])
  })

  describe('WarehouseTransfersPage', () => {
    it('renders list of transfers with a products summary per transfer', async () => {
      vi.spyOn(transfersApi, 'fetchTransfers').mockResolvedValue({
        count: 2,
        next: null,
        previous: null,
        results: SAMPLE_TRANSFERS,
      })

      render(
        <MemoryRouter>
          <WarehouseTransfersPage />
        </MemoryRouter>
      )

      await waitFor(() => {
        expect(screen.getByText('TRF/26-27/000001')).toBeInTheDocument()
      })
      // Multi-product row: names and product count; single-product row: its name and SKU.
      expect(screen.getByText("Chheda's Soya Snax, Parle-G 100g")).toBeInTheDocument()
      expect(screen.getByText('2 products')).toBeInTheDocument()
      expect(screen.getByText('414 pcs')).toBeInTheDocument()
      expect(screen.getByText('Parle-G 100g')).toBeInTheDocument()
      expect(screen.getByText('PARLE-100')).toBeInTheDocument()
      expect(screen.getByText('New transfer')).toBeInTheDocument()
    })

    it('hides the New transfer button for staff users', async () => {
      useAuth.mockReturnValue({
        user: { id: 2, username: 'staff1', role: 'staff' },
        token: 'tok',
        loading: false,
      })
      vi.spyOn(transfersApi, 'fetchTransfers').mockResolvedValue({
        count: 0,
        results: [],
      })

      render(
        <MemoryRouter>
          <WarehouseTransfersPage />
        </MemoryRouter>
      )

      await waitFor(() => {
        expect(screen.queryByText('New transfer')).not.toBeInTheDocument()
      })
    })
  })

  describe('NewWarehouseTransferPage', () => {
    it('warns when source and destination warehouses are the same', async () => {
      const user = userEvent.setup()
      render(
        <MemoryRouter>
          <NewWarehouseTransferPage />
        </MemoryRouter>
      )

      await waitFor(() => {
        expect(screen.getByLabelText(/From warehouse/i)).toBeInTheDocument()
      })

      // Set destination to same as source (Main Hub = 1)
      const destSelect = screen.getByLabelText(/To warehouse/i)
      await user.selectOptions(destSelect, '1')

      expect(
        screen.getByText(/Source and destination warehouses must be different/i)
      ).toBeInTheDocument()
      expect(destSelect).toHaveAttribute('aria-invalid', 'true')
    })

    it('blocks the transfer and never calls the API while source and destination are the same', async () => {
      const user = userEvent.setup()
      vi.spyOn(purchasesApi, 'searchPurchaseProducts').mockResolvedValue({
        data: { results: [SAMPLE_PRODUCT_PIECE] },
      })
      const createSpy = vi.spyOn(transfersApi, 'createTransfer').mockResolvedValue({ id: 9 })

      renderNewPage()
      await waitFor(() => expect(screen.getByLabelText(/From warehouse/i)).toHaveValue('1'))

      await addProduct(user, 'Parle', 'Parle-G 100g')
      await user.type(screen.getByLabelText('Quantity for Parle-G 100g'), '5')
      await user.selectOptions(screen.getByLabelText(/To warehouse/i), '1')

      const submitBtn = screen.getByRole('button', { name: /Execute Transfer/i })
      expect(submitBtn).toBeDisabled()
      await user.click(submitBtn)
      expect(createSpy).not.toHaveBeenCalled()
    })

    it('adds several product rows, converts master boxes, and submits all lines in one request', async () => {
      const user = userEvent.setup()
      vi.spyOn(purchasesApi, 'searchPurchaseProducts').mockImplementation(async (q) => ({
        data: { results: q.startsWith('Ch') ? [SAMPLE_PRODUCT_192] : [SAMPLE_PRODUCT_PIECE] },
      }))
      const createSpy = vi.spyOn(transfersApi, 'createTransfer').mockResolvedValue({
        id: 10,
        transfer_number: 'TRF/26-27/000001',
      })

      renderNewPage()
      await waitFor(() => expect(screen.getByLabelText(/From warehouse/i)).toHaveValue('1'))

      await addProduct(user, 'Chheda', "Chheda's Soya Snax")
      await user.type(screen.getByLabelText("Quantity for Chheda's Soya Snax"), '2')
      await user.selectOptions(screen.getByLabelText("Unit for Chheda's Soya Snax"), 'master box')

      await addProduct(user, 'Parle', 'Parle-G 100g')
      await user.type(screen.getByLabelText('Quantity for Parle-G 100g'), '4')

      // Each row shows its own source-warehouse balance.
      await waitFor(() => {
        expect(screen.getByTestId('source-stock-181')).toHaveTextContent('available in Main Hub')
      })
      expect(screen.getByTestId('source-stock-181')).toHaveTextContent(/1,?000 pcs/)
      expect(screen.getByTestId('source-stock-182')).toHaveTextContent('10 pcs available in Main Hub')

      // 2 boxes x 192 = 384 pcs, plus 4 pcs; value 384 x 6.20 + 4 x 7.50
      expect(screen.getByTestId('trf-total-pieces')).toHaveTextContent('388 pcs')
      expect(screen.getByTestId('trf-total-value')).toHaveTextContent('₹2,410.80')

      const submitBtn = screen.getByRole('button', { name: /Execute Transfer \(2 products\)/i })
      expect(submitBtn).toBeEnabled()
      await user.click(submitBtn)

      await waitFor(() => {
        expect(createSpy).toHaveBeenCalledTimes(1)
      })
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          source_warehouse: 1,
          destination_warehouse: 2,
          line_items: [
            { product: 181, quantity: '2', unit: 'master box', conversion_factor: '192' },
            { product: 182, quantity: '4', unit: 'piece', conversion_factor: '1' },
          ],
        }),
        expect.objectContaining({
          idempotencyKey: expect.stringMatching(/^trf-/),
        })
      )
      await waitFor(() => {
        expect(screen.getByText('Transfer Detail')).toBeInTheDocument()
      })
    })

    it('adding the same product again bumps its row instead of duplicating it, and rows can be removed', async () => {
      const user = userEvent.setup()
      vi.spyOn(purchasesApi, 'searchPurchaseProducts').mockResolvedValue({
        data: { results: [SAMPLE_PRODUCT_PIECE] },
      })

      renderNewPage()

      await addProduct(user, 'Parle', 'Parle-G 100g')
      await user.type(screen.getByLabelText('Quantity for Parle-G 100g'), '3')
      await addProduct(user, 'Parle', 'Parle-G 100g')

      expect(screen.getAllByLabelText('Quantity for Parle-G 100g')).toHaveLength(1)
      expect(screen.getByLabelText('Quantity for Parle-G 100g')).toHaveValue(4)

      await user.click(screen.getByRole('button', { name: 'Remove Parle-G 100g' }))
      expect(screen.queryByLabelText('Quantity for Parle-G 100g')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Execute Transfer/i })).toBeDisabled()
    })

    it('flags the short product row and blocks submit', async () => {
      const user = userEvent.setup()
      vi.spyOn(purchasesApi, 'searchPurchaseProducts').mockResolvedValue({
        data: { results: [SAMPLE_PRODUCT_PIECE] },
      })

      renderNewPage()
      await waitFor(() => expect(screen.getByLabelText(/From warehouse/i)).toHaveValue('1'))

      await addProduct(user, 'Parle', 'Parle-G 100g')
      await user.type(screen.getByLabelText('Quantity for Parle-G 100g'), '15')

      await waitFor(() => {
        expect(screen.getByText(/Not enough stock: 15 pcs requested, only 10 pcs available/i)).toBeInTheDocument()
      })
      expect(screen.getByText(/Not enough stock in Main Hub for Parle-G 100g/i)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Execute Transfer/i })).toBeDisabled()
    })

    it('shows the server error when the transfer is rejected', async () => {
      const user = userEvent.setup()
      vi.spyOn(purchasesApi, 'searchPurchaseProducts').mockResolvedValue({
        data: { results: [SAMPLE_PRODUCT_PIECE] },
      })
      const message = 'Not enough stock for Parle-G 100g in Main Hub — only 10 pieces available, 12 pieces requested.'
      vi.spyOn(transfersApi, 'createTransfer').mockRejectedValue({
        response: { status: 400, data: { line_items: [message] } },
      })

      renderNewPage()
      await waitFor(() => expect(screen.getByLabelText(/From warehouse/i)).toHaveValue('1'))

      await addProduct(user, 'Parle', 'Parle-G 100g')
      await user.type(screen.getByLabelText('Quantity for Parle-G 100g'), '5')
      await user.click(screen.getByRole('button', { name: /Execute Transfer/i }))

      await waitFor(() => {
        expect(screen.getAllByText(message).length).toBeGreaterThan(0)
      })
    })
  })

  describe('WarehouseTransferDetailPage', () => {
    it('renders the route, every product line, totals and ledger note', async () => {
      vi.spyOn(transfersApi, 'fetchTransfer').mockResolvedValue(SAMPLE_TRANSFERS[0])

      render(
        <MemoryRouter initialEntries={['/inventory/transfers/10']}>
          <Routes>
            <Route path="/inventory/transfers/:id" element={<WarehouseTransferDetailPage />} />
          </Routes>
        </MemoryRouter>
      )

      await waitFor(() => {
        expect(screen.getByText('TRF/26-27/000001')).toBeInTheDocument()
      })

      // Route and the purchase-style detail sheet.
      expect(screen.getByText('Main Hub')).toBeInTheDocument()
      expect(screen.getByText('Branch Store')).toBeInTheDocument()
      expect(screen.getByText('Completed')).toBeInTheDocument()
      // Every line is listed with its own quantities and value.
      expect(screen.getByText("Chheda's Soya Snax")).toBeInTheDocument()
      expect(screen.getByText('Parle-G 100g')).toBeInTheDocument()
      expect(screen.getByText('2 M.Box (×192)')).toBeInTheDocument()
      expect(screen.getByText('384 pcs')).toBeInTheDocument()
      expect(screen.getByText('₹2,380.80')).toBeInTheDocument()
      expect(screen.getByText('₹225.00')).toBeInTheDocument()
      expect(screen.getByText('2 products · 414 pcs')).toBeInTheDocument()
      expect(screen.getByText('₹2,605.80')).toBeInTheDocument()
      expect(screen.getByText(/append-only/i)).toBeInTheDocument()
      expect(screen.getByText(/WAREHOUSE_TRANSFER_OUT/i)).toBeInTheDocument()
      expect(screen.getByText(/WAREHOUSE_TRANSFER_IN/i)).toBeInTheDocument()
    })
  })
})
