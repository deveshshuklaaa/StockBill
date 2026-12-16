import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { Field, Icon, Pagination, StatusBadge } from '../../components/ui'
import { ConfirmProvider, useConfirm } from '../../hooks/useConfirm'

describe('Field', () => {
  it('wires label, aria-invalid, describedby and required', () => {
    render(<Field label="GSTIN" required hint="15 characters" error="Invalid GSTIN"><input /></Field>)
    const input = screen.getByLabelText(/GSTIN/)
    expect(input).toBeRequired()
    expect(input).toHaveAttribute('aria-invalid', 'true')
    const ids = input.getAttribute('aria-describedby').split(' ')
    expect(ids).toHaveLength(2)
    expect(document.getElementById(ids[0])).toHaveTextContent('15 characters')
    expect(document.getElementById(ids[1])).toHaveTextContent('Invalid GSTIN')
    expect(screen.getByText('*')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByText(/required/)).toHaveClass('sr-only')
  })
  it('shows no asterisk or invalid flag when optional and clean', () => {
    render(<Field label="Name"><input /></Field>)
    const input = screen.getByLabelText('Name')
    expect(input).not.toBeRequired()
    expect(input).not.toHaveAttribute('aria-invalid')
    expect(screen.queryByText('*')).toBeNull()
  })
})

describe('StatusBadge', () => {
  it.each([
    ['POSTED', 'success'], ['PARTIAL', 'warning'], ['UNPAID', 'danger'], ['CANCELLED', 'danger'],
    ['DRAFT', 'neutral'], ['IN_TRANSIT', 'info'], ['WHATEVER', 'neutral'],
  ])('%s -> %s', (status, tone) => {
    render(<StatusBadge status={status} />)
    expect(document.querySelector('.status-badge')).toHaveAttribute('data-tone', tone)
  })
  it('prettifies labels and strikes cancelled', () => {
    render(<><StatusBadge status="LOW_STOCK" /><StatusBadge status="CANCELLED" /></>)
    expect(screen.getByText('Low stock')).toBeInTheDocument()
    expect(screen.getByText('Cancelled')).toHaveClass('status-badge-struck')
  })
})

describe('Pagination', () => {
  it('shows range text and fires callbacks', async () => {
    const onPageChange = vi.fn()
    render(<Pagination page={2} count={109} pageSize={25} onPageChange={onPageChange} />)
    expect(screen.getByText('Showing 26–50 of 109')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /Next/ }))
    expect(onPageChange).toHaveBeenLastCalledWith(3)
    await userEvent.click(screen.getByRole('button', { name: /Prev/ }))
    expect(onPageChange).toHaveBeenLastCalledWith(1)
    await userEvent.click(screen.getByRole('button', { name: 'Page 5' }))
    expect(onPageChange).toHaveBeenLastCalledWith(5)
  })
  it('hides when everything fits on one page and disables Prev on page 1', () => {
    const { container, rerender } = render(<Pagination page={1} count={25} pageSize={25} onPageChange={() => {}} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<Pagination page={1} count={60} pageSize={25} onPageChange={() => {}} />)
    expect(screen.getByRole('button', { name: /Prev/ })).toBeDisabled()
  })
})

describe('useConfirm', () => {
  function Harness({ onResult }) {
    const confirm = useConfirm()
    return <button type="button" onClick={async () => onResult(await confirm({ title: 'Delete?', tone: 'danger', confirmLabel: 'Delete' }))}>open</button>
  }
  const setup = () => {
    const onResult = vi.fn()
    render(<ConfirmProvider><Harness onResult={onResult} /></ConfirmProvider>)
    return onResult
  }

  it('resolves true on confirm', async () => {
    const onResult = setup()
    await userEvent.click(screen.getByText('open'))
    expect(screen.getByRole('alertdialog', { name: 'Delete?' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Delete' })).toHaveClass('btn-danger')
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(onResult).toHaveBeenCalledWith(true)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })
  it('resolves false on cancel and Esc, returning focus to the trigger', async () => {
    const onResult = setup()
    const trigger = screen.getByText('open')
    await userEvent.click(trigger)
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onResult).toHaveBeenLastCalledWith(false)
    await userEvent.click(trigger)
    await userEvent.keyboard('{Escape}')
    expect(onResult).toHaveBeenCalledTimes(2)
    expect(onResult).toHaveBeenLastCalledWith(false)
    expect(trigger).toHaveFocus()
  })
})

describe('Icon', () => {
  it('renders nothing and warns for an unknown name', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { container } = render(<Icon name="nope" />)
    expect(container).toBeEmptyDOMElement()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
  it('is aria-hidden unless labelled', () => {
    const { container } = render(<><Icon name="plus" /><Icon name="trash" label="Delete" /></>)
    const svgs = container.querySelectorAll('svg')
    expect(svgs[0]).toHaveAttribute('aria-hidden', 'true')
    expect(svgs[1]).toHaveAttribute('aria-label', 'Delete')
  })
})
