import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import UpdateGate from '../components/UpdateGate'
import { UPDATE_CHECK_INTERVAL_MS, isUpdateReady, resetUpdateStateForTests, startUpdateWatch } from '../pwa/updates'

function fakeServiceWorker({ controller = {} } = {}) {
  const handlers = {}
  const update = vi.fn().mockResolvedValue(undefined)
  return {
    controller,
    update,
    addEventListener: (name, fn) => { handlers[name] = fn },
    getRegistration: vi.fn().mockResolvedValue({ update }),
    fire: (name) => handlers[name]?.(),
  }
}

function fakeDocument() {
  const handlers = {}
  return { visibilityState: 'visible', addEventListener: (name, fn) => { handlers[name] = fn }, fire: (name) => handlers[name]?.() }
}

beforeEach(() => resetUpdateStateForTests())
afterEach(() => { vi.useRealTimers(); resetUpdateStateForTests() })

describe('startUpdateWatch', () => {
  it('ignores the first install but marks a later takeover as an update', () => {
    const first = fakeServiceWorker({ controller: null })
    startUpdateWatch({ sw: first, doc: fakeDocument() })
    first.fire('controllerchange')
    expect(isUpdateReady()).toBe(false)

    resetUpdateStateForTests()
    const sw = fakeServiceWorker()
    startUpdateWatch({ sw, doc: fakeDocument() })
    sw.fire('controllerchange')
    expect(isUpdateReady()).toBe(true)
  })

  it('checks for a new deploy periodically and when the app returns to the screen', async () => {
    vi.useFakeTimers()
    const sw = fakeServiceWorker()
    const doc = fakeDocument()
    startUpdateWatch({ sw, doc })
    await vi.advanceTimersByTimeAsync(UPDATE_CHECK_INTERVAL_MS)
    expect(sw.update).toHaveBeenCalledTimes(1)
    doc.fire('visibilitychange')
    await vi.advanceTimersByTimeAsync(0)
    expect(sw.update).toHaveBeenCalledTimes(2)
  })
})

describe('UpdateGate', () => {
  function mount(reload) {
    return render(
      <MemoryRouter initialEntries={['/invoices']}>
        <UpdateGate reload={reload} />
        <Link to="/customers">Customers</Link>
      </MemoryRouter>,
    )
  }

  it('shows nothing and never reloads while no update is ready', async () => {
    const reload = vi.fn()
    const user = userEvent.setup()
    mount(reload)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    await user.click(screen.getByRole('link', { name: 'Customers' }))
    expect(reload).not.toHaveBeenCalled()
  })

  it('offers a reload, and reloads into the new version on the next page change', async () => {
    const reload = vi.fn()
    const user = userEvent.setup()
    const sw = fakeServiceWorker()
    startUpdateWatch({ sw, doc: fakeDocument() })
    mount(reload)
    act(() => sw.fire('controllerchange'))
    expect(screen.getByRole('status')).toHaveTextContent('A new version of StockBill is ready')
    expect(reload).not.toHaveBeenCalled()
    await user.click(screen.getByRole('link', { name: 'Customers' }))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('reloads at once when the user presses Reload now', async () => {
    const reload = vi.fn()
    const user = userEvent.setup()
    const sw = fakeServiceWorker()
    startUpdateWatch({ sw, doc: fakeDocument() })
    mount(reload)
    act(() => sw.fire('controllerchange'))
    await user.click(screen.getByRole('button', { name: 'Reload now' }))
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
