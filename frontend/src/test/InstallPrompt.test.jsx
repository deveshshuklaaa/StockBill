import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import InstallPrompt from '../mobile/InstallPrompt'
import { resetInstallPromptForTests, startInstallPromptCapture } from '../pwa/installPrompt'

const realUserAgent = navigator.userAgent

function setUserAgent(value) {
  Object.defineProperty(window.navigator, 'userAgent', { value, configurable: true })
}

function fireInstallPrompt() {
  const event = new Event('beforeinstallprompt', { cancelable: true })
  event.prompt = vi.fn().mockResolvedValue(undefined)
  event.userChoice = Promise.resolve({ outcome: 'accepted' })
  act(() => { window.dispatchEvent(event) })
  return event
}

beforeAll(() => { startInstallPromptCapture(window) })
beforeEach(() => { resetInstallPromptForTests() })
afterEach(() => { setUserAgent(realUserAgent) })

describe('Android install banner', () => {
  it('appears on beforeinstallprompt and opens the browser prompt', async () => {
    const user = userEvent.setup()
    render(<InstallPrompt />)
    expect(screen.queryByRole('dialog', { name: 'Install StockBill' })).not.toBeInTheDocument()

    const event = fireInstallPrompt()
    expect(event.defaultPrevented).toBe(true)
    expect(screen.getByRole('dialog', { name: 'Install StockBill' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Install' }))
    expect(event.prompt).toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: 'Install StockBill' })).not.toBeInTheDocument()
  })

  it('stays dismissed once the user says Not now', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<InstallPrompt />)
    fireInstallPrompt()
    await user.click(screen.getByRole('button', { name: 'Dismiss install banner' }))
    expect(screen.queryByRole('dialog', { name: 'Install StockBill' })).not.toBeInTheDocument()
    expect(localStorage.getItem('stockbill_install_banner_dismissed')).toBe('1')

    unmount()
    render(<InstallPrompt />)
    fireInstallPrompt()
    expect(screen.queryByRole('dialog', { name: 'Install StockBill' })).not.toBeInTheDocument()
  })
})

describe('iPhone Add to Home Screen tip', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'

  it('shows once on iPhone Safari and is remembered after Got it', async () => {
    const user = userEvent.setup()
    setUserAgent(IPHONE)
    const { unmount } = render(<InstallPrompt />)
    expect(screen.getByRole('dialog', { name: 'Add StockBill to your Home Screen' })).toHaveTextContent('Add to Home Screen')

    await user.click(screen.getByRole('button', { name: 'Dismiss home screen tip' }))
    expect(screen.queryByRole('dialog', { name: 'Add StockBill to your Home Screen' })).not.toBeInTheDocument()
    expect(localStorage.getItem('stockbill_ios_install_tip_dismissed')).toBe('1')

    unmount()
    render(<InstallPrompt />)
    expect(screen.queryByRole('dialog', { name: 'Add StockBill to your Home Screen' })).not.toBeInTheDocument()
  })

  it('is not shown on other browsers or once installed', () => {
    render(<InstallPrompt />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    setUserAgent(IPHONE)
    Object.defineProperty(window.navigator, 'standalone', { value: true, configurable: true })
    try {
      render(<InstallPrompt />)
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    } finally {
      delete window.navigator.standalone
    }
  })
})
